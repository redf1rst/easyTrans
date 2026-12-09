/**
 * 轻译 — 页面文本块识别
 *
 * 策略：只把「内部没有其它块级元素」的块级容器当作翻译单元（p / li / h1-6 /
 * td / blockquote / 只含行内元素的 div…），用 innerText 取可见文本。
 * 这样一段话里的 <a>、<strong>、<code> 不会被拆成多条，链接也不会丢。
 */

import { SKIP_TAGS, SKIP_SELECTORS } from '../common/constants.js';
import { hashString, normalizeWhitespace } from '../common/utils.js';

/** 这些标签默认按块级处理 */
const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BODY',
  'CAPTION',
  'CENTER',
  'DD',
  'DETAILS',
  'DIALOG',
  'DIR',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HGROUP',
  'HR',
  'LEGEND',
  'LI',
  'MAIN',
  'MENU',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'SUMMARY',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TR',
  'UL',
]);

/** 这些标签按行内处理，不单独成块 */
const INLINE_TAGS = new Set([
  'A',
  'ABBR',
  'ACRONYM',
  'B',
  'BDI',
  'BDO',
  'BIG',
  'BR',
  'BUTTON',
  'CITE',
  'CODE',
  'DATA',
  'DEL',
  'DFN',
  'EM',
  'FONT',
  'I',
  'IMG',
  'INPUT',
  'INS',
  'KBD',
  'LABEL',
  'MARK',
  'METER',
  'NOBR',
  'OUTPUT',
  'PICTURE',
  'PROGRESS',
  'Q',
  'RUBY',
  'S',
  'SAMP',
  'SELECT',
  'SMALL',
  'SPAN',
  'STRIKE',
  'STRONG',
  'SUB',
  'SUP',
  'TEXTAREA',
  'TIME',
  'TT',
  'U',
  'VAR',
  'WBR',
]);

const SKIP_SELECTOR_TEXT = [
  ...SKIP_SELECTORS,
  '[translate="no"]',
  '[data-qy-exclude]',
  '[hidden]',
  '.sr-only',
  '.visually-hidden',
  '.screen-reader-text',
  '.screen-reader-only',
  '.a11y-hidden',
].join(',');

function isBlockLike(el) {
  const tag = el.tagName;
  if (BLOCK_TAGS.has(tag)) return true;
  if (INLINE_TAGS.has(tag)) return false;
  let display = '';
  try {
    display = getComputedStyle(el).display;
  } catch {
    display = '';
  }
  if (!display || display === 'none') return true;
  return display !== 'inline' && display !== 'contents' && !display.startsWith('inline');
}

function isDisplayNone(el) {
  if (!el.isConnected || el.hidden) return true;
  try {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return true;
  } catch {
    /* ignore */
  }
  return false;
}

/** flex / grid 容器是否按「行」排布（行内加一行会撑高整行，风险更高） */
function isRowLayout(el) {
  if (!el) return false;
  try {
    const style = getComputedStyle(el);
    const display = style.display || '';
    if (!display.includes('flex') && !display.includes('grid')) return false;
    if (display.includes('grid')) return true;
    return style.flexDirection !== 'column' && style.flexDirection !== 'column-reverse';
  } catch {
    return false;
  }
}

/** 元素内部是否承载可点击控件（导航项、按钮组、标签栏） */
function containsControl(el) {
  if (!el) return false;
  try {
    if (el.matches('a, button, [role="button"], [role="link"], [role="tab"], [role="menuitem"]')) return true;
    return Boolean(el.querySelector('a, button, [role="button"], [role="link"], [role="tab"], [role="menuitem"]'));
  } catch {
    return false;
  }
}

/** 元素是否只占一行（单行标签插译文才会改变行高） */
function isSingleLineBox(el) {
  try {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const fontSize = parseFloat(style.fontSize) || 14;
    const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.4;
    return rect.height <= lineHeight * 1.7;
  } catch {
    return false;
  }
}

/**
 * 是否值得送翻译：图标字体（私用区码位）、纯符号、纯数字块都没有翻译价值，
 * 送去只会浪费 token 并把译文插进图标位置。
 */
function hasTranslatableText(text) {
  const cleaned = String(text || '').replace(/[\uE000-\uF8FF]/g, '');
  const letters = cleaned.match(/\p{L}/gu);
  return Boolean(letters && letters.length >= 2);
}

const FLEX_CACHE = new WeakMap();

/** flex / grid 容器（缓存，避免同一元素重复读布局） */
function isFlexLike(el) {
  if (!el || el.nodeType !== 1) return false;
  if (FLEX_CACHE.has(el)) return FLEX_CACHE.get(el);
  let result = false;
  try {
    const display = getComputedStyle(el).display || '';
    result = display.includes('flex') || display.includes('grid');
  } catch {
    result = false;
  }
  FLEX_CACHE.set(el, result);
  return result;
}

/** 提取一个块的可见文本（innerText 会排除 display:none 子树） */
export function extractUnitText(el) {
  let raw = '';
  try {
    raw = el.innerText || '';
  } catch {
    raw = el.textContent || '';
  }
  if (raw) {
    // 去掉列表项目符号与常见不可见字符
    raw = raw.replace(/^[\u2022\u2023\u25e6\u2043\u2219•·]\s*/g, '');
  }
  return normalizeWhitespace(raw);
}

/**
 * 只读取「原文」文本节点（排除轻译自己插入的译文节点）。
 * 用于检测页面内容是否变化，避免把译文当成新内容反复翻译。
 */
export function extractSourceText(el) {
  if (!el) return '';
  let text = '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('.qy-tr')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  while (walker.nextNode()) {
    const value = walker.currentNode.nodeValue;
    if (value) text += `${value} `;
  }
  if (!text) return '';
  return normalizeWhitespace(text.replace(/^[\u2022\u2023\u25e6\u2043\u2219•·]\s*/g, ''));
}

const RICH_LEAF_TAGS = new Set([
  'A', 'CODE', 'MARK', 'KBD', 'SAMP', 'VAR', 'ABBR', 'TIME', 'CITE', 'Q',
  'SUP', 'SUB', 'SMALL', 'DEL', 'S', 'INS', 'U', 'STRONG', 'B', 'EM', 'I',
]);

/**
 * 提取单元里的行内结构（链接、加粗、行内代码等），用于翻译后保留超链接。
 * 返回的 marked 文本把行内元素包成 <qyN>…</qyN> 标记，模型只需保留标记。
 * 没有行内结构时返回 null，走纯文本路径。
 */
export function extractRichUnit(el) {
  if (!el) return null;
  const segments = [];
  const visit = (parent) => {
    for (const node of parent.childNodes) {
      if (node.nodeType === 3) {
        if (node.nodeValue) segments.push({ type: 'text', text: node.nodeValue });
        continue;
      }
      if (node.nodeType !== 1) continue;
      const tag = node.tagName;
      if (tag === 'BR') {
        segments.push({ type: 'text', text: ' ' });
        continue;
      }
      // 行内 <code> 要保留下来（整块代码仍由上层跳过）
      if (SKIP_TAGS.has(tag) && tag !== 'CODE') continue;
      if (node.hasAttribute('data-qy-ui')) continue;
      if (node.classList?.contains('qy-tr') || node.classList?.contains('qy-src')) continue;
      if (isDisplayNone(node)) continue;
      const isLeaf = RICH_LEAF_TAGS.has(tag) && (tag === 'A' || !node.querySelector('a'));
      if (isLeaf) {
        const text = normalizeWhitespace(node.innerText || node.textContent || '');
        if (!text) continue;
        segments.push({
          type: tag.toLowerCase(),
          text,
          href: tag === 'A' ? node.getAttribute('href') || '' : '',
          title: node.getAttribute('title') || '',
        });
        continue;
      }
      visit(node);
    }
  };
  visit(el);
  if (!segments.some((segment) => segment.type !== 'text')) return null;
  const marked = normalizeWhitespace(
    segments
      .map((segment, index) =>
        segment.type === 'text' ? segment.text : `<qy${index}>${segment.text}</qy${index}>`,
      )
      .join(''),
  );
  return { marked, segments };
}

export function isVisibleElement(el) {
  if (!el?.isConnected) return false;
  if (isDisplayNone(el)) return false;
  try {
    if (el.getClientRects().length > 0) return true;
  } catch {
    return false;
  }
  // content-visibility:auto 的离屏段落没有布局盒，但依然是正文；
  // 等它进入视口时译文直接出现即可，不能在这里丢弃。
  try {
    const style = getComputedStyle(el);
    if (style.contentVisibility === 'auto') return true;
    const parent = el.parentElement;
    if (parent) {
      const parentStyle = getComputedStyle(parent);
      if (parentStyle.contentVisibility === 'auto') return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

/**
 * 收集 root 下所有可翻译单元。
 * @param {Element} root
 * @param {{excludeSelector?:string, predicate?:(el:Element)=>boolean}} options
 * @returns {Array<{el:Element, text:string}>}
 */
/** Discover accessible page roots, excluding extension UI and opted-out subtrees. */
export function pageRoots(root = document.body, excludeSelector = '') {
  const roots = [];
  const selector = excludeSelector ? `${SKIP_SELECTOR_TEXT},${excludeSelector}` : SKIP_SELECTOR_TEXT;
  const visit = (node) => {
    if (node.nodeType === 1) {
      if (SKIP_TAGS.has(node.tagName)) return;
      try { if (node.matches(selector)) return; } catch { /* invalid site selector */ }
      if (isDisplayNone(node)) return;
      if (node.shadowRoot) {
        roots.push(node.shadowRoot);
        for (const child of node.shadowRoot.children) visit(child);
      }
    }
    for (const child of node.children || []) visit(child);
  };
  if (root) {
    roots.push(root);
    visit(root);
  }
  return roots;
}

export function collectUnits(root, options = {}) {
  const out = [];
  if (!root) return out;
  const excludeSelector = options.excludeSelector
    ? `${SKIP_SELECTOR_TEXT},${options.excludeSelector}`
    : SKIP_SELECTOR_TEXT;

  const roots = pageRoots(root, options.excludeSelector);
  const shadowRoots = new Set(roots.filter((scope) => scope.host));
  const shadowAncestors = new WeakSet();
  for (const scope of roots) {
    if (!scope.host) continue;
    options.onShadowRoot?.(scope);
    for (let el = scope.host; el; el = el.parentElement) shadowAncestors.add(el);
  }
  const visit = (el) => {
    if (el.nodeType !== 1) return;
    const tag = el.tagName;
    if (SKIP_TAGS.has(tag)) return;
    if (el.hasAttribute('data-qy-unit') || el.hasAttribute('data-qy-ui')) return;
    try {
      if (el.matches(excludeSelector)) return;
    } catch {
      /* 无效选择器 */
    }
    if (el.shadowRoot) {
      if (isDisplayNone(el)) return;
      if (shadowRoots.has(el.shadowRoot)) {
        for (const child of el.shadowRoot.children) visit(child);
      }
      for (const child of el.children) visit(child);
      return; // Expand open shadow content at its host; never wrap the host.
    }

    // 只有块级容器才可能成为翻译单元；孤立的行内元素（按钮、徽标里的 <a>）
    // 不单独翻译，避免破坏站点的按钮/图标排版。
    if (!isBlockLike(el)) {
      for (const child of el.children) visit(child);
      return;
    }

    // 找出块级子元素
    let hasBlockChild = false;
    for (const child of el.children) {
      if (isBlockLike(child) || shadowAncestors.has(child)) {
        hasBlockChild = true;
        break;
      }
    }

    if (!hasBlockChild) {
      if (!isVisibleElement(el)) return;
      const text = extractUnitText(el);
      if (!text || !hasTranslatableText(text)) return;
      // 导航条 / 工具栏 / 按钮组常用「行方向 flex」摆紧凑标签，往里插块级译文
      // 会把整行撑高；只在这种「单行 + 含可点控件 + 短文本」的行内跳过。
      // flex 列方向（图标 + 标题 + 说明的卡片）以及普通 flex 排版的正文照常翻译。
      if (isFlexLike(el)) return;
      if (
        el.parentElement &&
        isFlexLike(el.parentElement) &&
        !PROSE_TAGS.has(el.tagName) &&
        isRowLayout(el.parentElement) &&
        containsControl(el.parentElement) &&
        text.length <= 80 &&
        isSingleLineBox(el)
      ) {
        return;
      }
      if (options.predicate && !options.predicate(el, text)) return;
      out.push({ el, text });
      return;
    }

    for (const child of el.children) visit(child);
  };

  if (root.nodeType === 1) visit(root);
  else for (const child of root.children) visit(child);
  return out;
}

const PROSE_TAGS = new Set([
  'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TD', 'TH',
  'BLOCKQUOTE', 'DD', 'DT', 'FIGCAPTION', 'CAPTION', 'ADDRESS',
  'SUMMARY', 'ARTICLE', 'SECTION',
]);

/**
 * 短小的界面标签（导航、按钮组、文件列表行）用行内译文，避免撑高紧凑行；
 * 正文 / 标题 / 段落仍用块级译文，保证阅读节奏。
 */
export function prefersInlineUnit(el, text) {
  if (PROSE_TAGS.has(el.tagName)) return false;
  if (String(text || '').length > 40) return false;
  try {
    // 导航项、按钮组、列表行：内部含链接/按钮，或自身是 inline-block
    if (el.querySelector('a, button, [role="button"], [role="link"], time')) return true;
    const display = getComputedStyle(el).display || '';
    if (display.startsWith('inline')) return true;
    const parent = el.parentElement;
    if (parent) {
      const parentStyle = getComputedStyle(parent);
      const parentDisplay = parentStyle.display || '';
      if (parentDisplay.includes('grid')) return true;
      if (parentDisplay.includes('flex')) {
        const dir = parentStyle.flexDirection || '';
        // 纵向 flex-column 容器（如 React Native Web / Tailwind 卡片与列表项）的条目按块级排版，
        // 避免同列表内短条目行内、长条目换行导致样式割裂
        if (dir !== 'column' && dir !== 'column-reverse') return true;
      }
    }
  } catch {
    /* ignore */
  }
  return false;
}

/** 单元 id：文本指纹 + 序号，避免同文本多元素冲突 */
export function unitId(text, index = 0) {
  return `${hashString(text)}${index ? `-${index}` : ''}`;
}
