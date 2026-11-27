/**
 * 轻译 — 译文缓存
 * 内存 LRU + chrome.storage.session 轻量持久化（Service Worker 休眠不丢）。
 */

import { CACHE_LIMIT } from '../common/constants.js';

const SESSION_KEY = 'qy_cache_v1';
const SESSION_LIMIT = 400;

class LruCache {
  constructor(limit) {
    this.limit = limit;
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    if (!this.map.has(key)) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
  }

  clear() {
    this.map.clear();
    this.hits = 0;
    this.misses = 0;
  }

  get size() {
    return this.map.size;
  }
}

export const translationCache = new LruCache(CACHE_LIMIT);

export function cacheKey(text, targetLang) {
  return `${targetLang}\u0000${text}`;
}

function sessionArea() {
  return globalThis.chrome?.storage?.session;
}

export async function restoreCache() {
  const area = sessionArea();
  if (!area) return;
  try {
    const stored = await area.get(SESSION_KEY);
    const entries = stored?.[SESSION_KEY];
    if (Array.isArray(entries)) {
      for (const [key, value] of entries) translationCache.set(key, value);
    }
  } catch {
    /* 会话存储不可用则忽略 */
  }
}

let persistTimer = 0;

export function persistCacheDebounced(delay = 2500) {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persistCacheNow, delay);
}

export async function persistCacheNow() {
  const area = sessionArea();
  if (!area) return;
  const entries = [...translationCache.map.entries()].slice(-SESSION_LIMIT);
  try {
    await area.set({ [SESSION_KEY]: entries });
  } catch {
    /* ignore */
  }
}

export async function clearTranslationCache() {
  translationCache.clear();
  const area = sessionArea();
  if (area) {
    try {
      await area.remove(SESSION_KEY);
    } catch {
      /* ignore */
    }
  }
}
