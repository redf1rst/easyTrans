/**
 * 轻译 — 配置存储
 * 单键存储，读写带内存缓存；写操作串行化，避免并发覆盖。
 */

import {
  STORAGE_KEY,
  CONFIG_VERSION,
  DEFAULT_SETTINGS,
  DEFAULT_MAX_TOKENS,
  DEFAULT_PROMPT,
  STYLE_GUIDES,
  PROVIDER_PRESETS,
  SUBTITLE_SITES,
} from './constants.js';
import { deepClone, deepMerge, uid } from './utils.js';

let cache = null;
let loadPromise = null;
let writeChain = Promise.resolve();

function api() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    throw new Error('storage_unavailable');
  }
  return chrome.storage.local;
}

export function normalizeProvider(raw = {}) {
  const preset = PROVIDER_PRESETS.find((p) => p.id === raw.presetId);
  const models = (Array.isArray(raw.models) ? raw.models : preset?.models || [])
    .map((model) => {
      if (typeof model === 'string') return { id: model, name: model, enabled: true };
      if (!model?.id) return null;
      return {
        id: String(model.id),
        name: String(model.name || model.id),
        enabled: model.enabled !== false,
      };
    })
    .filter(Boolean);

  const defaultModel =
    raw.defaultModel && models.some((m) => m.id === raw.defaultModel)
      ? raw.defaultModel
      : models[0]?.id || '';

  return {
    id: raw.id || uid('p'),
    name: String(raw.name || preset?.name || 'AI 供应商'),
    kind: ['openai', 'anthropic', 'gemini'].includes(raw.kind) ? raw.kind : 'openai',
    baseUrl: String(raw.baseUrl ?? preset?.baseUrl ?? '').trim(),
    apiKey: String(raw.apiKey || ''),
    headers: Array.isArray(raw.headers)
      ? raw.headers
          .filter((h) => h && (h.name || h.value))
          .map((h) => ({ name: String(h.name || '').trim(), value: String(h.value || '') }))
      : [],
    models,
    defaultModel,
    temperature:
      typeof raw.temperature === 'number' ? Math.min(2, Math.max(0, raw.temperature)) : 0.2,
    maxTokens:
      typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens) && raw.maxTokens >= 0
        ? raw.maxTokens === 0
          ? 0
          : Math.min(DEFAULT_MAX_TOKENS, Math.round(raw.maxTokens))
        : DEFAULT_MAX_TOKENS,
    enabled: raw.enabled !== false,
    presetId: raw.presetId || preset?.id || '',
    createdAt: raw.createdAt || Date.now(),
    updatedAt: raw.updatedAt || Date.now(),
  };
}

export function providerFromPreset(presetId) {
  const preset = PROVIDER_PRESETS.find((p) => p.id === presetId) || PROVIDER_PRESETS.at(-1);
  return normalizeProvider({
    id: uid('p'),
    name: preset.name === '自定义' ? '自定义供应商' : preset.name,
    kind: preset.kind,
    baseUrl: preset.baseUrl,
    models: preset.models,
    presetId: preset.id,
    apiKey: '',
  });
}

export function defaultProviders() {
  const preset = PROVIDER_PRESETS.find((p) => p.id === 'openai');
  const provider = normalizeProvider({
    id: 'p_openai',
    name: preset.name,
    kind: preset.kind,
    baseUrl: preset.baseUrl,
    models: preset.models,
    presetId: 'openai',
  });
  return [provider];
}

export function defaultConfig() {
  const providers = defaultProviders();
  return {
    version: CONFIG_VERSION,
    settings: {
      ...deepClone(DEFAULT_SETTINGS),
      providerId: providers[0]?.id || '',
      modelId: providers[0]?.defaultModel || '',
    },
    providers,
    prompt: {
      base: DEFAULT_PROMPT,
      styleId: 'default',
      overrides: {},
      userSuffix: '',
    },
    glossary: [],
    stats: { translatedChars: 0, requests: 0, since: Date.now() },
    meta: { installedAt: Date.now() },
  };
}

/** 补齐缺失字段、修复非法值 */
export function normalizeConfig(raw) {
  const base = defaultConfig();
  if (!raw || typeof raw !== 'object') return base;

  const settings = deepMerge(base.settings, raw.settings || {});
  settings.batchChars = Math.min(8000, Math.max(600, Number(settings.batchChars) || DEFAULT_SETTINGS.batchChars));
  settings.batchItems = Math.min(60, Math.max(1, Number(settings.batchItems) || DEFAULT_SETTINGS.batchItems));
  settings.concurrency = Math.min(8, Math.max(1, Number(settings.concurrency) || DEFAULT_SETTINGS.concurrency));
  const rawRps = Number(settings.requestsPerSecond);
  settings.requestsPerSecond = Number.isFinite(rawRps) && rawRps > 0
    ? Math.min(60, Math.round(rawRps))
    : 0;
  settings.uiTheme = ['auto', 'light', 'dark'].includes(settings.uiTheme)
    ? settings.uiTheme
    : 'auto';
  settings.displayMode = ['bilingual', 'translationOnly'].includes(settings.displayMode)
    ? settings.displayMode
    : 'bilingual';
  settings.autoTranslateSites = Array.isArray(settings.autoTranslateSites)
    ? settings.autoTranslateSites.filter(Boolean)
    : [];
  settings.neverSites = Array.isArray(settings.neverSites) ? settings.neverSites.filter(Boolean) : [];
  settings.selection = { ...base.settings.selection, ...(settings.selection || {}) };
  settings.widget = { ...base.settings.widget, ...(settings.widget || {}) };
  settings.widget.enabled = settings.widget.enabled !== false;
  settings.subtitle = { ...base.settings.subtitle, ...(settings.subtitle || {}) };
  settings.subtitle.fontSize = Math.min(40, Math.max(12, Number(settings.subtitle.fontSize) || 25));
  settings.subtitle.opacity = Math.min(1, Math.max(0.3, Number(settings.subtitle.opacity) || 0.92));
  settings.subtitle.position = settings.subtitle.position === 'top' ? 'top' : 'bottom';
  settings.subtitle.concurrency = Math.min(12, Math.max(1, Math.round(Number(settings.subtitle.concurrency) || 6)));
  settings.subtitle.batchItems = Math.min(40, Math.max(1, Math.round(Number(settings.subtitle.batchItems) || DEFAULT_SETTINGS.subtitle.batchItems)));
  settings.subtitle.downloadTranslation = settings.subtitle.downloadTranslation !== false;
  settings.subtitle.downloadMerged = settings.subtitle.downloadMerged !== false;
  settings.subtitle.sites =
    settings.subtitle.sites && typeof settings.subtitle.sites === 'object'
      ? settings.subtitle.sites
      : {};

  const providers = (Array.isArray(raw.providers) ? raw.providers : base.providers)
    .map(normalizeProvider)
    .filter((p) => p.id);
  if (providers.length === 0) providers.push(...base.providers);

  if (!providers.some((p) => p.id === settings.providerId)) {
    settings.providerId = providers[0].id;
    settings.modelId = providers[0].defaultModel || providers[0].models[0]?.id || '';
  }
  const activeProvider = providers.find((p) => p.id === settings.providerId);
  if (activeProvider) {
    const exists = activeProvider.models.some((m) => m.id === settings.modelId);
    if (!exists) settings.modelId = activeProvider.defaultModel || activeProvider.models[0]?.id || '';
  }

  const prompt = {
    base:
      typeof raw.prompt?.base === 'string' && raw.prompt.base.trim()
        ? raw.prompt.base
        : DEFAULT_PROMPT,
    styleId: STYLE_GUIDES.some((s) => s.id === raw.prompt?.styleId)
      ? raw.prompt.styleId
      : 'default',
    overrides:
      raw.prompt?.overrides && typeof raw.prompt.overrides === 'object'
        ? { ...raw.prompt.overrides }
        : {},
    userSuffix: typeof raw.prompt?.userSuffix === 'string' ? raw.prompt.userSuffix : '',
  };

  const glossary = (Array.isArray(raw.glossary) ? raw.glossary : [])
    .filter((t) => t && (t.source || t.target))
    .map((t) => ({ source: String(t.source || '').trim(), target: String(t.target || '').trim() }))
    .filter((t) => t.source && t.target)
    .slice(0, 500);

  return {
    version: CONFIG_VERSION,
    settings,
    providers,
    prompt,
    glossary,
    stats: {
      translatedChars: Number(raw.stats?.translatedChars) || 0,
      requests: Number(raw.stats?.requests) || 0,
      since: Number(raw.stats?.since) || Date.now(),
    },
    meta: { ...base.meta, ...(raw.meta || {}) },
  };
}

export function invalidateConfigCache() {
  cache = null;
  loadPromise = null;
}

/** 读取配置（带缓存）。第一次读取若无数据则写入默认配置。 */
export function getConfig({ force = false } = {}) {
  if (force) invalidateConfigCache();
  if (cache) return Promise.resolve(cache);
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    let stored;
    try {
      const result = await api().get(STORAGE_KEY);
      stored = result?.[STORAGE_KEY];
    } catch (error) {
      console.warn('[轻译] 读取配置失败', error);
      stored = undefined;
    }
    if (!stored) {
      const seeded = defaultConfig();
      const normalized = normalizeConfig(seeded);
      await api()
        .set({ [STORAGE_KEY]: normalized })
        .catch(() => {});
      cache = normalized;
      return normalized;
    }
    const normalized = normalizeConfig(stored);
    cache = normalized;
    return normalized;
  })();

  return loadPromise;
}

/** 串行写入；patch 为深合并片段 */
export function saveConfig(patch, { silent = false } = {}) {
  writeChain = writeChain.then(async () => {
    const current = await getConfig();
    const next = normalizeConfig(deepMerge(current, patch || {}));
    next.meta = { ...next.meta, updatedAt: Date.now() };
    await api().set({ [STORAGE_KEY]: next });
    cache = next;
    if (!silent) {
      try {
        chrome.runtime?.sendMessage?.({
          type: 'QY_CONFIG_CHANGED',
          payload: { config: next },
        })?.catch?.(() => {});
      } catch {
        /* 页面卸载时忽略 */
      }
    }
    return next;
  });
  return writeChain;
}

export async function updateSettings(patch) {
  return saveConfig({ settings: patch });
}

export async function setProviders(providers) {
  const list = (providers || []).map(normalizeProvider);
  const current = await getConfig();
  const settings = { ...current.settings };
  if (!list.some((p) => p.id === settings.providerId)) {
    settings.providerId = list[0]?.id || '';
    settings.modelId = list[0]?.defaultModel || list[0]?.models?.[0]?.id || '';
  } else {
    const active = list.find((p) => p.id === settings.providerId);
    if (!active.models.some((m) => m.id === settings.modelId)) {
      settings.modelId = active.defaultModel || active.models[0]?.id || '';
    }
  }
  return saveConfig({ providers: list, settings });
}

export async function upsertProvider(provider) {
  const current = await getConfig();
  const list = current.providers.slice();
  const normalized = normalizeProvider(provider);
  const index = list.findIndex((p) => p.id === normalized.id);
  if (index >= 0) list[index] = normalized;
  else list.push(normalized);
  return setProviders(list);
}

export async function removeProvider(id) {
  const current = await getConfig();
  return setProviders(current.providers.filter((p) => p.id !== id));
}

export async function getActiveEngine() {
  const config = await getConfig();
  const { providerId, modelId } = config.settings;
  const provider = config.providers.find((p) => p.id === providerId);
  if (!provider) return null;
  const model =
    provider.models.find((m) => m.id === modelId) ||
    provider.models.find((m) => m.enabled) ||
    provider.models[0];
  if (!model) return null;
  return {
    provider,
    model,
    modelId: model.id,
    modelName: model.name || model.id,
  };
}

export async function resetConfig() {
  const fresh = defaultConfig();
  await api().set({ [STORAGE_KEY]: fresh });
  cache = fresh;
  return fresh;
}

/** 站点级解析：是否自动翻译 / 是否禁用 / 字幕开关 */
export function resolveSiteRules(config, host) {
  const settings = config.settings;
  const norm = (h) => String(h || '').replace(/^www\./, '').toLowerCase();
  const h = norm(host);
  const match = (list) =>
    (list || []).some((pattern) => {
      const p = norm(pattern).replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      return p && (h === p || h.endsWith(`.${p}`));
    });
  const blocked = match(settings.neverSites);
  const auto = !blocked && match(settings.autoTranslateSites);
  const siteKey = Object.keys(settings.subtitle.sites || {}).find((pattern) => {
    const p = norm(pattern);
    return p && (h === p || h.endsWith(`.${p}`));
  });
  const subtitleSiteDefault = SUBTITLE_SITES.some((s) => h === s.host || h.endsWith(`.${s.host}`));
  const subtitleEnabled = siteKey
    ? Boolean(settings.subtitle.sites[siteKey])
    : settings.subtitle.enabled && subtitleSiteDefault;
  return { blocked, auto, subtitleEnabled, host: h };
}

/** 订阅配置变更（页面/内容脚本） */
export function onConfigChange(callback) {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return () => {};
  const listener = (changes, area) => {
    if (area !== 'local' || !changes[STORAGE_KEY]) return;
    const next = normalizeConfig(changes[STORAGE_KEY].newValue);
    cache = next;
    callback(next);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export async function clearCache() {
  if (typeof chrome === 'undefined') return 0;
  const all = await chrome.storage.local.get(null);
  let cleared = 0;
  const keys = Object.keys(all).filter((key) => key.startsWith('qy_cache_'));
  if (keys.length) {
    cleared = keys.length;
    await chrome.storage.local.remove(keys);
  }
  return cleared;
}
