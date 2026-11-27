/**
 * 轻译 — 通用工具
 */

export function debounce(fn, wait = 120) {
  let timer = 0;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  wrapped.cancel = () => clearTimeout(timer);
  wrapped.flush = (...args) => {
    clearTimeout(timer);
    fn(...args);
  };
  return wrapped;
}

export function throttle(fn, wait = 200) {
  let last = 0;
  let timer = 0;
  let lastArgs = null;
  const invoke = () => {
    last = Date.now();
    timer = 0;
    fn(...lastArgs);
  };
  return (...args) => {
    lastArgs = args;
    const remain = wait - (Date.now() - last);
    if (remain <= 0) invoke();
    else if (!timer) timer = setTimeout(invoke, remain);
  };
}

let uidCounter = 0;

export function uid(prefix = 'id') {
  uidCounter = (uidCounter + 1) % 10000;
  return `${prefix}_${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 6)}${uidCounter.toString(36)}`;
}

/** FNV-1a 32bit，稳定、够快，用于文本指纹 */
export function hashString(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 折叠所有空白（含全角空格、换行）为单个空格 */
export function normalizeWhitespace(str) {
  return String(str ?? '')
    .replace(/[\u3000\u00a0]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncate(str, max = 60, ellipsis = '…') {
  const s = String(str ?? '');
  return s.length > max ? s.slice(0, Math.max(0, max - ellipsis.length)) + ellipsis : s;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function deepClone(value) {
  if (value == null || typeof value !== 'object') return value;
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value));
}

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 深合并：数组直接替换（用户配置语义更直观） */
export function deepMerge(base, patch) {
  if (Array.isArray(patch)) return deepClone(patch);
  if (!isPlainObject(patch)) return patch === undefined ? deepClone(base) : patch;
  const out = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    out[key] = isPlainObject(value) ? deepMerge(out[key], value) : deepClone(value);
  }
  return out;
}

export function chunk(array, size) {
  const out = [];
  for (let i = 0; i < array.length; i += size) out.push(array.slice(i, i + size));
  return out;
}

/** 指数退避重试，支持 AbortSignal */
export async function retry(task, options = {}) {
  const {
    retries = 2,
    baseDelay = 600,
    maxDelay = 6000,
    signal,
    shouldRetry = () => true,
  } = options;
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      return await task(attempt);
    } catch (error) {
      lastError = error;
      if (attempt === retries || error?.name === 'AbortError' || !shouldRetry(error, attempt)) {
        throw error;
      }
      const delay = Math.min(maxDelay, baseDelay * 2 ** attempt) + Math.random() * 200;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, delay);
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }
  }
  throw lastError;
}

/** 并发限制的执行器（保序返回） */
export function createLimiter(concurrency = 5) {
  let active = 0;
  const queue = [];

  const next = () => {
    if (active >= concurrency || queue.length === 0) return;
    const job = queue.shift();
    active++;
    Promise.resolve()
      .then(job.fn)
      .then(job.resolve, job.reject)
      .finally(() => {
        active--;
        next();
      });
  };

  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
}

export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatMs(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function isMac() {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

/** 把 "Alt+A" 渲染成平台友好的文案 */
export function shortcutLabel(shortcut = '') {
  if (!shortcut) return '';
  return isMac() ? shortcut.replace(/\bAlt\+/g, '⌥').replace(/\bCtrl\+/g, '⌘') : shortcut;
}

export function isHttpUrl(url) {
  return /^https?:\/\//i.test(url || '');
}

export function hostFromUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** 是否同一站点（含子域） */
export function hostMatches(host, pattern) {
  if (!host || !pattern) return false;
  const h = host.replace(/^www\./, '').toLowerCase();
  const p = String(pattern)
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  if (!p) return false;
  return h === p || h.endsWith(`.${p}`);
}

export function pick(obj, keys) {
  const out = {};
  for (const key of keys) if (obj?.[key] !== undefined) out[key] = obj[key];
  return out;
}

/** 解析用户输入的站点列表（换行/逗号分隔，可带协议） */
export function parseSiteList(text) {
  return String(text || '')
    .split(/[\n,，;；\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) =>
      item
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .replace(/^www\./i, '')
        .toLowerCase(),
    )
    .filter(Boolean);
}

export function deburrNumber(code) {
  const n = Number(code);
  return Number.isFinite(n) ? n : 0;
}
