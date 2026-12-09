/**
 * 轻译 — 翻译调度
 * 去重 → 缓存 → 分批 → 并发请求 → 解析 → 缺失补译 → 统计。
 */

import { DEFAULT_MAX_TOKENS } from '../common/constants.js';
import { getConfig, saveConfig } from '../common/storage.js';
import { normalizeSubtitleContext } from '../common/subtitle-context.js';
import { composeMessages, parseTranslations } from '../common/prompt.js';
import { shouldSkipText, languageName } from '../common/lang.js';
import { createLimiter, createRateLimiter, normalizeWhitespace, retry } from '../common/utils.js';
import { chat, ProviderError } from './providers.js';
import { translationCache, cacheKey, persistCacheDebounced } from './cache.js';
import { appendErrorLog, errorInfo } from '../common/error-log.js';

const MAX_PART_CHARS = 3500;
const requestRateLimiter = createRateLimiter();

export function resetRateLimiter() {
  requestRateLimiter.reset();
}

export function resolveEngine(config, { providerId, modelId } = {}) {
  const targetProviderId = providerId || config.settings.providerId;
  const provider = config.providers.find((p) => p.id === targetProviderId);
  if (!provider) return null;
  const targetModelId = modelId || (providerId ? provider.defaultModel : config.settings.modelId);
  const model =
    provider.models.find((m) => m.id === targetModelId && m.enabled !== false) ||
    provider.models.find((m) => m.enabled !== false) ||
    provider.models[0];
  return { provider, model, modelId: model?.id || '' };
}

/** 超长文本按句子切成 ≤ limit 的片段，翻译后再拼接 */
export function splitLongText(text, limit = MAX_PART_CHARS) {
  const source = String(text || '');
  if (source.length <= limit) return [source];
  const parts = [];
  let buffer = '';
  const sentences =
    source.match(/[^.!?。！？；;\n]+[.!?。！？；;]*[\s]*/g) ||
    source.match(/[^\n]+[\n]*/g) ||
    [source];
  for (const sentence of sentences) {
    if (sentence.length > limit) {
      if (buffer) {
        parts.push(buffer);
        buffer = '';
      }
      for (let i = 0; i < sentence.length; i += limit) parts.push(sentence.slice(i, i + limit));
      continue;
    }
    if (buffer.length + sentence.length > limit) {
      parts.push(buffer);
      buffer = '';
    }
    buffer += sentence;
  }
  if (buffer.trim()) parts.push(buffer);
  return parts.length ? parts : [source];
}

function shouldRetryError(error) {
  if (!(error instanceof ProviderError)) return false;
  if (error.code === 'aborted') return false;
  if (error.code === 'network' || error.code === 'timeout') return true;
  const status = error.status;
  if (!status) return false;
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

function splitBatches(parts, maxItems, maxChars) {
  const batches = [];
  let current = [];
  let chars = 0;
  for (const part of parts) {
    // Sentence windows are input too; include them in the configured payload budget.
    const cost = part.text.length + 40 + (part.subtitle ? JSON.stringify(part.subtitle).length + 12 : 0);
    if (current.length && (current.length >= maxItems || chars + cost > maxChars)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(part);
    chars += cost;
  }
  if (current.length) batches.push(current);
  return batches;
}

/* ------------------------------ 统计 ------------------------------ */

let pendingStats = { chars: 0, requests: 0 };
let statsTimer = 0;

function queueStats(chars, requests = 1) {
  pendingStats.chars += chars;
  pendingStats.requests += requests;
  clearTimeout(statsTimer);
  statsTimer = setTimeout(flushStats, 8000);
}

async function flushStats() {
  const delta = pendingStats;
  pendingStats = { chars: 0, requests: 0 };
  if (!delta.chars && !delta.requests) return;
  try {
    const config = await getConfig();
    await saveConfig(
      {
        stats: {
          translatedChars: (config.stats?.translatedChars || 0) + delta.chars,
          requests: (config.stats?.requests || 0) + delta.requests,
          since: config.stats?.since || Date.now(),
        },
      },
      { silent: true },
    );
  } catch {
    /* 统计失败不影响翻译 */
  }
}

/* ------------------------------ 主流程 ------------------------------ */

/**
 * @param {object} options
 * @param {Array<{id:string|number,text:string}>} options.items
 * @param {object} options.context { title, summary, url, host }
 * @param {string} [options.targetLang]
 * @param {string} [options.sourceLang]
 * @param {string} [options.providerId]
 * @param {string} [options.modelId]
 * @param {AbortSignal} [options.signal]
 * @param {boolean} [options.useCache=true]
 * @returns {Promise<{results:Array<{id,text,error?,cached?,skipped?}>, usage:object}>}
 */
export async function translateItems({
  items = [],
  context = {},
  targetLang,
  sourceLang,
  providerId,
  modelId,
  signal,
  useCache = true,
  scope = 'page',
} = {}) {
  const started = performance.now();
  // Subtitle neighborhoods determine meaning; never use the page text-only cache.
  useCache = useCache && !items.some((item) => item?.subtitle != null);
  const config = await getConfig();
  const target = targetLang || config.settings.targetLang;
  if (!target) throw new Error('尚未选择目标语言');
  const source = sourceLang || config.settings.sourceLang || 'auto';

  const engine = resolveEngine(config, { providerId, modelId });
  if (!engine?.provider) {
    throw new Error('尚未配置 AI 供应商，请打开设置添加供应商与模型');
  }
  if (engine.provider.enabled === false) {
    throw new Error(`供应商「${engine.provider.name}」已被停用`);
  }

  const results = new Array(items.length).fill(null);
  const pending = [];
  const byText = new Map();

  items.forEach((item, index) => {
    const text = normalizeWhitespace(item?.text);
    if (!text) {
      results[index] = { id: item?.id, text: '', skipped: true };
      return;
    }
    if (
      shouldSkipText(text.replace(/<\/?qy\d+>/gi, ''), {
        targetLang: target,
        sourceLang: source,
        skipSameLang: config.settings.skipSameLang,
      })
    ) {
      results[index] = { id: item.id, text, skipped: true };
      return;
    }
    if (useCache) {
      const cached = translationCache.get(cacheKey(text, target));
      if (typeof cached === 'string') {
        results[index] = { id: item.id, text: cached, cached: true };
        return;
      }
    }
    const subtitle = item?.subtitle != null ? normalizeSubtitleContext(item.subtitle) : undefined;
    const groupKey = subtitle ? JSON.stringify([text, subtitle]) : text;
    let group = byText.get(groupKey);
    if (!group) {
      group = { text, subtitle, indices: [] };
      byText.set(groupKey, group);
      pending.push(group);
    }
    group.indices.push(index);
  });

  if (pending.length === 0) {
    return {
      results: results.map((r) => r || { id: '', text: '' }),
      usage: {
        provider: engine.provider.name,
        model: engine.modelId,
        ms: Math.round(performance.now() - started),
        requests: 0,
        chars: 0,
        cached: true,
      },
    };
  }

  // 长文本切片
  const parts = [];
  for (const group of pending) {
    const chunks = splitLongText(group.text);
    // A long t no longer matches sentence.segments[focus] after splitting.
    // Safely retain the legacy neighbors rather than attach a misleading focus.
    const subtitle = chunks.length > 1 && group.subtitle?.sentence
      ? { before: group.subtitle.before, after: group.subtitle.after }
      : group.subtitle;
    chunks.forEach((text, partIndex) => {
      parts.push({ text, group, subtitle, partIndex, partCount: chunks.length });
    });
  }

  const settings = config.settings;
  requestRateLimiter.setLimit(settings.requestsPerSecond || 0);
  const isSubtitle = items.some((item) => item?.subtitle != null);
  // Subtitles honor the same configured character budget as page translation,
  // with dedicated subtitle batch size and concurrency settings.
  const effectiveBatchItems = isSubtitle
    ? Math.min(40, Math.max(1, Number(settings.subtitle?.batchItems) || 8))
    : settings.batchItems;
  const batches = splitBatches(parts, effectiveBatchItems, settings.batchChars);
  const limit = createLimiter(
    isSubtitle
      ? Math.min(12, Math.max(1, Number(settings.subtitle?.concurrency) || 6))
      : settings.concurrency,
  );
  const batchErrors = [];
  const rawMaxTokens = engine.provider.maxTokens;
  const maxTokens = rawMaxTokens === 0 ? 0 : Math.max(rawMaxTokens || DEFAULT_MAX_TOKENS, 1024);

  // Record the first few distinct failures of this request into the local log.
  // Client-side aborts are expected noise and are never logged.
  const logFailure = (error, extra = {}) => {
    const info = errorInfo(error);
    if (info.code === 'aborted' || /取消/.test(info.message)) return;
    failureLogCount += 1;
    if (failureLogCount > 3) return;
    void appendErrorLog({
      scope: extra.scope || scope,
      code: info.code,
      status: info.status,
      message: info.message,
      detail: info.detail,
      provider: engine.provider.name,
      model: engine.modelId,
      host: context?.host || '',
    });
  };
  let failureLogCount = 0;

  const requestBatch = async (batch, depth = 0) => {
    const messages = composeMessages({
      prompt: config.prompt,
      targetLang: target,
      sourceLang: source,
      context,
      glossary: config.glossary,
      items: batch.map((part) => ({ id: part.text, text: part.text, subtitle: part.subtitle })),
      providerId: engine.provider.id,
    });

    const askChat = async (payload) =>
      retry(
        async () => {
          await requestRateLimiter.acquire(signal);
          return chat({
            provider: engine.provider,
            model: engine.modelId,
            temperature: engine.provider.temperature,
            maxTokens,
            lowThinking: true,
            signal,
            ...payload,
          });
        },
        {
          retries: 2,
          baseDelay: 1000,
          maxDelay: 8000,
          shouldRetry: shouldRetryError,
          getDelay: (error, attempt) => {
            if (error?.retryAfterMs > 0) return error.retryAfterMs;
            if (error?.status === 429) return Math.min(10_000, 1500 * 2 ** attempt) + Math.random() * 400;
            return NaN;
          },
          signal,
        },
      );

    // 子集补译：把缺失条目作为一小批重新请求，命中率远高于逐条
    const translateSubset = async (indices) => {
      if (!indices.length) return [];
      try {
        const subsetMessages = composeMessages({
          prompt: config.prompt,
          targetLang: target,
          sourceLang: source,
          context,
          glossary: config.glossary,
          items: indices.map((index) => ({
            id: batch[index].text,
            text: batch[index].text,
            subtitle: batch[index].subtitle,
          })),
          providerId: engine.provider.id,
        });
        const response = await askChat({
          messages: subsetMessages,
          maxTokens: maxTokens === 0 ? 0 : Math.min(maxTokens, 4096),
        });
        return parseTranslations(response.text, indices.map((index) => batch[index].text));
      } catch (error) {
        if (error?.name !== 'AbortError') logFailure(error);
        return [];
      }
    };

    // 纯文本兜底：不带 JSON 契约，让模型自由输出，最后整段作为译文
    const translatePlain = async (index) => {
      try {
        const response = await askChat({
          messages: {
            system: `You are a professional translator. Translate the user's text into ${languageName(target)}. Output the translation only — no quotes, no numbering, no explanations.`,
            user: batch[index].text,
          },
          maxTokens: maxTokens === 0 ? 0 : 2048,
        });
        const text = String(response?.text || '').trim().replace(/^["'“”]|["'“”]$/g, '').trim();
        return text || null;
      } catch (error) {
        if (error?.name !== 'AbortError') logFailure(error);
        return null;
      }
    };

    let response;
    try {
      response = await askChat({ messages });
    } catch (error) {
      // 上下文超长：对半拆分后重试
      if (batch.length > 1 && error instanceof ProviderError && error.status === 413) {
        const middle = Math.ceil(batch.length / 2);
        await requestBatch(batch.slice(0, middle), depth + 1);
        await requestBatch(batch.slice(middle), depth + 1);
        return;
      }
      batchErrors.push(error);
      logFailure(error);
      throw error;
    }

    let parsed = parseTranslations(
      response.text,
      batch.map((part) => part.text),
    );

    // 输出被截断：拆小重试，避免漏译
    if (response.truncated && batch.length > 1) {
      const middle = Math.ceil(batch.length / 2);
      await requestBatch(batch.slice(0, middle), depth + 1);
      await requestBatch(batch.slice(middle), depth + 1);
      return;
    }

    const missingIndices = () => batch.map((_, index) => index).filter((index) => parsed[index] == null);
    let missing = missingIndices();

    // 整批一条都没解析出来：多半是这次的输出格式跑偏了，整批重来一次
    if (missing.length === batch.length && depth === 0) {
      await requestBatch(batch, depth + 1);
      return;
    }

    // 1) 缺失条目按小批重译
    if (missing.length) {
      const recovered = await translateSubset(missing);
      missing.forEach((index, position) => {
        const text = recovered[position];
        if (text != null) parsed[index] = text;
      });
      missing = missingIndices();
    }

    // 2) 仍缺失且数量不多：逐条按 JSON 契约重试（限制条数，避免请求风暴）
    const perItemLimit = 4;
    if (missing.length <= perItemLimit) {
      for (const index of missing) {
        const recovered = await translateSubset([index]);
        if (recovered[0] != null) parsed[index] = recovered[0];
      }
      missing = missingIndices();
    }

    // 3) 仍缺失：改用纯文本协议兜底
    if (missing.length <= perItemLimit) {
      for (const index of missing) {
        const text = await translatePlain(index);
        if (text != null) parsed[index] = text;
      }
    }

    parsed.forEach((text, index) => {
      const part = batch[index];
      if (text == null) {
        part.error = '模型未返回该条译文';
        part.errorInfo = {
          code: 'incomplete_result',
          status: 0,
          detail: '模型连续多次未返回该条译文（已自动重试整条与纯文本兜底），可在错误日志查看供应商与模型',
        };
        return;
      }
      part.translated = text;
    });
  };

  const tasks = batches.map((batch) =>
    limit(async () => {
      try {
        await requestBatch(batch);
      } catch (error) {
        batchErrors.push(error);
      }
    }),
  );
  await Promise.all(tasks);

  // 汇总：切片按原顺序拼接
  const groupTranslations = new Map();
  for (const part of parts) {
    const list = groupTranslations.get(part.group) || new Array(part.partCount).fill(null);
    list[part.partIndex] =
      part.translated != null ? part.translated : part.error ? null : undefined;
    groupTranslations.set(part.group, list);
    if (part.error) {
      part.group.error = part.group.error || part.error;
      part.group.errorInfo = part.group.errorInfo || part.errorInfo;
    }
  }

  for (const group of pending) {
    const pieces = groupTranslations.get(group) || [];
    const complete =
      pieces.length > 0 && pieces.every((piece) => typeof piece === 'string' && piece.length > 0);
    if (complete) {
      const translated = pieces.join('');
      group.translated = translated;
      if (useCache) {
        translationCache.set(cacheKey(group.text, target), translated);
        persistCacheDebounced();
      }
      continue;
    }
    // 部分成功也尽量拼接
    const partial = pieces.filter((piece) => typeof piece === 'string' && piece).join('');
    group.translated = partial || null;
  }

  for (const group of pending) {
    for (const index of group.indices) {
      const item = items[index];
      if (group.translated) {
        results[index] = { id: item.id, text: group.translated };
      } else {
        const first = batchErrors.find((error) => error);
        const info = group.errorInfo || (first ? errorInfo(first) : {
          code: 'empty_result', status: 0, detail: '',
        });
        results[index] = {
          id: item.id,
          text: '',
          error: group.error || first?.message || '翻译失败',
          errorCode: info.code,
          errorStatus: info.status,
          errorDetail: info.detail,
        };
      }
    }
  }

  const succeeded = results.filter((r) => r && !r.error && !r.skipped).length;
  if (succeeded === 0 && pending.length > 0 && batchErrors.length > 0) {
    const first = batchErrors[0];
    throw first instanceof Error ? first : new Error(String(first));
  }

  const chars = pending.reduce((sum, group) => sum + group.text.length, 0);
  queueStats(chars, batches.length);

  return {
    results,
    usage: {
      provider: engine.provider.name,
      model: engine.modelId,
      ms: Math.round(performance.now() - started),
      requests: batches.length,
      chars,
    },
  };
}

export async function translateText(text, options = {}) {
  const { results } = await translateItems({
    items: [{ id: 'single', text }],
    context: options.context || {},
    targetLang: options.targetLang,
    sourceLang: options.sourceLang,
    providerId: options.providerId,
    modelId: options.modelId,
    signal: options.signal,
    useCache: options.useCache !== false,
  });
  const first = results[0];
  if (!first || first.error) throw new Error(first?.error || '翻译失败');
  return { text: first.text, ms: 0 };
}
