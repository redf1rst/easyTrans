/**
 * 轻译 — 沉浸式视频字幕。
 * 时间轴捕获 → 播放头滑动预译 → 媒体时钟同步渲染；无时间轴时监听字幕变化。
 * 数据桥、调度器、字幕展示各自管理生命周期，切集/选轨/配置变更使旧请求失效。
 */

import { DEFAULT_SETTINGS, MESSAGE, SUBTITLE_SITES } from '../common/constants.js';
import { sendBg } from '../common/messaging.js';
import { activeCuesAt, normalizeCues, normalizeSubtitleText, SubtitleScheduler } from './subtitle-engine.js';
import { sentenceContextForCue } from './subtitle-sentence.js';
import { iconHtml, ICONS } from '../common/icons.js';
import { debounce, hostMatches, normalizeWhitespace } from '../common/utils.js';
import { SUBTITLE_PLATFORM_DEFINITIONS, subtitlePlatformForHost, subtitleNativeCaptionSelectors } from './subtitle-platforms.js';

const HOST_ID = 'qy-ui-subtitle';
const STYLE_FILE = 'src/content/subtitle.css';
const STYLE_ID = 'qy-sub-native-style';
const NATIVE_HIDE_CLASS = 'qy-sub-native-hide';
const Z_INDEX = 2147483640;

const SCAN_MS = 1000;
const LIVE_TICK_MS = 50;
const LIVE_STABLE_MS = 80;
const LIVE_MAX_WAIT_MS = 300;
const SUBTITLE_PENDING_TEXT = '正在准备翻译中';
const SUBTITLE_FAILED_TEXT = '翻译失败 · 详见设置中的错误日志';

const YT_HOSTS = ['youtube.com', 'youtu.be'];
const BILI_HOSTS = ['bilibili.com', 'b23.tv'];

const YT_CONTAINER = '.ytp-caption-window-container';
const YT_SEGMENT = '.ytp-caption-segment';
const BILI_TEXT_SELECTORS = [
  '.bpx-player-subtitle-panel-text',
  '.bpx-player-subtitle-text',
  '.bpx-player-subtitle-item',
  '.bpx-player-subtitle-wrap',
  '.bilibili-player-video-subtitle',
];

const BRAND_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.2h8.2M8.1 3.2v2M10.6 5.2c-.5 3-2.3 5.6-5.4 7.3M5.4 8.4c1.2 2 3 3.6 5.2 4.6"/><path d="M12.6 20.4l3.7-8.8 3.7 8.8M13.9 17.5h4.8"/></svg>';

const CONTROL_HOST_ID = 'qy-ui-sub-control';
// 外框加粗为 2.4，字形维持共享的 1.6；外描边距 viewBox 各边 0.4，收紧内留白且不裁切。
const CONTROL_ICON = `<svg viewBox="-2 -2 28 28" fill="none" aria-hidden="true"><rect class="qy-control-frame" x="-0.4" y="-0.4" width="24.8" height="24.8" rx="6.4" stroke="currentColor" stroke-width="2.4"/><g class="qy-control-glyph">${ICONS.translate}</g></svg>`;

const CONTROL_STYLE = `
:host {
  all: initial;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  vertical-align: middle;
  line-height: normal;
  box-sizing: border-box;
  height: var(--qy-ctl-size);
  flex: none;
  pointer-events: auto;
  margin: 0 2px;
  --qy-ctl-size: 26px;
}
button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--qy-ctl-size);
  height: var(--qy-ctl-size);
  box-sizing: border-box;
  padding: 0;
  border: 0;
  border-radius: calc(var(--qy-ctl-size) / 7);
  background: transparent;
  color: #ffffff;
  cursor: pointer;
  box-shadow: none;
  transition: background-color .15s ease, color .15s ease;
}
button:hover { background: rgba(255, 255, 255, .1); }
button:active { background: rgba(255, 255, 255, .16); }
button:focus-visible { outline: 2px solid #82adff; outline-offset: 2px; }
.qy-control-frame { fill: transparent; stroke: #fff; transition: fill .15s ease; }
button[data-on="1"] { color: #000; }
button[data-on="1"] .qy-control-frame { fill: #fff; stroke: #fff; }
:host([data-platform="bilibili"]) {
  --qy-ctl-size: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  vertical-align: middle;
  line-height: 0;
  position: relative;
  top: -5px;
  transform: none;
  width: 36px;
  height: 36px;
  margin: 0;
}
${SUBTITLE_PLATFORM_DEFINITIONS.map(({ platform }) => `:host([data-platform="${platform}"]) { position: absolute; top: 12px; right: 12px; width: 32px; height: 32px; margin: 0; --qy-ctl-size: 32px; }`).join('\n')}
svg { width: 100%; height: 100%; display: block; pointer-events: none; }
@media (prefers-reduced-motion: reduce) { button, .qy-control-frame { transition: none; } }
`;

const PLATFORM_NATIVE_HIDE_RULES = [...new Set(SUBTITLE_PLATFORM_DEFINITIONS.flatMap(({ nativeCaptionSelectors }) => nativeCaptionSelectors))]
  .map((selector) => `.${NATIVE_HIDE_CLASS}[data-qy-sub-player] ${selector} { visibility: hidden !important; }`)
  .join('\n');

const NATIVE_HIDE_CSS = `
.${NATIVE_HIDE_CLASS}[data-qy-sub-player] .ytp-caption-window-container .ytp-caption-segment,
.${NATIVE_HIDE_CLASS}[data-qy-sub-player] .caption-window .ytp-caption-segment,
.${NATIVE_HIDE_CLASS}[data-qy-sub-player] .bpx-player-subtitle-panel-text,
.${NATIVE_HIDE_CLASS}[data-qy-sub-player] .bpx-player-subtitle-wrap,
.${NATIVE_HIDE_CLASS}[data-qy-sub-player] .bpx-player-subtitle-item,
.${NATIVE_HIDE_CLASS}[data-qy-sub-player] .bpx-player-subtitle-text,
.${NATIVE_HIDE_CLASS}[data-qy-sub-player] .bilibili-player-video-subtitle,
${PLATFORM_NATIVE_HIDE_RULES} {
  visibility: hidden !important;
}
.${NATIVE_HIDE_CLASS}[data-qy-sub-player] video::cue {
  color: transparent !important;
  background: transparent !important;
  text-shadow: none !important;
  opacity: 0 !important;
}
`;

export function initSubtitleTranslation({
  getConfig,
  getContext,
  translateTexts,
  fetchText,
  notify,
  isTopFrame,
  onToggle,
  updateSettings,
} = {}) {
  const api = {
    getConfig,
    getContext,
    translateTexts,
    fetchText,
    notify,
    isTopFrame: Boolean(isTopFrame),
    onToggle,
    updateSettings,
  };

  const state = {
    config: null,
    enabled: false,
    supported: false,
    platform: 'none',
    mode: 'none', // timeline | live | none

    host: null,
    shadow: null,
    parts: null,
    styledShadows: new WeakSet(),
    cssText: '',
    cssLoading: null,

    video: null,
    stage: null,
    stageStyleSnapshot: null,
    videoBound: null,
    videoHandlers: null,
    videoKey: '',

    cues: [],
    translatedCount: 0,
    translating: false,
    loaded: false,
    loadToken: 0,
    cueLanguage: '',
    trackKey: '',
    mediaKey: '',
    pageKey: '',
    bridgeVideoKey: '',
    bridgeVideoIndex: -1,
    bridgePendingVideoChange: false,
    bridgeNative: false,
    bridgePending: false,
    bridgeOff: false,
    bridgeSnapshotReceived: false,
    bridgeTracks: [],
    configKey: '',
    lastLangCheck: 0,
    langPending: false,
    lastSourceCheck: 0,
    sourceLoading: false,
    sourceRetryAt: 0,
    nativeTrack: null,
    nativeSnapshot: null,

    text: '',
    translation: '',
    currentCue: null,

    liveCandidate: '',
    liveChangedAt: 0,
    liveFirstAt: 0,
    liveRecorded: [],
    downloading: false,
    downloadToken: 0,
    bridgeHandler: null,

    observer: null,
    observerTarget: null,
    ticker: 0,
    raf: 0,
    lastTick: 0,
    scanTimer: 0,
    scanMisses: 0,
    booted: false,
    brandOpen: false,
    brandOutsideHandler: null,

    geometryBound: false,
    geometryRaf: 0,
    suppressAutoUntil: 0,
    destroyed: false,
  };

  const resolveSubtitleBatchSize = (config) =>
    Math.min(40, Math.max(1, Math.round(Number(config?.settings?.subtitle?.batchItems) || DEFAULT_SETTINGS.subtitle.batchItems)));

  const initialBatchSize = resolveSubtitleBatchSize(api.getConfig?.());
  const scheduler = new SubtitleScheduler({
    concurrency: Math.min(12, Math.max(1, Number(api.getConfig?.()?.settings?.subtitle?.concurrency) || 6)),
    // Wider lanes than the engine defaults: subtitles are short, so larger
    // batches amortize request overhead while near cues stay responsive.
    batchSize: initialBatchSize,
    nearBatchSize: Math.min(3, initialBatchSize),
    backgroundBatchMax: Math.max(18, Math.min(40, initialBatchSize)),
    translate: (texts, options) => api.translateTexts?.(texts, {
      targetLang: options.targetLang,
      sourceLang: options.sourceLang,
      subtitleContext: options.subtitleContext,
      useCache: false,
      scope: 'subtitle',
      signal: options.signal,
    }),
    onUpdate: () => {
      if (!state.enabled || state.destroyed) return;
      if (state.mode === 'timeline') renderAtCurrent();
      else {
        state.translation = scheduler.get(state.text);
        renderLines();
      }
      updateBrand();
    },
  });

  function translationConfigKey() {
    const config = currentConfig();
    const settings = config?.settings || {};
    return JSON.stringify([settings.targetLang, settings.sourceLang, settings.providerId,
      settings.modelId, settings.subtitle?.concurrency, settings.subtitle?.batchItems,
      settings.requestsPerSecond, config?.providers, config?.prompt, config?.glossary]);
  }

  function resetScheduler() {
    state.configKey = translationConfigKey();
    const config = currentConfig();
    const configured = Number(config?.settings?.subtitle?.concurrency) || 6;
    scheduler.concurrency = Math.min(12, Math.max(1, Math.round(configured)));
    const batchSize = resolveSubtitleBatchSize(config);
    scheduler.batchSize = batchSize;
    scheduler.nearBatchSize = Math.min(3, batchSize);
    scheduler.backgroundBatchMax = Math.max(batchSize, Math.min(40, Math.max(18, batchSize)));
    scheduler.reset({ targetLang: targetLang(), sourceLang: state.cueLanguage || 'auto',
      cacheKey: `${state.videoKey}|${state.trackKey}|${state.configKey}` });
  }

  /* ------------------------------- 配置 ------------------------------- */

  function currentConfig() {
    try {
      const config = api.getConfig?.();
      if (config) state.config = config;
    } catch {
      /* ignore */
    }
    return state.config;
  }

  function subtitleSettings() {
    const config = currentConfig();
    return { ...DEFAULT_SETTINGS.subtitle, ...(config?.settings?.subtitle || {}) };
  }

  function patchSubtitleSettings(patch) {
    const settings = currentConfig()?.settings;
    if (settings?.subtitle) settings.subtitle = { ...settings.subtitle, ...patch };
    try {
      api.updateSettings?.(patch);
    } catch {
      /* ignore */
    }
  }

  function targetLang() {
    return currentConfig()?.settings?.targetLang || DEFAULT_SETTINGS.targetLang;
  }

  function normalizeHost() {
    return String(location.hostname || '')
      .replace(/^www\./i, '')
      .toLowerCase();
  }

  function isBuiltinSite() {
    const host = normalizeHost();
    return SUBTITLE_SITES.some((site) => hostMatches(host, site.host));
  }

  function siteAllowed(settings) {
    const host = normalizeHost();
    for (const [pattern, value] of Object.entries(settings.sites || {})) {
      if (hostMatches(host, pattern)) return value !== false;
    }
    return isBuiltinSite() || settings.enabled !== false;
  }

  function resolveIntentEnabled() {
    const settings = subtitleSettings();
    if (!settings.enabled) return false;
    return siteAllowed(settings);
  }

  /* ------------------------------- 平台探测 ------------------------------- */

  function querySafe(selector) {
    try {
      return document.querySelector(selector);
    } catch {
      return null;
    }
  }

  function hasTextTracks() {
    let videos;
    try {
      videos = document.querySelectorAll('video');
    } catch {
      return false;
    }
    for (const video of videos) {
      try {
        if (video.textTracks && video.textTracks.length > 0) return true;
      } catch {
        /* ignore */
      }
    }
    return false;
  }

  function detectPlatform() {
    const host = normalizeHost();
    if (YT_HOSTS.some((pattern) => hostMatches(host, pattern))) return 'youtube';
    if (BILI_HOSTS.some((pattern) => hostMatches(host, pattern))) return 'bilibili';
    const builtIn = subtitlePlatformForHost(host);
    if (builtIn) return builtIn.platform;
    if (querySafe(YT_CONTAINER)) return 'youtube';
    if (BILI_TEXT_SELECTORS.some((selector) => querySafe(selector))) return 'bilibili';
    if (hasTextTracks()) return 'generic';
    return 'none';
  }

  function pickVideo() {
    const definition = SUBTITLE_PLATFORM_DEFINITIONS.find(({ platform }) => platform === state.platform);
    let videos;
    try {
      videos = [...document.querySelectorAll('video')];
    } catch {
      return null;
    }
    if (!videos.length) return null;
    if (state.platform === 'youtube') {
      return videos.find((video) => video.classList.contains('html5-main-video')) || videos[0];
    }
    if (state.platform === 'bilibili') {
      return (
        videos.find((video) => video.closest('.bpx-player-video-wrap, .bpx-player-container')) ||
        videos[0]
      );
    }
    if (definition) {
      let best = null;
      let bestScore = -1;
      for (const video of videos.slice(0, 32)) {
        if (video.isConnected === false) continue;
        let area = 0;
        try {
          const rect = video.getBoundingClientRect();
          area = Math.max(0, rect.width) * Math.max(0, rect.height);
        } catch { area = 0; }
        const score = area + (!video.paused && !video.ended ? 1e9 : 0);
        if (score > bestScore) { best = video; bestScore = score; }
      }
      return best || videos[0];
    }
    let best = videos[0];
    let bestArea = -1;
    for (const video of videos) {
      let area = 0;
      try {
        const rect = video.getBoundingClientRect();
        area = Math.max(0, rect.width) * Math.max(0, rect.height);
      } catch {
        area = 0;
      }
      if (area > bestArea) {
        bestArea = area;
        best = video;
      }
    }
    return best;
  }

  function pickStage(video) {
    if (state.platform === 'youtube') {
      return (/^\/shorts(?:\/|$)/.test(location.pathname || '') && querySafe('#shorts-player')) ||
        querySafe('#movie_player') || querySafe('.html5-video-player') || video?.parentElement || null;
    }
    if (state.platform === 'bilibili') {
      return (
        querySafe('.bpx-player-container') ||
        querySafe('#bilibili-player') ||
        querySafe('.bilibili-player-video') ||
        video?.parentElement ||
        null
      );
    }
    const definition = SUBTITLE_PLATFORM_DEFINITIONS.find(({ platform }) => platform === state.platform);
    if (definition) {
      for (const selector of definition.stageSelectors) {
        let stage = null;
        try { stage = video?.closest(selector) || querySafe(selector); } catch { stage = null; }
        if (stage && (!video || stage.contains(video))) return stage;
      }
    }
    return video?.parentElement || null;
  }

  /* -------------------------------- 样式 -------------------------------- */

  function styleUrl() {
    try {
      const url = globalThis.chrome?.runtime?.getURL?.(STYLE_FILE);
      if (url) return url;
    } catch {
      /* ignore */
    }
    try {
      return new URL('subtitle.css', import.meta.url).href;
    } catch {
      return STYLE_FILE;
    }
  }

  function loadStyles() {
    if (state.cssText) return Promise.resolve(state.cssText);
    if (state.cssLoading) return state.cssLoading;
    state.cssLoading = (async () => {
      try {
        const response = await fetch(styleUrl(), { cache: 'force-cache' });
        if (response.ok) state.cssText = await response.text();
      } catch {
        state.cssText = '';
      }
      return state.cssText;
    })();
    return state.cssLoading;
  }

  function applyStyles(shadow) {
    if (!shadow || state.styledShadows.has(shadow)) return;
    const css = state.cssText;
    if (!css) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = styleUrl();
      shadow.prepend(link);
      state.styledShadows.add(shadow);
      return;
    }
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      const style = document.createElement('style');
      style.textContent = css;
      shadow.prepend(style);
    }
    state.styledShadows.add(shadow);
  }

  function ensureStyles() {
    void loadStyles().then((css) => {
      if (!css || state.destroyed) return;
      applyStyles(state.shadow);
      // A pending source must not take over native captions before its CSS is ready.
      renderLines();
    });
  }

  function injectNativeHideStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = NATIVE_HIDE_CSS;
    (document.head || document.documentElement).append(style);
  }

  function removeNativeHideStyle() {
    document.getElementById(STYLE_ID)?.remove();
  }

  function usesStableCaptionLayout() {
    return state.platform === 'youtube' || state.platform === 'bilibili';
  }

  /** 自有字幕已就绪且可见才接管原生字幕；样式就绪且有当前原文或译文时接管。 */
  function syncNativeVisibility() {
    const styled = Boolean(state.cssText) && state.styledShadows.has(state.shadow);
    const captionReady = Boolean(state.text || state.translation) && styled;
    const showing = captionReady && state.video?.isConnected &&
      state.host?.isConnected && state.host.style.visibility !== 'hidden';
    const shouldHide = state.enabled && showing && !state.parts?.lines.hidden;
    if (state.nativeHideStage && state.nativeHideStage !== state.stage) {
      state.nativeHideStage.classList.remove(NATIVE_HIDE_CLASS);
      state.nativeHideStage.removeAttribute('data-qy-sub-player');
    }
    state.nativeHideStage = state.stage;
    if (state.stage) {
      state.stage.toggleAttribute('data-qy-sub-player', shouldHide);
      state.stage.classList.toggle(NATIVE_HIDE_CLASS, shouldHide);
    }
    document.documentElement.classList.toggle(NATIVE_HIDE_CLASS, shouldHide);
  }

  /* ------------------------------- Host / UI ------------------------------- */

  function ensureHost() {
    if (!document.body) return null;
    if (state.host?.isConnected) return state.host;
    if (state.brandOutsideHandler) {
      document.removeEventListener('pointerdown', state.brandOutsideHandler, true);
      state.brandOutsideHandler = null;
    }
    state.host?.remove();
    state.brandOpen = false;

    let host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      host.setAttribute('data-qy-ui', '');
      document.body.append(host);
    }
    host.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:${Z_INDEX};`;

    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <div class="qy-sub-lines" data-pos="bottom" hidden>
        <div class="qy-sub-line qy-sub-orig"></div>
        <div class="qy-sub-line qy-sub-tr"></div>
      </div>
      <div class="qy-sub-brand" hidden>
        <button class="qy-sub-brand__chip" type="button" aria-haspopup="true" aria-expanded="false">
          <span class="qy-sub-brand__logo" aria-hidden="true">${BRAND_ICON}</span>
          <span class="qy-sub-brand__name">轻译字幕</span>
          <span class="qy-sub-brand__meta">加载中</span>
        </button>
        <div class="qy-sub-pop" id="qy-sub-control-menu" role="dialog" aria-label="轻译字幕菜单" hidden>
          <div class="qy-sub-pop__head">
            <span>轻译 · 字幕翻译</span>
            <span class="qy-sub-pop__status">加载中</span>
          </div>
          <div class="qy-sub-row">
             <span class="qy-sub-row__label">字幕翻译</span>
             <button class="qy-sub-switch qy-sub-enabled" type="button" role="switch" aria-label="字幕翻译" aria-checked="false"><i></i></button>
           </div>
           <div class="qy-sub-row">
            <span class="qy-sub-row__label">双语对照</span>
            <button class="qy-sub-switch qy-sub-bilingual" type="button" role="switch" aria-label="双语对照" aria-checked="true"><i></i></button>
          </div>
          <button class="qy-sub-row qy-sub-row--action" type="button" data-act="download">下载字幕</button>
          <button class="qy-sub-row qy-sub-row--action" type="button" data-act="reload">重新加载字幕</button>
          <button class="qy-sub-row qy-sub-row--action" type="button" data-act="settings">字幕设置</button>
        </div>
      </div>`;

    state.host = host;
    state.shadow = shadow;
    state.parts = {
      lines: shadow.querySelector('.qy-sub-lines'),
      orig: shadow.querySelector('.qy-sub-orig'),
      tr: shadow.querySelector('.qy-sub-tr'),
      brand: shadow.querySelector('.qy-sub-brand'),
      chip: shadow.querySelector('.qy-sub-brand__chip'),
      meta: shadow.querySelector('.qy-sub-brand__meta'),
      popStatus: shadow.querySelector('.qy-sub-pop__status'),
      pop: shadow.querySelector('.qy-sub-pop'),
      enabled: shadow.querySelector('.qy-sub-enabled'),
      bilingual: shadow.querySelector('.qy-sub-bilingual'),
      download: shadow.querySelector('[data-act="download"]'),
    };

    state.parts.chip.addEventListener('click', () => toggleBrandPop());
    state.parts.enabled.addEventListener('click', () => {
      const next = state.parts.enabled.getAttribute('aria-checked') !== 'true';
      setBrandPop(false);
      enable(next);
      try { api.onToggle?.(next); } catch { /* ignore */ }
    });
    state.parts.bilingual.addEventListener('click', () => {
      const next = subtitleSettings().bilingual === false;
      patchSubtitleSettings({ bilingual: next });
      syncBilingualSwitch();
      renderLines();
    });
    state.parts.pop.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setBrandPop(false);
        state.controlButton?.focus();
      }
    });
    shadow.querySelector('[data-act="download"]').addEventListener('click', () => {
      setBrandPop(false);
      void downloadSubtitles();
    });
    shadow.querySelector('[data-act="reload"]').addEventListener('click', () => {
      setBrandPop(false);
      reloadTimeline();
    });
    shadow.querySelector('[data-act="settings"]').addEventListener('click', () => {
      setBrandPop(false);
      sendBg(MESSAGE.openOptionsPage, {}).catch(() => {});
    });

    state.brandOutsideHandler = (event) => {
      if (!state.brandOpen) return;
      const path = event.composedPath ? event.composedPath() : [];
      if (!path.includes(host) && !path.includes(state.controlHost)) setBrandPop(false);
    };
    document.addEventListener('pointerdown', state.brandOutsideHandler, true);

    ensureStyles();
    return host;
  }

  function setBrandPop(open) {
    if (open && !state.parts) ensureHost();
    state.brandOpen = Boolean(open);
    if (!state.parts) return;
    const inBar = state.platform === 'youtube' || state.platform === 'bilibili' ||
      SUBTITLE_PLATFORM_DEFINITIONS.some(({ platform }) => platform === state.platform);
    state.parts.brand.hidden = !(state.supported && (state.enabled || state.brandOpen));
    state.parts.brand.dataset.inbar = inBar ? '1' : '0';
    state.parts.chip.hidden = inBar;
    state.parts.pop.hidden = !state.brandOpen;
    state.parts.chip.setAttribute('aria-expanded', String(state.brandOpen));
    syncControlState();
    if (state.brandOpen) {
      syncEnabledSwitch();
      syncBilingualSwitch();
      placeControlPop();
      state.parts.enabled.focus();
    }
  }

  function toggleBrandPop() {
    setBrandPop(!state.brandOpen);
  }

  function placeControlPop() {
    if (!state.brandOpen || !state.parts?.pop || !state.controlButton) return;
    const rect = state.controlButton.getBoundingClientRect();
    const pop = state.parts.pop;
    pop.style.position = 'fixed';
    pop.style.right = 'auto';
    pop.style.bottom = 'auto';
    const width = pop.offsetWidth || 216;
    const height = pop.offsetHeight || 240;
    const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
    const top = rect.top - height - 8 >= 8 ? rect.top - height - 8 : rect.bottom + 8;
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function syncEnabledSwitch() {
    if (!state.parts?.enabled) return;
    const on = state.enabled;
    state.parts.enabled.setAttribute('aria-checked', String(on));
    state.parts.enabled.classList.toggle('is-on', on);
  }

  function syncBilingualSwitch() {
    if (!state.parts?.bilingual) return;
    const on = subtitleSettings().bilingual !== false;
    state.parts.bilingual.setAttribute('aria-checked', String(on));
    state.parts.bilingual.classList.toggle('is-on', on);
  }

  function updateBrand() {
    if (!state.parts?.brand) return;
    const show = state.supported && (state.enabled || state.brandOpen);
    state.parts.brand.hidden = !show;
    syncEnabledSwitch();
    syncBilingualSwitch();
    syncControlState();
    if (!state.enabled) {
      state.parts.popStatus.textContent = '字幕已关闭';
      positionBrand();
      return;
    }
    const progress = scheduler.stats();
    state.translatedCount = progress.cached;
    state.translating = progress.active > 0;
    let meta = '读取字幕';
    if (state.mode === 'timeline') {
      if (progress.failed) meta = '翻译重试中';
      else if (progress.ready < progress.total) meta = `预译 ${progress.ready}/${progress.total}`;
      else meta = `已就绪 · ${progress.ready} 句`;
    } else if (state.mode === 'live') {
      meta = progress.failed ? '翻译重试中' : state.text ? '实时翻译' : '等待字幕';
    }
    state.parts.meta.textContent = meta;
    state.parts.chip.title = `轻译字幕 · ${meta}`;
    syncControlState();
    if (state.parts.popStatus) state.parts.popStatus.textContent = meta;
    state.parts.brand.dataset.mode = state.mode;
    state.parts.brand.dataset.busy = state.translating ? '1' : '0';
    syncBilingualSwitch();
    positionBrand();
  }

  function disableFromPage() {
    state.suppressAutoUntil = Date.now() + 5000;
    enable(false);
    try {
      api.onToggle?.(false);
    } catch {
      /* ignore */
    }
  }

  /* ------------------------------- 几何 ------------------------------- */

  function restoreStagePosition() {
    const snapshot = state.stageStyleSnapshot;
    if (!snapshot) return;
    const style = snapshot.stage?.style;
    if (style?.getPropertyValue('position') === snapshot.injectedValue &&
        style.getPropertyPriority('position') === snapshot.injectedPriority) {
      if (snapshot.originalValue) style.setProperty('position', snapshot.originalValue, snapshot.originalPriority);
      else style.removeProperty('position');
    }
    state.stageStyleSnapshot = null;
  }

  function ensureStage() {
    const host = ensureHost();
    if (!host) return null;
    const video = pickVideo();
    let stage = video ? pickStage(video) : null;
    if (!stage) stage = video?.parentElement || null;
    const usable = stage && stage !== document.body && stage !== document.documentElement;
    if (state.stageStyleSnapshot && state.stageStyleSnapshot.stage !== stage) restoreStagePosition();

    state.video = video || null;
    state.boxEl = video || null;

    if (!usable) {
      if (host.parentElement !== document.body) document.body.append(host);
      host.style.position = 'fixed';
      state.stage = null;
    } else {
      try {
        if (getComputedStyle(stage).position === 'static' && state.stageStyleSnapshot?.stage !== stage) {
          const style = stage.style;
          const originalValue = style.getPropertyValue('position');
          const originalPriority = style.getPropertyPriority('position');
          style.setProperty('position', 'relative');
          state.stageStyleSnapshot = {
            stage,
            originalValue,
            originalPriority,
            injectedValue: 'relative',
            injectedPriority: '',
          };
        }
      } catch {
        /* ignore */
      }
      if (host.parentElement !== stage) stage.append(host);
      host.style.position = 'absolute';
      state.stage = stage;
    }
    bindVideoEvents(video);
    syncGeometry();
    return host;
  }

  function syncGeometry() {
    const host = state.host;
    if (!host?.isConnected) return;
    const box = state.boxEl;
    if (!box?.isConnected) {
      host.style.visibility = 'hidden';
      syncNativeVisibility();
      return;
    }
    let bounds;
    try {
      bounds = box.getBoundingClientRect();
    } catch {
      bounds = null;
    }
    if (!bounds || bounds.width < 40 || bounds.height < 40) {
      host.style.visibility = 'hidden';
      syncNativeVisibility();
      return;
    }
    host.style.visibility = '';
    syncNativeVisibility();
    let left = bounds.left;
    let top = bounds.top;
    if (host.style.position !== 'fixed' && state.stage) {
      const stageBounds = state.stage.getBoundingClientRect();
      left = bounds.left - stageBounds.left + (state.stage.scrollLeft || 0);
      top = bounds.top - stageBounds.top + (state.stage.scrollTop || 0);
    }
    host.style.left = `${Math.round(left)}px`;
    host.style.top = `${Math.round(top)}px`;
    host.style.width = `${Math.round(bounds.width)}px`;
    host.style.height = `${Math.round(bounds.height)}px`;
    host.style.setProperty('--qy-video-h', `${Math.round(bounds.height)}px`);
    syncControlsHeight();
    positionBrand();
  }

  function controlBarElement() {
    const selectors =
      state.platform === 'youtube'
        ? ['.ytp-chrome-bottom', '.ytp-chrome-controls']
        : state.platform === 'bilibili'
          ? ['.bpx-player-control-bottom', '.bpx-player-control-wrap']
          : SUBTITLE_PLATFORM_DEFINITIONS.find(({ platform }) => platform === state.platform)?.controlMountSelectors || [];
    for (const selector of selectors) {
      const element = querySafe(selector);
      if (element) return element;
    }
    return null;
  }

  function rightControlsElement() {
    const selectors =
      state.platform === 'youtube'
        ? ['.ytp-right-controls']
        : state.platform === 'bilibili'
          ? ['.bpx-player-control-bottom-right', '.bpx-player-control-bottom-center']
          : [];
    for (const selector of selectors) {
      const element = querySafe(selector);
      if (element) return element;
    }
    return null;
  }

  function leftControlsElement() {
    const selectors =
      state.platform === 'youtube'
        ? ['.ytp-left-controls']
        : state.platform === 'bilibili'
          ? ['.bpx-player-control-bottom-left', '.bpx-player-control-bottom-center']
          : [];
    for (const selector of selectors) {
      const element = querySafe(selector);
      if (element) return element;
    }
    return null;
  }

  function controlMountElement() {
    const selectors =
      state.platform === 'youtube'
        ? ['.ytp-right-controls', '.ytp-chrome-controls']
        : state.platform === 'bilibili'
          ? ['.bpx-player-control-bottom-right', '.bpx-player-control-bottom']
          : SUBTITLE_PLATFORM_DEFINITIONS.find(({ platform }) => platform === state.platform)?.controlMountSelectors || [];
    for (const selector of selectors) {
      const element = querySafe(selector);
      if (element) return element;
    }
    return SUBTITLE_PLATFORM_DEFINITIONS.some(({ platform }) => platform === state.platform) ? state.stage : null;
  }

  function syncControlState() {
    const button = state.controlButton;
    if (!button) return;
    const label = `轻译字幕菜单，字幕翻译${state.enabled ? '已开启' : '已关闭'}`;
    button.dataset.on = state.enabled ? '1' : '0';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', String(state.brandOpen));
    button.setAttribute('aria-controls', 'qy-sub-control-menu');
    button.setAttribute('aria-label', label);
    button.title = label;
  }

  function ensureControlButton() {
    const hasPlayerControl = state.platform === 'youtube' || state.platform === 'bilibili' ||
      SUBTITLE_PLATFORM_DEFINITIONS.some(({ platform }) => platform === state.platform);
    if (state.destroyed || !hasPlayerControl) return;
    const mount = controlMountElement();
    if (!mount) return;
    if (!state.controlHost) {
      const host = document.createElement('div');
      host.id = CONTROL_HOST_ID;
      host.setAttribute('data-qy-ui', '');
      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = CONTROL_STYLE;
      const button = document.createElement('button');
      button.type = 'button';
      button.innerHTML = CONTROL_ICON;
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-controls', 'qy-sub-control-menu');
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleBrandPop();
      });
      button.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && state.brandOpen) {
          event.preventDefault();
          setBrandPop(false);
        }
      });
      shadow.append(style, button);
      state.controlHost = host;
      state.controlButton = button;
    }
    if (state.controlHost.parentElement !== mount) {
      mount.insertBefore(state.controlHost, mount.firstChild);
    }
    state.controlHost.dataset.platform = state.platform;
    // Keep layout in CSS pixels. A neighbor's client rect includes player scale
    // and hover transforms; feeding it back into height/translateY causes jumps.
    syncControlState();
  }

  /** 控制栏图标常驻；菜单锚定该图标，其他站点保留品牌 chip。 */
  function positionBrand() {
    ensureControlButton();
    const brand = state.parts?.brand;
    if (!brand) return;
    const inBar = state.platform === 'youtube' || state.platform === 'bilibili' ||
      SUBTITLE_PLATFORM_DEFINITIONS.some(({ platform }) => platform === state.platform);
    if (state.parts.chip) state.parts.chip.hidden = inBar;
    brand.dataset.inbar = inBar ? '1' : '0';
    brand.style.left = '';
    brand.style.top = '';
    brand.style.bottom = '';
    if (state.brandOpen && inBar) placeControlPop();
  }

  function scheduleGeometry() {
    if (state.geometryRaf) return;
    state.geometryRaf = requestAnimationFrame(() => {
      state.geometryRaf = 0;
      if (state.enabled) syncGeometry();
      else ensureControlButton();
    });
  }

  function bindGlobalGeometry() {
    if (state.geometryBound) return;
    state.geometryBound = true;
    window.addEventListener('scroll', scheduleGeometry, { capture: true, passive: true });
    window.addEventListener('resize', scheduleGeometry, { passive: true });
    document.addEventListener('fullscreenchange', scheduleGeometry);
  }

  function unbindGlobalGeometry() {
    if (!state.geometryBound) return;
    state.geometryBound = false;
    window.removeEventListener('scroll', scheduleGeometry, { capture: true });
    window.removeEventListener('resize', scheduleGeometry);
    document.removeEventListener('fullscreenchange', scheduleGeometry);
    if (state.geometryRaf) cancelAnimationFrame(state.geometryRaf);
    state.geometryRaf = 0;
  }

  /* ------------------------------- 渲染 ------------------------------- */

  function isControlBarVisible(element) {
    if (!element?.isConnected) return false;
    if (state.platform === 'youtube') {
      const player = state.stage || element.closest('#movie_player, .html5-video-player');
      if (player?.classList.contains('ytp-autohide')) return false;
    } else if (state.platform === 'bilibili') {
      const wrap = element.closest('.bpx-player-control-wrap') || querySafe('.bpx-player-control-wrap');
      const container = state.stage || element.closest('.bpx-player-container, #bilibili-player');
      if (
        element.classList.contains('bpx-state-hide') ||
        wrap?.classList.contains('bpx-state-hide') ||
        container?.classList.contains('bpx-state-no-cursor') ||
        container?.getAttribute('data-ctrl-hidden') === 'true'
      ) {
        return false;
      }
      if (wrap && wrap !== element) {
        try {
          const ws = getComputedStyle(wrap);
          if (ws.display === 'none' || ws.visibility === 'hidden' || (parseFloat(ws.opacity) || 0) < 0.08) {
            return false;
          }
        } catch {
          /* ignore */
        }
      }
    }
    try {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const opacity = parseFloat(style.opacity);
      if (Number.isFinite(opacity) && opacity < 0.08) return false;
      const rect = element.getBoundingClientRect();
      if (rect.height < 16 || rect.width < 40) return false;
      if (state.video?.isConnected) {
        const videoRect = state.video.getBoundingClientRect();
        // Translated off the bottom edge of the player
        if (rect.top >= videoRect.bottom - 4 || rect.bottom <= videoRect.top + 4) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  function controlsHeight() {
    const selectors =
      state.platform === 'youtube'
        ? ['.ytp-chrome-bottom', '.ytp-chrome-controls']
        : state.platform === 'bilibili'
          ? ['.bpx-player-control-bottom', '.bpx-player-control-wrap']
          : SUBTITLE_PLATFORM_DEFINITIONS.find(({ platform }) => platform === state.platform)?.controlMountSelectors || [];
    for (const selector of selectors) {
      const element = (state.stage && state.stage.querySelector?.(selector)) || querySafe(selector);
      if (!element) continue;
      if (!isControlBarVisible(element)) return 0;
      try {
        const rect = element.getBoundingClientRect();
        let height = rect.height;
        if (state.video?.isConnected) {
          const videoRect = state.video.getBoundingClientRect();
          const overlap = Math.round(videoRect.bottom - rect.top);
          if (overlap > 0 && overlap <= 120) height = overlap;
        }
        if (height >= 16) return Math.min(96, Math.round(height));
      } catch {
        /* ignore */
      }
    }
    return 0;
  }

  function syncControlsHeight() {
    const host = state.host;
    if (!host) return;
    const next = controlsHeight();
    if (state.lastControlsH !== next) {
      state.lastControlsH = next;
      host.style.setProperty('--qy-controls-h', `${next}px`);
    }
  }

  function layoutSettings() {
    const host = state.host;
    if (!host || !state.parts) return;
    const settings = subtitleSettings();
    syncControlsHeight();
    const size = Math.min(40, Math.max(12, Number(settings.fontSize) || 25));
    const opacity = Math.min(1, Math.max(0.3, Number(settings.opacity) || 0.92));
    host.style.setProperty('--qy-sub-size', `${size}px`);
    host.style.setProperty('--qy-sub-lift', state.platform === 'bilibili' ? '35px' : '0px');
    state.parts.lines.dataset.pos = settings.position === 'top' ? 'top' : 'bottom';
    state.parts.lines.style.opacity = String(opacity);
    positionBrand();
  }

  function renderLines() {
    if (!state.parts) return;
    const { lines, orig, tr } = state.parts;
    const text = state.text;
    const translation = state.translation;
    const stable = usesStableCaptionLayout();
    const styled = Boolean(state.cssText) && state.styledShadows.has(state.shadow);
    if (!state.enabled || !styled || (!text && !translation)) {
      lines.hidden = true;
      syncNativeVisibility();
      return;
    }
    const bilingual = subtitleSettings().bilingual !== false;
    lines.dataset.stable = stable ? '1' : '0';
    lines.hidden = false;
    const firstLine = text || translation;
    const pending = Boolean(text && !translation);
    const sameText = Boolean(text && translation && text === translation);
    // After repeated failures stop claiming "正在准备", point at the error log instead.
    const failed = pending && (Number(state.failureAttempts) || 0) >= 3;
    const secondLine = pending
      ? failed
        ? SUBTITLE_FAILED_TEXT
        : SUBTITLE_PENDING_TEXT
      : sameText || !text
        ? ''
        : translation;
    if (orig.textContent !== firstLine) orig.textContent = firstLine;
    if (tr.textContent !== secondLine) {
      tr.textContent = secondLine;
      if (stable) tr.scrollTop = 0;
    }
    tr.dataset.pending = pending && !failed ? '1' : '0';
    tr.dataset.failed = failed ? '1' : '0';
    orig.hidden = !bilingual && Boolean(translation) && !sameText;
    tr.hidden = false;
    layoutSettings();
    syncNativeVisibility();
  }

  function clearCaption() {
    state.text = '';
    state.translation = '';
    state.currentCue = null;
    state.failureAttempts = 0;
    state.liveCandidate = '';
    state.liveFirstAt = 0;
    scheduler.setLive('');
    renderLines();
  }

  function pageKey() {
    return location.href.split('#')[0];
  }

  function videoKey(video = state.video) {
    return (video?.currentSrc || video?.src || '') + '|' + pageKey();
  }

  function requestPage(type = 'cues', timeout = 4200) {
    return new Promise((resolve) => {
      const token = 'qy-' + type + '-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      let timer;
      const finish = (result) => {
        window.removeEventListener('message', handler);
        clearTimeout(timer);
        resolve(result);
      };
      const handler = (event) => {
        const data = event.data;
        if (event.source !== window || data?.source !== 'qingyi-page') return;
        const responseType = type === 'platform-snapshot'
          ? 'qy-subtitle-platform-snapshot'
          : `qy-subtitle-${type}-result`;
        if (data.type !== responseType || data.token !== token) return;
        finish(data);
      };
      window.addEventListener('message', handler);
      timer = setTimeout(() => finish(null), timeout);
      window.postMessage({ source: 'qingyi-content', type: 'qy-subtitle-' + type + '-request', token }, '*');
    });
  }

  function bridgeResultMatchesVideo(result) {
    if (!result || result.pageKey !== pageKey()) return false;
    if (Number.isInteger(result.videoIndex)) {
      let videos = [];
      try { videos = [...document.querySelectorAll('video')]; } catch { return false; }
      const expectedIndex = videos.indexOf(state.video);
      if (!state.video || expectedIndex < 0 || expectedIndex !== result.videoIndex) return false;
    }
    if (state.bridgePendingVideoChange && (!result.videoKey || result.videoKey === state.bridgeVideoKey)) return false;
    return true;
  }

  function acceptTimeline(result) {
    if (!state.enabled || !bridgeResultMatchesVideo(result)) return false;
    const bridgeIdentityChanged = typeof result.videoKey === 'string' && state.bridgeVideoKey !== result.videoKey;
    if (bridgeIdentityChanged) state.bridgePendingVideoChange = false;
    const identityChanged = bridgeIdentityChanged || result.trackKey !== state.trackKey || result.mediaKey !== state.mediaKey;
    if (typeof result.videoKey === 'string') state.bridgeVideoKey = result.videoKey;
    if (Number.isInteger(result.videoIndex)) state.bridgeVideoIndex = result.videoIndex;
    if (typeof result.native === 'boolean') state.bridgeNative = result.native;
    if (typeof result.pending === 'boolean') state.bridgePending = result.pending;
    if (typeof result.off === 'boolean') state.bridgeOff = result.off;
    else if (typeof result.trackKey === 'string') state.bridgeOff = result.trackKey.endsWith(':off');
    if (Array.isArray(result.tracks)) {
      state.bridgeTracks = result.tracks;
      state.bridgeSnapshotReceived = true;
    }
    if (identityChanged) {
      state.trackKey = result.trackKey || '';
      state.mediaKey = result.mediaKey || '';
      state.cueLanguage = result.language || '';
      state.cues = [];
      state.liveRecorded = [];
      resetScheduler();
      clearCaption();
    }
    const cues = state.bridgeOff ? [] : normalizeCues(result.cues);
    if (!state.bridgeOff && !cues.length && state.platform === 'bilibili' && typeof result.trackUrl === 'string' && /^https?:\/\//i.test(result.trackUrl) && api.fetchText) {
      const targetUrl = result.trackUrl;
      const targetTrackKey = result.trackKey || state.trackKey;
      const targetMediaKey = result.mediaKey || state.mediaKey;
      const epoch = state.loadToken;
      api.fetchText(targetUrl, { Referer: location.href }).then((raw) => {
        if (epoch !== state.loadToken || !state.enabled || state.destroyed || state.bridgeOff) return;
        if (state.trackKey !== targetTrackKey || state.mediaKey !== targetMediaKey || state.cues.length) return;
        try {
          const parsed = JSON.parse(raw);
          const body = Array.isArray(parsed?.body) ? parsed.body : Array.isArray(parsed) ? parsed : [];
          const fetched = normalizeCues(body.map((item) => ({
            start: item?.from ?? item?.start,
            end: item?.to ?? item?.end,
            text: item?.content ?? item?.text ?? '',
          })));
          if (fetched.length) {
            state.cues = fetched;
            state.mode = 'timeline';
            state.loaded = true;
            scheduler.advance(Number(state.video?.currentTime) || 0, state.video?.playbackRate);
            scheduler.setCues(fetched);
            renderAtCurrent();
            updateBrand();
          }
        } catch {
          /* keep live fallback */
        }
      }).catch(() => {});
    }
    if (cues.length) {
      state.cues = cues;
      state.mode = 'timeline';
      state.loaded = true;
      // A same-track snapshot is a normal clock update, not a user seek.
      scheduler.advance(Number(state.video?.currentTime) || 0, state.video?.playbackRate);
      scheduler.setCues(cues);
      renderAtCurrent();
    } else if (identityChanged || !state.cues.length) {
      state.mode = 'live';
      state.loaded = true;
      state.sourceRetryAt = performance.now() + 5000;
      tickLive();
    }
    updateBrand();
    return true;
  }

  function bindBridge() {
    if (state.bridgeHandler) return;
    state.bridgeHandler = (event) => {
      const data = event.data;
      if (event.source !== window || data?.source !== 'qingyi-page' || data.pageKey !== pageKey() || !state.enabled) return;
      if (data.type !== 'qy-subtitle-cues-update' && data.type !== 'qy-subtitle-platform-snapshot') return;
      if (data.token == null) {
        state.loadToken++;
        state.sourceLoading = false;
      }
      const accepted = acceptTimeline(data);
      if (accepted && !normalizeCues(data.cues).length) syncNativeTimeline();
    };
    window.addEventListener('message', state.bridgeHandler);
  }

  function selectedNativeTrack(video) {
    if (!video?.textTracks) return null;
    const eligible = [...video.textTracks].filter((track) =>
      ['subtitles', 'captions'].includes(track.kind) && ['showing', 'hidden'].includes(track.mode),
    );
    if (state.bridgeSnapshotReceived) {
      if (state.bridgePending || state.bridgeOff) return null;
      const selected = state.bridgeTracks.filter((track) => track.selected);
      if (selected.length !== 1) return null;
      const matches = eligible.filter((track) =>
        track.kind === selected[0].kind && track.language === selected[0].language,
      );
      return matches.length === 1 ? matches[0] : null;
    }
    const showing = eligible.filter((track) => track.mode === 'showing');
    if (showing.length === 1) return showing[0];
    if (!showing.length && eligible.length === 1) return eligible[0];
    return null;
  }

  function syncNativeTimeline() {
    const platformOwnsTimeline = state.platform === 'youtube' || state.platform === 'bilibili';
    if (platformOwnsTimeline || !state.video) return;
    const track = selectedNativeTrack(state.video);
    if (!track) {
      if (state.nativeTrack) {
        state.nativeTrack = null;
        state.nativeSnapshot = null;
        state.cues = [];
        state.mode = 'live';
        resetScheduler();
        clearCaption();
      }
      return;
    }
    const changed = track !== state.nativeTrack;
    if (changed) {
      state.nativeTrack = track;
      state.cueLanguage = track.language || '';
      state.cues = [];
      resetScheduler();
      clearCaption();
    }
    const rawCues = track.cues || [];
    const previous = state.nativeSnapshot;
    if (!changed && previous?.length === rawCues.length && previous.every((cue, index) => {
      const current = rawCues[index];
      return cue.start === current.startTime && cue.end === current.endTime && cue.text === current.text;
    })) return;
    // VTTCue objects are mutable; retain values so in-place edits can be detected.
    const snapshot = Array.from(rawCues, (cue) => ({ start: cue.startTime, end: cue.endTime, text: cue.text }));
    state.nativeSnapshot = snapshot;
    const cues = normalizeCues(snapshot);
    if (!cues.length) {
      state.cues = [];
      state.mode = 'live';
      resetScheduler();
      clearCaption();
      updateBrand();
      return;
    }
    state.cues = cues;
    state.mode = 'timeline';
    state.loaded = true;
    scheduler.advance(Number(state.video.currentTime) || 0, state.video.playbackRate);
    scheduler.setCues(cues);
    renderAtCurrent();
    updateBrand();
  }

  async function loadTimeline({ reset = true } = {}) {
    const token = ++state.loadToken;
    if (reset) {
      state.loaded = false;
      state.cues = [];
      state.cueLanguage = '';
      state.trackKey = '';
      state.mediaKey = '';
      state.bridgeOff = false;
      state.bridgePending = false;
      state.nativeTrack = null;
      state.nativeSnapshot = null;
      state.mode = 'live';
      resetScheduler();
      clearCaption();
      updateBrand();
    }
    state.pageKey = pageKey();
    state.sourceRetryAt = performance.now() + 6000;
    if (state.platform === 'generic') {
      syncNativeTimeline();
      return;
    }
    const hasPlatformSnapshot = SUBTITLE_PLATFORM_DEFINITIONS.some(({ platform }) => platform === state.platform);
    if (hasPlatformSnapshot) {
      const snapshot = await requestPage('platform-snapshot', 2200);
      if (token !== state.loadToken || !state.enabled || state.destroyed) return;
      if (snapshot && acceptTimeline(snapshot) && normalizeCues(snapshot.cues).length) {
        state.sourceLoading = false;
        return;
      }
      syncNativeTimeline();
      if (state.cues.length) return;
    }
    state.sourceLoading = true;
    const result = await requestPage();
    if (token !== state.loadToken || !state.enabled || state.destroyed) return;
    state.sourceLoading = false;
    if (result) {
      const accepted = acceptTimeline(result);
      if (accepted && !normalizeCues(result.cues).length) syncNativeTimeline();
    } else {
      syncNativeTimeline();
      if (state.cues.length) return;
      state.loaded = true;
      updateBrand();
    }
  }

  function reloadTimeline() {
    if (state.enabled) void loadTimeline();
  }

  function formatSrtTime(seconds) {
    const msTotal = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
    const hours = Math.floor(msTotal / 3_600_000);
    const minutes = Math.floor((msTotal % 3_600_000) / 60_000);
    const secs = Math.floor((msTotal % 60_000) / 1000);
    const ms = msTotal % 1000;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  }

  function buildSrtContent(entries) {
    const blocks = [];
    entries.forEach((item, index) => {
      const body = String(item.body || '').trim();
      if (!body) return;
      const start = Math.max(0, Number(item.start) || 0);
      const end = Math.max(start + 0.1, Number(item.end) || start + 2);
      blocks.push(`${blocks.length + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${body}`);
    });
    return blocks.join('\n\n') + (blocks.length ? '\n' : '');
  }

  function sanitizeFilename(title) {
    const cleaned = String(title || '')
      .replace(/\s*[-_|–—]\s*(YouTube|bilibili|哔哩哔哩).*$/i, '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    return cleaned || 'subtitle';
  }

  function triggerTextDownload(filename, content) {
    const blob = new Blob(['\uFEFF' + content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    (document.body || document.documentElement).append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  function buildCueSubtitleContext(cues, index) {
    const cue = cues[index];
    const before = [];
    const after = [];
    for (let j = index - 1; j >= Math.max(0, index - 2); j--) {
      if (cues[j + 1].start - cues[j].end > 8 || cue.start - cues[j].end > 20) break;
      before.unshift(cues[j].text);
    }
    for (let j = index + 1; j <= Math.min(cues.length - 1, index + 2); j++) {
      if (cues[j].start - cues[j - 1].end > 8 || cues[j].start - cue.end > 20) break;
      after.push(cues[j].text);
    }
    const sentence = sentenceContextForCue(cues, index);
    return { before, after, ...(sentence ? { sentence } : {}) };
  }

  async function resolveDownloadCues() {
    if (state.cues.length) return state.cues.slice();
    const video = state.video || pickVideo();
    if (video) {
      const track = selectedNativeTrack(video);
      if (track?.cues?.length) {
        const native = normalizeCues(Array.from(track.cues, (c) => ({ start: c.startTime, end: c.endTime, text: c.text })));
        if (native.length) return native;
      }
    }
    const pageResult = await requestPage('cues', 4200);
    const fromBridge = normalizeCues(pageResult?.cues);
    if (fromBridge.length) return fromBridge;
    if (state.platform === 'bilibili' && typeof pageResult?.trackUrl === 'string' && /^https?:\/\//i.test(pageResult.trackUrl) && api.fetchText) {
      try {
        const raw = await api.fetchText(pageResult.trackUrl, { Referer: location.href });
        const parsed = JSON.parse(raw);
        const body = Array.isArray(parsed?.body) ? parsed.body : Array.isArray(parsed) ? parsed : [];
        const fetched = normalizeCues(body.map((item) => ({
          start: item?.from ?? item?.start,
          end: item?.to ?? item?.end,
          text: item?.content ?? item?.text ?? '',
        })));
        if (fetched.length) return fetched;
      } catch {
        /* ignore */
      }
    }
    if (state.liveRecorded.length) return normalizeCues(state.liveRecorded);
    if (state.text) {
      const t = Math.max(0, Number(video?.currentTime) || 0);
      return [{ start: t, end: t + 3, text: state.text }];
    }
    return [];
  }

  async function translateAllCuesForExport(cues, token) {
    const translations = cues.map((cue) => {
      if (state.cues.includes(cue)) return scheduler.get(cue.text, cue) || '';
      return scheduler.get(cue.text) || '';
    });
    const missingIndices = [];
    for (let i = 0; i < cues.length; i++) {
      if (!translations[i]) missingIndices.push(i);
    }
    if (!missingIndices.length || typeof api.translateTexts !== 'function') return translations;

    const batchSize = 16;
    const concurrency = Math.min(12, Math.max(1, Number(subtitleSettings().concurrency) || 6));
    const batches = [];
    for (let i = 0; i < missingIndices.length; i += batchSize) {
      batches.push(missingIndices.slice(i, i + batchSize));
    }

    let completed = 0;
    let cursor = 0;
    const target = targetLang();
    const source = state.cueLanguage || 'auto';

    const worker = async () => {
      while (cursor < batches.length) {
        if (token !== state.downloadToken || state.destroyed) return;
        const indices = batches[cursor++];
        const texts = indices.map((idx) => cues[idx].text);
        const subtitleContext = indices.map((idx) => buildCueSubtitleContext(cues, idx));
        try {
          const res = await api.translateTexts(texts, {
            targetLang: target,
            sourceLang: source,
            subtitleContext,
            useCache: false,
            scope: 'subtitle',
          });
          if (Array.isArray(res)) {
            indices.forEach((cueIdx, k) => {
              const val = typeof res[k] === 'string' ? res[k].trim() : '';
              if (val) {
                translations[cueIdx] = val;
                if (state.cues.includes(cues[cueIdx])) {
                  const key = scheduler.keyForCue(cues[cueIdx]);
                  if (key) scheduler.cache.set(key, val);
                }
              }
            });
          }
        } catch {
          /* keep partial translations on batch error */
        }
        completed += indices.length;
        if (state.parts?.download && state.downloading) {
          state.parts.download.textContent = `正在准备字幕 (${Math.min(100, Math.round((completed / missingIndices.length) * 100))}%)`;
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, () => worker()));
    return translations;
  }

  async function downloadSubtitles() {
    if (state.downloading) {
      api.notify?.('正在准备字幕下载，请稍候…', 'info');
      return;
    }
    state.downloading = true;
    const token = ++state.downloadToken;
    if (state.parts?.download) {
      state.parts.download.disabled = true;
      state.parts.download.textContent = '正在读取字幕…';
    }
    try {
      const cues = await resolveDownloadCues();
      if (token !== state.downloadToken || state.destroyed) return;
      if (!cues.length) {
        api.notify?.('当前视频暂未获取到可下载的字幕', 'error');
        return;
      }

      const settings = subtitleSettings();
      const wantTranslation = settings.downloadTranslation !== false;
      const wantMerged = settings.downloadMerged !== false;
      const baseName = sanitizeFilename(document.title);
      const srcLangTag = state.cueLanguage || 'orig';
      const tgtLangTag = targetLang() || 'zh-CN';

      if (!wantTranslation) {
        const origSrt = buildSrtContent(cues.map((cue) => ({ start: cue.start, end: cue.end, body: cue.text })));
        triggerTextDownload(`${baseName}.${srcLangTag}.srt`, origSrt);
        api.notify?.(`已下载原文字幕（共 ${cues.length} 条）`, 'ok');
        return;
      }

      api.notify?.('正在准备译文字幕，未译片段将自动补译…', 'info');
      const translations = await translateAllCuesForExport(cues, token);
      if (token !== state.downloadToken || state.destroyed) return;

      if (wantMerged) {
        const mergedSrt = buildSrtContent(
          cues.map((cue, idx) => {
            const tr = translations[idx];
            const body = tr && tr !== cue.text ? `${cue.text}\n${tr}` : cue.text;
            return { start: cue.start, end: cue.end, body };
          }),
        );
        triggerTextDownload(`${baseName}.${srcLangTag}-${tgtLangTag}.srt`, mergedSrt);
        api.notify?.(`已下载双语合并字幕（共 ${cues.length} 条）`, 'ok');
      } else {
        const origSrt = buildSrtContent(cues.map((cue) => ({ start: cue.start, end: cue.end, body: cue.text })));
        const trSrt = buildSrtContent(
          cues.map((cue, idx) => ({ start: cue.start, end: cue.end, body: translations[idx] || cue.text })),
        );
        triggerTextDownload(`${baseName}.${srcLangTag}.srt`, origSrt);
        setTimeout(() => {
          triggerTextDownload(`${baseName}.${tgtLangTag}.srt`, trSrt);
        }, 180);
        api.notify?.(`已分别下载原文与译本字幕（共 ${cues.length} 条）`, 'ok');
      }
    } catch (error) {
      api.notify?.(`下载字幕失败：${error?.message || '未知错误'}`, 'error');
    } finally {
      state.downloading = false;
      if (state.parts?.download) {
        state.parts.download.disabled = false;
        state.parts.download.textContent = '下载字幕';
      }
    }
  }

  function renderAtCurrent() {
    if (!state.enabled || state.mode !== 'timeline') return;
    if (isNativeCaptionSwitchOff()) {
      if (state.text || state.translation) clearCaption();
      return;
    }
    const time = Number(state.video?.currentTime) || 0;
    scheduler.advance(time, state.video?.playbackRate);
    const active = activeCuesAt(state.cues, time);
    const text = active.map((cue) => cue.text).join('\n');
    // Each lookup belongs to its active cue and context. A pending overlapping
    // cue must not suppress translations already ready for the other active cues.
    const translation = active.map((cue) => scheduler.get(cue.text, cue)).filter(Boolean).join('\n');
    state.failureAttempts = active.reduce(
      (max, cue) => Math.max(max, scheduler.failureCount(cue.text, cue)),
      0,
    );
    if (state.text !== text || state.translation !== translation) {
      state.text = text;
      state.translation = translation;
      renderLines();
    }
  }

  function loop() {
    if (state.destroyed || !state.enabled) return;
    state.raf = requestAnimationFrame(loop);
    const now = performance.now();
    if (now - state.lastTick < 32) return;
    state.lastTick = now;
    if (now - (state.lastControlsCheck || 0) > 100) {
      state.lastControlsCheck = now;
      syncControlsHeight();
    }
    if (now - state.lastSourceCheck > 600) {
      state.lastSourceCheck = now;
      const previous = state.video;
      const video = pickVideo();
      if (video !== previous || (video && videoKey(video) !== state.videoKey)) {
        state.bridgePendingVideoChange = Boolean(state.bridgeVideoKey);
        state.bridgeSnapshotReceived = false;
        state.bridgeTracks = [];
        ensureStage();
        state.videoKey = videoKey(video);
        state.langPending = false;
        void loadTimeline();
      } else if (state.platform !== 'youtube' && state.platform !== 'bilibili') syncNativeTimeline();
      if (!state.sourceLoading && state.mode === 'live' && now > state.sourceRetryAt && state.platform !== 'generic') {
        void loadTimeline({ reset: false });
      }
      observeLiveSource();
      syncGeometry();
    }
    if (state.mode === 'timeline') renderAtCurrent();
    if (state.platform !== 'generic' && !state.langPending && now - state.lastLangCheck > 1200) {
      state.lastLangCheck = now;
      state.langPending = true;
      const epoch = state.loadToken;
      requestPage('lang', 1000).then((result) => {
        state.langPending = false;
        if (epoch !== state.loadToken || !state.enabled || !result || result.pageKey !== pageKey()) return;
        if (result.trackKey !== state.trackKey || result.mediaKey !== state.mediaKey) {
          acceptTimeline({ ...result, cues: null });
          if (!result.off) void loadTimeline({ reset: false });
        }
      });
    }
  }

  function startLoop() {
    stopLoop();
    state.lastTick = 0;
    state.lastSourceCheck = 0;
    state.raf = requestAnimationFrame(loop);
  }

  function stopLoop() {
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
  }

  /* -------------------- Live captions: latest text wins -------------------- */

  function isNativeCaptionSwitchOff() {
    if (state.bridgeOff) return true;
    if (state.platform === 'youtube') {
      const player = state.stage ||
        (/^\/shorts(?:\/|$)/.test(location.pathname || '') && querySafe('#shorts-player')) ||
        querySafe('#movie_player');
      const button = player?.querySelector?.('.ytp-subtitles-button[aria-pressed]') ||
        querySafe('.ytp-subtitles-button[aria-pressed]');
      if (button?.getAttribute('aria-pressed') === 'false') return true;
    } else if (state.platform === 'bilibili') {
      const active = querySafe(
        '.bpx-player-ctrl-subtitle-language-item.bpx-state-active, ' +
        '.bpx-player-ctrl-subtitle-language-item[aria-selected="true"], ' +
        '[data-lan].bpx-state-active',
      );
      if (active) {
        const lan = active.getAttribute('data-lan') || active.getAttribute('data-language') ||
          active.querySelector?.('[data-lan]')?.getAttribute('data-lan') || '';
        const label = normalizeWhitespace(active.textContent || '');
        if (/^(off|close|none|-1)$/i.test(lan) || /^(关闭|关闭字幕|不显示|off)$/i.test(label)) return true;
      } else {
        const closeActive = querySafe(
          '.bpx-player-ctrl-subtitle-close-switch.bpx-state-active, ' +
          '.bpx-player-ctrl-subtitle-close-switch[aria-selected="true"]',
        );
        let menuCount = 0;
        try { menuCount = document.querySelectorAll('.bpx-player-ctrl-subtitle-language-item').length; } catch { /* ignore */ }
        if (closeActive || menuCount > 0) return true;
      }
    }
    return false;
  }

  function isNativeCaptionNodeVisible(node) {
    if (!node?.getClientRects?.().length || node.closest('[hidden], [aria-hidden="true"]')) return false;
    const nativeHideStyle = document.getElementById(STYLE_ID);
    const wasDisabled = nativeHideStyle?.disabled;
    if (nativeHideStyle) nativeHideStyle.disabled = true;
    let visible;
    try {
      const style = getComputedStyle(node);
      visible = style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0;
    } finally {
      if (nativeHideStyle) nativeHideStyle.disabled = wasDisabled;
    }
    return visible;
  }

  function readLiveText() {
    if (isNativeCaptionSwitchOff()) return '';
    if (state.platform === 'youtube') {
      const container = querySafe(YT_CONTAINER);
      if (!container || container.closest('[hidden], [aria-hidden="true"]')) return '';
      const rows = [...container.querySelectorAll('.caption-visual-line')];
      const nodes = rows.length ? rows : [...container.querySelectorAll(YT_SEGMENT)];
      return [...new Set(nodes.filter(isNativeCaptionNodeVisible)
        .map((node) => normalizeSubtitleText(node.textContent)).filter(Boolean))].join(' ');
    }
    if (state.platform === 'bilibili') {
      for (const selector of BILI_TEXT_SELECTORS) {
        const nodes = [...document.querySelectorAll(selector)].filter(isNativeCaptionNodeVisible);
        const text = [...new Set(nodes.map((node) => normalizeSubtitleText(node.textContent)).filter(Boolean))].join(' ');
        if (text) return text;
      }
      return '';
    }
    const selectors = subtitleNativeCaptionSelectors(state.platform);
    for (const selector of selectors) {
      let nodes = [];
      try { nodes = [...(state.stage || document).querySelectorAll(selector)]; } catch { nodes = []; }
      const text = nodes.filter(isNativeCaptionNodeVisible)
        .map((node) => normalizeSubtitleText(node.innerText || node.textContent)).filter(Boolean).join(' ');
      if (text) return text;
    }
    const track = state.nativeTrack || selectedNativeTrack(state.video);
    return [...(track?.activeCues || [])].map((cue) => normalizeSubtitleText(cue.text)).filter(Boolean).join(' ');
  }

  function tickLive() {
    if (!state.enabled || state.destroyed || state.mode !== 'live') return;
    const text = normalizeSubtitleText(readLiveText());
    const now = performance.now();
    if (!text) {
      if (state.text || state.liveCandidate) clearCaption();
      return;
    }
    if (text !== state.liveCandidate) {
      const extending = state.liveCandidate && (text.startsWith(state.liveCandidate) || state.liveCandidate.startsWith(text));
      if (!extending) state.liveFirstAt = now;
      state.liveCandidate = text;
      state.liveChangedAt = now;
    }
    if (state.text !== text) {
      state.text = text;
      state.translation = scheduler.get(text);
      state.failureAttempts = scheduler.failureCount(text);
      renderLines();
    }
    // Debounce rolling ASR words, but never starve a sentence that keeps growing.
    if (now - state.liveChangedAt >= LIVE_STABLE_MS || now - state.liveFirstAt >= LIVE_MAX_WAIT_MS) {
      const vt = Math.max(0, Number(state.video?.currentTime) || 0);
      const prev = state.liveRecorded.at(-1);
      if (prev && (text.startsWith(prev.text) || prev.text.startsWith(text)) && vt - prev.start < 12) {
        prev.text = text.length >= prev.text.length ? text : prev.text;
        prev.end = Math.max(prev.end, vt + 2);
      } else if (!prev || prev.text !== text) {
        if (prev && prev.end > vt && vt > prev.start) prev.end = vt;
        state.liveRecorded.push({ start: vt, end: vt + 2.5, text });
        if (state.liveRecorded.length > 5000) state.liveRecorded.shift();
      }
      scheduler.setLive(text);
      state.liveFirstAt = now;
    }
  }

  function observeLiveSource() {
    let target = null;
    if (state.platform === 'youtube') target = querySafe(YT_CONTAINER);
    else if (state.platform === 'bilibili') {
      target = querySafe('.bpx-player-subtitle-wrap, .bpx-player-subtitle-panel, .bilibili-player-video-subtitle');
    } else {
      const selectors = subtitleNativeCaptionSelectors(state.platform);
      target = selectors.map((selector) => querySafe(selector)).find(Boolean) || state.stage;
    }
    if (target === state.observerTarget) return;
    state.observer?.disconnect();
    state.observerTarget = target;
    if (!target) return;
    state.observer = new MutationObserver(tickLive);
    state.observer.observe(target, { childList: true, subtree: true, characterData: true });
    tickLive();
  }

  function startLiveTicker() {
    stopLiveTicker();
    state.ticker = setInterval(() => {
      if (document.hidden) return;
      // Native timelines are compared by the 600ms source poll and media/track events.
      tickLive();
    }, LIVE_TICK_MS);
    observeLiveSource();
    tickLive();
  }

  function stopLiveTicker() {
    clearInterval(state.ticker);
    state.ticker = 0;
    state.observer?.disconnect();
    state.observer = null;
    state.observerTarget = null;
  }

  /* ------------------------------ 视频事件 ------------------------------ */

  function bindVideoEvents(video) {
    if (!video || state.videoBound === video) return;
    unbindVideoEvents();
    const sync = () => {
      if (state.mode === 'timeline') renderAtCurrent();
      else tickLive();
    };
    const seek = () => {
      syncNativeTimeline();
      scheduler.seek(Number(video.currentTime) || 0, video.playbackRate);
      if (state.mode === 'live') clearCaption();
      sync();
      updateBrand();
    };
    const tracksChanged = () => syncNativeTimeline();
    const handlers = {
      pause: sync,
      play: sync,
      ratechange: sync,
      seeking: seek,
      seeked: seek,
      timeupdate: sync,
      loadedmetadata: () => { state.lastSourceCheck = 0; syncNativeTimeline(); },
      ended: clearCaption,
      emptied: () => { clearCaption(); state.lastSourceCheck = 0; },
    };
    for (const [event, handler] of Object.entries(handlers)) {
      video.addEventListener(event, handler, { passive: true });
    }
    state.videoBound = video;
    state.videoHandlers = handlers;
    state.tracksChanged = tracksChanged;
    for (const type of ['change', 'addtrack', 'removetrack']) video.textTracks?.addEventListener(type, tracksChanged);
    state.resizeObserver?.disconnect();
    if (typeof ResizeObserver === 'function') {
      state.resizeObserver = new ResizeObserver(scheduleGeometry);
      state.resizeObserver.observe(video);
    }
  }

  function unbindVideoEvents() {
    if (!state.videoBound || !state.videoHandlers) return;
    for (const [event, handler] of Object.entries(state.videoHandlers)) {
      state.videoBound.removeEventListener(event, handler);
    }
    for (const type of ['change', 'addtrack', 'removetrack']) {
      state.videoBound.textTracks?.removeEventListener(type, state.tracksChanged);
    }
    state.resizeObserver?.disconnect();
    state.videoBound = null;
    state.videoHandlers = null;
    state.tracksChanged = null;
  }

  /* ------------------------------ 启用 / 停用 ------------------------------ */

  function start() {
    if (state.destroyed) return;
    if (!state.supported) {
      const platform = detectPlatform();
      if (platform === 'none') return;
      state.platform = platform;
      state.supported = true;
    }
    ensureHost();
    bindBridge();
    injectNativeHideStyle();
    layoutSettings();
    renderLines();
    ensureStage();
    state.videoKey = videoKey();
    bindGlobalGeometry();
    state.mode = 'live';
    updateBrand();
    startLiveTicker();
    startLoop();
    void loadTimeline();
  }

  function stop() {
    state.loadToken++;
    state.brandOpen = false;
    syncControlState();
    stopLoop();
    stopLiveTicker();
    scheduler.stop();
    state.sourceLoading = false;
    state.langPending = false;
    if (state.bridgeHandler) window.removeEventListener('message', state.bridgeHandler);
    state.bridgeHandler = null;
    setBrandPop(false);
    if (state.brandOutsideHandler) {
      document.removeEventListener('pointerdown', state.brandOutsideHandler, true);
      state.brandOutsideHandler = null;
    }
    unbindVideoEvents();
    document.documentElement.classList.remove(NATIVE_HIDE_CLASS);
    state.nativeHideStage?.classList.remove(NATIVE_HIDE_CLASS);
    state.nativeHideStage?.removeAttribute('data-qy-sub-player');
    state.nativeHideStage = null;
    state.nativeTrack = null;
    state.nativeSnapshot = null;
    state.bridgeVideoKey = '';
    state.bridgeVideoIndex = -1;
    state.bridgePendingVideoChange = false;
    state.bridgeNative = false;
    state.bridgePending = false;
    state.bridgeOff = false;
    state.bridgeSnapshotReceived = false;
    state.bridgeTracks = [];
    removeNativeHideStyle();
    state.host?.remove();
    restoreStagePosition();
    state.host = null;
    state.lastControlsH = undefined;
    state.lastControlsCheck = 0;
    state.shadow = null;
    state.parts = null;
    state.video = null;
    state.stage = null;
    state.cues = [];
    state.liveRecorded = [];
    state.downloading = false;
    state.downloadToken++;
    state.liveCandidate = '';
    state.text = '';
    state.translation = '';
    state.mode = 'none';
    state.loaded = false;
    state.translating = false;
    state.translatedCount = 0;
    if (state.controlHost?.isConnected && !state.destroyed) bindGlobalGeometry();
    else unbindGlobalGeometry();
  }

  function enable(on) {
    if (state.destroyed) return state.enabled;
    const next = Boolean(on);
    if (next === state.enabled) {
      if (next) {
        layoutSettings();
        renderLines();
        syncGeometry();
      }
      return state.enabled;
    }
    state.enabled = next;
    if (next) {
      state.suppressAutoUntil = 0;
      start();
    } else {
      state.suppressAutoUntil = Date.now() + 5000;
      stop();
    }
    return state.enabled;
  }

  function toggle() {
    const next = !state.enabled;
    if (next) state.suppressAutoUntil = 0;
    else state.suppressAutoUntil = Date.now() + 5000;
    enable(next);
    try {
      api.onToggle?.(state.enabled);
    } catch {
      /* ignore */
    }
    return state.enabled;
  }

  function status() {
    return {
      enabled: state.enabled,
      supported: state.supported,
      platform: state.platform,
      mode: state.mode,
      cues: state.cues.length,
      translated: state.translatedCount,
    };
  }

  function refresh(config) {
    if (config) state.config = config;
    if (state.platform === 'none') {
      const platform = detectPlatform();
      if (platform !== 'none') {
        state.platform = platform;
        state.supported = true;
      }
    }
    if (!state.supported) return;
    const want = resolveIntentEnabled();
    if (want && !state.enabled) {
      state.suppressAutoUntil = 0;
      enable(true);
      return;
    }
    if (!want && state.enabled) {
      enable(false);
      return;
    }
    if (state.enabled) {
      if (state.configKey !== translationConfigKey()) {
        resetScheduler();
        state.translation = '';
        if (state.mode === 'timeline') {
          scheduler.seek(Number(state.video?.currentTime) || 0, state.video?.playbackRate);
          scheduler.setCues(state.cues);
          renderAtCurrent();
        } else scheduler.setLive(state.text);
      }
      layoutSettings();
      renderLines();
      ensureStage();
      syncGeometry();
      updateBrand();
    }
  }

  function destroy() {
    if (state.destroyed) return;
    state.enabled = false;
    state.destroyed = true;
    stop();
    state.controlHost?.remove();
    state.controlHost = null;
    state.controlButton = null;
    if (state.scanTimer) {
      clearTimeout(state.scanTimer);
      state.scanTimer = 0;
    }
    state.styledShadows = new WeakSet();
  }

  /* -------------------------------- 探测 -------------------------------- */

  function scanSupport() {
    if (state.destroyed) return;
    if (state.platform !== 'none') return;
    const platform = detectPlatform();
    if (platform === 'none') {
      state.scanMisses++;
      return;
    }
    state.platform = platform;
    state.supported = true;
    state.scanMisses = 0;
    if (state.enabled) {
      if (!state.host) start();
      return;
    }
    if (Date.now() < state.suppressAutoUntil) return;
    if (resolveIntentEnabled()) enable(true);
  }

  function scheduleScan(delay = SCAN_MS) {
    if (state.destroyed) return;
    state.scanTimer = setTimeout(() => {
      state.scanTimer = 0;
      scanSupport();
      if (state.destroyed) return;
      if (state.platform !== 'none') ensureControlButton();
      scheduleScan(state.platform !== 'none' || state.scanMisses <= 24 ? SCAN_MS : 8000);
    }, delay);
  }

  /* -------------------------------- 初始化 -------------------------------- */

  function bootModule() {
    if (state.destroyed || state.scanTimer || state.booted) return;
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', bootModule, { once: true });
      return;
    }
    state.booted = true;
    currentConfig();
    state.platform = detectPlatform();
    state.supported = state.platform !== 'none';
    if (state.supported) {
      ensureStage();
      ensureControlButton();
      if (state.controlHost) bindGlobalGeometry();
      if (resolveIntentEnabled()) enable(true);
    }
    scheduleScan();
  }

  bootModule();

  return { enable, toggle, status, refresh, destroy };
}
