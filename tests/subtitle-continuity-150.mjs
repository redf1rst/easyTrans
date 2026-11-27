import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { SubtitleScheduler, normalizeCues } from '../src/content/subtitle-engine.js';

function controlled(t, options = {}) {
  const calls = [];
  const scheduler = new SubtitleScheduler({ timeoutMs: 1000, lookAhead: 2,
    batchSize: 2, nearBatchSize: 1, ...options,
    translate(texts, { signal }) {
      return new Promise(resolve => calls.push({ texts: [...texts], signal, resolve }));
    },
  });
  t.after(() => scheduler.stop());
  return { scheduler, calls };
}

function cues(count, start = 1, step = 1) {
  return normalizeCues(Array.from({ length: count }, (_, index) => ({
    start: start + index * step, end: start + index * step + .5, text: `line ${index}`,
  })));
}

async function resolveAll(calls) {
  for (let index = 0; index < calls.length; index += 1) {
    const call = calls[index];
    call.resolve(call.texts.map(text => `译:${text}`));
    await flush();
  }
}

test('complete timelines start bounded background pretranslation without delaying near cues', async t => {
  const { scheduler, calls } = controlled(t, { concurrency: 3, backgroundLimit: 4, backgroundBatchMax: 8 });
  scheduler.setCues(cues(24));
  await flush();

  // Near work owns the initial lanes. Once those requests resolve, the
  // spare-lane frontier continues beyond the lookahead without playback.
  assert.deepEqual(calls[0].texts, ['line 0']);
  assert.deepEqual(calls[1].texts, ['line 1']);
  assert.equal(calls.slice(2).some(call => call.texts.some(text => text === 'line 2')), false);
  assert.equal(calls[0].signal.aborted, false);
  for (let index = 0; index < calls.length; index += 1) {
    calls[index].resolve(calls[index].texts.map(text => `译:${text}`));
    await flush();
  }
  assert.ok(calls.some(call => call.texts.some(text => /^line ([89]|1\d|2\d)/.test(text))));
  assert.ok(calls.every(call => call.texts.length <= 8));
});

test('concurrency one never lets background work starve near cues', async t => {
  const { scheduler, calls } = controlled(t, { concurrency: 1, backgroundLimit: 4 });
  scheduler.setCues(cues(6));
  await flush();
  assert.deepEqual(calls.map(call => call.texts), [['line 0']]);
  calls[0].resolve(['near 0']);
  await flush();
  assert.deepEqual(calls.map(call => call.texts), [['line 0'], ['line 1']]);
  calls[1].resolve(['near 1']);
  await flush();
  assert.ok(calls.length >= 3);
  assert.ok(calls[2].texts.includes('line 2'));
});

test('background frontier continuously drains a long track and stays cache bounded', async t => {
  const { scheduler, calls } = controlled(t, {
    concurrency: 3, backgroundLimit: 5, backgroundBatchMax: 6, cacheLimit: 3,
  });
  scheduler.setCues(cues(24));
  await flush();
  await resolveAll(calls);
  await flush();

  const requested = new Set(calls.flatMap(call => call.texts));
  assert.equal(requested.size, 24);
  assert.ok(scheduler.cache.size <= 3);
  assert.ok(scheduler.entries.size <= 3 + scheduler.candidates().length + 5);
});



test('a sparse ten-cue ten-minute timeline drains beyond the lookahead', async t => {
  const { scheduler, calls } = controlled(t, { concurrency: 2, lookAhead: 120, batchSize: 1, backgroundLimit: 3 });
  scheduler.setCues(normalizeCues(Array.from({ length: 10 }, (_, index) => ({
    start: index * 60, end: (index + 1) * 60, text: `line ${index}`,
  }))));
  await flush();
  for (let index = 0; index < calls.length; index += 1) {
    calls[index].resolve(calls[index].texts.map(text => `译:${text}`));
    await flush();
  }
  const requested = new Set(calls.flatMap(call => call.texts));
  assert.equal(requested.size, 10);
  assert.ok(requested.has('line 9'));
  assert.ok(calls.some(call => call.texts.includes('line 9')));
});

test('a newly near cue uses the reserved lane before distant background work', async t => {
  const { scheduler, calls } = controlled(t, { concurrency: 3, lookAhead: 60, batchSize: 1 });
  scheduler.setCues(normalizeCues([
    { start: 20, end: 21, text: 'remote one' },
    { start: 30, end: 31, text: 'remote two' },
    { start: 100, end: 101, text: 'distant background' },
  ]));
  await flush();
  assert.deepEqual(calls.map(call => call.texts), [['remote one'], ['remote two']]);
  assert.equal(scheduler.stats().active, 2);

  scheduler.setCues(normalizeCues([
    { start: 5, end: 6, text: 'new near' },
    { start: 20, end: 21, text: 'remote one' },
    { start: 30, end: 31, text: 'remote two' },
    { start: 100, end: 101, text: 'distant background' },
  ]));
  await flush();
  assert.deepEqual(calls[2].texts, ['new near']);
  assert.equal(calls[2].signal.aborted, false);
});

test('a real seek cancels obsolete background work and starts destination work', async t => {
  const { scheduler, calls } = controlled(t, { concurrency: 3, backgroundLimit: 8 });
  scheduler.setCues(cues(24));
  await flush();
  let background;
  for (let index = 0; index < 12 && !background; index += 1) {
    const call = calls[index];
    call.resolve(call.texts.map(text => `译:${text}`));
    await flush();
    background = calls.find(item => item.texts.some(text => /^line (8|9|1\d|2\d)/.test(text)));
  }
  assert.ok(background, 'background work should begin from the complete timeline');

  scheduler.seek(6);
  await flush();
  assert.equal(background.signal.aborted, true);
  assert.ok(calls.some(call => call.texts.includes('line 6')));
});
