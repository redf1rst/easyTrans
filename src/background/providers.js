/**
 * 轻译 — AI 供应商适配层
 * 支持三种协议：OpenAI 兼容 / Anthropic / Gemini。
 * 统一输出 { text, usage, truncated }，错误统一为 ProviderError（中文可读）。
 */

import { PROVIDER_KINDS, DEFAULT_MAX_TOKENS } from '../common/constants.js';

export class ProviderError extends Error {
  constructor(message, { code = 'provider_error', status = 0, detail = '', retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.status = status;
    this.detail = detail;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMs(header) {
  if (!header) return 0;
  const trimmed = String(header).trim();
  if (!trimmed) return 0;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(30_000, Math.round(seconds * 1000));
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    const delta = timestamp - Date.now();
    if (delta > 0) return Math.min(30_000, Math.round(delta));
  }
  return 0;
}

const DEFAULT_TIMEOUT = 90_000;

function isLocalHostname(hostname) {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0' ||
    hostname === '[::1]' ||
    hostname.endsWith('.local') ||
    /^192\.168\./.test(hostname) ||
    /^10\./.test(hostname) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
  );
}

export function normalizeBaseUrl(url, kind = 'openai') {
  let base = String(url || '').trim();
  const fallback = PROVIDER_KINDS.find((k) => k.id === kind)?.defaultBaseUrl || '';
  if (!base) base = fallback;
  if (!/^https?:\/\//i.test(base)) {
    let local = false;
    try {
      local = isLocalHostname(new URL(`http://${base}`).hostname);
    } catch {
      local = false;
    }
    base = `${local ? 'http' : 'https'}://${base}`;
  }
  return base.replace(/\/+$/, '');
}

export function needsApiKey(provider) {
  if (!provider?.baseUrl) return true;
  try {
    const { hostname } = new URL(normalizeBaseUrl(provider.baseUrl, provider.kind));
    return !isLocalHostname(hostname);
  } catch {
    return true;
  }
}

export function buildHeaders(provider) {
  const headers = { 'Content-Type': 'application/json' };
  const apiKey = String(provider?.apiKey || '').trim();

  if (provider?.kind === 'anthropic') {
    if (apiKey) headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else if (provider?.kind === 'openai' && apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  for (const header of provider?.headers || []) {
    const name = String(header?.name || '').trim();
    if (!name) continue;
    headers[name] = String(header?.value || '').trim();
  }
  return headers;
}

function friendlyHttpMessage(status, detail) {
  const suffix = detail ? `：${detail}` : '';
  if (status === 400) return `请求参数不被接受${suffix}`;
  if (status === 401) return `API Key 无效或已过期${suffix}`;
  if (status === 402) return `账户余额不足${suffix}`;
  if (status === 403) return `请求被拒绝（权限、额度或地区限制）${suffix}`;
  if (status === 404) return `接口地址或模型不存在，请检查 Base URL 与模型名${suffix}`;
  if (status === 408) return `请求超时${suffix}`;
  if (status === 413) return `单次请求内容过长，请调小批量${suffix}`;
  if (status === 422) return `请求内容无法处理${suffix}`;
  if (status === 429) return `请求过于频繁或额度不足，请稍后重试${suffix}`;
  if (status >= 500) return `供应商服务暂时不可用（HTTP ${status}）${suffix}`;
  return `请求失败（HTTP ${status}）${suffix}`;
}

function extractErrorDetail(text, json) {
  const raw =
    json?.error?.message ||
    json?.error?.msg ||
    json?.message ||
    json?.msg ||
    (typeof json?.error === 'string' ? json.error : '') ||
    text ||
    '';
  return String(raw).replace(/\s+/g, ' ').slice(0, 240);
}

async function requestJson(url, { method = 'POST', headers, body, signal, timeout = DEFAULT_TIMEOUT } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeout);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();

  let response;
  let text;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
    });
    // Keep cancellation and timeout active until the response body is consumed.
    text = await response.text();
  } catch (error) {
    if (signal?.aborted) throw new ProviderError('已取消翻译', { code: 'aborted' });
    if (timedOut) throw new ProviderError('请求超时，请检查网络或供应商地址', { code: 'timeout' });
    throw new ProviderError(
      `无法连接供应商，请检查网络、Base URL 或代理：${String(error?.message || error).slice(0, 120)}`,
      { code: 'network' },
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }

  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }

  if (!response.ok) {
    const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
    throw new ProviderError(friendlyHttpMessage(response.status, extractErrorDetail(text, json)), {
      code: `http_${response.status}`,
      status: response.status,
      detail: text.slice(0, 500),
      retryAfterMs,
    });
  }
  if (json === undefined) {
    throw new ProviderError('供应商返回了非 JSON 响应，请检查 Base URL 是否正确', {
      code: 'bad_response',
      detail: text.slice(0, 300),
    });
  }
  return json;
}

function joinTextParts(parts) {
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part) => (typeof part === 'string' ? part : part?.text || part?.content || ''))
    .filter(Boolean)
    .join('');
}

function extractTextContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part?.type === 'text') return part.text || '';
        return part?.text || '';
      })
      .filter(Boolean)
      .join('');
  }
  return '';
}

/* ============================== 对话请求 ============================== */

// Only the default fast models on their official endpoints opt into these extra parameters.
// Proxies and custom model IDs retain the standard compatible payload.
const FAST_MODEL_PROFILES = [
  {
    kind: 'openai',
    hosts: ['api.openai.com'],
    paths: ['/v1'],
    model: 'gpt-6-luna',
    maxOutputTokens: 128000,
    completionTokens: true,
    omitTemperature: true,
    requestOptions: { reasoning_effort: 'none' },
  },
  {
    kind: 'openai',
    hosts: ['api.deepseek.com'],
    paths: ['/', '/v1'],
    model: 'deepseek-flash',
    maxOutputTokens: 384000, // Safe decimal cap for the documented 384K output limit.
    requestOptions: { thinking: { type: 'disabled' } },
  },
  {
    kind: 'openai',
    hosts: ['dashscope.aliyuncs.com'],
    paths: ['/compatible-mode/v1'],
    model: 'qwen3.8-flash',
    maxOutputTokens: 131072,
    requestOptions: { enable_thinking: false },
  },
  {
    kind: 'openai',
    hosts: ['open.bigmodel.cn'],
    paths: ['/api/paas/v4'],
    model: 'glm-4.7-flashx',
    maxOutputTokens: 128000, // Safe decimal cap for the documented 128K output limit.
    requestOptions: { thinking: { type: 'disabled' } },
  },
  {
    kind: 'openai',
    hosts: ['api.moonshot.cn'],
    paths: ['/v1'],
    model: 'kimi-k3.1-pro-highspeed',
    maxOutputTokens: 1048576,
    completionTokens: true,
    omitTemperature: true,
    omitReasoningFallback: true,
    requestOptions: { reasoning_effort: 'low' },
  },
  {
    kind: 'openai',
    hosts: ['api.siliconflow.cn'],
    paths: ['/v1'],
    model: 'Qwen/Qwen3.6-35B-A3B',
    maxOutputTokens: 8192, // Conservative request budget; no official output ceiling is published.
    requestOptions: { enable_thinking: false },
  },
  {
    kind: 'openai',
    hosts: ['ark.cn-beijing.volces.com'],
    paths: ['/api/v3'],
    model: 'doubao-seed-2-1-turbo-260628',
    maxOutputTokens: 8192, // Conservative request budget; not an asserted official output ceiling.
    requestOptions: { thinking: { type: 'disabled' } },
  },
  {
    kind: 'openai',
    hosts: ['openrouter.ai'],
    paths: ['/api/v1'],
    model: 'openai/gpt-6-luna',
    maxOutputTokens: 128000,
    omitTemperature: true,
    requestOptions: { reasoning: { effort: 'none' } },
  },
  {
    kind: 'openai',
    hosts: ['api.groq.com'],
    paths: ['/openai/v1'],
    model: 'llama-3.1-8b-instant',
    maxOutputTokens: 131072,
  },
  {
    kind: 'anthropic',
    hosts: ['api.anthropic.com'],
    paths: ['/v1'],
    model: 'claude-haiku-5-5',
    maxOutputTokens: 128000, // Safe decimal cap for the documented 128K output limit.
    omitTemperature: true,
    requestOptions: { output_config: { effort: 'low' } },
    textBlocksOnly: true,
  },
  {
    kind: 'gemini',
    hosts: ['generativelanguage.googleapis.com'],
    paths: ['/v1beta'],
    model: 'gemini-3.5-flash-lite',
    maxOutputTokens: 65536,
    omitTemperature: true,
    thinkingConfig: { thinkingLevel: 'minimal' },
    omitThoughtParts: true,
  },
];

function fastModelProfile(provider, base, modelId) {
  try {
    const url = new URL(base);
    if (
      url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.search || url.hash
    ) return undefined;
    return FAST_MODEL_PROFILES.find((profile) =>
      profile.kind === provider.kind && profile.model === modelId &&
      profile.hosts.includes(url.hostname) && profile.paths.includes(url.pathname),
    );
  } catch {
    return undefined;
  }
}

const unsupportedLowThinking = new Set();
const nonStreamingMaxTokenCap = new Map();
const NON_STREAMING_SAFE_MAX_TOKENS = 4096;

function isMaxTokenLimitError(error) {
  if (!(error instanceof ProviderError) || (error.status !== 400 && error.status !== 422)) return false;
  const detail = String(error.detail || error.message || '');
  return /non_streaming_token_limit|max_tokens|max_completion_tokens|maxOutputTokens/i.test(detail);
}

function parseSuggestedMaxTokens(detail) {
  const text = String(detail || '');
  const match = text.match(
    /(?:<=|less than or equal to|at most|maximum(?: allowed| value| is| of)?|limit(?:ed)?(?: to| is)?|cannot exceed|exceeds(?: the)?(?: limit(?: of)?)?)\s*[:=]?\s*(\d{3,6})\b/i,
  );
  const parsed = match ? Number(match[1]) : 0;
  return parsed >= 256 ? parsed : 0;
}

function heuristicLowThinking(provider, base, modelId) {
  const key = `${provider?.kind}|${base}|${modelId}`;
  if (unsupportedLowThinking.has(key)) return null;
  const m = modelId.toLowerCase();
  if (provider.kind === 'gemini') {
    if (/^gemini-2\.5-flash/i.test(m)) return { key, thinkingConfig: { thinkingBudget: 0 }, omitThoughtParts: true };
    if (/^gemini-[34]/i.test(m)) return { key, thinkingConfig: { thinkingLevel: 'minimal' }, omitThoughtParts: true };
    return null;
  }
  if (provider.kind === 'anthropic') {
    if (/^claude-haiku-5/i.test(m) || /^claude-(sonnet|opus)-[45]/i.test(m)) {
      return { key, requestOptions: { output_config: { effort: 'low' } }, omitTemperature: true, textBlocksOnly: true };
    }
    return null;
  }
  if (/openrouter\.ai/i.test(base)) {
    return { key, requestOptions: { reasoning: { effort: 'low' } } };
  }
  if (/qwen3|qwq/i.test(m)) {
    return { key, requestOptions: { enable_thinking: false } };
  }
  if (/deepseek-(v3|v4|flash|chat)|glm-[45]|doubao.*(seed|thinking|turbo)/i.test(m)) {
    return { key, requestOptions: { thinking: { type: 'disabled' } } };
  }
  if (/^(o1|o3|o4)(-|$)/i.test(m) || /^gpt-[56]/i.test(m) || /kimi-k3/i.test(m)) {
    return { key, requestOptions: { reasoning_effort: 'low' }, completionTokens: true, omitTemperature: true };
  }
  return null;
}

export async function chat({
  provider,
  model,
  messages,
  temperature,
  maxTokens,
  lowThinking = false,
  signal,
  timeout,
  _tokenFallbackDepth = 0,
}) {
  if (!provider) throw new ProviderError('尚未配置 AI 供应商');
  const modelId = String(model || '').trim();
  if (!modelId) throw new ProviderError('尚未选择模型');
  if (!provider.baseUrl) throw new ProviderError('尚未填写供应商接口地址（Base URL）');
  if (needsApiKey(provider) && !String(provider.apiKey || '').trim()) {
    throw new ProviderError(`「${provider.name || '供应商'}」还没有填写 API Key`);
  }

  const base = normalizeBaseUrl(provider.baseUrl, provider.kind);
  const headers = buildHeaders(provider);
  const temp = typeof temperature === 'number' ? temperature : provider.temperature ?? 0.2;
  const modelKey = `${provider?.kind}|${base}|${modelId}`;
  const learnedCap = nonStreamingMaxTokenCap.get(modelKey);
  const rawMax = maxTokens !== undefined ? maxTokens : provider.maxTokens;
  const omitMaxTokens = (rawMax === 0 && !(learnedCap > 0)) || learnedCap === 0;
  const effectiveRawMax = rawMax === 0 && learnedCap > 0 ? learnedCap : rawMax;
  const max = omitMaxTokens ? 0 : Math.max(256, Number(effectiveRawMax ?? DEFAULT_MAX_TOKENS));
  const fastModel = fastModelProfile(provider, base, modelId);
  const lowProfile = !fastModel && lowThinking ? heuristicLowThinking(provider, base, modelId) : null;
  const activeProfile = fastModel || lowProfile;
  // Clamp only the outgoing request, never provider settings or the stored default.
  // maxTokens === 0 表示不传上限，从请求体中移除该字段。
  let requestMax = omitMaxTokens
    ? undefined
    : fastModel
      ? Math.min(Number.isFinite(max) ? Math.floor(max) : DEFAULT_MAX_TOKENS, fastModel.maxOutputTokens)
      : max;
  if (requestMax !== undefined && learnedCap > 0) {
    requestMax = Math.min(requestMax, learnedCap);
  }
  const system = String(messages?.system || '');
  const user = String(messages?.user || '');
  const requestTimeout = timeout || DEFAULT_TIMEOUT;

  const fallbackIfUnsupported = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      // 非流式请求 max_tokens 超过服务端限制（如 non_streaming_token_limit）：
      // 自动记忆并回落到服务端提示上限或安全上限（4096）重试；若仍超限则尝试省略 max_tokens。
      if (_tokenFallbackDepth < 2 && isMaxTokenLimitError(error)) {
        if (requestMax !== undefined) {
          const suggested = parseSuggestedMaxTokens(error.detail);
          const nextCap = suggested > 0 && suggested < requestMax
            ? suggested
            : requestMax > NON_STREAMING_SAFE_MAX_TOKENS
              ? NON_STREAMING_SAFE_MAX_TOKENS
              : 0;
          if (nextCap > 0 && nextCap < requestMax) {
            nonStreamingMaxTokenCap.set(modelKey, nextCap);
            return chat({
              provider, model, messages, temperature, maxTokens: nextCap, lowThinking, signal, timeout,
              _tokenFallbackDepth: _tokenFallbackDepth + 1,
            });
          }
          if (provider.kind !== 'anthropic') {
            nonStreamingMaxTokenCap.set(modelKey, 0);
            return chat({
              provider, model, messages, temperature, maxTokens: 0, lowThinking, signal, timeout,
              _tokenFallbackDepth: _tokenFallbackDepth + 1,
            });
          }
        } else if (/non_streaming_token_limit/i.test(String(error.detail || ''))) {
          // 即使已省略 max_tokens，若服务端默认上限仍触碰非流式限制，显式回落到 4096
          nonStreamingMaxTokenCap.set(modelKey, NON_STREAMING_SAFE_MAX_TOKENS);
          return chat({
            provider, model, messages, temperature, maxTokens: NON_STREAMING_SAFE_MAX_TOKENS, lowThinking, signal, timeout,
            _tokenFallbackDepth: _tokenFallbackDepth + 1,
          });
        }
      }
      if (lowProfile && error instanceof ProviderError && (error.status === 400 || error.status === 422)) {
        unsupportedLowThinking.add(lowProfile.key);
        return chat({
          provider, model, messages, temperature, maxTokens, lowThinking: false, signal, timeout,
          _tokenFallbackDepth,
        });
      }
      throw error;
    }
  };

  if (provider.kind === 'anthropic') {
    return fallbackIfUnsupported(async () => {
      const json = await requestJson(`${base}/messages`, {
        headers,
        signal,
        timeout: requestTimeout,
        body: {
          model: modelId,
          ...(requestMax !== undefined ? { max_tokens: requestMax } : {}),
          temperature: activeProfile?.omitTemperature ? undefined : temp,
          ...activeProfile?.requestOptions,
          ...(system ? { system } : {}),
          messages: [{ role: 'user', content: user }],
        },
      });
      const text = joinTextParts(activeProfile?.textBlocksOnly
        ? (Array.isArray(json.content) ? json.content.filter((part) => part?.type === 'text') : [])
        : json.content);
      if (!text) {
        throw new ProviderError('供应商返回了空结果，请检查模型名是否可用', {
          code: 'empty_response',
          detail: JSON.stringify(json).slice(0, 300),
        });
      }
      return {
        text,
        usage: {
          input: json.usage?.input_tokens,
          output: json.usage?.output_tokens,
        },
        truncated: json.stop_reason === 'max_tokens',
      };
    });
  }

  if (provider.kind === 'gemini') {
    return fallbackIfUnsupported(async () => {
      const apiKey = String(provider.apiKey || '').trim();
      const url = `${base}/models/${encodeURIComponent(modelId)}:generateContent${
        apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''
      }`;
      const json = await requestJson(url, {
        headers,
        signal,
        timeout: requestTimeout,
        body: {
          ...(system ? { system_instruction: { parts: [{ text: system }] } } : {}),
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: {
            temperature: activeProfile?.omitTemperature ? undefined : temp,
            ...(requestMax !== undefined ? { maxOutputTokens: requestMax } : {}),
            ...(activeProfile?.thinkingConfig ? { thinkingConfig: activeProfile.thinkingConfig } : {}),
          },
          safetySettings: [
            'HARM_CATEGORY_HARASSMENT',
            'HARM_CATEGORY_HATE_SPEECH',
            'HARM_CATEGORY_SEXUALLY_EXPLICIT',
            'HARM_CATEGORY_DANGEROUS_CONTENT',
          ].map((category) => ({ category, threshold: 'BLOCK_NONE' })),
        },
      });
      const candidate = json.candidates?.[0];
      const parts = candidate?.content?.parts;
      const text = joinTextParts(activeProfile?.omitThoughtParts && Array.isArray(parts)
        ? parts.filter((part) => !part?.thought)
        : parts);
      if (!text) {
        const reason = json.promptFeedback?.blockReason || candidate?.finishReason;
        throw new ProviderError(
          reason ? `请求被 Gemini 拦截（${reason}）` : '供应商返回了空结果，请检查模型名是否可用',
          { code: 'empty_response', detail: JSON.stringify(json).slice(0, 300) },
        );
      }
      return {
        text,
        usage: {
          input: json.usageMetadata?.promptTokenCount,
          output: json.usageMetadata?.candidatesTokenCount,
        },
        truncated: candidate?.finishReason === 'MAX_TOKENS',
      };
    });
  }

  // OpenAI 兼容
  return fallbackIfUnsupported(async () => {
    const isReasoningModel = /^(o1|o3)(-|$)/i.test(modelId);
    const openAiMessages = isReasoningModel
      ? [{ role: 'user', content: system ? `${system}\n\n${user}` : user }]
      : [
          ...(system ? [{ role: 'system', content: system }] : []),
          { role: 'user', content: user },
        ];

    const json = await requestJson(`${base}/chat/completions`, {
      headers,
      signal,
      timeout: requestTimeout,
      body: {
        model: modelId,
        messages: openAiMessages,
        temperature: isReasoningModel || activeProfile?.omitTemperature ? undefined : temp,
        ...(requestMax !== undefined
          ? activeProfile?.completionTokens
            ? { max_completion_tokens: requestMax }
            : { max_tokens: requestMax }
          : {}),
        ...activeProfile?.requestOptions,
        stream: false,
      },
    });

    const choice = json.choices?.[0];
    let text = '';
    if (choice) {
      text = extractTextContent(choice.message?.content);
      if (!text && typeof choice.text === 'string') text = choice.text;
      if (!text && !activeProfile?.omitReasoningFallback && typeof choice.message?.reasoning_content === 'string') {
        text = choice.message.reasoning_content;
      }
    }
    if (!text) {
      throw new ProviderError('供应商返回了空结果，请检查模型名是否可用', {
        code: 'empty_response',
        detail: JSON.stringify(json).slice(0, 300),
      });
    }
    return {
      text,
      usage: { input: json.usage?.prompt_tokens, output: json.usage?.completion_tokens },
      truncated: choice?.finish_reason === 'length',
    };
  });
}

/* ============================== 模型列表 ============================== */

const NOISE_MODEL_RE =
  /(embedding|embed-|text-embedding|whisper|tts|dall-e|moderation|rerank|bge-|m3e-|stable-diffusion|sdxl|flux|image-|vision-only|audio-preview)/i;

export async function listModels(provider, { signal } = {}) {
  if (!provider?.baseUrl) throw new ProviderError('请先填写接口地址（Base URL）');
  if (needsApiKey(provider) && !String(provider.apiKey || '').trim()) {
    throw new ProviderError('请先填写 API Key 再获取模型列表');
  }
  const base = normalizeBaseUrl(provider.baseUrl, provider.kind);
  const headers = buildHeaders(provider);
  if (provider.kind === 'gemini') delete headers['Content-Type'];

  let models = [];

  if (provider.kind === 'gemini') {
    const apiKey = String(provider.apiKey || '').trim();
    const json = await requestJson(`${base}/models?pageSize=200&key=${encodeURIComponent(apiKey)}`, {
      method: 'GET',
      headers,
      signal,
      timeout: 40_000,
    });
    models = (json.models || [])
      .filter(
        (model) =>
          !model.supportedGenerationMethods ||
          model.supportedGenerationMethods.includes('generateContent'),
      )
      .map((model) => ({
        id: String(model.name || '').replace(/^models\//, ''),
        name: model.displayName || String(model.name || '').replace(/^models\//, ''),
      }));
  } else {
    const json = await requestJson(`${base}/models`, {
      method: 'GET',
      headers,
      signal,
      timeout: 40_000,
    });
    const raw =
      (Array.isArray(json) && json) ||
      (Array.isArray(json?.data) && json.data) ||
      (Array.isArray(json?.models) && json.models) ||
      (Array.isArray(json?.data?.models) && json.data.models) ||
      [];
    models = raw.map((model) => {
      if (typeof model === 'string') return { id: model, name: model };
      const id = String(model.id || model.model || model.name || '');
      return {
        id: id.replace(/^models\//, ''),
        name: String(model.display_name || model.displayName || model.name || id),
      };
    });
  }

  models = models
    .filter((model) => model.id && !NOISE_MODEL_RE.test(model.id))
    .sort((a, b) => a.id.localeCompare(b.id));

  // 去重
  const seen = new Set();
  models = models.filter((model) => {
    if (seen.has(model.id)) return false;
    seen.add(model.id);
    return true;
  });

  if (!models.length) throw new ProviderError('没有获取到可用模型，请检查接口地址与密钥');
  return models;
}

/* ============================== 连通测试 ============================== */

export async function testProvider(provider, model, { signal } = {}) {
  const started = performance.now();
  const { text } = await chat({
    provider,
    model,
    messages: {
      system:
        'You are a translation engine. Return only the JSON requested, no commentary and no markdown fences.',
      user: '{"items":[{"i":1,"t":"Hello, world!"}]}',
    },
    temperature: 0,
    maxTokens: provider?.maxTokens === 0 ? 0 : 512,
    signal,
    timeout: 60_000,
  });
  return {
    ms: Math.round(performance.now() - started),
    sample: String(text).trim().slice(0, 400),
  };
}
