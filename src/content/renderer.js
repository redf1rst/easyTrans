/**
 * 轻译 — 译文渲染
 *
 * DOM 约定：
 *   单元元素      data-qy-unit="<id>" data-qy-state="loading|done|error"
 *   译文节点      <span class="qy-tr" data-qy-for="<id>" lang="zh-CN">
 *   源文文本节点  <span class="qy-src">…</span>（首次出现译文时包裹，用于「仅译文 / 模糊」主题）
 *
 * 样式全部由 src/styles/content.css 提供（以 USER origin 注入，页面样式难以覆盖）。
 */

import { adjustReadableColor, blendOver, parseColor } from '../common/color.js';

/** 失败信息标准化（渲染器保持无额外依赖，便于单独注入测试） */
function describeError(error = {}) {
  const status = Number(error.status) || 0;
  const code = String(error.code || 'error').slice(0, 40) || 'error';
  const clean = (value, limit) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
  return {
    code,
    status,
    label: status ? `HTTP ${status}` : code,
    message: clean(error.message, 300) || '未知错误',
    detail: clean(error.detail, 600),
  };
}

const TRANSLATION_CLASS = 'qy-tr';
const SOURCE_CLASS = 'qy-src';

/**
 * 站点自带的浅色文字（如 Hacker News 的 #828282）会被译文继承，
 * 看起来「发灰、看不清」。这里推算实际背景色，对比度不足时适度加深/提亮。
 * 若中间祖先存在无法精确算色的实底背景图/渐变（非透明叠层），则放弃改写，避免把亮字误改成黑字。
 */
function hasOpaqueBackgroundImage(bgImage) {
  if (!bgImage || bgImage === 'none') return false;
  if (/\burl\(/i.test(bgImage)) return true;
  // 含低透明度 rgba(..., 0.0x / 0.1x) 的玻璃拟态叠层不算实底背景图，继续往下找真实底色
  const alphaMatches = [...bgImage.matchAll(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/gi)];
  if (alphaMatches.length && alphaMatches.every((m) => Number(m[1]) <= 0.25)) return false;
  return /gradient\(/i.test(bgImage);
}

function effectiveBackground(el) {
  const layers = [];
  let node = el;
  while (node && node.nodeType === 1 && layers.length < 24) {
    let cs = null;
    try {
      cs = getComputedStyle(node);
    } catch {
      cs = null;
    }
    if (cs) {
      const bg = parseColor(cs.backgroundColor);
      if (bg && bg.a > 0.02) {
        layers.push(bg);
        if (bg.a >= 0.98) break;
      }
      if (hasOpaqueBackgroundImage(cs.backgroundImage)) {
        return null;
      }
    }
    node = node.parentElement;
  }
  let base = { r: 255, g: 255, b: 255, a: 1 };
  for (let i = layers.length - 1; i >= 0; i -= 1) base = blendOver(layers[i], base);
  return base;
}

function applyReadableColor(node, el) {
  try {
    node.style.removeProperty('color');
    const bg = effectiveBackground(el);
    if (!bg) return;
    const fg = parseColor(getComputedStyle(node).color);
    if (!fg) return;
    const adjusted = adjustReadableColor(fg, bg);
    if (adjusted) node.style.color = adjusted;
  } catch {
    /* getComputedStyle 失败时保持原样 */
  }
}

export function createRenderer({ getTargetLang = () => 'zh-CN', onRetry = () => {} } = {}) {
  let mode = 'bilingual';
  let theme = 'underline';
  let doneCount = 0;
  let styleText = '';
  let active = false;
  const shadowRoots = new Map();
  const rendered = new Set();

  function registerRoot(scope) {
    if (!scope?.host || scope.host.closest('[data-qy-ui]')) return;
    if (!shadowRoots.has(scope)) {
      const style = document.createElement('style');
      style.setAttribute('data-qy-ui', '');
      // Document selectors cannot cross the shadow boundary. Mirror their
      // state on the host and scope the same stylesheet with :host().
      style.textContent = styleText.replace(/html((?:\[data-qy-[^\]]+\])+)/g, ':host($1)');
      scope.append(style);
      shadowRoots.set(scope, style);
    }
    syncHost(scope.host);
  }

  function syncHost(host) {
    if (active) {
      host.setAttribute('data-qy-page', mode === 'translationOnly' ? 'only' : 'bilingual');
      host.setAttribute('data-qy-theme', theme);
    } else {
      host.removeAttribute('data-qy-page');
      host.removeAttribute('data-qy-theme');
    }
  }

  function setStyleText(text) {
    styleText = String(text || '');
    for (const style of shadowRoots.values()) {
      style.textContent = styleText.replace(/html((?:\[data-qy-[^\]]+\])+)/g, ':host($1)');
    }
  }

  function root() {
    return document.documentElement;
  }

  function applyRootAttrs() {
    const html = root();
    html.setAttribute('data-qy-page', mode === 'translationOnly' ? 'only' : 'bilingual');
    html.setAttribute('data-qy-theme', theme);
    for (const scope of shadowRoots.keys()) syncHost(scope.host);
  }

  function findNode(el) {
    return el.querySelector(`:scope > .${TRANSLATION_CLASS}`);
  }

  function ensureNode(el, inline = false) {
    rendered.add(el);
    registerRoot(el.getRootNode());
    let node = findNode(el);
    if (!node) {
      node = document.createElement('span');
      node.className = TRANSLATION_CLASS;
      node.setAttribute('data-qy-for', el.getAttribute('data-qy-unit') || '');
      node.setAttribute('lang', getTargetLang());
      node.setAttribute('dir', 'auto');
      el.append(node);
    }
    node.classList.toggle('is-inline', Boolean(inline));
    return node;
  }

  function nodeClass(node, state) {
    return [
      TRANSLATION_CLASS,
      node.classList.contains('is-inline') ? 'is-inline' : '',
      state || '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  /**
   * 把整块源内容（文本 + 行内链接/加粗等）包进**一个** span.qy-src。
   * 这样「模糊原文」是整段均匀模糊，不会被链接或标点切成好几块；
   * 「仅译文」也能连同链接一起隐藏。
   */
  function wrapSourceText(el) {
    if (el.dataset.qyWrapped === '1') return;
    const translation = findNode(el);
    const nodes = [...el.childNodes].filter(
      (node) => node !== translation && !(node.nodeType === 1 && node.hasAttribute('data-qy-ui')),
    );
    if (!nodes.length) {
      el.dataset.qyWrapped = '1';
      return;
    }
    const span = document.createElement('span');
    span.className = SOURCE_CLASS;
    el.insertBefore(span, nodes[0]);
    for (const node of nodes) span.append(node);
    el.dataset.qyWrapped = '1';
  }

  function unwrapSourceText(el) {
    const wrapped = el.querySelectorAll(`.${SOURCE_CLASS}`);
    for (const span of wrapped) {
      const parent = span.parentNode;
      if (!parent) continue;
      while (span.firstChild) parent.insertBefore(span.firstChild, span);
      span.remove();
    }
    delete el.dataset.qyWrapped;
  }

  function setState(el, value) {
    el.setAttribute('data-qy-state', value);
  }

  const INLINE_OUT = new Map([
    ['a', 'a'],
    ['strong', 'strong'],
    ['b', 'b'],
    ['em', 'em'],
    ['i', 'i'],
    ['code', 'code'],
    ['mark', 'mark'],
    ['del', 'del'],
    ['s', 's'],
    ['ins', 'ins'],
    ['u', 'u'],
    ['small', 'small'],
    ['sup', 'sup'],
    ['sub', 'sub'],
    ['abbr', 'abbr'],
    ['cite', 'cite'],
    ['q', 'q'],
    ['kbd', 'kbd'],
    ['samp', 'samp'],
    ['var', 'var'],
    ['time', 'time'],
  ]);

  function safeHref(href) {
    const value = String(href || '').trim();
    if (!value) return '';
    try {
      const resolved = new URL(value, document.baseURI);
      return ['http:', 'https:', 'mailto:'].includes(resolved.protocol) ? value : '';
    } catch {
      return '';
    }
  }

  function buildInline(segment, text) {
    const tag = INLINE_OUT.get(segment.type) || 'span';
    const node = document.createElement(tag);
    if (segment.type === 'a') {
      const href = safeHref(segment.href);
      if (href) node.setAttribute('href', href);
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
    if (segment.title && (tag === 'abbr' || tag === 'time' || tag === 'a')) {
      node.setAttribute('title', segment.title);
    }
    node.textContent = text;
    return node;
  }

  /** 把译文里的 <qyN>…</qyN> 还原成对应的链接/加粗节点；标记不完整则返回 false 走纯文本 */
  function renderRich(node, text, segments) {
    const source = String(text || '');
    const marker = /<qy(\d+)>([\s\S]*?)<\/qy\1>/gi;
    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let matched = false;
    let match = marker.exec(source);
    while (match) {
      matched = true;
      const before = source.slice(lastIndex, match.index).replace(/<\/?qy\d+>/gi, '');
      if (before) fragment.append(document.createTextNode(before));
      const index = Number(match[1]);
      const segment = Array.isArray(segments) ? segments[index] : null;
      const inner = match[2].replace(/<\/?qy\d+>/gi, '');
      if (segment && segment.type !== 'text') {
        const inline = buildInline(segment, inner);
        if (segment.type === 'a') inline.dataset.qySegment = String(index);
        fragment.append(inline);
      } else fragment.append(document.createTextNode(inner));
      lastIndex = marker.lastIndex;
      match = marker.exec(source);
    }
    if (!matched) return false;
    const tail = source.slice(lastIndex).replace(/<\/?qy\d+>/gi, '');
    if (tail) fragment.append(document.createTextNode(tail));
    node.replaceChildren(fragment);
    return true;
  }

  function restoreMissingLinks(node, segments) {
    const remaining = new Map();
    for (const link of node.querySelectorAll('a[data-qy-segment]')) {
      const index = Number(link.dataset.qySegment);
      remaining.set(index, true);
      link.removeAttribute('data-qy-segment');
    }
    for (const [index, segment] of segments.entries()) {
      if (segment.type !== 'a' || !safeHref(segment.href) || remaining.has(index)) continue;
      // Domains and other unchanged labels can be located without guessing
      // which translated words correspond to an omitted marker.
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let found = null;
      while (walker.nextNode()) {
        const textNode = walker.currentNode;
        if (!textNode.parentElement?.closest('a') && segment.text && textNode.data.includes(segment.text)) {
          found = textNode;
          break;
        }
      }
      if (found) {
        const start = found.data.indexOf(segment.text);
        const tail = found.splitText(start);
        tail.splitText(segment.text.length);
        tail.replaceWith(buildInline(segment, segment.text));
      } else {
        // If even the label was translated or dropped, keep an explicit
        // original-label link instead of inventing a translated association.
        node.append(document.createTextNode(' '), buildInline(segment, segment.text));
      }
    }
  }

  function showLoading(el, id, inline = false) {
    if (!el.isConnected) return;
    el.setAttribute('data-qy-unit', id);
    setState(el, 'loading');
    const node = ensureNode(el, inline);
    node.className = nodeClass(node, 'is-loading');
    // 不在正文里插入骨架屏：译文未到前不占任何高度，避免段落下方出现空白栏
    node.replaceChildren();
  }

  function showTranslation(el, id, text, inline = false, segments = null) {
    if (!el.isConnected) return;
    el.setAttribute('data-qy-unit', id);
    setState(el, 'done');
    const node = ensureNode(el, inline);
    node.className = nodeClass(node, '');
    node.replaceChildren();
    node.textContent = String(text ?? '');
    if (!node.textContent.trim()) {
      node.textContent = '';
      node.remove();
      el.setAttribute('data-qy-state', 'empty');
      return;
    }
    if (Array.isArray(segments) && segments.length) {
      if (!renderRich(node, text, segments)) {
        node.textContent = String(text ?? '').replace(/<\/?qy\d+>/gi, '');
      }
      restoreMissingLinks(node, segments);
    } else {
      node.textContent = String(text ?? '').replace(/<\/?qy\d+>/gi, '');
    }
    applyReadableColor(node, el);
    wrapSourceText(el);
    doneCount++;
  }

  function showError(el, id, message, inline = false, info = {}) {
    if (!el.isConnected) return;
    el.setAttribute('data-qy-unit', id);
    setState(el, 'error');
    const node = ensureNode(el, inline);
    node.className = nodeClass(node, 'is-error');
    node.replaceChildren();

    const error = describeError({ message, ...info });

    const label = document.createElement('span');
    label.className = 'qy-tr__error-label';
    label.textContent = '翻译失败';

    const code = document.createElement('span');
    code.className = 'qy-tr__error-code';
    code.textContent = error.label;

    const detail = document.createElement('span');
    detail.className = 'qy-tr__error-message';
    detail.textContent = error.message.slice(0, 160);

    const toggle = document.createElement('span');
    toggle.className = 'qy-tr__error-toggle';
    toggle.setAttribute('role', 'button');
    toggle.setAttribute('tabindex', '0');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.textContent = '详情';

    const panel = document.createElement('span');
    panel.className = 'qy-tr__error-panel';
    panel.hidden = true;

    const rows = [
      ['错误码', error.code],
      ['HTTP 状态', error.status ? String(error.status) : '—'],
      ['错误详情', error.detail || '供应商未返回更具体的说明'],
      ['发生时间', new Date().toLocaleString('zh-CN', { hour12: false })],
    ];
    for (const [key, value] of rows) {
      const row = document.createElement('span');
      row.className = 'qy-tr__error-row';
      const keyNode = document.createElement('span');
      keyNode.className = 'qy-tr__error-key';
      keyNode.textContent = key;
      const valueNode = document.createElement('span');
      valueNode.className = 'qy-tr__error-val';
      valueNode.textContent = value;
      row.append(keyNode, valueNode);
      panel.append(row);
    }

    const togglePanel = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const open = panel.hidden;
      panel.hidden = !open;
      toggle.textContent = open ? '收起' : '详情';
      toggle.setAttribute('aria-expanded', String(open));
    };
    toggle.addEventListener('click', togglePanel);
    toggle.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') togglePanel(event);
    });

    const retryBtn = document.createElement('span');
    retryBtn.className = 'qy-tr__retry';
    retryBtn.setAttribute('role', 'button');
    retryBtn.setAttribute('tabindex', '0');
    retryBtn.textContent = '重试';
    const trigger = (event) => {
      event.preventDefault();
      event.stopPropagation();
      onRetry(el, id);
    };
    retryBtn.addEventListener('click', trigger);
    retryBtn.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') trigger(event);
    });

    node.append(label, code, detail, toggle, retryBtn, panel);
  }

  function reset(el) {
    if (!el) return;
    const node = findNode(el);
    node?.remove();
    if (el.dataset.qyWrapped === '1') unwrapSourceText(el);
    el.removeAttribute('data-qy-unit');
    el.removeAttribute('data-qy-state');
    rendered.delete(el);
  }

  function clearAll() {
    for (const scope of shadowRoots.keys()) {
      for (const el of scope.querySelectorAll('[data-qy-unit]')) rendered.add(el);
    }
    for (const el of new Set([...rendered, ...document.querySelectorAll('[data-qy-unit]')])) reset(el);
    for (const [scope, style] of shadowRoots) {
      style.remove();
      scope.host.removeAttribute('data-qy-page');
      scope.host.removeAttribute('data-qy-theme');
    }
    shadowRoots.clear();
    doneCount = 0;
  }

  function setMode(nextMode) {
    if (!nextMode) return;
    mode = nextMode;
    applyRootAttrs();
  }

  function setTheme(nextTheme) {
    if (!nextTheme) return;
    theme = nextTheme;
    applyRootAttrs();
  }

  function setActive(value) {
    active = Boolean(value);
    for (const scope of shadowRoots.keys()) syncHost(scope.host);
    if (active) {
      applyRootAttrs();
      root().setAttribute('data-qy-running', '1');
    } else {
      root().removeAttribute('data-qy-running');
      root().removeAttribute('data-qy-page');
    }
  }

  return {
    registerRoot,
    setStyleText,
    showLoading,
    showTranslation,
    showError,
    reset,
    clearAll,
    setMode,
    setTheme,
    setActive,
    get doneCount() {
      return doneCount;
    },
    get mode() {
      return mode;
    },
    get theme() {
      return theme;
    },
  };
}
