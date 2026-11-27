/**
 * 轻译 — 划词翻译气泡
 *
 * 职责：监听页面选区 → 小胶囊按钮（trigger='button'）或直接翻译（trigger='auto'）
 *       → 在选区附近显示译文面板（原文可选、复制、重试、关闭、目标语言标签）。
 *
 * 结构：所有 UI 位于 Shadow Host `#qy-ui-selection` 内，样式由 selection.css 注入，
 *       不污染页面样式；面板/按钮均为 position:fixed，跟随视口滚动重新定位。
 * 约束：接口已在 SPEC §10.1 冻结；忽略扩展自身 UI、输入框、contenteditable、代码块；
 *       请求竞态用 token 丢弃过期响应；任何异常都不打断页面。
 */

import { DEFAULT_SETTINGS } from '../common/constants.js';
import { copyText } from '../common/dom-ui.js';
import { iconHtml } from '../common/icons.js';
import { hasTranslatableText, languageNativeName } from '../common/lang.js';
import { clamp, debounce, normalizeWhitespace } from '../common/utils.js';

const HOST_ID = 'qy-ui-selection';
const STYLE_FILE = 'src/content/selection.css';
const Z_INDEX = 2147483646;
const CHECK_DELAY = 120; // selectionchange 防抖
const GAP = 9; // 面板/按钮与选区的间距
const SAFE = 8; // 视口安全边距

/** 这些区域内不触发划词（自身 UI / 表单 / 代码块） */
const IGNORE_SELECTOR = [
  `#${HOST_ID}`,
  '#qy-ui',
  '#qy-ui-subtitle',
  '[data-qy-ui]',
  'input',
  'textarea',
  'select',
  'pre',
  'code',
  'kbd',
  'samp',
  'var',
  '[contenteditable]:not([contenteditable="false"])',
].join(',');

export function initSelectionTranslation({
  getConfig,
  getContext,
  translateText,
  translateTexts,
  isTopFrame,
} = {}) {
  // 保留全部依赖，方便调试与后续扩展（如把上下文透传给翻译接口）
  const api = {
    getConfig,
    getContext,
    translateText,
    translateTexts,
    isTopFrame: Boolean(isTopFrame),
  };

  const state = {
    config: null,
    host: null,
    shadow: null,
    stylesReady: false,
    stylePromise: null,
    styleShadow: null,
    button: null,
    panel: null,
    parts: null,
    /** @type {{text:string,bounds:DOMRect|object,anchor:DOMRect|object,range:Range|null}|null} */
    selection: null,
    /** @type {{text:string,translation:string,status:'loading'|'done'|'error',error:string}|null} */
    request: null,
    token: 0,
    copyTimer: 0,
    viewportRaf: 0,
    destroyed: false,
  };

  /* ------------------------------ 配置读取 ------------------------------ */

  function currentConfig() {
    try {
      const config = api.getConfig?.();
      if (config) state.config = config;
    } catch {
      /* 配置尚未就绪时沿用缓存 */
    }
    return state.config;
  }

  function selectionSettings() {
    const config = currentConfig();
    return { ...DEFAULT_SETTINGS.selection, ...(config?.settings?.selection || {}) };
  }

  function isEnabled() {
    return selectionSettings().enabled !== false;
  }

  function maxChars() {
    const value = Number(selectionSettings().maxChars);
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_SETTINGS.selection.maxChars;
  }

  function showOriginal() {
    return selectionSettings().showOriginal !== false;
  }

  function triggerMode() {
    return selectionSettings().trigger === 'auto' ? 'auto' : 'button';
  }

  function targetLang() {
    const config = currentConfig();
    return selectionSettings().targetLang || config?.settings?.targetLang || 'zh-CN';
  }

  function targetLangLabel() {
    const code = targetLang();
    const name = languageNativeName(code);
    return name && name !== code ? name : code;
  }

  /* ------------------------------ 样式注入 ------------------------------ */

  function styleUrl() {
    try {
      const url = globalThis.chrome?.runtime?.getURL?.(STYLE_FILE);
      if (url) return url;
    } catch {
      /* 非扩展环境 */
    }
    try {
      return new URL('selection.css', import.meta.url).href;
    } catch {
      return STYLE_FILE;
    }
  }

  /** 注入 selection.css：fetch + CSSStyleSheet；失败回退 <link> / <style>。返回就绪 Promise */
  function ensureStyles() {
    if (state.stylesReady) return Promise.resolve();
    if (!state.shadow) return Promise.resolve();
    if (state.stylePromise && state.styleShadow === state.shadow) return state.stylePromise;
    const shadow = state.shadow;
    const url = styleUrl();
    state.styleShadow = shadow;
    state.stylePromise = (async () => {
      let css = '';
      try {
        const response = await fetch(url, { cache: 'force-cache' });
        if (response.ok) css = await response.text();
      } catch {
        css = '';
      }
      if (state.destroyed || state.shadow !== shadow) return;

      if (!css) {
        // 兜底：直接 <link>（扩展内 web_accessible_resources 可访问）
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = url;
        shadow.prepend(link);
      } else {
        try {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(css);
          shadow.adoptedStyleSheets = [sheet];
        } catch {
          // 旧内核 / 被禁用构造式样式表时回退 <style>（mock 预览同样可用）
          const style = document.createElement('style');
          style.textContent = css;
          shadow.prepend(style);
        }
      }
      state.stylesReady = true;
      state.styleShadow = shadow;
      // 样式到位后重新量一次尺寸（首帧可能在无样式状态下测量过）
      repositionAll();
    })();
    return state.stylePromise;
  }

  /* ------------------------------- Shadow Host ------------------------------- */

  function applyAppearance() {
    if (!state.host) return;
    const config = currentConfig();
    state.host.dataset.theme = config?.settings?.uiTheme || 'auto';
    state.host.dataset.motion = config?.settings?.motion === false ? 'off' : 'on';
  }

  function ensureHost() {
    if (state.host?.isConnected) return state.host;
    let host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      host.setAttribute('data-qy-ui', '');
      host.setAttribute('aria-live', 'polite');
      (document.body || document.documentElement).append(host);
    }
    // 页面重建 / 宿主被移除：旧节点全部作废，重新创建按钮与面板
    if (state.host !== host) {
      state.button = null;
      state.panel = null;
      state.parts = null;
      state.stylesReady = false;
      state.stylePromise = null;
      state.styleShadow = null;
    }
    // 0×0 的 fixed 容器：子元素 fixed 定位相对视口，且不拦截页面滚动/点击
    host.style.cssText =
      'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:' + Z_INDEX + ';';
    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    state.host = host;
    state.shadow = shadow;
    applyAppearance();
    void ensureStyles();
    return host;
  }

  /* ------------------------------- 选区读取 ------------------------------- */

  function elementOf(node) {
    if (!node) return null;
    return node.nodeType === 1 ? node : node.parentElement || null;
  }

  function isIgnored(element) {
    if (!element || typeof element.closest !== 'function') return false;
    try {
      return Boolean(element.closest(IGNORE_SELECTOR));
    } catch {
      return false;
    }
  }

  /** 读取当前有效选区；无效时返回 null（不弹任何东西） */
  function readSelection() {
    if (state.destroyed) return null;
    if (document.visibilityState === 'hidden' || document.hidden) return null;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;

    let range;
    try {
      range = selection.getRangeAt(0);
    } catch {
      return null;
    }
    if (isIgnored(elementOf(range.startContainer)) || isIgnored(elementOf(range.endContainer))) {
      return null;
    }

    let text = '';
    try {
      text = selection.toString();
    } catch {
      text = '';
    }
    // 跨块折叠空白（换行/制表/全角空格 → 单空格）
    text = normalizeWhitespace(text);
    if (!text) return null;
    if (text.length > maxChars()) return null;
    if (!hasTranslatableText(text)) return null;

    let bounds = null;
    let anchor = null;
    try {
      bounds = range.getBoundingClientRect();
      const rects = range.getClientRects();
      anchor = rects.length ? rects[rects.length - 1] : bounds;
    } catch {
      return null;
    }
    if (!bounds || (!bounds.width && !bounds.height)) return null;

    return { text, bounds, anchor, range: range.cloneRange() };
  }

  /** 实时矩形（滚动/重排后 Range 的矩形会更新） */
  function liveBounds() {
    const saved = state.selection;
    if (saved?.range) {
      try {
        if (saved.range.startContainer?.isConnected) {
          const rect = saved.range.getBoundingClientRect();
          if (rect.width || rect.height) return rect;
        }
      } catch {
        /* Range 失效（页面重排）时回退到缓存矩形 */
      }
    }
    if (saved?.bounds) return saved.bounds;
    return { left: window.innerWidth / 2, right: window.innerWidth / 2, top: 140, bottom: 140, width: 0 };
  }

  function liveAnchor() {
    const saved = state.selection;
    if (saved?.range) {
      try {
        const rects = saved.range.getClientRects();
        if (rects.length) return rects[rects.length - 1];
      } catch {
        /* ignore */
      }
    }
    return saved?.anchor || liveBounds();
  }

  /* -------------------------------- 胶囊按钮 -------------------------------- */

  function isButtonVisible() {
    return Boolean(state.button && !state.button.hidden);
  }

  function ensureButton() {
    if (state.button) return state.button;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'qy-sel-btn';
    button.setAttribute('aria-label', '翻译选中的文字');
    button.innerHTML = `${iconHtml('translate', 'qy-sel-btn__icon')}<span>翻译</span>`;
    // 按下时阻止默认行为，避免点击按钮清空页面选区
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const text = state.selection?.text || '';
      if (!text) {
        void translateSelection();
        return;
      }
      void runTranslation(text);
    });
    state.shadow.append(button);
    state.button = button;
    return button;
  }

  function hideButton() {
    if (state.button && !state.button.hidden) state.button.hidden = true;
  }

  /**
   * 胶囊位置：
   *   - 单行选区：贴在选区末端上方（上方不够则翻到下方）；
   *   - 多行选区：贴在末行右端、底部对齐末行，避免胶囊压住选区本身的文字。
   */
  function buttonPlacement(width, height) {
    const anchor = liveAnchor(); // 最后一行
    const bounds = liveBounds(); // 整个选区
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const anchorRight = Number(anchor.right ?? anchor.left ?? vw / 2);
    const anchorTop = Number(anchor.top ?? 0);
    const anchorBottom = Number(anchor.bottom ?? anchorTop);
    const anchorHeight = Math.max(1, Number(anchor.height ?? 20));
    const boundsTop = Number(bounds.top ?? anchorTop);
    const boundsBottom = Number(bounds.bottom ?? anchorBottom);
    const clampTop = (value) => clamp(value, SAFE, Math.max(SAFE, vh - height - SAFE));
    const clampLeft = (value) => clamp(value, SAFE, Math.max(SAFE, vw - width - SAFE));

    if (boundsBottom - boundsTop > anchorHeight * 1.5) {
      if (anchorRight + GAP + width + SAFE <= vw) {
        return { left: anchorRight + GAP, top: clampTop(anchorBottom - height) };
      }
      let top = boundsBottom + GAP;
      if (top + height > vh - SAFE) top = boundsTop - height - GAP;
      return { left: clampLeft(anchorRight - width), top: clampTop(top) };
    }

    // 单行：末端上方
    let top = anchorTop - height - GAP;
    if (top < SAFE) top = anchorBottom + GAP;
    return { left: clampLeft(anchorRight - width / 2), top: clampTop(top) };
  }

  async function showButton() {
    if (!isEnabled()) return;
    ensureHost();
    await ensureStyles();
    if (state.destroyed || !isEnabled()) return;
    const button = ensureButton();
    button.hidden = false;
    button.style.visibility = 'hidden';
    // 先归零以测量真实尺寸
    button.style.left = '0px';
    button.style.top = '0px';
    const placement = buttonPlacement(button.offsetWidth || 64, button.offsetHeight || 30);
    button.style.left = `${Math.round(placement.left)}px`;
    button.style.top = `${Math.round(placement.top)}px`;
    button.style.visibility = '';
  }

  /* -------------------------------- 结果面板 -------------------------------- */

  function ensurePanel() {
    if (state.panel) return state.panel;
    if (!state.shadow) return null;
    const panel = document.createElement('div');
    panel.className = 'qy-sel-panel';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '划词翻译结果');
    panel.innerHTML = `
      <div class="qy-sel-head">
        <span class="qy-sel-brand">${iconHtml('logo', 'qy-sel-brand__icon')}<span>划词翻译</span></span>
        <span class="qy-sel-lang"></span>
        <button type="button" class="qy-sel-iconbtn qy-sel-close" aria-label="关闭">${iconHtml(
          'x',
          'qy-sel-icon',
        )}</button>
      </div>
      <div class="qy-sel-body"></div>
      <div class="qy-sel-foot">
        <button type="button" class="qy-sel-act qy-sel-copy">${iconHtml(
          'copy',
          'qy-sel-act__icon',
        )}<span>复制</span></button>
        <button type="button" class="qy-sel-act qy-sel-retry">${iconHtml(
          'refresh',
          'qy-sel-act__icon',
        )}<span>重试</span></button>
        <span class="qy-sel-meta"></span>
      </div>`;

    const parts = {
      body: panel.querySelector('.qy-sel-body'),
      lang: panel.querySelector('.qy-sel-lang'),
      meta: panel.querySelector('.qy-sel-meta'),
      close: panel.querySelector('.qy-sel-close'),
      copy: panel.querySelector('.qy-sel-copy'),
      retry: panel.querySelector('.qy-sel-retry'),
    };

    parts.close.addEventListener('click', () => closeAll());
    parts.copy.addEventListener('click', async () => {
      const value = state.request?.translation || '';
      if (!value) return;
      const ok = await copyText(value);
      if (!ok) return;
      flashCopyLabel(parts.copy);
    });
    parts.retry.addEventListener('click', () => {
      const text = state.request?.text;
      if (text) void runTranslation(text);
    });

    state.shadow.append(panel);
    state.panel = panel;
    state.parts = parts;
    return panel;
  }

  function flashCopyLabel(button) {
    const label = button.querySelector('span');
    if (!label) return;
    clearTimeout(state.copyTimer);
    button.classList.add('is-ok');
    label.textContent = '已复制';
    state.copyTimer = setTimeout(() => {
      if (!button.isConnected) return;
      button.classList.remove('is-ok');
      label.textContent = '复制';
    }, 1400);
  }

  function renderPanel() {
    ensurePanel();
    if (!state.parts) return;
    const { body, lang, meta, copy, retry } = state.parts;
    const request = state.request;
    lang.textContent = targetLangLabel();
    lang.title = `目标语言：${targetLangLabel()}`;
    copy.disabled = !request?.translation;
    retry.disabled = request?.status === 'loading';
    meta.textContent = request?.text ? `${request.text.length} 字` : '';

    body.replaceChildren();
    if (!request) return;

    if (request.status === 'loading') {
      const skeleton = document.createElement('div');
      skeleton.className = 'qy-sel-skel';
      for (const width of ['100%', '88%', '62%']) {
        const bar = document.createElement('span');
        bar.style.width = width;
        skeleton.append(bar);
      }
      body.append(skeleton);
      return;
    }

    if (request.status === 'error') {
      const error = document.createElement('div');
      error.className = 'qy-sel-error';
      error.innerHTML = iconHtml('alert-circle', 'qy-sel-error__icon');
      const text = document.createElement('span');
      text.className = 'qy-sel-error__text';
      text.textContent = request.error || '翻译失败，请稍后重试';
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'qy-sel-error__retry';
      retryBtn.textContent = '重试';
      retryBtn.addEventListener('click', () => {
        if (request.text) void runTranslation(request.text);
      });
      error.append(text, retryBtn);
      body.append(error);
      return;
    }

    if (showOriginal()) {
      const original = document.createElement('div');
      original.className = 'qy-sel-orig';
      original.textContent = request.text;
      body.append(original);
    }
    const translated = document.createElement('div');
    translated.className = 'qy-sel-tr';
    translated.textContent = request.translation;
    body.append(translated);
  }

  /** 面板放在选区上方；上方空间不足翻到下方；水平居中并 clamp 在视口内 */
  function placePanel() {
    const panel = state.panel;
    if (!panel || panel.hidden) return;
    const bounds = liveBounds();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    if (!width || !height) return;

    const top0 = Number(bounds.top ?? 0);
    const bottom0 = Number(bounds.bottom ?? top0);
    const left0 = Number(bounds.left ?? vw / 2);
    const width0 = Number(bounds.width ?? 0);

    let top = top0 - GAP - height;
    if (top < SAFE) {
      const below = bottom0 + GAP;
      top = below + height <= vh - SAFE ? below : vh - height - SAFE;
    }
    top = clamp(top, SAFE, Math.max(SAFE, vh - height - SAFE));
    let left = left0 + width0 / 2 - width / 2;
    left = clamp(left, SAFE, Math.max(SAFE, vw - width - SAFE));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    panel.dataset.place = top + height <= top0 ? 'above' : 'below';
  }

  function showPanel() {
    ensureHost();
    const panel = ensurePanel();
    panel.hidden = false;
    panel.style.visibility = 'hidden';
    placePanel();
    panel.style.visibility = '';
  }

  function closeAll() {
    state.token++; // 让进行中的请求作废
    state.request = null;
    state.selection = null;
    hideButton();
    if (state.panel) {
      state.panel.hidden = true;
      state.parts?.body.replaceChildren();
    }
  }

  /* -------------------------------- 翻译流程 -------------------------------- */

  async function runTranslation(text) {
    const value = normalizeWhitespace(text);
    if (!value || state.destroyed || !isEnabled()) return;

    const token = ++state.token;
    state.request = { text: value, translation: '', status: 'loading', error: '' };
    ensureHost();
    hideButton();

    // 样式就绪后再显示，避免首帧无样式闪烁
    await ensureStyles();
    if (token !== state.token || state.destroyed) return;

    renderPanel();
    showPanel();

    try {
      const result = await api.translateText?.(value, { targetLang: targetLang() });
      if (token !== state.token) return; // 旧请求不覆盖新面板
      const translated = typeof result === 'string' ? result.trim() : '';
      if (!translated) throw new Error('没有收到译文');
      state.request = { text: value, translation: translated, status: 'done', error: '' };
      renderPanel();
      placePanel();
    } catch (error) {
      if (token !== state.token) return;
      const reason = String(error?.message || '翻译失败，请稍后重试').slice(0, 120);
      state.request = { text: value, translation: '', status: 'error', error: reason };
      renderPanel();
      placePanel();
    }
  }

  /** 对外：快捷键 Alt+Q 会传入 text；不传则读当前选区；无选区静默 */
  async function translateSelection(text) {
    if (state.destroyed || !isEnabled()) return;
    const explicit = typeof text === 'string' ? normalizeWhitespace(text) : '';
    if (explicit) {
      const found = readSelection();
      if (found) state.selection = found;
      const clipped = explicit.slice(0, maxChars());
      if (!clipped) return;
      await runTranslation(clipped);
      return;
    }
    const found = readSelection();
    if (!found) return;
    state.selection = found;
    await runTranslation(found.text);
  }

  /* -------------------------------- 事件绑定 -------------------------------- */

  const check = debounce(() => {
    if (state.destroyed) return;
    if (!isEnabled()) {
      closeAll();
      return;
    }
    const found = readSelection();
    if (!found) {
      hideButton();
      return;
    }
    // 已经是同一个面板的内容 → 保持现状（避免 selectionchange 反复触发）
    if (
      state.request &&
      state.panel &&
      !state.panel.hidden &&
      state.request.text === found.text &&
      state.request.status !== 'error'
    ) {
      state.selection = found;
      return;
    }
    state.selection = found;
    if (state.panel && !state.panel.hidden) {
      // 选区换了一段文字 → 关掉旧面板（新选择重新走按钮/自动流程）
      state.token++;
      state.request = null;
      state.panel.hidden = true;
      state.parts?.body.replaceChildren();
    }
    if (triggerMode() === 'auto') {
      hideButton();
      void runTranslation(found.text);
      return;
    }
    void showButton();
  }, CHECK_DELAY);

  function isEventInsideHost(event) {
    if (!state.host) return false;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    return path.includes(state.host) || event.target === state.host;
  }

  function onMouseUp(event) {
    if (isEventInsideHost(event)) return;
    check();
  }

  function onSelectionChange() {
    check();
  }

  function onKeyDown(event) {
    if (event.key !== 'Escape' && event.key !== 'Esc') return;
    if (!isButtonVisible() && !(state.panel && !state.panel.hidden)) return;
    closeAll();
  }

  function onDocumentMouseDown(event) {
    if (!isButtonVisible() && !(state.panel && !state.panel.hidden)) return;
    if (isEventInsideHost(event)) return;
    closeAll();
  }

  function onViewportChange() {
    if (state.viewportRaf) return;
    state.viewportRaf = requestAnimationFrame(() => {
      state.viewportRaf = 0;
      if (state.destroyed) return;
      repositionAll();
    });
  }

  /** 只重算按钮位置（不重建 DOM，避免动画重放） */
  function positionButton() {
    const button = state.button;
    if (!button || button.hidden) return;
    const placement = buttonPlacement(button.offsetWidth || 64, button.offsetHeight || 30);
    button.style.left = `${Math.round(placement.left)}px`;
    button.style.top = `${Math.round(placement.top)}px`;
  }

  function repositionAll() {
    if (isButtonVisible()) positionButton();
    if (state.panel && !state.panel.hidden) placePanel();
  }

  function bindEvents() {
    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('mousedown', onDocumentMouseDown, true);
    window.addEventListener('scroll', onViewportChange, { capture: true, passive: true });
    window.addEventListener('resize', onViewportChange, { passive: true });
  }

  function unbindEvents() {
    document.removeEventListener('mouseup', onMouseUp, true);
    document.removeEventListener('selectionchange', onSelectionChange);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('mousedown', onDocumentMouseDown, true);
    window.removeEventListener('scroll', onViewportChange, { capture: true });
    window.removeEventListener('resize', onViewportChange);
  }

  /* -------------------------------- 对外 API -------------------------------- */

  function refresh(config) {
    if (config) state.config = config;
    applyAppearance();
    if (!isEnabled()) {
      closeAll();
      return;
    }
    if (state.panel && !state.panel.hidden) {
      renderPanel();
      placePanel();
    }
  }

  function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    closeAll();
    check.cancel?.();
    unbindEvents();
    if (state.viewportRaf) cancelAnimationFrame(state.viewportRaf);
    state.viewportRaf = 0;
    clearTimeout(state.copyTimer);
    state.host?.remove();
    state.host = null;
    state.shadow = null;
    state.button = null;
    state.panel = null;
    state.parts = null;
    state.stylesReady = false;
    state.stylePromise = null;
    state.styleShadow = null;
  }

  bindEvents();

  return { translateSelection, refresh, destroy };
}
