/**
 * 轻译 — 弹窗
 * 数据来源：QY_GET_CONFIG / QY_SAVE_CONFIG / QY_PAGE_STATUS / QY_PAGE_COMMAND。
 * 所有保存都是乐观更新：先改本地状态并渲染，失败回滚 + Toast。
 */

import {
  MESSAGE,
  BRAND,
  LANGUAGES,
  SOURCE_LANGUAGES,
  THEMES,
  DISPLAY_MODES,
  SUBTITLE_SITES,
} from '../common/constants.js';
import { sendBg } from '../common/messaging.js';
import { iconHtml } from '../common/icons.js';
import { toast } from '../common/dom-ui.js';
import { onConfigChange } from '../common/storage.js';
import { initAppearance } from '../common/theme.js';

const RING_C = 2 * Math.PI * 13;
const RING_VIEW = 32;

/** 划词触发方式（与设置页「划词翻译」保持一致） */
const SELECTION_TRIGGERS = [
  { id: 'button', name: '先显示按钮' },
  { id: 'auto', name: '选中即译' },
];

const isMock = Boolean(globalThis.__QY_MOCK__);
const params = new URLSearchParams(location.search);
const forcedTheme = ['light', 'dark'].includes(params.get('theme')) ? params.get('theme') : '';
/* 仅 mock 预览用的调试参数（真实扩展里 __QY_MOCK__ 不存在，一律忽略） */
const devPage = isMock ? params.get('page') || '' : '';
const devMenu = isMock ? params.get('menu') || '' : '';
const devNoEngine = isMock && params.get('engine') === 'none';

const state = {
  config: null,
  status: null,
  tab: null,
  host: '',
  pageError: '',
  unsupported: false,
  loadError: '',
  busy: false,
  userTouched: false,
  pollTimer: 0,
  pollUntil: 0,
  devFrozen: Boolean(devPage),
  langMenu: null,
  engineMenu: null,
};

const refs = {};

/* ============================== 基础工具 ============================== */

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function mergePatch(base, patch) {
  const out = { ...(base || {}) };
  for (const [key, value] of Object.entries(patch || {})) {
    out[key] =
      isPlainObject(value) && isPlainObject(base?.[key]) ? mergePatch(base[key], value) : value;
  }
  return out;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('页面响应超时，请刷新后重试')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function normHost(value) {  return String(value || '')
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

function hostKey() {
  return normHost(state.host);
}

function langName(list, code) {
  return list.find((item) => item.code === code)?.name || code || '—';
}

/**
 * 页面级请求：优先走后台路由（后台负责按需注入内容脚本）；
 * 后台没响应时（预览环境、Service Worker 刚被回收）直接问当前标签页。
 */
async function pageRequest(type, payload = {}) {
  try {
    return await withTimeout(sendBg(type, payload), 12000);
  } catch (error) {
    const tabId = state.tab?.id;
    if (tabId === undefined) throw error;
    const fallbackType = type === MESSAGE.pageCommand ? MESSAGE.pageAction : type;
    let response;
    try {
      response = await chrome.tabs.sendMessage(tabId, { type: fallbackType, payload });
    } catch {
      throw error;
    }
    if (!response) throw error;
    if (response.ok === false) throw new Error(response.error || '页面未响应');
    return response.data;
  }
}

/* ============================== 状态归一 ============================== */

function normalizeStatus(raw) {
  const progress = raw?.progress || {};
  const done = Math.max(0, Number(progress.done) || 0);
  const total = Math.max(done, Number(progress.total) || 0);
  return {
    host: String(raw?.host || ''),
    translated: Boolean(raw?.translated),
    done,
    total,
    subtitle: Boolean(raw?.subtitle),
    subtitleSupported: Boolean(raw?.subtitleSupported),
    autoSite: Boolean(raw?.autoSite),
    blocked: Boolean(raw?.blocked),
    fatal: String(raw?.fatal || ''),
    ready: raw?.ready !== false,
  };
}

function applyStatus(raw) {
  const next = normalizeStatus(raw);
  state.status = next;
  if (next.host) state.host = next.host;
  state.pageError = '';
}

function isTranslating(status) {
  return Boolean(
    status && status.translated && status.total > 0 && status.done < status.total,
  );
}

function isAutoSite() {
  const key = hostKey();
  if (!key) return false;
  return (state.config?.settings?.autoTranslateSites || []).some(
    (item) => normHost(item) === key,
  );
}

function subtitleSupported() {
  const host = hostKey();
  if (!host) return false;
  if (state.status?.subtitleSupported) return true;
  return SUBTITLE_SITES.some((site) => host === site.host || host.endsWith(`.${site.host}`));
}

function currentEngine() {
  return devNoEngine ? null : activeProvider();
}

function activeProvider() {
  const config = state.config;
  if (!config) return null;
  const settings = config.settings;
  const provider = config.providers.find((item) => item.id === settings.providerId);
  if (!provider) return null;
  const model =
    provider.models.find((item) => item.id === settings.modelId) ||
    provider.models.find((item) => item.enabled !== false) ||
    provider.models[0] ||
    null;
  return { provider, model };
}

function engineReady(engine) {
  const provider = engine?.provider;
  if (!provider) return false;
  if (provider.apiKey) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(provider.baseUrl || '');
}

/* ============================== 启动 ============================== */

initQaHooks();
lockForcedTheme();
initAppearance().catch(() => {});
bindStatic();

boot().catch((error) => {
  state.loadError = error?.message || String(error);
  renderFatal();
});

async function boot() {
  paintVersion();
  await loadTab();
  await Promise.all([loadConfig(), loadStatus()]);
  if (state.loadError || !state.config) {
    renderFatal();
    return;
  }
  buildUI();
  paint();
  subscribeConfig();
  scheduleConfigRefresh();
  if (!state.devFrozen && isTranslating(state.status)) startPolling();
  if (devMenu === 'engine') openEngineMenu();
  if (devMenu === 'lang') openLangMenu('target');
}

/**
 * 预览环境（mock-bridge）里 QY_GET_CONFIG 可能早于演示数据写入，
 * 这里在空闲时静默补读一次；用户已经开始改设置时不再覆盖。
 */
function scheduleConfigRefresh() {
  setTimeout(async () => {
    if (state.userTouched || !state.config) return;
    try {
      const data = await sendBg(MESSAGE.getConfig);
      if (data?.config && !state.userTouched) {
        state.config = data.config;
        paint();
      }
    } catch {
      /* 忽略：保留已有配置 */
    }
  }, 320);
}

async function loadTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    state.tab = tab || null;
    if (tab?.url) {
      try {
        state.host = new URL(tab.url).hostname;
      } catch {
        /* chrome:// 等无 hostname */
      }
      state.unsupported =
        /^(chrome|edge|about|devtools|view-source|chrome-extension|moz-extension):/i.test(
          tab.url,
        ) || /chromewebstore\.google\.com|chrome\.google\.com\/webstore/i.test(tab.url);
    }
  } catch {
    state.tab = null;
  }
}

async function loadConfig() {
  try {
    const data = await sendBg(MESSAGE.getConfig);
    if (!data?.config) throw new Error('没有读到配置');
    state.config = data.config;
  } catch (error) {
    state.loadError = error?.message || '读取配置失败';
  }
}

async function loadStatus() {
  try {
    const status = await pageRequest(MESSAGE.pageStatus);
    applyStatus(status);
  } catch (error) {
    state.pageError = error?.message || '无法连接当前页面';
    state.status = null;
  }
  if (devPage) applyDevState(devPage);
}

function applyDevState(kind) {
  const base = state.status || normalizeStatus({});
  if (kind === 'translating') state.status = { ...base, translated: true, done: 9, total: 26 };
  else if (kind === 'translated') state.status = { ...base, translated: true, done: 26, total: 26 };
  else if (kind === 'blocked') state.status = { ...base, blocked: true, translated: false };
  else if (kind === 'idle') state.status = { ...base, translated: false, done: 0, total: 0 };
}

/* ============================== 主题 / 静态绑定 ============================== */

function lockForcedTheme() {
  if (!forcedTheme) return;
  const apply = () => {
    if (document.documentElement.dataset.theme !== forcedTheme) {
      document.documentElement.dataset.theme = forcedTheme;
    }
  };
  apply();
  new MutationObserver(apply).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
}

function paintVersion() {
  let version = BRAND.version;
  try {
    version = chrome.runtime.getManifest().version || version;
  } catch {
    /* 预览环境 */
  }
  const node = document.getElementById('version');
  if (node) node.textContent = `v${version}`;
}

function bindStatic() {
  const optionsBtn = document.getElementById('btnOptions');
  if (optionsBtn) {
    optionsBtn.innerHTML = iconHtml('gear');
    optionsBtn.addEventListener('click', () => openOptions());
  }
  const allSettings = document.getElementById('btnAllSettings');
  if (allSettings) {
    allSettings.insertAdjacentHTML('beforeend', iconHtml('chevron-right', 'qy-icon qy-icon--sm'));
    allSettings.addEventListener('click', () => openOptions());
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeMenus();
  });
  window.addEventListener('pagehide', stopPolling);
}

function initQaHooks() {
  if (!isMock) return;
  const mark = (message) => {
    document.documentElement.dataset.qaError = String(message || 'error');
  };
  window.addEventListener('error', (event) => mark(event.message));
  window.addEventListener('unhandledrejection', (event) =>
    mark(event.reason?.message || event.reason),
  );
}

/* ============================== 构建界面 ============================== */

function buildUI() {
  const view = document.getElementById('view');
  view.innerHTML = `
    <section class="qy-site qy-card qy-rise" style="--i: 0">
      <div class="qy-site__main">
        <span class="qy-site__tile">${iconHtml('globe')}</span>
        <span class="qy-site__meta">
          <span class="qy-site__host" id="siteHost">—</span>
          <span class="qy-site__sub" id="siteSub">正在读取页面状态…</span>
        </span>
        <span class="qy-badge qy-site__badge" id="siteBadge">未翻译</span>
      </div>
      <label class="qy-site__auto" id="autoRow" title="打开该站点时自动翻译正文">
        <span class="qy-site__auto-title">自动翻译本站</span>
        <span class="qy-site__auto-state" id="autoState">未开启</span>
        <span class="qy-switch qy-switch--sm">
          <input type="checkbox" id="autoSite" aria-label="自动翻译本站" />
          <span class="qy-switch__track"></span>
        </span>
      </label>
    </section>

    <section class="qy-action qy-rise" style="--i: 1">
      <button class="qy-btn qy-btn--primary qy-main" id="btnMain" type="button">
        <span class="qy-ring" id="mainRing" hidden>
          <svg viewBox="0 0 ${RING_VIEW} ${RING_VIEW}" aria-hidden="true">
            <circle class="qy-ring__track" cx="16" cy="16" r="13"></circle>
            <circle class="qy-ring__bar" cx="16" cy="16" r="13"></circle>
          </svg>
        </span>
        <span class="qy-main__icon" id="mainIcon">${iconHtml('translate')}</span>
        <span class="qy-main__label" id="mainLabel">翻译此页面</span>
        <span class="qy-main__pct" id="mainPct" hidden>0%</span>
        <span class="qy-main__bar" id="mainBar" hidden><i></i></span>
      </button>
      <div class="qy-main__meta">
        <span class="qy-main__meta-text" id="mainMeta">正在读取页面状态…</span>
        <span class="qy-foot__key" aria-hidden="true">
          <span class="qy-kbd qy-kbd--mini">Alt</span><span class="qy-kbd qy-kbd--mini">A</span>
        </span>
      </div>
    </section>

    <section class="qy-lang qy-card qy-rise" style="--i: 2" id="langCard">
      <button class="qy-lang__cell" id="btnSource" type="button" aria-haspopup="dialog" aria-expanded="false" aria-label="选择源语言">
        <span class="qy-lang__lab">源语言</span>
        <span class="qy-lang__val"><span id="sourceVal">自动检测</span>${iconHtml('chevron-down')}</span>
      </button>
      <span class="qy-lang__arrow" aria-hidden="true">${iconHtml('arrow-right')}</span>
      <button class="qy-lang__cell" id="btnTarget" type="button" aria-haspopup="dialog" aria-expanded="false" aria-label="选择目标语言">
        <span class="qy-lang__lab">目标语言</span>
        <span class="qy-lang__val"><span id="targetVal">简体中文</span>${iconHtml('chevron-down')}</span>
      </button>
    </section>

    <button class="qy-engine qy-rise" id="btnEngine" type="button" aria-haspopup="menu" style="--i: 3">
      <span class="qy-engine__tile" id="engineIcon">${iconHtml('cloud')}</span>
      <span class="qy-engine__text">
        <span class="qy-engine__title" id="engineName">—</span>
        <span class="qy-engine__sub" id="engineModel">—</span>
      </span>
      <span class="qy-engine__chev" id="engineChev">${iconHtml('chevron-down')}</span>
    </button>

    <section class="qy-prefs qy-rise" style="--i: 4">
      <div class="qy-prefs__row">
        <span class="qy-prefs__title">显示模式</span>
        <div class="qy-seg qy-prefs__seg" id="modeSeg" role="group" aria-label="显示模式">
          ${DISPLAY_MODES.map(
            (mode) =>
              `<button class="qy-seg__item" type="button" data-mode="${mode.id}" aria-pressed="false">${mode.name}</button>`,
          ).join('')}
        </div>
      </div>
      <div class="qy-themes">
        <div class="qy-themes__head">
          <span class="qy-prefs__title">译文主题</span>
          <span class="qy-themes__hint" id="themeHint"></span>
        </div>
        <div class="qy-themes__scroll qy-scroll" id="themeChips" role="group" aria-label="译文主题">
          ${THEMES.map(
            (theme) =>
              `<button class="qy-chip" type="button" data-theme="${theme.id}" title="${theme.desc}">${theme.name}</button>`,
          ).join('')}
        </div>
      </div>
    </section>

    <section class="qy-switches qy-card qy-rise" style="--i: 5">
      <label class="qy-toggle-row qy-toggle-row--compact" id="selectionRow">
        <span class="qy-toggle-row__tile">${iconHtml('mouse-pointer')}</span>
        <span class="qy-toggle-row__label">划词翻译</span>
        <span class="qy-toggle-row__kbd" aria-hidden="true">
          <span class="qy-kbd qy-kbd--mini">Alt</span><span class="qy-kbd qy-kbd--mini">Q</span>
        </span>
        <span class="qy-switch qy-switch--sm">
          <input type="checkbox" id="selectionSwitch" aria-label="划词翻译" />
          <span class="qy-switch__track"></span>
        </span>
      </label>
      <div class="qy-trigger qy-prefs__row" id="selectionTriggerRow">
        <span class="qy-prefs__title">划词触发</span>
        <div class="qy-seg qy-seg--sm qy-prefs__seg" id="selectionTriggerSeg" role="group" aria-label="划词触发方式">
          ${SELECTION_TRIGGERS.map(
            (item) =>
              `<button class="qy-seg__item" type="button" data-trigger="${item.id}" aria-pressed="false">${item.name}</button>`,
          ).join('')}
        </div>
      </div>
      <label class="qy-toggle-row qy-toggle-row--compact" id="subtitleRow">
        <span class="qy-toggle-row__tile">${iconHtml('subtitles')}</span>
        <span class="qy-toggle-row__label">字幕翻译</span>
        <span class="qy-toggle-row__state" id="subtitleState">未检测到视频</span>
        <span class="qy-switch qy-switch--sm">
          <input type="checkbox" id="subtitleSwitch" aria-label="字幕翻译" />
          <span class="qy-switch__track"></span>
        </span>
      </label>
    </section>
  `;

  for (const id of [
    'siteHost',
    'siteSub',
    'siteBadge',
    'autoRow',
    'autoSite',
    'autoState',
    'btnMain',
    'mainRing',
    'mainIcon',
    'mainLabel',
    'mainPct',
    'mainBar',
    'mainMeta',
    'btnSource',
    'btnTarget',
    'sourceVal',
    'targetVal',
    'btnEngine',
    'engineIcon',
    'engineName',
    'engineModel',
    'engineChev',
    'modeSeg',
    'themeChips',
    'themeHint',
    'selectionRow',
    'selectionSwitch',
    'selectionTriggerRow',
    'selectionTriggerSeg',
    'subtitleRow',
    'subtitleState',
    'subtitleSwitch',
  ]) {
    refs[id] = document.getElementById(id);
  }

  bindUI();
}

function bindUI() {
  refs.btnMain.addEventListener('click', onMainClick);
  refs.autoSite.addEventListener('change', () => setAutoSite(refs.autoSite.checked));

  refs.btnSource.addEventListener('click', () => openLangMenu('source'));
  refs.btnTarget.addEventListener('click', () => openLangMenu('target'));

  refs.btnEngine.addEventListener('click', () => openEngineMenu());

  refs.modeSeg.addEventListener('click', (event) => {
    const button = event.target.closest('[data-mode]');
    if (button) setDisplayMode(button.dataset.mode);
  });

  refs.themeChips.addEventListener('click', (event) => {
    const button = event.target.closest('[data-theme]');
    if (button) setThemeStyle(button.dataset.theme);
  });

  refs.selectionSwitch.addEventListener('change', () =>
    setSelectionEnabled(refs.selectionSwitch.checked),
  );

  refs.selectionTriggerSeg.addEventListener('click', (event) => {
    const button = event.target.closest('[data-trigger]');
    if (button) setSelectionTrigger(button.dataset.trigger);
  });

  refs.subtitleSwitch.addEventListener('change', () => {
    if (!subtitleSupported()) {
      toast('当前页面没有检测到可翻译的视频字幕', { type: 'info' });
      paint();
      return;
    }
    setSubtitleEnabled(refs.subtitleSwitch.checked);
  });
}

function subscribeConfig() {
  onConfigChange((next) => {
    if (!next) return;
    state.config = next;
    paint();
  });
}

/* ============================== 渲染 ============================== */

function paint() {
  if (!refs.btnMain) return;
  paintSite();
  paintAction();
  paintLang();
  paintEngine();
  paintPrefs();
  paintToggles();
}

function badgeInfo() {
  const status = state.status;
  if (!status) return { text: state.pageError ? '未连接' : '未翻译', cls: 'qy-badge--wa' };
  if (status.blocked) return { text: '被禁用', cls: 'qy-badge--wa' };
  if (status.fatal) return { text: '翻译中断', cls: 'qy-badge--er' };
  if (isTranslating(status)) return { text: '翻译中', cls: 'qy-badge--pri' };
  if (status.translated) return { text: '已翻译', cls: 'qy-badge--ok' };
  return { text: '未翻译', cls: '' };
}

function siteSubText() {
  const status = state.status;
  if (state.unsupported) return '浏览器内置页面，无法注入脚本';
  if (!status) return state.pageError || '页面未响应';
  if (status.blocked) return '此站点在「禁止翻译」列表中';
  if (status.fatal) return `翻译中断 · ${status.fatal}`;
  if (isTranslating(status)) return `${status.done} / ${status.total} 段已翻译`;
  if (status.translated) return status.total ? `已翻译 ${status.total} 段` : '已翻译';
  if (state.pageError) return state.pageError;
  return '点「翻译此页面」开始双语阅读';
}

function paintSite() {
  const host = state.host || state.status?.host || '';
  refs.siteHost.textContent = host || '当前标签页';

  const badge = badgeInfo();
  refs.siteBadge.textContent = badge.text;
  refs.siteBadge.className = `qy-badge qy-site__badge${badge.cls ? ` ${badge.cls}` : ''}`;
  refs.siteSub.textContent = siteSubText();
  refs.siteSub.title = refs.siteSub.textContent;

  const blocked = Boolean(state.status?.blocked);
  const disabled = blocked || !host;
  const autoOn = !blocked && isAutoSite();
  refs.autoSite.checked = autoOn;
  refs.autoSite.disabled = disabled;
  refs.autoRow.classList.toggle('is-static', disabled);
  refs.autoState.textContent = !host ? '—' : blocked ? '站点已禁用' : autoOn ? '已开启' : '未开启';
}

function paintAction() {
  const status = state.status;
  const translating = Boolean(state.busy) || isTranslating(status);
  const translated = Boolean(status?.translated);
  const pct =
    status && status.total > 0
      ? Math.max(0, Math.min(100, Math.round((status.done / status.total) * 100)))
      : 0;
  const disabled = state.unsupported;

  refs.btnMain.disabled = disabled;
  refs.btnMain.classList.toggle('is-restore', translated && !translating);
  refs.btnMain.classList.toggle('is-busy', Boolean(state.busy));
  refs.btnMain.setAttribute('aria-busy', translating ? 'true' : 'false');

  const showRing = translating;
  refs.mainRing.hidden = !showRing;
  refs.mainIcon.hidden = showRing;
  refs.mainIcon.innerHTML = iconHtml(translated && !translating ? 'undo' : 'translate');

  refs.mainPct.hidden = !(showRing && status && status.total > 0);
  refs.mainBar.hidden = !(showRing && status && status.total > 0);
  if (showRing && status && status.total > 0) {
    refs.mainPct.textContent = `${pct}%`;
    refs.mainBar.style.setProperty('--p', `${pct}%`);
    setRing(pct, false);
  } else {
    setRing(0, showRing);
  }

  let label = '翻译此页面';
  if (disabled) label = '无法翻译此页面';
  else if (translating) label = '翻译中…';
  else if (translated) label = '还原原文';
  refs.mainLabel.textContent = label;

  let meta = '译文直接发送到你配置的供应商';
  if (disabled) meta = '仅支持普通网页（http / https / file）';
  else if (state.busy) meta = '正在连接页面…';
  else if (translating) {
    meta = status.total > 0 ? `${status.done} / ${status.total} 段 · 点击可取消` : '正在准备翻译…';
  } else if (translated) {
    meta = `${status.total || status.done} 段已完成 · 点击还原原文`;
  } else if (state.pageError) {
    meta = '页面未响应 · 点击重试';
  } else if (!engineReady(currentEngine())) {
    meta = '先在设置里配置一个 AI 供应商';
  }
  refs.mainMeta.textContent = meta;
  refs.mainMeta.title = meta;
}

function setRing(pct, indeterminate) {
  const ring = refs.mainRing;
  if (!ring) return;
  ring.classList.toggle('is-indeterminate', Boolean(indeterminate));
  const bar = ring.querySelector('.qy-ring__bar');
  if (!bar) return;
  if (indeterminate) {
    bar.style.strokeDashoffset = '';
    return;
  }
  bar.style.strokeDashoffset = String(RING_C * (1 - pct / 100));
}

function paintLang() {
  const settings = state.config?.settings;
  refs.sourceVal.textContent = langName(SOURCE_LANGUAGES, settings?.sourceLang || 'auto');
  refs.targetVal.textContent = langName(LANGUAGES, settings?.targetLang || 'zh-CN');
}

function paintEngine() {
  const engine = currentEngine();
  const ready = engineReady(engine);
  refs.btnEngine.classList.toggle('is-unconfigured', !ready);
  if (!ready) {
    refs.engineName.textContent = '配置供应商';
    refs.engineModel.textContent = '添加 API Key 后即可翻译';
    refs.engineIcon.innerHTML = iconHtml('key');
    refs.engineChev.innerHTML = iconHtml('arrow-up-right');
    refs.btnEngine.title = '打开设置 · 供应商';
    return;
  }
  refs.engineName.textContent = engine.provider.name || '已配置供应商';
  refs.engineModel.textContent =
    engine.model?.name || engine.provider.defaultModel || '未选择模型';
  refs.engineIcon.innerHTML = iconHtml('cloud');
  refs.engineChev.innerHTML = iconHtml('chevron-down');
  refs.btnEngine.title = `${engine.provider.name} · ${engine.model?.id || ''}`;
}

function paintPrefs() {
  const settings = state.config?.settings;
  const mode = settings?.displayMode || 'bilingual';
  for (const button of refs.modeSeg.querySelectorAll('[data-mode]')) {
    const active = button.dataset.mode === mode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  const themeId = settings?.theme || 'plain';
  for (const chip of refs.themeChips.querySelectorAll('[data-theme]')) {
    const active = chip.dataset.theme === themeId;
    chip.classList.toggle('is-active', active);
    chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (active) revealChip(chip);
  }
  refs.themeHint.textContent = THEMES.find((item) => item.id === themeId)?.desc || '';
}

/** 让选中的主题 chip 横向滚入可视范围（避免 scrollIntoView 抖动整个弹窗） */
function revealChip(chip) {
  const box = refs.themeChips;
  if (!box) return;
  const chipRect = chip.getBoundingClientRect();
  const boxRect = box.getBoundingClientRect();
  if (chipRect.right > boxRect.right) {
    box.scrollLeft += chipRect.right - boxRect.right + 6;
  } else if (chipRect.left < boxRect.left) {
    box.scrollLeft -= boxRect.left - chipRect.left + 6;
  }
}

function paintToggles() {
  const settings = state.config?.settings;
  const selectionOn = settings?.selection?.enabled !== false;
  refs.selectionSwitch.checked = selectionOn;
  refs.selectionRow.classList.toggle('is-off', !selectionOn);

  const trigger = settings?.selection?.trigger === 'auto' ? 'auto' : 'button';
  for (const button of refs.selectionTriggerSeg.querySelectorAll('[data-trigger]')) {
    const active = button.dataset.trigger === trigger;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  refs.selectionTriggerRow.classList.toggle('is-off', !selectionOn);
  for (const button of refs.selectionTriggerSeg.querySelectorAll('button')) {
    button.disabled = !selectionOn;
  }

  const supported = subtitleSupported();
  const subtitleOn = supported && settings?.subtitle?.enabled !== false;
  refs.subtitleSwitch.checked = subtitleOn;
  refs.subtitleSwitch.disabled = !supported;
  refs.subtitleRow.classList.toggle('is-muted', !supported);
  refs.subtitleRow.classList.toggle('is-off', supported && !subtitleOn);
  refs.subtitleState.textContent = !supported ? '未检测到视频' : subtitleOn ? '已开启' : '已关闭';
}

function renderFatal() {
  const view = document.getElementById('view');
  const box = document.createElement('div');
  box.className = 'qy-error qy-fade';
  box.innerHTML = `
    <div class="qy-error__title">读取配置失败</div>
    <div class="qy-error__desc"></div>
    <button class="qy-btn qy-btn--primary qy-btn--sm" type="button">重试</button>
  `;
  box.querySelector('.qy-error__desc').textContent =
    state.loadError || '扩展后台可能刚被重新加载，请稍后再试。';
  box.querySelector('button').addEventListener('click', () => location.reload());
  view.replaceChildren(box);
}

/* ============================== 页面动作 ============================== */

async function onMainClick() {
  if (state.unsupported) {
    toast('浏览器内置页面无法翻译，请换一个普通网页', { type: 'er' });
    return;
  }
  if (state.busy) return;
  state.busy = true;
  paint();
  try {
    const result = await pageRequest(MESSAGE.pageCommand, { action: 'toggle' });
    if (result && typeof result === 'object' && 'translated' in result) applyStatus(result);
    else await refreshStatus();
    if (!state.devFrozen && isTranslating(state.status)) startPolling();
  } catch (error) {
    toast(error?.message || '操作失败，请刷新页面后重试', { type: 'er', duration: 3200 });
    await refreshStatus();
  } finally {
    state.busy = false;
    paint();
  }
}

async function refreshStatus() {
  try {
    const status = await pageRequest(MESSAGE.pageStatus);
    applyStatus(status);
  } catch (error) {
    state.pageError = error?.message || '无法连接当前页面';
  }
  paint();
}

function startPolling() {
  stopPolling();
  state.pollUntil = Date.now() + 90000;
  const tick = async () => {
    if (Date.now() > state.pollUntil) return;
    await refreshStatus();
    if (isTranslating(state.status) && !document.hidden) {
      state.pollTimer = setTimeout(tick, 800);
    }
  };
  state.pollTimer = setTimeout(tick, 700);
}

function stopPolling() {
  if (state.pollTimer) clearTimeout(state.pollTimer);
  state.pollTimer = 0;
}

/* ============================== 保存（乐观更新） ============================== */

async function persist(patch, failMessage = '保存失败') {
  if (!state.config) return false;
  state.userTouched = true;
  const before = state.config;
  state.config = mergePatch(before, patch);
  paint();
  try {
    const data = await sendBg(MESSAGE.saveConfig, { patch });
    if (data?.config) state.config = data.config;
    paint();
    return true;
  } catch (error) {
    state.config = before;
    paint();
    toast(`${failMessage}：${error?.message || '未知错误'}`, { type: 'er', duration: 3200 });
    return false;
  }
}

function setAutoSite(on) {
  const key = hostKey();
  if (!key) return;
  const current = state.config?.settings?.autoTranslateSites || [];
  const next = current.filter((item) => normHost(item) !== key);
  if (on) next.push(key);
  persist({ settings: { autoTranslateSites: next } }, '保存「自动翻译本站」失败');
}

function setDisplayMode(mode) {
  if (!DISPLAY_MODES.some((item) => item.id === mode)) return;
  if (mode === state.config?.settings?.displayMode) return;
  persist({ settings: { displayMode: mode } }, '切换显示模式失败');
}

function setThemeStyle(theme) {
  if (!THEMES.some((item) => item.id === theme)) return;
  if (theme === state.config?.settings?.theme) return;
  persist({ settings: { theme } }, '切换译文主题失败');
}

function setSelectionEnabled(on) {
  persist({ settings: { selection: { enabled: on } } }, '保存划词翻译开关失败');
}

function setSelectionTrigger(trigger) {
  const next = trigger === 'auto' ? 'auto' : 'button';
  if (next === (state.config?.settings?.selection?.trigger || 'button')) return;
  persist({ settings: { selection: { trigger: next } } }, '保存划词触发方式失败');
}

function setSubtitleEnabled(on) {
  persist({ settings: { subtitle: { enabled: on } } }, '保存字幕开关失败');
}

function openOptions(hash) {
  closeMenus();
  sendBg(MESSAGE.openOptions, hash ? { hash } : {}).catch((error) => {
    toast(error?.message || '打开设置失败', { type: 'er' });
  });
}

/* ============================== 弹出层（语言 / 引擎） ============================== */

function closeMenus() {
  state.langMenu?.close();
  state.langMenu = null;
  state.engineMenu?.close();
  state.engineMenu = null;
  refs.btnSource?.setAttribute('aria-expanded', 'false');
  refs.btnTarget?.setAttribute('aria-expanded', 'false');
  refs.btnEngine?.setAttribute('aria-expanded', 'false');
}

/**
 * 固定定位在触发元素下方，并把面板限制在弹窗自身范围内
 * （弹窗很矮：向下展开 + 内部滚动，永远不会盖住顶栏）。
 */
function placePanel(panel, anchor, width) {
  document.body.append(panel);
  const popup = document.getElementById('app')?.getBoundingClientRect();
  const bounds = popup || { left: 0, right: window.innerWidth, bottom: window.innerHeight };
  const rect = anchor.getBoundingClientRect();
  const innerLeft = bounds.left + 8;
  const innerRight = bounds.right - 8;
  const panelWidth = Math.min(width || rect.width, innerRight - innerLeft);
  const left = Math.max(innerLeft, Math.min(rect.left, innerRight - panelWidth));
  const top = Math.min(rect.bottom + 6, bounds.bottom - 140);
  panel.style.width = `${panelWidth}px`;
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
  panel.style.maxHeight = `${Math.max(120, bounds.bottom - top - 10)}px`;
}

/** 点击外部 / Esc / 页面滚动时关闭；返回清理函数 */
function bindDismiss(panel, anchor, onClose) {
  const onDocDown = (event) => {
    if (!panel.contains(event.target) && !anchor.contains(event.target)) onClose();
  };
  const onKeydown = (event) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onClose();
    anchor.focus?.();
  };
  const onScroll = (event) => {
    // Panels can be taller than the popup and scroll internally; that scroll
    // must not dismiss the menu, otherwise long model lists become unreachable.
    const target = event.target;
    if (target && target !== document && target !== window && panel.contains(target)) return;
    onClose();
  };
  setTimeout(() => {
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKeydown, true);
    window.addEventListener('scroll', onScroll, true);
  }, 0);
  return () => {
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onKeydown, true);
    window.removeEventListener('scroll', onScroll, true);
    panel.remove();
  };
}

/* -------------------------------- 语言 -------------------------------- */

function openLangMenu(kind) {
  closeMenus();
  const anchor = kind === 'source' ? refs.btnSource : refs.btnTarget;
  const list = kind === 'source' ? SOURCE_LANGUAGES : LANGUAGES;
  const current =
    kind === 'source'
      ? state.config?.settings?.sourceLang || 'auto'
      : state.config?.settings?.targetLang || 'zh-CN';

  const panel = document.createElement('div');
  panel.className = 'qy-langpop';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', kind === 'source' ? '选择源语言' : '选择目标语言');
  panel.innerHTML = `
    <div class="qy-search">
      <span class="qy-search__icon">${iconHtml('search', 'qy-icon qy-icon--sm')}</span>
      <input class="qy-input" type="text" placeholder="搜索语言…" autocomplete="off" spellcheck="false" aria-label="搜索语言" />
    </div>
    <div class="qy-langpop__list qy-scroll" role="listbox" aria-label="语言列表"></div>
  `;

  const listEl = panel.querySelector('.qy-langpop__list');
  const input = panel.querySelector('input');

  for (const lang of list) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'qy-langopt';
    item.dataset.search = `${lang.name} ${lang.en} ${lang.code}`.toLowerCase();
    item.setAttribute('role', 'option');
    const active = lang.code === current;
    item.setAttribute('aria-selected', active ? 'true' : 'false');
    if (active) item.classList.add('is-active');
    item.innerHTML = '<span class="qy-langopt__name"></span><span class="qy-langopt__en"></span>';
    item.querySelector('.qy-langopt__name').textContent = lang.name;
    item.querySelector('.qy-langopt__en').textContent = lang.en;
    item.addEventListener('click', () => {
      closeMenus();
      persist(
        { settings: kind === 'source' ? { sourceLang: lang.code } : { targetLang: lang.code } },
        '切换语言失败',
      );
    });
    listEl.append(item);
  }

  const empty = document.createElement('div');
  empty.className = 'qy-langpop__empty';
  empty.textContent = '没有匹配的语言';
  empty.hidden = true;
  listEl.append(empty);

  anchor.setAttribute('aria-expanded', 'true');
  const cardRect = document.getElementById('langCard').getBoundingClientRect();
  placePanel(panel, anchor, cardRect.width);

  const filter = () => {
    const query = input.value.trim().toLowerCase();
    let visible = 0;
    for (const item of listEl.querySelectorAll('.qy-langopt')) {
      const hit = !query || item.dataset.search.includes(query);
      item.hidden = !hit;
      if (hit) visible++;
    }
    empty.hidden = visible > 0;
  };
  input.addEventListener('input', filter);

  input.addEventListener('keydown', (event) => {
    const items = [...listEl.querySelectorAll('.qy-langopt:not([hidden])')];
    if (event.key === 'ArrowDown' || event.key === 'Enter') {
      event.preventDefault();
      if (event.key === 'Enter' && items.length === 1) {
        items[0].click();
        return;
      }
      items[0]?.focus();
    }
  });

  listEl.addEventListener('keydown', (event) => {
    const items = [...listEl.querySelectorAll('.qy-langopt:not([hidden])')];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[Math.min(items.length - 1, index + 1)]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (index <= 0) input.focus();
      else items[index - 1]?.focus();
    }
  });

  const dispose = bindDismiss(panel, anchor, () => closeLangMenu());
  function closeLangMenu() {
    dispose();
    anchor.setAttribute('aria-expanded', 'false');
    state.langMenu = null;
  }

  state.langMenu = { close: closeLangMenu };
  requestAnimationFrame(() => input.focus());
}

/* -------------------------------- 引擎 -------------------------------- */

function openEngineMenu() {
  closeMenus();
  if (!state.config) return;

  const settings = state.config.settings;
  const providers = state.config.providers.filter((item) => item.enabled !== false);

  const panel = document.createElement('div');
  // 不要复用 .qy-pop：那是弹窗外壳（固定 400×596 + overflow:hidden），
  // 加到菜单上会把可滚动区域裁掉，模型多时无法下滑。
  panel.className = 'qy-menu qy-menu--pop';
  panel.setAttribute('role', 'menu');
  panel.setAttribute('aria-label', '选择供应商与模型');

  // 顶栏固定、列表滚动：「管理供应商与模型…」始终可见
  const pinned = document.createElement('div');
  pinned.className = 'qy-menu__pinned';
  const list = document.createElement('div');
  list.className = 'qy-menu__list';
  list.setAttribute('role', 'presentation');
  panel.append(pinned, list);

  const addLabel = (text) => {
    const node = document.createElement('div');
    node.className = 'qy-menu__label';
    node.textContent = text;
    list.append(node);
  };
  const addSep = () => {
    const node = document.createElement('div');
    node.className = 'qy-menu__sep';
    list.append(node);
  };
  const createItem = ({ label, icon = 'cloud', active = false, onSelect }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `qy-menu__item${active ? ' is-active' : ''}`;
    button.setAttribute('role', 'menuitem');
    button.setAttribute('aria-checked', active ? 'true' : 'false');
    button.innerHTML = `${iconHtml(icon, 'qy-icon qy-icon--sm')}<span class="qy-grow qy-truncate"></span>`;
    button.lastElementChild.textContent = label;
    button.addEventListener('click', () => {
      closeMenus();
      onSelect?.();
    });
    return button;
  };
  const addItem = (options) => list.append(createItem(options));

  pinned.append(createItem({
    label: '管理供应商与模型…',
    icon: 'sliders',
    onSelect: () => openOptions('providers'),
  }));

  if (devNoEngine || !providers.length) {
    addLabel('供应商');
    addItem({
      label: '去设置里添加供应商',
      icon: 'plus',
      onSelect: () => openOptions('providers'),
    });
  } else {
    providers.forEach((provider, index) => {
      if (index > 0) addSep();
      const ready = engineReady({ provider });
      addLabel(`${provider.name}${ready ? '' : ' · 未填 Key'}`);
      const models = provider.models.filter((model) => model.enabled !== false);
      if (!models.length) {
        addItem({
          label: '暂无模型 · 去获取模型列表',
          icon: 'refresh',
          onSelect: () => openOptions('providers'),
        });
      }
      for (const model of models) {
        const active = provider.id === settings.providerId && model.id === settings.modelId;
        addItem({
          label: model.name || model.id,
          icon: active ? 'check' : 'cloud',
          active,
          onSelect: () => {
            if (active) return;
            persist(
              { settings: { providerId: provider.id, modelId: model.id } },
              '切换模型失败',
            );
          },
        });
      }
    });
  }

  refs.btnEngine.setAttribute('aria-expanded', 'true');
  placePanel(panel, refs.btnEngine, 300);
  const dispose = bindDismiss(panel, refs.btnEngine, () => closeEngineMenu());

  function closeEngineMenu() {
    dispose();
    refs.btnEngine.setAttribute('aria-expanded', 'false');
    state.engineMenu = null;
  }

  state.engineMenu = { close: closeEngineMenu };
}