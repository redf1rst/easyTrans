/**
 * 轻译 — 本地失败日志
 *
 * 只记录错误本身的元信息（错误码、HTTP 状态、供应商、模型、站点），
 * 不记录网页或字幕原文，避免把内容写进本地日志。
 * 存储使用独立键（不进入配置对象），最多保留 MAX_ENTRIES 条。
 */

const LOG_KEY = 'qingyi.errorLog';
const MAX_ENTRIES = 120;
const MAX_DETAIL = 600;

/** 后台为单一上下文，模块级串行链避免并发读改写丢失记录 */
let writeChain = Promise.resolve();

function area() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  return chrome.storage.local;
}

function clip(value, limit) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

/** 把任意错误整理成可展示、可存储的结构 */
export function errorInfo(error) {
  const status = Number(error?.status) || 0;
  const code = clip(error?.code || 'error', 40) || 'error';
  return {
    code,
    status,
    // 展示用的短标签：优先 HTTP 状态，其次内部错误码
    label: status ? `HTTP ${status}` : code,
    message: clip(error?.message || error || '未知错误', 300) || '未知错误',
    detail: clip(error?.detail, MAX_DETAIL),
  };
}

export async function appendErrorLog(entry) {
  const store = area();
  if (!store) return false;
  const record = {
    at: Date.now(),
    scope: clip(entry?.scope || 'translate', 24) || 'translate',
    code: clip(entry?.code || 'error', 40) || 'error',
    status: Number(entry?.status) || 0,
    message: clip(entry?.message || '未知错误', 300) || '未知错误',
    detail: clip(entry?.detail, MAX_DETAIL),
    provider: clip(entry?.provider, 80),
    model: clip(entry?.model, 120),
    host: clip(entry?.host, 120),
  };
  writeChain = writeChain.then(async () => {
    try {
      const current = await store.get(LOG_KEY);
      const list = Array.isArray(current?.[LOG_KEY]) ? current[LOG_KEY] : [];
      list.unshift(record);
      if (list.length > MAX_ENTRIES) list.length = MAX_ENTRIES;
      await store.set({ [LOG_KEY]: list });
    } catch {
      /* 日志写入失败不能影响翻译本身 */
    }
  });
  await writeChain;
  return true;
}

export async function readErrorLog() {
  const store = area();
  if (!store) return [];
  try {
    await writeChain;
    const data = await store.get(LOG_KEY);
    return Array.isArray(data?.[LOG_KEY]) ? data[LOG_KEY] : [];
  } catch {
    return [];
  }
}

export async function clearErrorLog() {
  const store = area();
  if (!store) return false;
  try {
    await store.remove(LOG_KEY);
    return true;
  } catch {
    return false;
  }
}
