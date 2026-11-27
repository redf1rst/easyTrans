/**
 * 轻译 — 后台 Service Worker
 * 职责：消息路由、翻译调度、供应商测试/模型列表、快捷键、右键菜单、扩展角标。
 */

import { getConfig, saveConfig, normalizeProvider, providerFromPreset } from '../common/storage.js';
import { MESSAGE, BRAND } from '../common/constants.js';
import { registerBackgroundHandlers } from '../common/messaging.js';
import { listModels, testProvider } from './providers.js';
import { translateItems, translateText } from './translator.js';
import {
  restoreCache,
  clearTranslationCache,
  persistCacheNow,
  translationCache,
} from './cache.js';
import { sleep } from '../common/utils.js';
import { clearErrorLog, readErrorLog } from '../common/error-log.js';
import { readWebdavSettings } from '../common/webdav-store.js';
import {
  createBackup,
  deleteBackup,
  listBackups,
  readBackup,
  testWebdav,
} from './webdav.js';

restoreCache();

const CONTENT_FILE = 'src/content/boot.js';

/* ------------------------------ 标签页注入 ------------------------------ */

async function injectContent(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      files: [CONTENT_FILE],
    });
    // 等模块加载完成
    await sleep(120);
    return true;
  } catch (error) {
    console.warn('[轻译] 注入内容脚本失败', error?.message || error);
    return false;
  }
}

async function sendToTab(tabId, type, payload = {}, { allowInject = true } = {}) {
  const message = { type, payload };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await chrome.tabs.sendMessage(tabId, message);
      if (response) return response;
    } catch {
      /* 内容脚本可能尚未就绪 */
    }
    if (attempt === 0 && allowInject) {
      await injectContent(tabId);
    } else {
      await sleep(150);
    }
  }
  return null;
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab || null;
}

function assertTab(tab) {
  if (!tab?.id) throw new Error('没有找到当前标签页');
  if (/^(chrome|edge|about|chrome-extension|devtools|view-source):/i.test(tab.url || '')) {
    throw new Error('浏览器内置页面无法翻译，请换一个普通网页');
  }
  if (/chromewebstore\.google\.com|chrome\.google\.com\/webstore/i.test(tab.url || '')) {
    throw new Error('应用商店页面禁止扩展注入，请换一个普通网页');
  }
  return tab;
}

/* ------------------------------ 角标 ------------------------------ */

const BADGE_COLORS = {
  translated: '#0054ff',
  translating: '#6a6a64',
  error: '#b4271c',
  idle: '#0054ff',
};

async function setBadge(tabId, state) {
  if (!tabId) return;
  const text = state === 'translated' ? '译' : state === 'translating' ? '…' : state === 'error' ? '!' : '';
  try {
    await chrome.action.setBadgeText({ tabId, text });
    if (text) {
      await chrome.action.setBadgeBackgroundColor({
        tabId,
        color: BADGE_COLORS[state] || BADGE_COLORS.idle,
      });
    }
  } catch {
    /* 标签页已关闭 */
  }
}

/* ------------------------------ 右键菜单 ------------------------------ */

const MENUS = [
  { id: 'qy-translate-page', title: '轻译：翻译此页面', contexts: ['page'] },
  { id: 'qy-translate-selection', title: '轻译：翻译「%s」', contexts: ['selection'] },
  { id: 'qy-sep', type: 'separator', contexts: ['page', 'selection', 'action'] },
  { id: 'qy-settings', title: '轻译设置', contexts: ['page', 'selection', 'action'] },
];

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    for (const menu of MENUS) {
      chrome.contextMenus.create(menu, () => void chrome.runtime.lastError);
    }
  });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  setupMenus();
  await getConfig();
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html?welcome=1') }).catch(() => {});
  }
});

chrome.runtime.onStartup?.addListener(() => {
  setupMenus();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (info.menuItemId === 'qy-settings') {
      chrome.runtime.openOptionsPage();
      return;
    }
    const target = assertTab(tab);
    if (info.menuItemId === 'qy-translate-page') {
      await sendToTab(target.id, MESSAGE.pageAction, { action: 'toggle' });
    } else if (info.menuItemId === 'qy-translate-selection') {
      await sendToTab(target.id, MESSAGE.pageAction, {
        action: 'translateSelection',
        text: info.selectionText || '',
      });
    }
  } catch (error) {
    console.warn('[轻译] 右键菜单操作失败', error);
  }
});

/* ------------------------------ 快捷键 ------------------------------ */

chrome.commands.onCommand.addListener(async (command) => {
  try {
    const tab = await getActiveTab();
    if (!tab?.id) return;
    if (command === 'toggle-page') {
      await sendToTab(tab.id, MESSAGE.pageAction, { action: 'toggle' });
    } else if (command === 'toggle-subtitle') {
      await sendToTab(tab.id, MESSAGE.pageAction, { action: 'toggleSubtitle' });
    } else if (command === 'translate-selection') {
      await sendToTab(tab.id, MESSAGE.pageAction, { action: 'translateSelection' });
    }
  } catch (error) {
    console.warn('[轻译] 快捷键操作失败', error);
  }
});

/* ------------------------------ 消息处理 ------------------------------ */

// Cancellation is scoped to the originating document, never another tab/frame.
const translationRequests = new Map();
function translationRequestKey(requestId, sender) {
  if (typeof requestId !== 'string' || !requestId || requestId.length > 160) return null;
  return JSON.stringify([sender?.tab?.id, sender?.frameId, sender?.documentId || sender?.url, requestId]);
}

registerBackgroundHandlers({
  [MESSAGE.getConfig]: async () => ({ config: await getConfig() }),

  [MESSAGE.saveConfig]: async ({ patch }) => {
    const config = await saveConfig(patch || {});
    return { config };
  },

  [MESSAGE.translate]: async (payload, sender) => {
    const key = translationRequestKey(payload.requestId, sender);
    const controller = key ? new AbortController() : null;
    if (controller) {
      translationRequests.get(key)?.abort();
      translationRequests.set(key, controller);
    }
    try {
      return await translateItems({ ...payload, signal: controller?.signal });
    } finally {
      if (controller && translationRequests.get(key) === controller) translationRequests.delete(key);
    }
  },

  [MESSAGE.cancelTranslation]: ({ requestId }, sender) => {
    const controller = translationRequests.get(translationRequestKey(requestId, sender));
    controller?.abort();
    return { cancelled: Boolean(controller) };
  },

  [MESSAGE.translateText]: async (payload) => translateText(payload?.text, payload || {}),

  [MESSAGE.listModels]: async ({ provider, presetId }) => {
    const draft = provider?.id
      ? normalizeProvider(provider)
      : normalizeProvider({ ...providerFromPreset(presetId || 'custom'), ...(provider || {}) });
    const models = await listModels(draft);
    return { models };
  },

  [MESSAGE.testProvider]: async ({ provider, model }) => {
    const draft = normalizeProvider(provider);
    const modelId = model || draft.defaultModel || draft.models[0]?.id;
    return testProvider(draft, modelId);
  },

  [MESSAGE.clearCache]: async () => {
    await clearTranslationCache();
    return { cleared: true };
  },

  [MESSAGE.openOptions]: async ({ hash } = {}) => {
    if (hash) {
      const url = chrome.runtime.getURL(`src/options/options.html${hash ? `#${hash}` : ''}`);
      await chrome.tabs.create({ url });
    } else {
      await chrome.runtime.openOptionsPage();
    }
    return {};
  },

  // 弹窗统一入口：查询状态 / 执行页面动作
  [MESSAGE.pageStatus]: async () => {
    const tab = assertTab(await getActiveTab());
    const response = await sendToTab(tab.id, MESSAGE.pageStatus, {}, { allowInject: false });
    if (!response?.ok) {
      const injected = await injectContent(tab.id);
      if (!injected) throw new Error('无法连接页面，请刷新后重试');
      const retry = await sendToTab(tab.id, MESSAGE.pageStatus, {}, { allowInject: false });
      return retry?.data || { host: '', translated: false, ready: false };
    }
    return response.data;
  },

  [MESSAGE.pageCommand]: async ({ action, value, text }) => {
    const tab = assertTab(await getActiveTab());
    const response = await sendToTab(tab.id, MESSAGE.pageAction, { action, value, text });
    if (!response) throw new Error('页面未响应，请刷新后重试');
    if (response.ok === false) throw new Error(response.error || '操作失败');
    return response.data || {};
  },

  [MESSAGE.setBadge]: async ({ state }, sender) => {
    await setBadge(sender?.tab?.id, state);
    return {};
  },

  [MESSAGE.openOptionsPage]: async ({ hash } = {}) => {
    const url = chrome.runtime.getURL(`src/options/options.html${hash ? `#${hash}` : ''}`);
    await chrome.tabs.create({ url });
    return {};
  },

  [MESSAGE.insertCss]: async ({ files = [] }, sender) => {
    const tabId = sender?.tab?.id;
    if (!tabId || !files.length) return { inserted: false };
    await chrome.scripting.insertCSS({
      target: { tabId, allFrames: true },
      files,
      origin: 'USER',
    });
    return { inserted: true };
  },

  [MESSAGE.fetchText]: async ({ url, headers } = {}) => {
    const target = String(url || '');
    if (!/^https?:\/\//i.test(target)) throw new Error('无效的抓取地址');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(target, {
        signal: controller.signal,
        credentials: 'omit',
        headers: headers && typeof headers === 'object' ? headers : {},
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const text = await response.text();
      if (text.length > 8_000_000) throw new Error('字幕文件过大');
      return { text };
    } finally {
      clearTimeout(timer);
    }
  },

  [MESSAGE.getErrorLog]: async () => ({ entries: await readErrorLog() }),

  [MESSAGE.clearErrorLog]: async () => ({ cleared: await clearErrorLog() }),

  /* ------------------------------ WebDAV 备份 ------------------------------ */

  [MESSAGE.webdavTest]: async () => {
    const settings = await readWebdavSettings();
    return testWebdav(settings);
  },

  [MESSAGE.webdavList]: async () => {
    const settings = await readWebdavSettings();
    const { backups } = await listBackups(settings);
    return { backups, dir: settings.dir };
  },

  [MESSAGE.webdavCreate]: async ({ includeKeys } = {}) => {
    const settings = await readWebdavSettings();
    const config = await getConfig();
    return createBackup(settings, config, { includeKeys });
  },

  [MESSAGE.webdavRestore]: async ({ name } = {}) => {
    const settings = await readWebdavSettings();
    const payload = await readBackup(settings, name);
    // 只恢复备份里包含的四类内容，保留当前安装时间等本地元信息
    const config = await saveConfig({
      providers: payload.config.providers,
      settings: payload.config.settings,
      prompt: payload.config.prompt,
      glossary: payload.config.glossary,
    });
    return {
      config,
      restored: {
        providers: payload.config.providers.length,
        createdAt: payload.createdAt,
        version: payload.version,
      },
    };
  },

  [MESSAGE.webdavDelete]: async ({ name } = {}) => {
    const settings = await readWebdavSettings();
    return deleteBackup(settings, name);
  },

  [MESSAGE.stats]: async () => {
    await persistCacheNow();
    return {
      cache: translationCache.size,
      version: chrome.runtime.getManifest().version,
      brand: BRAND.name,
    };
  },
});
