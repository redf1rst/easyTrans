import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { SubtitleScheduler, normalizeCues } from '../src/content/subtitle-engine.js';
import { composeMessages } from '../src/common/prompt.js';
import { DEFAULT_PROMPT, STORAGE_KEY } from '../src/common/constants.js';
import { defaultConfig, invalidateConfigCache } from '../src/common/storage.js';
import { translateItems } from '../src/background/translator.js';
import { translationCache } from '../src/background/cache.js';

const fragments = ['When the engineer', 'who designed the bridge', 'reviewed the measurements,',
  'she realized that', 'the foundations needed', 'additional support.'];
const subtitle = {
  before: [], after: fragments.slice(1, 3),
  sentence: { segments: fragments, focus: 0, startOpen: false, endOpen: false },
};

// A sentence is still reference data, while the output remains one t per timed cue.
test('rollback keeps 1.4.7 sentence references without requesting placement metadata', () => {
  const messages = composeMessages({
    prompt: { base: DEFAULT_PROMPT, styleId: 'default', overrides: {}, userSuffix: '' },
    targetLang: 'zh-CN', sourceLang: 'en',
    items: [{ id: 'first', text: fragments[0], subtitle }],
  });
  assert.deepEqual(JSON.parse(messages.user), { items: [{ i: 1, t: fragments[0], context: subtitle }] });
  assert.match(messages.system, /context\.sentence\.segments/);
  assert.match(messages.system, /Translate only each item's t, returning exactly one result for its i/);
  assert.doesNotMatch(messages.system, /placement|semantic information share|dominant|ownership|normal fallback/i);
  assert.doesNotMatch(messages.user, /placement|share|owner/i);
});

test('rollback displays a completed fragment before other sentence requests finish', async t => {
  const calls = [];
  const scheduler = new SubtitleScheduler({
    concurrency: 3, batchSize: 1, nearBatchSize: 1, timeoutMs: 30_000,
    translate(texts, request) {
      return new Promise(resolve => calls.push({ texts, request, resolve }));
    },
  });
  t.after(() => scheduler.stop());
  const cues = normalizeCues(fragments.map((text, i) => ({ start: i, end: i + 1, text })));
  scheduler.seek(0);
  scheduler.setCues(cues);
  await flush();
  assert.ok(calls.length > 1, 'neighbor requests are still pending');
  const first = calls.find(call => call.texts[0] === fragments[0]);
  assert.deepEqual(first.request.subtitleContext[0], subtitle);
  first.resolve(['当工程师']);
  await flush();
  assert.equal(scheduler.get(fragments[0], cues[0]), '当工程师');
  assert.equal(scheduler.get(fragments[1], cues[1]), '');
  assert.equal(scheduler.entries.get(scheduler.cueKeys.get(cues[0])).placementPlan, undefined);
});

test('rollback translator returns ordinary t immediately and ignores surplus placement output', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const config = defaultConfig();
  Object.assign(config.settings, { skipSameLang: false, batchItems: 16, batchChars: 30_000, concurrency: 1 });
  Object.assign(config.providers[0], { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'rollback-test-only' });
  const previousChrome = globalThis.chrome;
  globalThis.chrome = { storage: {
    local: { get: async () => ({ [STORAGE_KEY]: structuredClone(config) }), set: async () => {} },
    session: { set: async () => {} },
  } };
  translationCache.clear();
  invalidateConfigCache();
  t.after(() => {
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
    translationCache.clear();
    invalidateConfigCache();
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ tr: [{
      i: 1, t: '当工程师', placement: { sentences: [{ t: '不应使用的整句译文', parts: [] }] },
    }] }) }, finish_reason: 'stop' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const result = await translateItems({ items: [{ id: 'first', text: fragments[0], subtitle }], targetLang: 'zh-CN', sourceLang: 'en' });
  assert.equal(calls.length, 1, 'no whole-sentence repair or extra translation request');
  assert.deepEqual(result.results, [{ id: 'first', text: '当工程师' }]);
  assert.doesNotMatch(calls[0].messages[0].content, /placement|semantic information share|normal fallback/i);
  assert.deepEqual(JSON.parse(calls[0].messages[1].content).items[0].context, subtitle);
});
