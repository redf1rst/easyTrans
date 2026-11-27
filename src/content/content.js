/**
 * 轻译 — 内容脚本主控制器
 * 负责：站点规则、翻译生命周期、DOM 收集、队列调度、动态内容、设置热更新、
 *       与弹窗通信，并把划词翻译 / 字幕翻译委托给独立模块。
 */

import {
  MESSAGE,
  DEFAULT_SETTINGS,
} from '../common/constants.js';
import { getActiveEngine, getConfig, onConfigChange, resolveSiteRules } from '../common/storage.js';
import { sendBg } from '../common/messaging.js';
import { shouldSkipText } from '../common/lang.js';
import { debounce, hashString, normalizeWhitespace } from '../common/utils.js';
import { collectUnits, extractRichUnit, extractSourceText, prefersInlineUnit } from './dom-walker.js';
import { createRenderer } from './renderer.js';
import { createScheduler, orderUnits } from './scheduler.js';
import { createPageUi } from './ui.js';
import { createWidget } from './widget.js';

const IS_TOP = window === window.top;
const STYLE_FILE = 'src/styles/content.css';

const state = {
  config: null,
  rules: { auto: false, blocked: false, subtitleEnabled: false, host: '' },
  running: false,
  finished: false,
  completed: false,
  fatal: null,
  autoRun: false,
  runToken: 0,
  seq: 0,
  stylesReady: false,
  progress: { done: 0, total: 0, active: 0 },
  renderer: null,
  ui: null,
  widget: null,
  scheduler: null,
  observer: null,
  observedRoots: new Set(),
  shadowTimer: 0,
  styleText: null,
  io: null,
  selection: null,
  subtitle: null,
  tracked: new Map(),
  unitByEl: new WeakMap(),
  skipped: new WeakSet(),
  shownErrors: new Set(),
  lastUrl: location.href,
  navTimer: 0,
};

/* ------------------------------ 基础工具 ------------------------------ */

function getSettings() {
  return state.config?.settings || DEFAULT_SETTINGS;
}

function getPageContext() {
  const meta =
    document.querySelector('meta[name="description"]')?.getAttribute('content') ||
    document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
    '';
  return {
    title: document.title || '',
    url: location.href,
    summary: normalizeWhitespace(meta).slice(0, 600),
    host: location.hostname,
  };
}

function needsKey(provider) {
  if (!provider) return true;
  if (provider.apiKey) return false;
  const base = String(provider.baseUrl || '');
  return !/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(base);
}

function sendBadge(stateName) {
  if (!IS_TOP) return;
  sendBg(MESSAGE.setBadge, { state: stateName }).catch(() => {});
}

function showToast(message, type = 'info') {
  if (!IS_TOP || !state.ui) return;
  state.ui.toast(message, { type, duration: type === 'error' ? 6000 : 2600 });
}

function saveSettings(patch) {
  sendBg(MESSAGE.saveConfig, { patch: { settings: patch } }).catch(() => {});
}

/** 把当前状态同步到悬浮球（仅主框架） */
function syncWidget() {
  if (!IS_TOP || !state.widget) return;
  state.widget.update({
    enabled: getSettings().widget?.enabled !== false,
    translated: state.running || (state.renderer?.doneCount || 0) > 0,
    running: Boolean(state.running && !state.finished),
    error: Boolean(state.fatal),
    count: state.renderer?.doneCount || 0,
    theme: getSettings().theme,
    selection: Boolean(getSettings().selection?.enabled),
    subtitle: Boolean(getSettings().subtitle?.enabled),
  });
}

function isFatalError(message) {
  return /API Key|尚未配置|供应商|尚未选择|HTTP 401|HTTP 403|HTTP 404|Base URL|模型不存在|额度/i.test(
    String(message || ''),
  );
}

function reportError(message) {
  if (!message || state.shownErrors.has(message)) return;
  state.shownErrors.add(message);
  showToast(message, 'error');
  setTimeout(() => state.shownErrors.delete(message), 30_000);
}

/* ------------------------------ 样式注入 ------------------------------ */

async function ensureStyles() {
  if (!state.styleText) {
    state.styleText = fetch(chrome.runtime.getURL(STYLE_FILE))
      .then((response) => {
        if (!response.ok) throw new Error('无法加载页面翻译样式');
        return response.text();
      })
      .catch((error) => { state.styleText = null; throw error; });
  }
  state.renderer.setStyleText(await state.styleText);
  if (state.stylesReady) return;
  try {
    await sendBg(MESSAGE.insertCss, { files: [STYLE_FILE] });
    state.stylesReady = true;
    return;
  } catch {
    /* 回退到 link 注入（少数页面 CSP 严格时可能失效） */
  }
  if (!document.getElementById('qy-style')) {
    const link = document.createElement('link');
    link.id = 'qy-style';
    link.rel = 'stylesheet';
    link.href = chrome.runtime.getURL(STYLE_FILE);
    (document.head || document.documentElement).append(link);
  }
  state.stylesReady = true;
}

/* ------------------------------ 翻译请求 ------------------------------ */

async function translateTexts(texts, { targetLang, sourceLang, useCache = true, signal, subtitleContext, scope = 'page' } = {}) {
  const list = (texts || []).map((text) => String(text || '')).filter(Boolean);
  if (!list.length) return [];
  const settings = getSettings();
  const data = await sendBg(MESSAGE.translate, {
    items: list.map((text, index) => ({ id: `t${index}`, text,
      ...(Array.isArray(subtitleContext) ? { subtitle: subtitleContext[index] || {} } : {}) })),
    context: getPageContext(),
    targetLang: targetLang || settings.targetLang,
    sourceLang: sourceLang || settings.sourceLang,
    useCache,
    scope,
  }, { signal, cancelType: MESSAGE.cancelTranslation });
  const byId = new Map((data.results || []).map((result) => [result.id, result]));
  return list.map((_, index) => {
    const result = byId.get(`t${index}`);
    return result && !result.error ? result.text : '';
  });
}

/* ------------------------------ 单元收集 ------------------------------ */

function shouldSkipElementText(text) {
  const settings = getSettings();
  return shouldSkipText(text, {
    targetLang: settings.targetLang,
    sourceLang: settings.sourceLang,
    skipSameLang: settings.skipSameLang,
  });
}

function collectNewUnits(root = document.body) {
  if (!root) return [];
  const units = [];
  const found = collectUnits(root, {
    onShadowRoot(scope) {
      state.renderer.registerRoot(scope);
      observeRoot(scope);
    },
    predicate: (el, text) => {
      if (state.skipped.has(el)) return false;
      if (state.unitByEl.has(el)) return false;
      if (shouldSkipElementText(text)) {
        state.skipped.add(el);
        return false;
      }
      return true;
    },
  });

  for (const { el, text } of found) {
    if (!el.isConnected) continue;
    const id = `${hashString(text)}-${++state.seq}`;
    const rich = extractRichUnit(el);
    const unit = {
      id,
      order: state.seq,
      el,
      text,
      marked: rich?.marked || '',
      segments: rich?.segments || null,
      sourceText: extractSourceText(el),
      inline: prefersInlineUnit(el, text),
    };
    state.unitByEl.set(el, unit);
    state.tracked.set(id, unit);
    el.setAttribute('data-qy-unit', id);
    el.setAttribute('data-qy-state', 'pending');
    units.push(unit);
  }
  return units;
}

function enqueueUnits(units) {
  if (!state.running || !units.length || !state.scheduler) return;
  const added = state.scheduler.enqueue(units);
  if (added) state.completed = false;
}

function inViewportSoon(el, factor = 1.6) {
  try {
    const rect = el.getBoundingClientRect();
    return rect.bottom > -window.innerHeight * 0.5 && rect.top < window.innerHeight * factor;
  } catch {
    return false;
  }
}

function isOwnMutation(record) {
  const target = record.target;
  if (target?.nodeType === 1) {
    if (target.closest?.('#qy-ui, #qy-ui-selection, #qy-ui-subtitle, [data-qy-ui], .qy-tr')) {
      return true;
    }
  }
  if (record.type === 'characterData') {
    return Boolean(target?.parentElement?.closest?.('.qy-tr, #qy-ui'));
  }
  const nodes = [...(record.addedNodes || []), ...(record.removedNodes || [])];
  if (!nodes.length) return false;
  return nodes.every((node) => {
    if (node.nodeType === 3) return false;
    const el = node;
    return (
      el.classList?.contains('qy-tr') ||
      el.classList?.contains('qy-src') ||
      el.id === 'qy-ui' ||
      el.id === 'qy-ui-selection' ||
      el.id === 'qy-ui-subtitle'
    );
  });
}

function observeRoot(scope) {
  if (!state.observer || state.observedRoots.has(scope)) return;
  state.observer.observe(scope, { childList: true, subtree: true, characterData: true });
  state.observedRoots.add(scope);
}

function stopObserver() {
  state.observer?.disconnect();
  state.observer = null;
  state.observedRoots.clear();
  clearInterval(state.shadowTimer);
  state.shadowTimer = 0;
}

function setupObserver() {
  stopObserver();
  if (!state.config.settings.translateDynamic) return;
  state.observer = new MutationObserver((records) => {
    const meaningful = records.some((record) => !isOwnMutation(record));
    if (meaningful) scheduleSweep();
  });
  observeRoot(document.body);
  // attachShadow() on an already-connected host produces no document
  // mutation. Periodic discovery also handles this case without patching
  // page prototypes or crossing the isolated-world boundary.
  state.shadowTimer = setInterval(() => {
    if (state.running) sweep();
  }, 1500);
}

function setupIntersectionObserver() {
  state.io?.disconnect();
  state.io = new IntersectionObserver(
    (entries) => {
      const units = [];
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const unit = state.unitByEl.get(entry.target);
        if (!unit) continue;
        state.io.unobserve(entry.target);
        if (entry.target.getAttribute('data-qy-state') === 'pending') units.push(unit);
      }
      enqueueUnits(orderUnits(units));
    },
    { rootMargin: '900px 0px', threshold: 0 },
  );
}

function registerUnits(units) {
  if (!units.length) return;
  const immediate = [];
  const deferred = [];
  for (const unit of units) {
    if (!state.io) {
      immediate.push(unit);
      continue;
    }
    if (inViewportSoon(unit.el)) {
      immediate.push(unit);
    } else {
      deferred.push(unit);
      state.io.observe(unit.el);
    }
  }
  enqueueUnits(immediate);
  // 视口附近之外：交给 IntersectionObserver 按滚动逐步翻译
  void deferred;
}

/* ------------------------------ 动态内容增量 ------------------------------ */

const scheduleSweep = debounce(() => {
  if (!state.running) return;
  sweep();
}, 650);

function sweep() {
  state.skipped = new WeakSet();
  if ([...state.observedRoots].some((scope) => scope.host && !scope.host.isConnected)) {
    state.observer?.disconnect();
    const connected = [...state.observedRoots].filter((scope) => !scope.host || scope.host.isConnected);
    state.observedRoots.clear();
    for (const scope of connected) observeRoot(scope);
  }
  // 1) 已翻译元素文本变化 → 重译（只比较原文，忽略自己插入的译文）
  for (const [id, unit] of [...state.tracked]) {
    if (!unit.el.isConnected) {
      state.renderer.reset(unit.el);
      state.tracked.delete(id);
      state.unitByEl.delete(unit.el);
      continue;
    }
    if (unit.el.getAttribute('data-qy-state') !== 'done') continue;
    let current = '';
    try {
      current = extractSourceText(unit.el);
    } catch {
      current = '';
    }
    if (!current || current === unit.sourceText) continue;
    state.renderer.reset(unit.el);
    state.tracked.delete(id);
    state.unitByEl.delete(unit.el);
  }
  // 2) 新内容
  const units = collectNewUnits(document.body);
  registerUnits(units);
}

/* ------------------------------ 生命周期 ------------------------------ */

function createSchedulerForRun(token) {
  const settings = getSettings();
  return createScheduler({
    batchItems: settings.batchItems,
    batchChars: settings.batchChars,
    concurrency: settings.concurrency,
    onBatchStart(batch) {
      if (token !== state.runToken) return;
      for (const unit of batch) {
        if (unit.el.isConnected) state.renderer.showLoading(unit.el, unit.id, unit.inline);
      }
    },
    async translate(batch, { signal }) {
      if (token !== state.runToken || !state.running) return null;
      const items = batch.map((unit) => ({ id: unit.id, text: unit.marked || unit.text }));
      return sendBg(MESSAGE.translate, {
        items,
        context: getPageContext(),
        targetLang: getSettings().targetLang,
        sourceLang: getSettings().sourceLang,
        scope: 'page',
      }, { signal, cancelType: MESSAGE.cancelTranslation });
    },
    onBatchResult(batch, data) {
      if (token !== state.runToken || !state.running || state.fatal || !data) return;
      const byId = new Map((data.results || []).map((result) => [result.id, result]));
      for (const unit of batch) {
        const result = byId.get(unit.id);
        if (!result) {
          if (unit.el.isConnected) {
            state.renderer.showError(unit.el, unit.id, '没有收到译文', unit.inline, {
              code: 'no_result', status: 0, detail: '扩展未收到该段译文，通常是页面被刷新或后台被休眠',
            });
          }
          continue;
        }
        if (result.skipped) {
          state.renderer.reset(unit.el);
          state.tracked.delete(unit.id);
          state.unitByEl.delete(unit.el);
          continue;
        }
        if (result.error) {
          if (unit.el.isConnected) {
            state.renderer.showError(unit.el, unit.id, result.error, unit.inline, {
              code: result.errorCode,
              status: result.errorStatus,
              detail: result.errorDetail,
            });
          }
          continue;
        }
        if (unit.el.isConnected) {
          state.renderer.showTranslation(unit.el, unit.id, result.text, unit.inline, unit.segments);
        }
      }
    },
    onProgress(progress) {
      if (token !== state.runToken) return;
      state.progress = {
        done: progress.completed,
        total: Math.max(progress.enqueued, progress.completed),
        active: progress.active,
      };
      state.widget?.setProgress(progress.completed, Math.max(progress.enqueued, progress.completed));
      if (state.finished && progress.enqueued > progress.completed) {
        state.finished = false;
        syncWidget();
      }
    },
    onError(error, batch) {
      if (token !== state.runToken) return;
      const message = error?.message || '翻译失败';
      const info = {
        code: error?.code,
        status: error?.status,
        detail: error?.detail,
      };
      reportError(message);
      for (const unit of batch) {
        if (!unit.el.isConnected) continue;
        const node = unit.el.querySelector('.qy-tr.is-loading');
        if (node) state.renderer.showError(unit.el, unit.id, message, unit.inline, info);
      }
      if (isFatalError(message)) {
        state.fatal = message;
        state.scheduler?.stop();
        finishRun();
      }
    },
    onIdle() {
      if (token !== state.runToken) return;
      finishRun();
    },
  });
}

function finishRun() {
  if (!state.running) return;
  state.completed = true;
  state.finished = true;
  sendBadge(state.fatal ? 'error' : 'translated');
  syncWidget();
  if (state.fatal) {
    // 配置类错误：停止本轮，让弹窗回到「翻译此页面」，用户修好配置后可直接重来
    state.running = false;
    state.scheduler = null;
    stopObserver();
    state.io?.disconnect();
    state.io = null;
  }
  if (IS_TOP && !state.autoRun && !state.fatal) {
    showToast(`已翻译 ${state.renderer.doneCount} 段`, 'ok');
  }
  syncWidget();
}

async function startTranslation({ auto = false } = {}) {
  if (state.running) return getStatus();
  if (!document.body) return getStatus();

  const config = await getConfig({ force: true });
  state.config = config;
  state.rules = resolveSiteRules(config, location.hostname);

  const engine = await getActiveEngine();
  if (!engine) {
    if (!auto) showToast('还没有配置 AI 供应商，请先在设置中添加', 'error');
    return getStatus();
  }
  if (auto && needsKey(engine.provider)) {
    // 自动翻译时静默跳过未配置密钥的供应商，避免每个页面弹错误
    return getStatus();
  }

  const token = ++state.runToken;
  state.running = true;
  state.finished = false;
  state.autoRun = Boolean(auto);
  state.completed = false;
  state.fatal = null;
  state.shownErrors.clear();
  state.tracked.clear();
  state.unitByEl = new WeakMap();
  state.skipped = new WeakSet();

  await ensureStyles();
  if (token !== state.runToken) return getStatus();

  state.renderer.setMode(getSettings().displayMode);
  state.renderer.setTheme(getSettings().theme);
  state.renderer.setActive(true);
  sendBadge('translating');

  setupIntersectionObserver();
  setupObserver();
  state.scheduler = createSchedulerForRun(token);

  // 上一轮失败/中断可能留下错误节点或待翻译标记，重新开始前先清理干净
  state.renderer.clearAll();

  const units = collectNewUnits(document.body);
  if (!units.length) {
    if (getSettings().translateDynamic) {
      state.finished = true;
      state.completed = true;
    } else {
      state.running = false;
      state.renderer.setActive(false);
      stopObserver();
    }
    sendBadge('idle');
    if (!auto) showToast('这个页面没有找到可翻译的文字', 'info');
    return getStatus();
  }
  registerUnits(units);
  state.widget?.setProgress(0, units.length);
  syncWidget();
  return getStatus();
}

async function restore({ silent = false } = {}) {
  state.runToken++;
  state.running = false;
  state.finished = false;
  state.completed = false;
  state.fatal = null;
  state.progress = { done: 0, total: 0, active: 0 };
  state.scheduler?.stop();
  state.scheduler = null;
  stopObserver();
  state.io?.disconnect();
  state.io = null;
  state.tracked.clear();
  state.unitByEl = new WeakMap();
  state.skipped = new WeakSet();
  state.renderer.clearAll();
  state.renderer.setActive(false);
  syncWidget();
  sendBadge('idle');
  if (!silent) showToast('已还原原文', 'ok');
  return getStatus();
}

async function restart() {
  await restore({ silent: true });
  await startTranslation({ auto: true });
}

function getStatus() {
  return {
    host: location.hostname,
    translated: state.running || state.renderer.doneCount > 0,
    running: state.running,
    progress: state.progress,
    subtitle: state.subtitle?.status?.().enabled ?? false,
    subtitleSupported: state.subtitle?.status?.().supported ?? false,
    autoSite: Boolean(state.rules.auto),
    blocked: Boolean(state.rules.blocked),
    fatal: state.fatal || '',
    ready: true,
  };
}

/* ------------------------------ 页面动作 ------------------------------ */

async function handleAction(payload = {}) {
  const action = payload.action;
  switch (action) {
    case 'translate':
      return startTranslation();
    case 'restore':
      return restore();
    case 'toggle':
      return state.running ? restore() : startTranslation();
    case 'setSubtitle':
    case 'toggleSubtitle': {
      const module = await ensureSubtitle();
      if (!module) throw new Error('字幕模块未加载');
      const enabled =
        action === 'toggleSubtitle' || payload.value === 'toggle'
          ? !module.status().enabled
          : Boolean(payload.value === undefined ? true : payload.value);
      module.enable(enabled);
      saveSettings({ subtitle: { enabled } });
      return getStatus();
    }
    case 'translateSelection': {
      const module = await ensureSelection();
      if (!module) throw new Error('划词模块未加载');
      await module.translateSelection(payload.text);
      return getStatus();
    }
    default:
      return getStatus();
  }
}

async function handleActionSilently(payload) {
  try {
    await handleAction(payload);
  } catch (error) {
    console.debug('[轻译] frame action failed', error?.message);
  }
}

/* ------------------------------ 模块加载 ------------------------------ */

let selectionLoading = null;
let subtitleLoading = null;

async function ensureSelection() {
  if (state.selection) return state.selection;
  if (selectionLoading) return selectionLoading;
  selectionLoading = (async () => {
    try {
      const module = await import('./selection.js');
      state.selection = module.initSelectionTranslation({
        getConfig: () => state.config,
        getContext: getPageContext,
        translateText: async (text, options) => {
          const results = await translateTexts([text], { ...options, scope: 'selection' });
          return results[0] || '';
        },
        translateTexts,
        isTopFrame: IS_TOP,
      });
      return state.selection;
    } catch (error) {
      console.debug('[轻译] 划词模块不可用', error?.message);
      return null;
    }
  })();
  return selectionLoading;
}

async function ensureSubtitle() {
  if (state.subtitle) return state.subtitle;
  if (subtitleLoading) return subtitleLoading;
  subtitleLoading = (async () => {
    try {
      const module = await import('./subtitle.js');
      state.subtitle = module.initSubtitleTranslation({
        getConfig: () => state.config,
        getContext: getPageContext,
        translateTexts,
        fetchText: async (url, headers) => {
          const data = await sendBg(MESSAGE.fetchText, { url, headers });
          return data?.text || '';
        },
        notify: (message, type = 'info') => showToast(message, type),
        isTopFrame: IS_TOP,
        updateSettings: (patch) => {
          const settings = state.config?.settings;
          if (!settings) return;
          sendBg(MESSAGE.saveConfig, {
            patch: { settings: { subtitle: { ...settings.subtitle, ...patch } } },
          }).catch(() => {});
        },
        onToggle: (enabled) => {
          const settings = state.config?.settings;
          if (!settings) return;
          sendBg(MESSAGE.saveConfig, {
            patch: {
              settings: {
                subtitle: {
                  ...settings.subtitle,
                  enabled,
                },
              },
            },
          }).catch(() => {});
        },
      });
      return state.subtitle;
    } catch (error) {
      console.debug('[轻译] 字幕模块不可用', error?.message);
      return null;
    }
  })();
  return subtitleLoading;
}

/* ------------------------------ 配置热更新 ------------------------------ */

function applyConfig(next) {
  const previous = state.config;
  state.config = next;
  state.rules = resolveSiteRules(next, location.hostname);

  if (state.renderer) {
    state.renderer.setMode(next.settings.displayMode);
    state.renderer.setTheme(next.settings.theme);
  }

  if (state.selection?.refresh) state.selection.refresh(next);
  if (state.subtitle?.refresh) state.subtitle.refresh(next);

  if (previous && state.running) {
    if (previous.settings.targetLang !== next.settings.targetLang) {
      restart().catch(() => {});
      return;
    }
    if (previous.settings.displayMode !== next.settings.displayMode) {
      // 仅译文与双语切换是纯 CSS，无需重译
    }
  }

  if (!next.settings.enabled && state.running) {
    restore({ silent: true }).catch(() => {});
  }

  syncWidget();
}

/* ------------------------------ 启动 ------------------------------ */

async function boot() {
  state.config = await getConfig();
  state.rules = resolveSiteRules(state.config, location.hostname);

  state.renderer = createRenderer({
    getTargetLang: () => getSettings().targetLang,
    onRetry: (el) => {
      const unit = state.unitByEl.get(el);
      if (!unit) return;
      if (state.fatal || state.scheduler?.stopped || !state.running) {
        void restart().catch(() => {});
        return;
      }
      state.renderer.reset(el);
      el.setAttribute('data-qy-unit', unit.id);
      el.setAttribute('data-qy-state', 'pending');
      state.unitByEl.set(el, unit);
      state.tracked.set(unit.id, unit);
      // force：允许同一单元重新入队（scheduler 默认按 id 去重）
      state.scheduler.enqueue([unit], { force: true, front: true });
    },
  });
  state.renderer.setMode(getSettings().displayMode);
  state.renderer.setTheme(getSettings().theme);

  if (IS_TOP) {
    state.ui = createPageUi();
    state.widget = createWidget({
      onToggle: () => (state.running ? restore() : startTranslation()),
      onSelectionToggle: (enabled) => {
        saveSettings({ selection: { enabled } });
        showToast(enabled ? '已开启划词翻译' : '已关闭划词翻译', enabled ? 'ok' : 'info');
      },
      onSubtitleToggle: (enabled) => {
        handleAction({ action: 'setSubtitle', value: enabled }).catch(() => {});
      },
      onThemeSelect: (theme) => {
        state.renderer?.setTheme(theme);
        saveSettings({ theme });
      },
      onOpenSettings: () => {
        sendBg(MESSAGE.openOptionsPage, {}).catch(() => {});
      },
      onHide: () => {
        saveSettings({ widget: { enabled: false } });
        showToast('悬浮球已隐藏，可在「设置 → 通用」重新开启', 'info');
      },
    });
    syncWidget();
  }

  // 划词 / 字幕模块自行按配置决定是否启用
  ensureSelection();
  ensureSubtitle();

  // 页面消息
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const type = message?.type;
    if (type !== MESSAGE.ping && type !== MESSAGE.pageStatus && type !== MESSAGE.pageAction) {
      return false;
    }
    if (!IS_TOP) {
      if (type === MESSAGE.pageAction) handleActionSilently(message.payload || {});
      return false; // 子框架不响应，避免与主框架竞争
    }
    Promise.resolve()
      .then(() => {
        if (type === MESSAGE.ping) {
          return { alive: true, ready: true, host: location.hostname, url: location.href };
        }
        if (type === MESSAGE.pageStatus) return getStatus();
        return handleAction(message.payload || {});
      })
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || '操作失败' }));
    return true;
  });

  onConfigChange(applyConfig);

  // 单页应用路由变化：自动重启翻译
  state.navTimer = setInterval(() => {
    if (location.href === state.lastUrl) return;
    state.lastUrl = location.href;
    if (state.running) {
      setTimeout(() => restart().catch(() => {}), 700);
    }
  }, 1200);

  // 自动翻译站点
  if (state.rules.blocked) return;
  if (!state.config.settings.enabled) return;
  if (!state.rules.auto) return;
  const engine = await getActiveEngine();
  if (!engine) return;
  startTranslation({ auto: true }).catch(() => {});
}

if (!globalThis.__QY_CONTENT_STARTED__) {
  globalThis.__QY_CONTENT_STARTED__ = true;
  boot().catch((error) => console.debug('[轻译] 初始化失败', error));
}

globalThis.__QY__ = {
  start: startTranslation,
  stop: restore,
  status: getStatus,
  translateTexts,
  get state() {
    return state;
  },
};
