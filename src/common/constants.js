/**
 * 轻译 — 常量与默认值
 * 这里集中定义：品牌信息、存储键、语言表、显示主题、AI 供应商预设、默认 Prompt。
 */

export const BRAND = {
  name: '轻译',
  nameEn: 'easyTrans',
  slogan: '轻一点，读懂全世界',
  version: '1.7.2',
  homepage: '',
};

export const STORAGE_KEY = 'qingyi';
export const CONFIG_VERSION = 1;
export const DEFAULT_MAX_TOKENS = 81920;

/** content script / 页面内 UI 使用的标记前缀 */
export const MARK = {
  unit: 'data-qy-unit',
  for: 'data-qy-for',
  state: 'data-qy-state',
  src: 'qy-src',
  tr: 'qy-tr',
  uiHost: 'qy-ui',
  styleId: 'qy-style',
  rootAttr: 'data-qy-page',
};

export const MESSAGE = {
  translate: 'QY_TRANSLATE',
  cancelTranslation: 'QY_CANCEL_TRANSLATION',
  translateText: 'QY_TRANSLATE_TEXT',
  listModels: 'QY_LIST_MODELS',
  testProvider: 'QY_TEST_PROVIDER',
  getConfig: 'QY_GET_CONFIG',
  saveConfig: 'QY_SAVE_CONFIG',
  clearCache: 'QY_CLEAR_CACHE',
  openOptions: 'QY_OPEN_OPTIONS',
  configChanged: 'QY_CONFIG_CHANGED',
  ping: 'QY_PING',
  pageStatus: 'QY_PAGE_STATUS',
  pageAction: 'QY_PAGE_ACTION',
  pageCommand: 'QY_PAGE_COMMAND',
  setBadge: 'QY_SET_BADGE',
  stats: 'QY_STATS',
  openOptionsPage: 'QY_OPEN_OPTIONS_PAGE',
  insertCss: 'QY_INSERT_CSS',
  fetchText: 'QY_FETCH_TEXT',
  getErrorLog: 'QY_GET_ERROR_LOG',
  clearErrorLog: 'QY_CLEAR_ERROR_LOG',
  webdavTest: 'QY_WEBDAV_TEST',
  webdavList: 'QY_WEBDAV_LIST',
  webdavCreate: 'QY_WEBDAV_CREATE',
  webdavRestore: 'QY_WEBDAV_RESTORE',
  webdavDelete: 'QY_WEBDAV_DELETE',
};

/** 语言表：code / 中文名 / English name（用于 Prompt） */
export const LANGUAGES = [
  { code: 'zh-CN', name: '简体中文', en: 'Simplified Chinese' },
  { code: 'zh-TW', name: '繁體中文', en: 'Traditional Chinese' },
  { code: 'en', name: '英语', en: 'English' },
  { code: 'ja', name: '日语', en: 'Japanese' },
  { code: 'ko', name: '韩语', en: 'Korean' },
  { code: 'fr', name: '法语', en: 'French' },
  { code: 'de', name: '德语', en: 'German' },
  { code: 'es', name: '西班牙语', en: 'Spanish' },
  { code: 'pt', name: '葡萄牙语', en: 'Portuguese' },
  { code: 'ru', name: '俄语', en: 'Russian' },
  { code: 'it', name: '意大利语', en: 'Italian' },
  { code: 'ar', name: '阿拉伯语', en: 'Arabic' },
  { code: 'hi', name: '印地语', en: 'Hindi' },
  { code: 'th', name: '泰语', en: 'Thai' },
  { code: 'vi', name: '越南语', en: 'Vietnamese' },
  { code: 'id', name: '印尼语', en: 'Indonesian' },
  { code: 'ms', name: '马来语', en: 'Malay' },
  { code: 'tr', name: '土耳其语', en: 'Turkish' },
  { code: 'nl', name: '荷兰语', en: 'Dutch' },
  { code: 'pl', name: '波兰语', en: 'Polish' },
  { code: 'uk', name: '乌克兰语', en: 'Ukrainian' },
  { code: 'sv', name: '瑞典语', en: 'Swedish' },
  { code: 'da', name: '丹麦语', en: 'Danish' },
  { code: 'nb', name: '挪威语', en: 'Norwegian' },
  { code: 'fi', name: '芬兰语', en: 'Finnish' },
  { code: 'cs', name: '捷克语', en: 'Czech' },
  { code: 'el', name: '希腊语', en: 'Greek' },
  { code: 'he', name: '希伯来语', en: 'Hebrew' },
  { code: 'fa', name: '波斯语', en: 'Persian' },
  { code: 'ro', name: '罗马尼亚语', en: 'Romanian' },
  { code: 'hu', name: '匈牙利语', en: 'Hungarian' },
  { code: 'bn', name: '孟加拉语', en: 'Bengali' },
  { code: 'ta', name: '泰米尔语', en: 'Tamil' },
  { code: 'ur', name: '乌尔都语', en: 'Urdu' },
  { code: 'fil', name: '菲律宾语', en: 'Filipino' },
];

export const SOURCE_LANGUAGES = [
  { code: 'auto', name: '自动检测', en: 'Auto-detect' },
  ...LANGUAGES,
];

/** 译文主题：只影响 content 注入样式 */
export const THEMES = [
  { id: 'underline', name: '下划线', desc: '原样式 + 蓝色下划线' },
  { id: 'dashed', name: '虚线', desc: '虚线边框，最不打扰排版' },
  { id: 'highlight', name: '高亮', desc: '淡黄底色标记译文' },
  { id: 'blur', name: '模糊原文', desc: '原文模糊，悬停查看' },
  { id: 'blockquote', name: '引用', desc: '左侧色条 + 淡背景' },
  { id: 'plain', name: '朴素', desc: '仅灰色文字，无装饰' },
];

export const DISPLAY_MODES = [
  { id: 'bilingual', name: '双语对照' },
  { id: 'translationOnly', name: '仅译文' },
];

/** 翻译风格：展开到 {{imt_style_guide}} */
export const STYLE_GUIDES = [
  {
    id: 'default',
    name: '默认',
    desc: '自然、准确，保留原文语气',
    guide: '',
  },
  {
    id: 'elegant',
    name: '优雅',
    desc: '书面语，措辞考究，适合文章与文学',
    guide:
      '## Style\nUse refined, idiomatic written language. Prefer natural Chinese phrasing over literal word-for-word rendering. Keep sentences smooth and varied in rhythm.',
  },
  {
    id: 'casual',
    name: '口语',
    desc: '轻松自然，适合对话与社媒',
    guide:
      '## Style\nUse a casual, conversational tone as a native speaker would speak. Contractions and everyday wording are welcome. Avoid stiff or academic phrasing.',
  },
  {
    id: 'technical',
    name: '技术',
    desc: '术语精确，适合文档与代码',
    guide:
      '## Style\nUse precise technical language. Keep API names, CLI flags, file paths, identifiers and units unchanged. Prefer established terminology over paraphrases. Be concise.',
  },
  {
    id: 'concise',
    name: '简洁',
    desc: '短句直给，信息密度优先',
    guide:
      '## Style\nBe concise. Prefer shorter sentences and omit filler words while keeping the full meaning. Never drop information.',
  },
  {
    id: 'literary',
    name: '文学',
    desc: '保留修辞与节奏，适合小说散文',
    guide:
      '## Style\nPreserve imagery, rhythm and rhetorical devices. Use literary register and vivid wording; do not flatten metaphors into plain statements.',
  },
];

/**
 * 默认 Prompt（与产品需求逐字一致，用户可在设置中修改）。
 * 变量：{{from}} {{to}} {{title_prompt}} {{summary_prompt}} {{terms_prompt}} {{imt_style_guide}}
 */
export const DEFAULT_PROMPT = `You are a professional {{to}} native translator. Translate each source item accurately and fluently into {{to}}.

## Translation Requirements
- Treat each source item as a complete translation unit, including a single word, short phrase, heading, label, or site name. Do not ask for more context, a full article, or additional text.
- Return only the translated content for each item, following the required response format. Do not add explanations, apologies, greetings, or commentary. If an item should remain untranslated, return it unchanged.
- Preserve its meaning, tone, paragraph structure, and meaningful formatting.
- Keep code, placeholders, and content that must not be translated unchanged.
- Use supplied document context and terminology consistently.

{{title_prompt}}{{summary_prompt}}{{terms_prompt}}

{{imt_style_guide}}`;

/**
 * 输出契约：固定追加在系统提示末尾，不暴露给用户编辑。
 * 使用数字 id + 紧凑 JSON，兼容所有主流模型。
 */
export const OUTPUT_CONTRACT = `## Output Format
The user message is a JSON object: {"items":[{"i":1,"t":"source text"}, ...]}.
Return ONLY a JSON object with the same number of entries, no markdown fences or commentary:
{"tr":[{"i":1,"t":"translated text"}, ...]}
- "i" must be copied exactly from the input item.
- "t" is the translated text only, without numbering, quotes or extra notes.
- If an item is already written in {{to}} or must not be translated, copy its source text.
- Every input item must appear exactly once.
- Inline markers like <qy0>…</qy0> mark links and formatting: keep every marker and its nesting exactly as-is, and translate only the text inside it.`;

/** 供应商类型定义 */
export const PROVIDER_KINDS = [
  {
    id: 'openai',
    name: 'OpenAI 兼容',
    desc: '/chat/completions 协议，兼容绝大多数服务',
    defaultBaseUrl: 'https://api.openai.com/v1',
    keyHint: 'sk-...',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    desc: 'Claude 官方 /messages 协议',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    keyHint: 'sk-ant-...',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    desc: 'generateContent 协议',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyHint: 'AIza...',
  },
];

/**
 * 供应商预设。models 只是候选建议，「获取模型列表」会拉取真实清单。
 */
export const PROVIDER_PRESETS = [
  {
    id: 'openai',
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-6-luna'],
    docs: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    models: ['claude-haiku-5-5'],
    docs: 'https://console.anthropic.com/settings/keys',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    kind: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: ['gemini-3.5-flash-lite'],
    docs: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    kind: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-flash'],
    docs: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'qwen',
    name: '通义千问',
    kind: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen3.8-flash'],
    docs: 'https://bailian.console.aliyun.com/',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    kind: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4.7-flashx'],
    docs: 'https://bigmodel.cn/usercenter/apikeys',
  },
  {
    id: 'moonshot',
    name: 'Moonshot Kimi',
    kind: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['kimi-k3.1-pro-highspeed'],
    docs: 'https://platform.moonshot.cn/console/api-keys',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    kind: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['Qwen/Qwen3.6-35B-A3B'],
    docs: 'https://cloud.siliconflow.cn/account/ak',
  },
  {
    id: 'ark',
    name: '火山方舟',
    kind: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    models: ['doubao-seed-2-1-turbo-260628'],
    docs: 'https://console.volcengine.com/ark',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['openai/gpt-6-luna'],
    docs: 'https://openrouter.ai/keys',
  },
  {
    id: 'groq',
    name: 'Groq',
    kind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: ['llama-3.1-8b-instant'],
    docs: 'https://console.groq.com/keys',
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    kind: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    models: ['qwen3.5:0.8b'],
    docs: 'https://ollama.com',
    local: true,
  },
  {
    id: 'lmstudio',
    name: 'LM Studio 本地',
    kind: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    models: ['local-model'],
    docs: 'https://lmstudio.ai',
    local: true,
  },
  {
    id: 'custom',
    name: '自定义',
    kind: 'openai',
    baseUrl: '',
    models: [],
    docs: '',
  },
];

/** 默认设置 */
export const DEFAULT_SETTINGS = {
  enabled: true,
  targetLang: 'zh-CN',
  sourceLang: 'auto',
  providerId: '',
  modelId: '',
  displayMode: 'bilingual',
  theme: 'plain',
  translateDynamic: true,
  skipSameLang: true,
  autoTranslateSites: [],
  neverSites: [],
  batchChars: 6400,
  batchItems: 10,
  concurrency: 5,
  requestsPerSecond: 0,
  uiTheme: 'auto',
  motion: true,
  widget: {
    enabled: true,
  },
  promptStyle: 'default',
  shortcutHint: 'Alt+A',
  selection: {
    enabled: true,
    trigger: 'button',
    targetLang: '',
    showOriginal: true,
    maxChars: 5000,
  },
  subtitle: {
    enabled: true,
    bilingual: true,
    fontSize: 25,
    opacity: 0.92,
    position: 'bottom',
    concurrency: 6,
    batchItems: 8,
    downloadTranslation: true,
    downloadMerged: true,
    sites: {},
  },
};

/** 字幕支持站点（内置默认开启） */
export const SUBTITLE_SITES = [
  { host: 'youtube.com', name: 'YouTube' },
  { host: 'youtu.be', name: 'YouTube' },
  { host: 'bilibili.com', name: '哔哩哔哩' },
  { host: 'b23.tv', name: '哔哩哔哩' },
  { host: 'netflix.com', name: 'Netflix' },
  { host: 'primevideo.com', name: 'Prime Video' },
  { host: 'disneyplus.com', name: 'Disney+' },
  { host: 'vimeo.com', name: 'Vimeo' },
  { host: 'ted.com', name: 'TED' },
  { host: 'coursera.org', name: 'Coursera' },
  { host: 'udemy.com', name: 'Udemy' },
  { host: 'khanacademy.org', name: 'Khan Academy' },
];

/** 页面内需要跳过的标签 / 选择器 */
export const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'LINK',
  'META',
  'TITLE',
  'HEAD',
  'IFRAME',
  'FRAME',
  'OBJECT',
  'EMBED',
  'VIDEO',
  'AUDIO',
  'TRACK',
  'CANVAS',
  'SVG',
  'MATH',
  'CODE',
  'PRE',
  'KBD',
  'SAMP',
  'VAR',
  'TEXTAREA',
  'INPUT',
  'SELECT',
  'OPTION',
  'BUTTON',
  'TIME',
]);

/** 不参与批量翻译的页面区块（导航/页脚里的小字仍可翻译，只排除明显噪声） */
export const SKIP_SELECTORS = [
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[data-qy-ui]',
  '[data-qy-unit]',
  '.qy-tr',
  '.qy-src',
  '.qy-ui',
  '.notranslate',
  '#qy-ui',
  '#qy-ui-selection',
  '#qy-ui-subtitle',
  // 播放器控制栏 / 原生字幕容器交给字幕模块处理，正文翻译不碰
  '.ytp-chrome-bottom',
  '.ytp-chrome-controls',
  '.ytp-chrome-top',
  '.bpx-player-control-bottom',
  '.bpx-player-control-top',
  '.bpx-player-control-wrap',
  '.vjs-control-bar',
  '.jw-controlbar',
  '.plyr__controls',
  '.ytp-caption-window-container',
  '.ytp-caption-segment',
  '.bpx-player-subtitle-panel',
  '.bilibili-player-video-subtitle',
  '.qy-sub-tr',
];

export const CACHE_LIMIT = 2000;
export const SUBTITLE_CACHE_LIMIT = 400;
export const MAX_ITEM_CHARS = 4000;
