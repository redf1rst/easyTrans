/*
 * 轻译 — 开发预览桥（经典脚本，需在任何模块之前引入）
 *
 * 作用：在普通网页（http://localhost 静态服务）里模拟 chrome.* API，
 * 让 popup.html / options.html / dev/harness.html 无需安装扩展即可预览与截图。
 * 真实扩展环境中检测到 chrome.storage.local 后立即退出，零副作用。
 */
(function installMockBridge() {
  const hasRealChrome = Boolean(
    globalThis.chrome && globalThis.chrome.storage && globalThis.chrome.storage.local,
  );
  if (hasRealChrome) return;

  const STORE_KEY = 'qy_mock_store_v1';
  const scriptSrc = document.currentScript?.src || location.href;
  const readStore = () => {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {};
    } catch {
      return {};
    }
  };
  const writeStore = (data) => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
    } catch {
      /* quota */
    }
  };
  // chrome.storage 会对值做序列化；mock 用深拷贝模拟，避免调用方共享引用造成串改
  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

  let store = readStore();
  const changeListeners = new Set();
  const messageListeners = new Set();

  function emitChanges(changes) {
    const listeners = [...changeListeners];
    for (const listener of listeners) {
      try {
        listener(changes, 'local');
      } catch (error) {
        console.warn('[mock] storage listener error', error);
      }
    }
  }

  const storageArea = {
    async get(keys) {
      if (keys == null) return clone(store);
      if (typeof keys === 'string') return { [keys]: clone(store[keys]) };
      if (Array.isArray(keys)) {
        const out = {};
        for (const key of keys) if (key in store) out[key] = clone(store[key]);
        return out;
      }
      const out = clone(keys);
      for (const key of Object.keys(keys || {})) {
        if (key in store) out[key] = clone(store[key]);
      }
      return out;
    },
    async set(items) {
      const changes = {};
      for (const [key, value] of Object.entries(items || {})) {
        changes[key] = { oldValue: clone(store[key]), newValue: clone(value) };
        store[key] = clone(value);
      }
      writeStore(store);
      setTimeout(() => emitChanges(changes), 0);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes = {};
      for (const key of list) {
        if (key in store) {
          changes[key] = { oldValue: clone(store[key]), newValue: undefined };
          delete store[key];
        }
      }
      writeStore(store);
      setTimeout(() => emitChanges(changes), 0);
    },
    async clear() {
      const changes = {};
      for (const key of Object.keys(store)) {
        changes[key] = { oldValue: clone(store[key]), newValue: undefined };
      }
      store = {};
      writeStore(store);
      setTimeout(() => emitChanges(changes), 0);
    },
  };

  const sessionArea = {
    get: async () => ({}),
    set: async () => {},
    remove: async () => {},
    clear: async () => {},
  };

  const event = () => {
    const listeners = new Set();
    return {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
      hasListener: (fn) => listeners.has(fn),
      _emit: (...args) => listeners.forEach((fn) => fn(...args)),
      _listeners: listeners,
    };
  };

  const onMessage = event();
  const onInstalled = event();
  const onCommand = event();
  const onStorageChanged = event();

  let pageState = {
    host: 'example.com',
    translated: false,
    language: 'en',
    progress: { done: 0, total: 0 },
    subtitle: false,
    autoSite: false,
  };

  /** 模拟页面侧对 QY_PAGE_ACTION 的处理，供 tabs 与 runtime 两条链路复用 */
  function applyPageAction(payload = {}) {
    const action = payload.action;
    if (action === 'translate' || action === 'toggle') {
      pageState = {
        ...pageState,
        translated: action === 'translate' ? true : !pageState.translated,
      };
      pageState.progress = { done: 12, total: 12 };
    }
    if (action === 'restore') {
      pageState = { ...pageState, translated: false, progress: { done: 0, total: 0 } };
    }
    if (action === 'setSubtitle') pageState.subtitle = Boolean(payload.value);
    return pageState;
  }

  const demoModels = {
    openai: [
      ['gpt-4o-mini', 'GPT-4o mini'],
      ['gpt-4o', 'GPT-4o'],
      ['gpt-4.1', 'GPT-4.1'],
      ['gpt-4.1-mini', 'GPT-4.1 mini'],
      ['o4-mini', 'o4-mini'],
      ['gpt-4-turbo', 'GPT-4 Turbo'],
    ],
    anthropic: [
      ['claude-sonnet-4-5', 'Claude Sonnet 4.5'],
      ['claude-haiku-4-5', 'Claude Haiku 4.5'],
      ['claude-opus-4-1', 'Claude Opus 4.1'],
      ['claude-3-7-sonnet-latest', 'Claude 3.7 Sonnet'],
    ],
    gemini: [
      ['gemini-2.5-flash', 'Gemini 2.5 Flash'],
      ['gemini-2.5-pro', 'Gemini 2.5 Pro'],
      ['gemini-2.0-flash', 'Gemini 2.0 Flash'],
      ['gemini-2.0-flash-lite', 'Gemini 2.0 Flash Lite'],
    ],
  };

  const FALLBACK_DICT = {
    Home: '首页',
    About: '关于',
    Docs: '文档',
    Community: '社区',
    Settings: '设置',
    Play: '开始游戏',
    Create: '创作',
    'Get started': '马上开始',
    'Join the Discord': '加入 Discord',
    'Connect with other creators on OpenGame': '与 OpenGame 上的创作者们交流',
    Preferences: '偏好设置',
    Theme: '主题',
    Blog: '博客',
    Careers: '招聘',
    Radio: '电台',
    Privacy: '隐私政策',
    Terms: '服务条款',
  };

  function fakeTranslate(text) {
    const override = globalThis.__QY_MOCK_TRANSLATE__;
    if (typeof override === 'function') {
      const result = override(text);
      if (result != null) return result;
    }
    if (FALLBACK_DICT[text]) return FALLBACK_DICT[text];
    return `〔示例译文〕${text}`;
  }

  async function handleTranslate(payload) {
    const items = Array.isArray(payload?.items) ? payload.items : [];
    await new Promise((resolve) => setTimeout(resolve, 180 + Math.random() * 260));
    return {
      results: items.map((item) => ({
        id: item.id,
        text: fakeTranslate(String(item.text || '')),
      })),
      usage: { provider: 'mock', model: 'demo-translator', ms: 320 },
    };
  }

  async function handleTranslateText(payload) {
    await new Promise((resolve) => setTimeout(resolve, 220));
    return { text: fakeTranslate(String(payload?.text || '')), ms: 220 };
  }

  async function handleListModels(payload) {
    const kind = payload?.provider?.kind || 'openai';
    await new Promise((resolve) => setTimeout(resolve, 420));
    const base = demoModels[kind] || demoModels.openai;
    return {
      models: base.map(([id, name]) => ({ id, name })),
      source: 'mock',
    };
  }

  async function handleTestProvider() {
    await new Promise((resolve) => setTimeout(resolve, 520));
    return { ms: 486, sample: '轻译连通正常，这是一段测试译文。' };
  }

  async function getConfigModule() {
    const base = new URL('../common/storage.js', scriptSrc).href;
    return import(base);
  }

  const runtime = {
    id: 'mock-extension-id',
    lastError: null,
    getURL: (path) => `/${String(path || '').replace(/^\/+/, '')}`,
    getManifest: () => ({
      version: '1.7.2',
      name: '轻译',
      manifest_version: 3,
      commands: {},
    }),
    async sendMessage(message) {
      const type = message?.type;
      const payload = message?.payload || {};
      switch (type) {
        case 'QY_GET_CONFIG': {
          const mod = await getConfigModule();
          return { ok: true, data: { config: await mod.getConfig() } };
        }
        case 'QY_SAVE_CONFIG': {
          const mod = await getConfigModule();
          const config = await mod.saveConfig(payload.patch || {});
          return { ok: true, data: { config } };
        }
        case 'QY_TRANSLATE':
          return { ok: true, data: await handleTranslate(payload) };
        case 'QY_TRANSLATE_TEXT':
          return { ok: true, data: await handleTranslateText(payload) };
        case 'QY_LIST_MODELS':
          return { ok: true, data: await handleListModels(payload) };
        case 'QY_TEST_PROVIDER':
          return { ok: true, data: await handleTestProvider(payload) };
        case 'QY_CLEAR_CACHE':
          return { ok: true, data: { cleared: 12 } };
        case 'QY_INSERT_CSS': {
          const files = Array.isArray(payload?.files) ? payload.files : [];
          for (const file of files) {
            const href = `/${String(file).replace(/^\/+/, '')}`;
            if (document.querySelector(`link[href="${href}"]`)) continue;
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = href;
            (document.head || document.documentElement).append(link);
          }
          return { ok: true, data: { inserted: true } };
        }
        case 'QY_PAGE_STATUS':
        case 'QY_PING':
          return { ok: true, data: { ...pageState, alive: true, ready: true } };
        case 'QY_PAGE_COMMAND':
          return { ok: true, data: applyPageAction(payload) };
        case 'QY_SET_BADGE':
        case 'QY_STATS':
          return { ok: true, data: { cache: 12 } };
        case 'QY_GET_ERROR_LOG':
          return {
            ok: true,
            data: { entries: Array.isArray(store['qingyi.errorLog']) ? clone(store['qingyi.errorLog']) : [] },
          };
        case 'QY_CLEAR_ERROR_LOG':
          delete store['qingyi.errorLog'];
          writeStore(store);
          return { ok: true, data: { cleared: true } };
        case 'QY_OPEN_OPTIONS':
          if (payload.hash) location.hash = payload.hash;
          return { ok: true, data: {} };
        case 'QY_CONFIG_CHANGED':
          return undefined;
        default:
          return undefined;
      }
    },
    onMessage,
    onInstalled,
    onStartup: event(),
    openOptionsPage: () => {},
    onConnect: event(),
    connect: () => ({ onMessage: event(), postMessage() {}, disconnect() {} }),
  };

  const tabs = {
    async query() {
      return [
        {
          id: 1,
          url: 'https://example.com/community',
          title: 'OpenGame Community',
          active: true,
          windowId: 1,
          favIconUrl: '',
        },
      ];
    },
    async sendMessage(tabId, message) {
      if (message?.type === 'QY_PAGE_ACTION') {
        return { ok: true, data: { status: applyPageAction(message.payload) } };
      }
      if (message?.type === 'QY_PAGE_STATUS' || message?.type === 'QY_PING') {
        return { ok: true, data: { ...pageState, alive: true, ready: true } };
      }
      return { ok: true, data: { ...pageState } };
    },
    async create() {},
    async update() {},
  };

  const chromeMock = {
    runtime,
    storage: {
      local: storageArea,
      session: sessionArea,
      sync: sessionArea,
      onChanged: {
        addListener: (fn) => changeListeners.add(fn),
        removeListener: (fn) => changeListeners.delete(fn),
        hasListener: (fn) => changeListeners.has(fn),
      },
    },
    tabs,
    commands: {
      onCommand,
      async getAll() {
        return [
          { name: 'toggle-page', shortcut: 'Alt+A' },
          { name: 'toggle-subtitle', shortcut: 'Alt+S' },
          { name: 'translate-selection', shortcut: 'Alt+Q' },
        ];
      },
    },
    contextMenus: {
      create() {},
      removeAll() {},
      onClicked: event(),
      update() {},
    },
    scripting: {
      async executeScript() {
        return [{ result: null }];
      },
    },
    i18n: {
      getUILanguage: () => 'zh-CN',
      getMessage: (key) => key,
    },
    windows: { async getCurrent() { return { id: 1 }; } },
    notifications: { create() {} },
    sidePanel: { async setPanelBehavior() {} },
  };

  globalThis.chrome = chromeMock;
  globalThis.__QY_MOCK__ = true;

  // 首次运行：写入可展示的演示供应商（带假 Key），方便预览 UI 状态
  (async () => {
    try {
      const mod = await getConfigModule();
      const config = await mod.getConfig();
      if (config.meta?.mockSeeded) return;
      const providers = config.providers.slice();
      const defaultProvider = providers[0];
      if (defaultProvider) {
        defaultProvider.apiKey = 'sk-demo-openai-key';
        defaultProvider.name = defaultProvider.name || 'OpenAI';
        defaultProvider.models = [
          { id: 'gpt-4o-mini', name: 'GPT-4o mini', enabled: true },
          { id: 'gpt-4o', name: 'GPT-4o', enabled: true },
          { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini', enabled: true },
        ];
        defaultProvider.defaultModel = 'gpt-4o-mini';
      }
      providers.push({
        id: 'p_deepseek_demo',
        name: 'DeepSeek',
        kind: 'openai',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-demo-deepseek-key',
        headers: [],
        models: [
          { id: 'deepseek-chat', name: 'DeepSeek Chat', enabled: true },
          { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', enabled: true },
        ],
        defaultModel: 'deepseek-chat',
        temperature: 0.2,
        maxTokens: 81920,
        enabled: true,
        presetId: 'deepseek',
        createdAt: Date.now(),
      });
      providers.push({
        id: 'p_anthropic_demo',
        name: 'Anthropic Claude',
        kind: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        apiKey: 'sk-ant-demo-key',
        headers: [],
        models: [
          { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', enabled: true },
          { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', enabled: true },
        ],
        defaultModel: 'claude-sonnet-4-5',
        temperature: 0.2,
        maxTokens: 81920,
        enabled: true,
        presetId: 'anthropic',
        createdAt: Date.now(),
      });
      await mod.saveConfig({
        providers,
        settings: {
          providerId: 'p_deepseek_demo',
          modelId: 'deepseek-chat',
          autoTranslateSites: [],
          subtitle: { ...config.settings.subtitle, sites: { 'youtube.com': true } },
        },
        glossary: [
          { source: 'OpenGame', target: 'OpenGame' },
          { source: 'creator', target: '创作者' },
          { source: 'immersive translation', target: '沉浸式翻译' },
        ],
        meta: { ...config.meta, mockSeeded: true },
      });
    } catch (error) {
      console.warn('[mock] 演示配置写入失败', error);
    }
  })();
})();
