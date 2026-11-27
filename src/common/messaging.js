/**
 * 轻译 — 消息封装
 * 信封：{ type, payload } → { ok, data | error }
 */

export class BridgeError extends Error {
  constructor(message, code = 'bridge_error', { status = 0, detail = '' } = {}) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.status = Number(status) || 0;
    this.detail = String(detail || '');
  }
}

function unwrap(response) {
  if (!response) throw new BridgeError('没有收到响应，扩展可能刚被重新加载', 'no_response');
  if (response.ok === false) {
    throw new BridgeError(response.error || '请求失败', response.code || 'bridge_error', {
      status: response.status,
      detail: response.detail,
    });
  }
  return response.data;
}

function normalizeError(error) {
  if (error instanceof BridgeError) return error;
  const message = String(error?.message || error || '未知错误');
  return new BridgeError(message, error?.code || 'bridge_error', {
    status: error?.status,
    detail: error?.detail,
  });
}

/** 页面/内容脚本 → 后台；可选 signal 会同时取消后台请求。 */
export async function sendBg(type, payload = {}, { signal, cancelType } = {}) {
  if (signal?.aborted) throw new BridgeError('已取消翻译', 'aborted');
  let onAbort;
  try {
    let response;
    if (!signal) {
      response = await chrome.runtime.sendMessage({ type, payload });
    } else {
      const requestId = crypto.randomUUID();
      response = await new Promise((resolve, reject) => {
        onAbort = () => {
          if (cancelType) void sendBg(cancelType, { requestId }).catch(() => {});
          reject(new BridgeError('已取消翻译', 'aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        chrome.runtime.sendMessage({ type, payload: { ...payload, requestId } }).then(resolve, reject);
      });
    }
    return unwrap(response);
  } catch (error) {
    throw normalizeError(error);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** 后台 → 指定标签页（默认主框架） */
export async function sendTab(tabId, type, payload = {}, { frameId } = {}) {
  try {
    const message = { type, payload };
    const response =
      frameId === undefined
        ? await chrome.tabs.sendMessage(tabId, message)
        : await chrome.tabs.sendMessage(tabId, message, { frameId });
    return unwrap(response);
  } catch (error) {
    throw normalizeError(error);
  }
}

export async function broadcastToTabs(type, payload = {}, { excludeTabId } = {}) {
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(
    tabs
      .filter((tab) => tab.id !== undefined && tab.id !== excludeTabId)
      .map((tab) => chrome.tabs.sendMessage(tab.id, { type, payload })),
  );
}

/**
 * 后台统一注册处理器。
 * handlers: { [messageType]: (payload, sender) => Promise<any> | any }
 */
export function registerBackgroundHandlers(handlers) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const type = message?.type;
    const handler = handlers[type];
    if (!handler) return false;
    Promise.resolve()
      .then(() => handler(message.payload || {}, sender))
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => {
        const normalized = normalizeError(error);
        console.warn(`[轻译] ${type} 失败:`, normalized.message);
        sendResponse({
          ok: false,
          error: normalized.message,
          code: normalized.code,
          status: normalized.status,
          detail: normalized.detail,
        });
      });
    return true; // 异步响应
  });
}

/** 内容脚本注册页面级处理器（仅主框架响应） */
export function registerPageHandler(handler) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message?.type) return false;
    Promise.resolve()
      .then(() => handler(message.type, message.payload || {}))
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: normalizeError(error).message }));
    return true;
  });
}
