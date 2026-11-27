/**
 * 轻译 — 纯逻辑自测（无依赖）
 * 运行：node tests/run.mjs
 */

import assert from 'node:assert/strict';

import { DEFAULT_PROMPT, STYLE_GUIDES, LANGUAGES } from '../src/common/constants.js';
import {
  composeMessages,
  composeSystemPrompt,
  composeUserMessage,
  parseTranslations,
  pickRelevantTerms,
  previewPrompt,
  replaceVariables,
} from '../src/common/prompt.js';
import { splitLongText } from '../src/background/translator.js';
import { buildHeaders, needsApiKey, normalizeBaseUrl } from '../src/background/providers.js';
import {
  contrastRatio,
  parseColor,
  pickReadableInk,
  readableInkFor,
} from '../src/common/color.js';
import { normalizeConfig } from '../src/common/storage.js';
import {
  hasTranslatableText,
  looksLikeLang,
  shouldSkipText,
  guessPageLanguage,
  languageName,
} from '../src/common/lang.js';
import { deepMerge, hashString, hostMatches, normalizeWhitespace, parseSiteList, truncate } from '../src/common/utils.js';

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (error) {
    failures.push({ name, error });
  }
}

function makePrompt(overrides = {}) {
  return {
    base: DEFAULT_PROMPT,
    styleId: 'default',
    overrides: {},
    userSuffix: '',
    ...overrides,
  };
}

const SAMPLE_ITEMS = [
  { id: 1, text: 'OpenGame is a platform where creators build games with AI.' },
  { id: 2, text: 'Join the Discord' },
];

/* ------------------------------ 默认 Prompt ------------------------------ */

const EXPECTED_DEFAULT_PROMPT = `You are a professional {{to}} native translator. Translate each source item accurately and fluently into {{to}}.

## Translation Requirements
- Treat each source item as a complete translation unit, including a single word, short phrase, heading, label, or site name. Do not ask for more context, a full article, or additional text.
- Return only the translated content for each item, following the required response format. Do not add explanations, apologies, greetings, or commentary. If an item should remain untranslated, return it unchanged.
- Preserve its meaning, tone, paragraph structure, and meaningful formatting.
- Keep code, placeholders, and content that must not be translated unchanged.
- Use supplied document context and terminology consistently.

{{title_prompt}}{{summary_prompt}}{{terms_prompt}}

{{imt_style_guide}}`;

test('默认 Prompt 与需求逐字一致', () => {
  assert.equal(DEFAULT_PROMPT.replace(/\r\n/g, '\n').trim(), EXPECTED_DEFAULT_PROMPT);
});

test('风格指南 id 唯一且默认存在', () => {
  const ids = STYLE_GUIDES.map((style) => style.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('default'));
  assert.equal(STYLE_GUIDES.find((style) => style.id === 'default').guide, '');
});

test('语言表 code 唯一', () => {
  const codes = LANGUAGES.map((lang) => lang.code);
  assert.equal(new Set(codes).size, codes.length);
  assert.equal(languageName('zh-CN'), 'Simplified Chinese');
  assert.equal(languageName('auto'), 'the source language');
});

/* ------------------------------ 变量展开 ------------------------------ */

test('变量替换：命中替换、未命中保留', () => {
  const result = replaceVariables('A {{to}} B {{unknown}} C {{from}}', {
    to: '中文',
    from: 'English',
  });
  assert.equal(result, 'A 中文 B {{unknown}} C English');
});

test('system prompt 展开标题/摘要/术语/风格', () => {
  const system = composeSystemPrompt({
    prompt: makePrompt({ styleId: 'elegant' }),
    targetLang: 'zh-CN',
    sourceLang: 'en',
    context: { title: 'Field Notes', summary: 'A short essay about servers.' },
    glossary: [
      { source: 'OpenGame', target: '开放游戏' },
      { source: 'unused-term', target: '不会出现' },
    ],
    items: SAMPLE_ITEMS,
    includeContract: true,
  });
  assert.match(system, /Simplified Chinese/);
  assert.match(system, /Title: Field Notes/);
  assert.match(system, /Page summary: A short essay/);
  assert.match(system, /OpenGame => 开放游戏/);
  assert.doesNotMatch(system, /unused-term/);
  assert.match(system, /## Style/);
  assert.match(system, /## Output Format/);
  assert.match(system, /\{"tr":\[\{"i":1,"t":"translated text"\}/);
  assert.doesNotMatch(system, /\{\{to\}\}/);
});

test('无上下文时不产生空小节，且不残留三连换行', () => {
  const system = composeSystemPrompt({
    prompt: makePrompt(),
    targetLang: 'ja',
    sourceLang: 'auto',
    context: {},
    glossary: [],
    items: [{ id: 1, text: 'hello' }],
  });
  assert.doesNotMatch(system, /## Document Context/);
  assert.doesNotMatch(system, /## Terminology/);
  assert.doesNotMatch(system, /\n{3,}/);
  assert.match(system, /Japanese/);
});

test('供应商级覆盖优先于全局模板', () => {
  const system = composeSystemPrompt({
    prompt: makePrompt({
      overrides: { p_x: '只翻译为 {{to}}，保持简洁。' },
    }),
    targetLang: 'zh-CN',
    providerId: 'p_x',
    items: [],
  });
  assert.match(system, /^只翻译为 Simplified Chinese/);
  assert.doesNotMatch(system, /professional/);
});

test('userSuffix 追加在输出契约之前', () => {
  const system = composeSystemPrompt({
    prompt: makePrompt({ userSuffix: '额外：保持术语表一致。' }),
    targetLang: 'zh-CN',
    items: [],
  });
  assert.ok(system.indexOf('额外：保持术语表一致。') < system.indexOf('## Output Format'));
});

test('术语只保留命中项且最多 24 条', () => {
  const glossary = Array.from({ length: 40 }, (_, index) => ({
    source: `term-${index}`,
    target: `术语-${index}`,
  }));
  const items = [{ id: 1, text: 'term-1 and term-3 and term-39' }];
  const picked = pickRelevantTerms(glossary, items);
  assert.equal(picked.length, 3);
  assert.deepEqual(
    picked.map((term) => term.source),
    ['term-1', 'term-3', 'term-39'],
  );
});

test('用户消息是紧凑 JSON，id 从 1 开始', () => {
  const user = composeUserMessage(SAMPLE_ITEMS);
  assert.equal(
    user,
    '{"items":[{"i":1,"t":"OpenGame is a platform where creators build games with AI."},{"i":2,"t":"Join the Discord"}]}',
  );
  assert.deepEqual(JSON.parse(user).items[1], { i: 2, t: 'Join the Discord' });
});

test('composeMessages 同时返回 system 与 user', () => {
  const messages = composeMessages({
    prompt: makePrompt(),
    targetLang: 'zh-CN',
    items: SAMPLE_ITEMS,
  });
  assert.equal(typeof messages.system, 'string');
  assert.equal(JSON.parse(messages.user).items.length, 2);
});

test('previewPrompt 可生成预览', () => {
  const { messages, sample } = previewPrompt({ prompt: makePrompt(), targetLang: 'zh-CN' });
  assert.ok(messages.system.includes('## Output Format'));
  assert.ok(messages.user.includes('quiet hum'));
  assert.equal(sample.items.length, 1);
});

/* ------------------------------ 输出解析 ------------------------------ */

const parse = (raw) => parseTranslations(raw, [{ id: 1, text: 'a' }, { id: 2, text: 'b' }]);

test('解析标准 JSON', () => {
  assert.deepEqual(parse('{"tr":[{"i":1,"t":"甲"},{"i":2,"t":"乙"}]}'), ['甲', '乙']);
});

test('解析 markdown 代码围栏', () => {
  const raw = '```json\n{"tr":[{"i":1,"t":"甲"},{"i":2,"t":"乙"}]}\n```';
  assert.deepEqual(parse(raw), ['甲', '乙']);
});

test('解析前后夹带解释文字', () => {
  const raw = '好的，以下是译文：\n{"tr":[{"i":1,"t":"甲"},{"i":2,"t":"乙"}]}\n希望有帮助。';
  assert.deepEqual(parse(raw), ['甲', '乙']);
});

test('解析字段别名 id/text 与 index/translation', () => {
  assert.deepEqual(parse('{"tr":[{"id":1,"text":"甲"},{"id":2,"text":"乙"}]}'), ['甲', '乙']);
  assert.deepEqual(parse('{"tr":[{"index":1,"translation":"甲"},{"index":2,"translation":"乙"}]}'), [
    '甲',
    '乙',
  ]);
});

test('解析字符串数组（按顺序）', () => {
  assert.deepEqual(parse('["甲","乙"]'), ['甲', '乙']);
});

test('解析对象映射 {"1":"甲"}', () => {
  assert.deepEqual(parse('{"1":"甲","2":"乙"}'), ['甲', '乙']);
});

test('解析无 i 字段的对象数组（按顺序兜底）', () => {
  assert.deepEqual(parse('{"tr":[{"t":"甲"},{"t":"乙"}]}'), ['甲', '乙']);
});

test('解析编号行兜底', () => {
  assert.deepEqual(parse('1. 甲\n2. 乙'), ['甲', '乙']);
});

test('解析单条裸文本', () => {
  const result = parseTranslations('甲', [{ id: 1, text: 'a' }]);
  assert.deepEqual(result, ['甲']);
});

test('缺失条目返回 null', () => {
  assert.deepEqual(parse('{"tr":[{"i":1,"t":"甲"}]}'), ['甲', null]);
});

test('非法条目字段不会抛错', () => {
  assert.deepEqual(parse('{"tr":[{"i":1,"t":null},{"i":2,"t":{"x":1}}]}'), [null, null]);
});

test('空输入返回全 null', () => {
  assert.deepEqual(parse(''), [null, null]);
});

test('越界 id 忽略', () => {
  assert.deepEqual(parse('{"tr":[{"i":9,"t":"甲"}]}'), [null, null]);
});

/* ------------------------------ 长文本切片 ------------------------------ */

test('短文本不切分', () => {
  assert.deepEqual(splitLongText('hello'), ['hello']);
});

test('长文本按句切分且内容完整', () => {
  const sentence = 'This is a sentence that should stay readable. ';
  const text = sentence.repeat(200); // ~9200 chars
  const parts = splitLongText(text, 1000);
  assert.ok(parts.length >= 9);
  for (const part of parts) assert.ok(part.length <= 1000);
  assert.equal(parts.join('').replace(/\s+/g, ' ').trim(), text.replace(/\s+/g, ' ').trim());
});

test('无标点长文本强制切分', () => {
  const text = 'a'.repeat(5000);
  const parts = splitLongText(text, 1200);
  assert.ok(parts.length >= 4);
  assert.equal(parts.join(''), text);
});

/* ------------------------------ 语言判断 ------------------------------ */

test('目标语言识别：中文', () => {
  assert.equal(looksLikeLang('这个页面已经翻译好了。', 'zh-CN'), true);
  assert.equal(looksLikeLang('This page is English.', 'zh-CN'), false);
  assert.equal(looksLikeLang('これは日本語です。', 'zh-CN'), false);
  // 中文为主、夹杂英文术语的段落也应判定为中文
  assert.equal(
    looksLikeLang('沉浸式双语网页翻译扩展，支持 PDF、EPUB 与 TXT 文件翻译 - Immersive Extension', 'zh-CN'),
    true,
  );
  assert.equal(looksLikeLang('The word 你好 means hello in Chinese.', 'zh-CN'), false);
  // 中文标题里夹着品牌/英文名时也不该再送去翻译
  assert.equal(looksLikeLang('沉浸式翻译 · Immersive Translate', 'zh-CN'), true);
});

test('目标语言识别：日文与英文', () => {
  assert.equal(looksLikeLang('これは日本語です。', 'ja'), true);
  assert.equal(looksLikeLang('This page is English.', 'en'), true);
  assert.equal(looksLikeLang('这个页面已经是中文。', 'en'), false);
});

test('目标语言识别：俄文/韩文', () => {
  assert.equal(looksLikeLang('Это русский текст.', 'ru'), true);
  assert.equal(looksLikeLang('한국어 문장입니다.', 'ko'), true);
});

test('可翻译文本判断', () => {
  assert.equal(hasTranslatableText('Home'), true);
  assert.equal(hasTranslatableText('首页'), true);
  assert.equal(hasTranslatableText('12345'), false);
  assert.equal(hasTranslatableText('... !!! ???'), false);
  assert.equal(hasTranslatableText('https://example.com/a/b'), false);
  assert.equal(hasTranslatableText('a@b.com'), false);
  assert.equal(hasTranslatableText('🙂🙂'), false);
});

test('跳过规则', () => {
  assert.equal(shouldSkipText('已经中文了', { targetLang: 'zh-CN' }), true);
  assert.equal(shouldSkipText('Hello world', { targetLang: 'zh-CN' }), false);
  assert.equal(
    shouldSkipText('已经中文了', { targetLang: 'zh-CN', skipSameLang: false }),
    false,
  );
  assert.equal(
    shouldSkipText('Hello world', { targetLang: 'en', sourceLang: 'en', skipSameLang: false }),
    true,
  );
});

test('页面语言猜测', () => {
  assert.equal(guessPageLanguage('Hello world, this is a page about things.'), 'en');
  assert.equal(guessPageLanguage('这是一个中文页面的内容，包含很多汉字。'), 'zh-CN');
  assert.equal(guessPageLanguage('これは日本語のページです。'), 'ja');
});

/* ------------------------------ 工具函数 ------------------------------ */

test('deepMerge 数组合并时整体替换', () => {
  const merged = deepMerge(
    { a: 1, list: [1, 2, 3], nested: { x: 1, y: 2 } },
    { list: [9], nested: { y: 3 } },
  );
  assert.deepEqual(merged, { a: 1, list: [9], nested: { x: 1, y: 3 } });
});

test('hashString 稳定且不同文本不同指纹', () => {
  assert.equal(hashString('hello'), hashString('hello'));
  assert.notEqual(hashString('hello'), hashString('hellp'));
});

test('hostMatches 支持子域与协议前缀', () => {
  assert.equal(hostMatches('www.youtube.com', 'youtube.com'), true);
  assert.equal(hostMatches('m.youtube.com', 'youtube.com'), true);
  assert.equal(hostMatches('notyoutube.com', 'youtube.com'), false);
  assert.equal(hostMatches('example.com', 'https://example.com/foo'), true);
});

test('parseSiteList 规范化输入', () => {
  assert.deepEqual(parseSiteList('https://www.Example.com/a, bilibili.com\nfoo'), [
    'example.com',
    'bilibili.com',
    'foo',
  ]);
});

test('normalizeWhitespace 折叠全角空格与换行', () => {
  assert.equal(normalizeWhitespace('  hello\u3000world\n\nnext  '), 'hello world next');
});

test('truncate 保留前缀并加省略号', () => {
  assert.equal(truncate('abcdef', 5), 'abcd…');
  assert.equal(truncate('abc', 5), 'abc');
});

/* ------------------------------ 供应商适配 ------------------------------ */

test('normalizeBaseUrl 补协议、去尾斜杠、保留路径', () => {
  assert.equal(normalizeBaseUrl('api.openai.com', 'openai'), 'https://api.openai.com');
  assert.equal(normalizeBaseUrl('https://api.x.com/v1///', 'openai'), 'https://api.x.com/v1');
  assert.equal(normalizeBaseUrl('localhost:11434/v1', 'openai'), 'http://localhost:11434/v1');
  assert.equal(normalizeBaseUrl('', 'anthropic'), 'https://api.anthropic.com/v1');
  assert.equal(normalizeBaseUrl('', 'gemini'), 'https://generativelanguage.googleapis.com/v1beta');
});

test('needsApiKey 对本地地址放行', () => {
  assert.equal(needsApiKey({ kind: 'openai', baseUrl: 'https://api.openai.com/v1' }), true);
  assert.equal(needsApiKey({ kind: 'openai', baseUrl: 'http://localhost:11434/v1' }), false);
  assert.equal(needsApiKey({ kind: 'openai', baseUrl: 'http://192.168.1.9:1234/v1' }), false);
  assert.equal(needsApiKey({ kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }), true);
  assert.equal(needsApiKey({ kind: 'openai', baseUrl: '' }), true);
});

test('buildHeaders 按协议生成鉴权头并允许自定义覆盖', () => {
  const openai = buildHeaders({
    kind: 'openai',
    apiKey: 'sk-1',
    headers: [{ name: 'X-Custom', value: 'yes' }],
  });
  assert.equal(openai.Authorization, 'Bearer sk-1');
  assert.equal(openai['X-Custom'], 'yes');

  const anthropic = buildHeaders({ kind: 'anthropic', apiKey: 'sk-ant' });
  assert.equal(anthropic['x-api-key'], 'sk-ant');
  assert.equal(anthropic['anthropic-version'], '2023-06-01');
  assert.equal(anthropic['anthropic-dangerous-direct-browser-access'], 'true');

  const local = buildHeaders({ kind: 'openai', apiKey: '' });
  assert.equal(local.Authorization, undefined);

  const overridden = buildHeaders({
    kind: 'openai',
    apiKey: 'sk-1',
    headers: [{ name: 'Authorization', value: 'Bearer custom' }],
  });
  assert.equal(overridden.Authorization, 'Bearer custom');
});

/* ------------------------------ 悬浮球 / 可读性 ------------------------------ */

test('颜色工具：解析常见格式', () => {
  assert.deepEqual(parseColor('#f00'), { r: 255, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor('#0054ff80'), { r: 0, g: 84, b: 255, a: 128 / 255 });
  assert.deepEqual(parseColor('rgba(10, 20, 30, .5)'), { r: 10, g: 20, b: 30, a: 0.5 });
  assert.equal(parseColor('not-a-color'), null);
  assert.equal(parseColor(''), null);
});

test('颜色工具：站点浅灰文字自动改为可读墨色', () => {
  const grey = parseColor('#8a8a8a');
  const white = parseColor('#ffffff');
  const ink = parseColor('#141413');
  assert.ok(contrastRatio(grey, white) < 4.5);
  assert.equal(readableInkFor(grey, white), '#141413');
  assert.equal(readableInkFor(ink, white), null);
  assert.equal(pickReadableInk(white), '#141413');
  assert.equal(pickReadableInk(parseColor('#101012')), '#f2f2ee');
  // 饱和彩色底（HN 橙色导航条）选对比度更高的深色
  assert.equal(pickReadableInk(parseColor('#ff6600')), '#141413');
  // 深色页面上本来就清晰的浅色文字保持不变
  assert.equal(readableInkFor(parseColor('#e8e8e6'), parseColor('#101012')), null);
});

test('配置：悬浮球默认开启，可手动关闭', () => {
  assert.equal(normalizeConfig({}).settings.widget.enabled, true);
  assert.equal(normalizeConfig({ settings: { widget: { enabled: false } } }).settings.widget.enabled, false);
  assert.equal(normalizeConfig({ settings: {} }).settings.widget.enabled, true);
});

/* ------------------------------ 结果 ------------------------------ */

if (failures.length) {
  console.error(`\n✗ ${failures.length} failed, ${passed} passed\n`);
  for (const { name, error } of failures) {
    console.error(`✗ ${name}`);
    console.error(`  ${String(error?.message || error).split('\n').join('\n  ')}`);
  }
  process.exit(1);
} else {
  console.log(`\n✓ ${passed} tests passed\n`);
}
