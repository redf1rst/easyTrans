/**
 * Subtitle engine behavior tests, using only Node built-ins.
 * Run from qingyi/: node tests/subtitle-engine.mjs
 *
 * Translation promises are controlled by each test. The injected clock skips
 * backoff delays; only the timeout/automatic-retry tests wait for short timers.
 * Assertions inspect requests, public cache reads, stats and update callbacks.
 */
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test } from 'node:test';
import {
  activeCuesAt,
  cueUpperBound,
  normalizeCues,
  normalizeSubtitleText,
  SubtitleScheduler,
} from '../src/content/subtitle-engine.js';

function check(name, run) {
  test(name, { concurrency: false, timeout: 1000 }, run);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness(t, { translate, onUpdate, ...options } = {}) {
  const calls = [];
  const callWaiters = [];
  const updateWaiters = [];
  let updates = 0;
  let clock = 0;
  const notify = (waiters, count) => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (count >= waiters[i].count) waiters.splice(i, 1)[0].resolve();
    }
  };
  const waitFor = (waiters, count, current) => {
    if (current >= count) return Promise.resolve();
    const waiter = deferred();
    waiters.push({ count, resolve: waiter.resolve });
    return waiter.promise;
  };
  const scheduler = new SubtitleScheduler({
    concurrency: 3,
    lookAhead: 10,
    batchSize: 2,
    timeoutMs: 1000,
    now: () => clock,
    ...options,
    translate(texts, requestOptions) {
      const pending = deferred();
      calls.push({ texts: [...texts], options: requestOptions, ...pending });
      notify(callWaiters, calls.length);
      return translate ? translate(texts, requestOptions) : pending.promise;
    },
    onUpdate() {
      updates++;
      notify(updateWaiters, updates);
      onUpdate?.();
    },
  });
  t.after(() => scheduler.stop());
  return {
    scheduler,
    calls,
    advance: (milliseconds) => { clock += milliseconds; },
    get updates() { return updates; },
    waitForCalls: (count) => waitFor(callWaiters, count, calls.length),
    waitForUpdates: (count) => waitFor(updateWaiters, count, updates),
  };
}

const textAt = (cues, time) => activeCuesAt(cues, time).map((cue) => cue.text);
const sent = (h) => h.calls.map((call) => call.texts);
const languageOptions = ({ signal, subtitleContext, ...options }) => options;

check('normalization retains cues beyond the old 800-cue cutoff', () => {
  const input = Array.from({ length: 1205 }, (_, i) => ({
    start: i * 2, end: i * 2 + 1, text: `caption ${i}`,
  }));
  const cues = normalizeCues(input);
  assert.equal(cues.length, 1205);
  assert.deepEqual(textAt(cues, 2408), ['caption 1204']);
  assert.deepEqual(textAt(cues, 2409), []);
});

check('normalization sorts, sanitizes and merges repeated adjacent captions without mutating input', () => {
  const input = [
    { start: 8, end: 9, text: 'later' },
    { start: 2.01, end: 3, text: 'Hello\n world' },
    { start: 1, end: 2, text: ' <i>Hello</i>\u200b  world ' },
    { start: -2, end: 0.5, text: 'opening' },
    { start: 3.2, end: 4, text: 'Hello world' },
  ];
  const before = structuredClone(input);
  assert.deepEqual(normalizeCues(input), [
    { start: 0, end: 0.5, text: 'opening' },
    { start: 1, end: 3, text: 'Hello world' },
    { start: 3.2, end: 4, text: 'Hello world' },
    { start: 8, end: 9, text: 'later' },
  ]);
  assert.deepEqual(input, before);
  assert.equal(normalizeSubtitleText(null), '');
  assert.equal(normalizeSubtitleText(' <b>line</b>\n \t two\u200b '), 'line two');
});

check('normalization discards invalid and wholly negative intervals, preserving valid numeric times', () => {
  for (const input of [undefined, null, {}, 'not cues', 17]) {
    assert.deepEqual(normalizeCues(input), []);
  }
  assert.deepEqual(normalizeCues([
    null,
    undefined,
    {},
    { start: -3, end: -1, text: 'before video' },
    { start: -1, end: 0, text: 'ends at zero' },
    { start: 2, end: 2, text: 'zero length' },
    { start: 3, end: 2, text: 'reversed' },
    { start: NaN, end: 5, text: 'bad start' },
    { start: 1, end: Infinity, text: 'bad end' },
    { start: -Infinity, end: 1, text: 'infinite start' },
    { start: 'bad', end: 5, text: 'not numeric' },
    { start: 0, end: 1, text: ' <b> </b>\u200b ' },
    { start: -0.5, end: 0.5, text: 'crosses zero' },
    { start: '2.5', end: '3.5', text: 'numeric strings' },
  ]), [
    { start: 0, end: 0.5, text: 'crosses zero' },
    { start: 2.5, end: 3.5, text: 'numeric strings' },
  ]);
});

check('active captions honor exact half-open boundaries and real gaps', () => {
  const cues = normalizeCues([
    { start: 0.1, end: 0.9, text: 'first' },
    { start: 1.1, end: 2, text: 'second' },
    { start: 2, end: 3, text: 'third' },
  ]);
  const cases = [
    [-1, []], [0.099999, []], [0.1, ['first']], [0.899999, ['first']],
    [0.9, []], [1, []], [1.099999, []], [1.1, ['second']],
    [1.999999, ['second']], [2, ['third']], [3, []],
  ];
  for (const [time, expected] of cases) {
    assert.deepEqual(textAt(cues, time), expected, `time=${time}`);
  }
  for (const time of [NaN, Infinity, -Infinity, undefined, null, '1']) {
    assert.deepEqual(activeCuesAt(cues, time), [], `invalid time=${String(time)}`);
  }
  assert.deepEqual(activeCuesAt([], 1), []);
});

check('upper bound includes every cue starting at the exact playhead', () => {
  const cues = normalizeCues([
    { start: 1, end: 2, text: 'a' },
    { start: 2, end: 3, text: 'b' },
    { start: 2, end: 4, text: 'c' },
    { start: 5, end: 6, text: 'd' },
  ]);
  assert.equal(cueUpperBound(cues, 0), 0);
  assert.equal(cueUpperBound(cues, 1), 1);
  assert.equal(cueUpperBound(cues, 2), 3);
  assert.equal(cueUpperBound(cues, 4.999), 3);
  assert.equal(cueUpperBound(cues, 5), 4);
  assert.equal(cueUpperBound([], 1), 0);
  assert.deepEqual(textAt(cues, 2), ['b', 'c']);
});

check('overlap lookup finds long captions behind hundreds of ended captions and deduplicates text', () => {
  const cues = normalizeCues([
    { start: 0, end: 1000, text: 'long background' },
    ...Array.from({ length: 240 }, (_, i) => ({
      start: i + 1, end: i + 1.5, text: `short ${i}`,
    })),
    { start: 300, end: 410, text: 'overlay' },
    { start: 350, end: 420, text: 'long background' },
    { start: 400, end: 405, text: 'foreground' },
  ]);
  assert.deepEqual(textAt(cues, 250), ['long background']);
  assert.deepEqual(textAt(cues, 402), ['overlay', 'long background', 'foreground']);
  assert.deepEqual(textAt(cues, 420), ['long background']);
  assert.deepEqual(textAt(cues, 1000), []);
});

check('scheduler translates only active captions and the current lookahead window, including its end', async (t) => {
  const h = harness(t, { concurrency: 1, lookAhead: 5, batchSize: 4 });
  h.scheduler.seek(10);
  h.scheduler.setCues(normalizeCues([
    { start: 0, end: 10, text: 'already ended' },
    { start: 1, end: 11, text: 'still active' },
    { start: 12, end: 13, text: 'nearby' },
    { start: 15, end: 16, text: 'window boundary' },
    { start: 15.001, end: 16, text: 'beyond window' },
    { start: 100, end: 101, text: 'far away' },
  ]));
  await nextTurn();
  assert.deepEqual(sent(h), [['still active']]);
  h.calls[0].resolve(['当前']);
  await nextTurn();
  assert.deepEqual(sent(h), [['still active'], ['nearby', 'window boundary']]);
  h.calls[1].resolve(['附近', '边界']);
  await nextTurn();
  assert.equal(h.calls.length, 3);
  assert.deepEqual(h.calls[2].texts, ['beyond window', 'far away']);
  h.calls[2].resolve(['超窗', '远处']);
  await nextTurn();
  assert.equal(h.scheduler.get('already ended'), '');
  assert.equal(h.scheduler.get('beyond window'), '超窗');
  assert.equal(h.scheduler.get('far away'), '远处');
  assert.deepEqual(h.scheduler.stats(), { ready: 3, total: 3, active: 0, cached: 5, failed: false });
});

check('lookahead follows playback rate and caps extreme rates', async (t) => {
  const h = harness(t, { concurrency: 1, lookAhead: 10, batchSize: 8 });
  h.scheduler.seek(100, 2);
  h.scheduler.setCues(normalizeCues([
    { start: 120, end: 121, text: 'twice speed edge' },
    { start: 120.01, end: 121, text: 'outside twice speed' },
    { start: 140, end: 141, text: 'maximum edge' },
    { start: 140.01, end: 141, text: 'outside maximum' },
  ]));
  await nextTurn();
  assert.deepEqual(sent(h), [['twice speed edge']]);
  h.calls[0].resolve(['二倍边界']);
  await nextTurn();
  h.scheduler.seek(100, 100);
  await nextTurn();
  assert.deepEqual(sent(h), [
    ['twice speed edge'],
    ['outside twice speed', 'maximum edge', 'outside maximum'],
    ['outside twice speed', 'maximum edge'],
  ]);
  h.calls[1].resolve(['过时', '过时', '过时']);
  h.calls[2].resolve(['附近', '上限']);
  await nextTurn();
  assert.equal(h.scheduler.get('outside maximum'), '');
});

check('negative and nonnumeric seeks use the beginning of the timeline', async (t) => {
  const h = harness(t, { lookAhead: 0 });
  h.scheduler.seek(-50, -3);
  h.scheduler.setCues(normalizeCues([
    { start: 0, end: 1, text: 'opening' },
    { start: 10, end: 11, text: 'later' },
  ]));
  await nextTurn();
  assert.deepEqual(sent(h), [['opening'], ['later']]);
  h.calls[0].resolve(['开场']);
  h.calls[1].resolve(['后来']);
  await nextTurn();
  for (const time of [NaN, undefined, 'invalid', -1]) h.scheduler.seek(time);
  await nextTurn();
  assert.equal(h.calls.length, 2);
  assert.equal(h.scheduler.stats().total, 1);
});

check('prefetch leaves a concurrency lane for an uncached current caption after seek', async (t) => {
  const h = harness(t, { concurrency: 3, batchSize: 1 });
  h.scheduler.setCues(normalizeCues([
    { start: 1, end: 2, text: 'old future a' },
    { start: 2, end: 3, text: 'old future b' },
    { start: 3, end: 4, text: 'old future c' },
    { start: 100, end: 101, text: 'new current' },
    { start: 102, end: 103, text: 'new future' },
  ]));
  await nextTurn();
  assert.deepEqual(sent(h), [['old future a'], ['old future b'], ['old future c']]);
  assert.equal(h.scheduler.stats().active, 3);
  h.scheduler.seek(100);
  await nextTurn();
  assert.deepEqual(sent(h), [['old future a'], ['old future b'], ['old future c'], ['new current'], ['new future']]);
  assert.ok(h.calls.slice(0, 3).every((call) => call.options.signal.aborted));
  assert.equal(h.scheduler.stats().active, 2);
  h.calls[0].resolve(['旧甲']);
  await nextTurn();
  assert.equal(h.calls.length, 5, 'a late cancelled result must not dispatch more work');
  assert.equal(h.scheduler.get('old future a'), '');
  h.calls[3].resolve(['新当前']);
  await nextTurn();
  assert.equal(h.scheduler.get('new current'), '新当前');
  assert.ok(sent(h).flat().includes('old future c'));
});

check('a seek preempts an obsolete worker even with concurrency one', async (t) => {
  const h = harness(t, { concurrency: 1, batchSize: 1 });
  h.scheduler.setCues(normalizeCues([
    { start: 0, end: 1, text: 'old current' },
    { start: 1, end: 2, text: 'old queued' },
    { start: 100, end: 101, text: 'seek destination' },
    { start: 102, end: 103, text: 'destination future' },
  ]));
  await nextTurn();
  h.scheduler.seek(100);
  await nextTurn();
  assert.deepEqual(sent(h), [['old current'], ['seek destination']]);
  assert.equal(h.calls[0].options.signal.aborted, true);
  h.calls[0].resolve(['旧当前']);
  await nextTurn();
  assert.equal(h.scheduler.get('old current'), '');
  assert.equal(h.calls.length, 2);
  h.calls[1].resolve(['目标']);
  await nextTurn();
  assert.deepEqual(h.calls[2].texts, ['destination future']);
  assert.ok(!sent(h).flat().includes('old queued'));
});

check('consecutive seeks abort obsolete requests without exhausting default concurrency', async (t) => {
  const h = harness(t, { concurrency: 3, lookAhead: 60, batchSize: 6 });
  const positions = Array.from({ length: 10 }, (_, i) => (i + 1) * 100);
  const cues = Array.from({ length: 12 }, (_, i) => ({ start: i + 1, end: i + 2, text: `old future ${i}` }));
  for (const start of positions) {
    cues.push({ start, end: start + 1, text: `current ${start}` });
    for (let i = 0; i < 12; i++) cues.push({ start: start + i + 2, end: start + i + 3, text: `future ${start}:${i}` });
  }
  h.scheduler.setCues(normalizeCues(cues));
  await nextTurn();
  assert.equal(h.calls.length, 3, 'near work may use the reserved lane before seeks');
  for (const time of positions) {
    const before = h.calls.length;
    h.scheduler.seek(time);
    await nextTurn();
    assert.deepEqual(h.calls[before].texts, [`current ${time}`]);
    assert.ok(h.calls.slice(0, before).every((call) => call.options.signal.aborted));
    assert.ok(h.calls.filter((call) => !call.options.signal.aborted).length <= 3);
    assert.ok(h.scheduler.stats().active <= 3);
  }
  const latest = h.calls.find((call) => call.texts[0] === 'current 1000');
  for (const call of h.calls.filter((call) => call.options.signal.aborted)) {
    call.resolve(call.texts.map((text) => `late ${text}`));
  }
  await nextTurn();
  assert.equal(h.updates, 0);
  assert.equal(h.scheduler.stats().failed, false);
  assert.equal(h.scheduler.get('current 100'), '');
  latest.resolve(['最新位置']);
  await nextTurn();
  assert.equal(h.scheduler.get('current 1000'), '最新位置');
});

check('a caption becoming active is promoted out of a hanging prefetch batch', async (t) => {
  const h = harness(t, { concurrency: 2, batchSize: 2 });
  h.scheduler.setCues(normalizeCues([
    { start: 5, end: 6, text: 'now current' },
    { start: 7, end: 8, text: 'still future' },
  ]));
  await nextTurn();
  assert.deepEqual(sent(h), [['now current', 'still future']]);
  h.scheduler.seek(5);
  await nextTurn();
  assert.equal(h.calls[0].options.signal.aborted, true);
  assert.deepEqual(h.calls[1].texts, ['now current']);
  h.calls[0].resolve(['过时', '未来']);
  await nextTurn();
  assert.equal(h.scheduler.get('now current'), '');
  h.calls[1].resolve(['当前']);
  await nextTurn();
  assert.equal(h.scheduler.get('now current'), '当前');
  assert.deepEqual(h.calls[2].texts, ['still future']);
});

check('seeking backward preempts an urgent caption that remains in the future window', async (t) => {
  const h = harness(t, { concurrency: 1, lookAhead: 60 });
  h.scheduler.seek(100);
  h.scheduler.setCues(normalizeCues([
    { start: 90, end: 91, text: 'backward destination' },
    { start: 100, end: 101, text: 'old urgent still in window' },
  ]));
  await nextTurn();
  h.scheduler.seek(90);
  await nextTurn();
  assert.equal(h.calls[0].options.signal.aborted, true);
  assert.deepEqual(h.calls[1].texts, ['backward destination']);
});

check('changing live text immediately aborts an obsolete live translation', async (t) => {
  const h = harness(t, { concurrency: 1 });
  h.scheduler.setLive('old live caption');
  await nextTurn();
  h.scheduler.setLive('new live caption');
  await nextTurn();
  assert.equal(h.calls[0].options.signal.aborted, true);
  assert.deepEqual(h.calls[1].texts, ['new live caption']);
  h.calls[0].resolve(['旧字幕']);
  h.calls[1].resolve(['新字幕']);
  await nextTurn();
  assert.equal(h.scheduler.get('old live caption'), '');
  assert.equal(h.scheduler.get('new live caption'), '新字幕');
});

check('overlapping current captions are all scheduled before future captions', async (t) => {
  const h = harness(t, { concurrency: 2, batchSize: 1 });
  h.scheduler.seek(5);
  h.scheduler.setCues(normalizeCues([
    { start: 0, end: 20, text: 'long current' },
    { start: 4, end: 6, text: 'short current' },
    { start: 7, end: 8, text: 'future' },
  ]));
  await nextTurn();
  assert.deepEqual(sent(h), [['long current'], ['short current']]);
  h.calls[0].resolve(['长字幕']);
  h.calls[1].resolve(['短字幕']);
  await nextTurn();
  assert.deepEqual(h.calls[2].texts, ['future']);
});

check('pending and cached cue context is never sent twice across playback frames', async (t) => {
  const h = harness(t);
  h.scheduler.setCues(normalizeCues([
    { start: 0, end: 1, text: 'repeated' },
    { start: 1, end: 2, text: 'different' },
    { start: 3, end: 4, text: 'repeated' },
  ]));
  for (let i = 0; i < 30; i++) h.scheduler.seek(0.5);
  await nextTurn();
  assert.deepEqual(sent(h), [['repeated'], ['different', 'repeated']]);
  h.calls[0].resolve(['重复']);
  h.calls[1].resolve(['不同', '再次重复']);
  await nextTurn();
  for (let i = 0; i < 30; i++) h.scheduler.seek(i % 2 ? 0.5 : 3.5);
  await nextTurn();
  assert.equal(h.calls.length, 2);
  assert.equal(h.scheduler.get('repeated'), '重复');
  assert.equal(h.scheduler.stats().failed, false);
});

check('live captions are normalized and carry independent source/target/cache options', async (t) => {
  const h = harness(t);
  h.scheduler.reset({ sourceLang: 'ja', targetLang: 'zh-CN', cacheKey: 'track:ja:zh' });
  h.scheduler.setLive(' <b>first</b>\u200b\n line ');
  await nextTurn();
  assert.deepEqual(h.calls[0].texts, ['first line']);
  assert.deepEqual(languageOptions(h.calls[0].options), { sourceLang: 'ja', targetLang: 'zh-CN', cacheKey: 'track:ja:zh' });
  assert.ok(h.calls[0].options.signal instanceof AbortSignal);
  h.calls[0].options.sourceLang = 'mutated by translator';
  h.calls[0].resolve(['第一行']);
  await nextTurn();
  h.scheduler.setLive('second line');
  await nextTurn();
  assert.deepEqual(languageOptions(h.calls[1].options), { sourceLang: 'ja', targetLang: 'zh-CN', cacheKey: 'track:ja:zh' });
  h.scheduler.reset();
  h.scheduler.setLive('third line');
  await nextTurn();
  assert.deepEqual(languageOptions(h.calls[2].options), { sourceLang: 'auto', targetLang: '', cacheKey: '' });
});

for (const outcome of ['resolve', 'reject']) {
  check(`reset discards a late ${outcome} without disturbing a new request for the same text`, async (t) => {
    const h = harness(t);
    h.scheduler.setLive('same caption');
    await nextTurn();
    h.scheduler.reset({ sourceLang: 'en', targetLang: 'fr', cacheKey: 'new generation' });
    h.scheduler.setLive('same caption');
    await nextTurn();
    assert.equal(h.calls.length, 2);
    h.calls[0][outcome](outcome === 'resolve' ? ['stale translation'] : new Error('late failure'));
    await nextTurn();
    assert.equal(h.scheduler.get('same caption'), '');
    assert.equal(h.updates, 0);
    assert.equal(h.scheduler.stats().active, 1);
    assert.equal(h.scheduler.stats().failed, false);
    h.calls[1].resolve(['nouveau']);
    await nextTurn();
    assert.equal(h.scheduler.get('same caption'), 'nouveau');
    assert.equal(h.updates, 1);
  });
}

check('reset before the dispatch microtask drops old text instead of sending it with new language options', async (t) => {
  const h = harness(t);
  h.scheduler.reset({ sourceLang: 'en', targetLang: 'ja', cacheKey: 'old track' });
  h.scheduler.setLive('old caption');
  h.scheduler.reset({ sourceLang: 'fr', targetLang: 'zh-CN', cacheKey: 'new track' });
  h.scheduler.setLive('new caption');
  await nextTurn();
  assert.deepEqual(sent(h), [['new caption']]);
  assert.deepEqual(languageOptions(h.calls[0].options), { sourceLang: 'fr', targetLang: 'zh-CN', cacheKey: 'new track' });
  h.calls[0].resolve(['新字幕']);
  await nextTurn();
  assert.equal(h.scheduler.get('old caption'), '');
  assert.equal(h.scheduler.get('new caption'), '新字幕');
});

check('stop before the dispatch microtask prevents an obsolete network request', async (t) => {
  const h = harness(t);
  h.scheduler.setLive('never sent');
  h.scheduler.stop();
  await nextTurn();
  assert.deepEqual(sent(h), []);
  assert.equal(h.updates, 0);
  assert.equal(h.scheduler.get('never sent'), '');
});

check('stop drops late results and prevents work until an explicit reset', async (t) => {
  const h = harness(t);
  h.scheduler.setLive('before stop');
  await nextTurn();
  h.scheduler.stop();
  h.scheduler.seek(100);
  h.scheduler.setCues([{ start: 100, end: 101, text: 'ignored timeline' }]);
  h.scheduler.setLive('ignored live');
  h.calls[0].resolve(['late']);
  await nextTurn();
  assert.equal(h.calls.length, 1);
  assert.equal(h.scheduler.get('before stop'), '');
  assert.equal(h.updates, 0);
  assert.equal(h.scheduler.stats().active, 0);
  h.scheduler.reset();
  h.scheduler.setLive('after reset');
  await nextTurn();
  h.calls[1].resolve(['恢复']);
  await nextTurn();
  assert.equal(h.scheduler.get('after reset'), '恢复');
});

check('rejections back off, increase the retry delay, and stop retrying after success', async (t) => {
  const h = harness(t);
  h.scheduler.setLive('retry me');
  await nextTurn();
  h.calls[0].reject(new Error('temporary failure'));
  await nextTurn();
  assert.equal(h.scheduler.stats().failed, true);
  for (let i = 0; i < 20; i++) h.scheduler.seek(0);
  h.advance(1000);
  h.scheduler.seek(0);
  await nextTurn();
  assert.equal(h.calls.length, 1, 'frames and early retries must not bypass backoff');
  h.advance(1000);
  h.scheduler.seek(0);
  await nextTurn();
  assert.equal(h.calls.length, 2);
  h.calls[1].reject(new Error('still unavailable'));
  await nextTurn();
  h.advance(2000);
  h.scheduler.seek(0);
  await nextTurn();
  assert.equal(h.calls.length, 2, 'the second failure must wait longer than the first');
  h.advance(2000);
  h.scheduler.seek(0);
  await nextTurn();
  assert.equal(h.calls.length, 3);
  h.calls[2].resolve(['  成功  ']);
  await nextTurn();
  h.advance(60_000);
  for (let i = 0; i < 20; i++) h.scheduler.seek(0);
  await nextTurn();
  assert.equal(h.calls.length, 3);
  assert.equal(h.scheduler.get('retry me'), '成功');
  assert.equal(h.scheduler.stats().failed, false);
});

check('synchronous translator exceptions become backed-off failures', async (t) => {
  const h = harness(t, { translate: () => { throw new Error('synchronous translator failure'); } });
  h.scheduler.setLive('throwing request');
  await nextTurn();
  assert.equal(h.calls.length, 1);
  assert.equal(h.updates, 1);
  assert.equal(h.scheduler.get('throwing request'), '');
  assert.equal(h.scheduler.stats().failed, true);
  h.scheduler.seek(0);
  await nextTurn();
  assert.equal(h.calls.length, 1);
  h.advance(2000);
  h.scheduler.seek(0);
  await nextTurn();
  assert.equal(h.calls.length, 2);
});

check('a due retry runs automatically without another seek', async (t) => {
  const h = harness(t);
  h.scheduler.setLive('automatic retry');
  await nextTurn();
  h.calls[0].reject(new Error('temporary'));
  await nextTurn();
  // Rearm just before the first retry deadline, then advance only the logical clock.
  h.advance(1499);
  h.scheduler.seek(0);
  assert.equal(h.calls.length, 1);
  h.advance(1);
  await h.waitForCalls(2);
  h.calls[1].resolve(['自动重试成功']);
  await nextTurn();
  assert.equal(h.scheduler.get('automatic retry'), '自动重试成功');
  assert.equal(h.scheduler.stats().failed, false);
});

check('a short request timeout frees its lane, ignores a late result, and permits a later retry', async (t) => {
  const h = harness(t, { concurrency: 1, timeoutMs: 10 });
  h.scheduler.setLive('slow request');
  await h.waitForUpdates(1);
  assert.equal(h.calls.length, 1);
  assert.equal(h.scheduler.stats().active, 0);
  assert.equal(h.scheduler.stats().failed, true);
  h.calls[0].resolve(['too late']);
  await nextTurn();
  assert.equal(h.scheduler.get('slow request'), '');
  assert.equal(h.updates, 1);
  h.advance(2000);
  h.scheduler.seek(0);
  await h.waitForCalls(2);
  h.calls[1].resolve(['on time']);
  await nextTurn();
  assert.equal(h.scheduler.get('slow request'), 'on time');
  assert.equal(h.scheduler.stats().failed, false);
});

for (const action of ['reset', 'stop']) {
  check(`${action} clears both in-flight timeout and scheduled retry timers`, async (t) => {
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const activeTimers = new Set();
    globalThis.setTimeout = (callback, delay, ...args) => {
      const timer = originalSetTimeout(() => {
        activeTimers.delete(timer);
        callback(...args);
      }, delay);
      activeTimers.add(timer);
      return timer;
    };
    globalThis.clearTimeout = (timer) => {
      activeTimers.delete(timer);
      return originalClearTimeout(timer);
    };
    t.after(() => {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
      for (const timer of activeTimers) originalClearTimeout(timer);
    });
    const h = harness(t, { concurrency: 3, batchSize: 1 });
    h.scheduler.setCues(normalizeCues([
      { start: 1, end: 2, text: 'will fail' },
      { start: 2, end: 3, text: 'still pending' },
    ]));
    await nextTurn();
    assert.equal(h.calls.length, 2);
    h.calls[0].reject(new Error('retry later'));
    await nextTurn();
    assert.ok(activeTimers.size >= 2, 'fixture must have a retry timer and a pending job timer');
    h.scheduler[action]();
    assert.equal(activeTimers.size, 0, 'lifecycle cleanup must leave no scheduler timer running');
    const updates = h.updates;
    h.calls[1].resolve(['late']);
    await nextTurn();
    assert.equal(h.updates, updates);
    assert.equal(h.scheduler.get('still pending'), '');
  });
}

check('cache pressure must not repeatedly translate successful captions at a stationary playhead', async (t) => {
  const h = harness(t, { concurrency: 1, batchSize: 1, cacheLimit: 1 });
  h.scheduler.setCues(normalizeCues([
    { start: 1, end: 2, text: 'first in window' },
    { start: 2, end: 3, text: 'second in window' },
  ]));
  await nextTurn();
  assert.deepEqual(h.calls[0].texts, ['first in window']);
  h.calls[0].resolve(['第一条']);
  await nextTurn();
  assert.deepEqual(h.calls[1].texts, ['second in window']);
  h.calls[1].resolve(['第二条']);
  await nextTurn();
  for (let i = 0; i < 20; i++) h.scheduler.seek(0);
  await nextTurn();
  assert.deepEqual(sent(h), [['first in window'], ['second in window']],
    'evicting a successful result must not create an endless translation cycle');
});

const malformedBatches = [
  ['short array', ['only one translation']],
  ['extra array item', ['first translation', 'second translation', 'unexpected third']],
  ['empty array', []],
  ['null result', null],
  ['undefined result', undefined],
  ['string instead of array', 'AB'],
  ['array-like object', { 0: 'first translation', 1: 'second translation', length: 2 }],
];
for (const [description, values] of malformedBatches) {
  check(`malformed batch (${description}) cannot shift or populate the translation cache`, async (t) => {
    const h = harness(t, { concurrency: 1, batchSize: 2 });
    h.scheduler.setCues(normalizeCues([
      { start: 1, end: 2, text: 'first source' },
      { start: 2, end: 3, text: 'second source' },
    ]));
    await nextTurn();
    assert.deepEqual(h.calls[0].texts, ['first source', 'second source']);
    h.calls[0].resolve(values);
    await nextTurn();
    assert.equal(h.scheduler.get('first source'), '', 'an unaligned batch cannot identify the first item safely');
    assert.equal(h.scheduler.get('second source'), '', 'an unaligned batch cannot identify the second item safely');
    assert.equal(h.scheduler.stats().failed, true);
    assert.equal(h.calls.length, 1, 'malformed responses must back off instead of spinning');
    h.advance(2000);
    h.scheduler.seek(0);
    await nextTurn();
    assert.deepEqual(h.calls[1].texts, ['first source', 'second source']);
    h.calls[1].resolve(['第一译文', '第二译文']);
    await nextTurn();
    assert.equal(h.scheduler.get('first source'), '第一译文');
    assert.equal(h.scheduler.get('second source'), '第二译文');
    assert.equal(h.scheduler.stats().failed, false);
    assert.equal(h.calls.length, 2);
  });
}

check('aligned batches retain valid text and retry only empty or non-string items', async (t) => {
  const h = harness(t, { concurrency: 1, batchSize: 4, nearBatchSize: 4 });
  h.scheduler.setCues(normalizeCues([
    { start: 1, end: 2, text: 'good' },
    { start: 2, end: 3, text: 'blank' },
    { start: 3, end: 4, text: 'number' },
    { start: 4, end: 5, text: 'null' },
  ]));
  await nextTurn();
  assert.deepEqual(h.calls[0].texts, ['good', 'blank', 'number', 'null']);
  h.calls[0].resolve(['  有效译文  ', ' \n\t ', 123, null]);
  await nextTurn();
  assert.equal(h.scheduler.get('good'), '有效译文');
  for (const text of ['blank', 'number', 'null']) assert.equal(h.scheduler.get(text), '');
  assert.equal(h.scheduler.stats().failed, true);
  assert.equal(h.calls.length, 1);
  h.advance(2000);
  h.scheduler.seek(0);
  await nextTurn();
  assert.deepEqual(h.calls[1].texts, ['blank', 'number', 'null']);
  h.calls[1].resolve(['空项恢复', '数字项恢复', 'null 项恢复']);
  await nextTurn();
  assert.deepEqual(h.scheduler.stats(), { ready: 4, total: 4, active: 0, cached: 4, failed: false });
  assert.equal(h.calls.length, 2);
});
