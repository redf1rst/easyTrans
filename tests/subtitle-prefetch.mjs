import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { SubtitleScheduler, normalizeCues } from '../src/content/subtitle-engine.js';

function controlled(t, options = {}) {
  const calls = [];
  const scheduler = new SubtitleScheduler({ timeoutMs: 1000, ...options,
    translate(texts, { signal }) {
      return new Promise(resolve => calls.push({ texts, signal, resolve }));
    },
  });
  t.after(() => scheduler.stop());
  return { scheduler, calls };
}

test('normal playback retains useful prefetch across several short cue boundaries', async t => {
  const { scheduler, calls } = controlled(t, { concurrency: 3 });
  scheduler.setCues(normalizeCues([
    { start: .1, end: .25, text: 'short one' },
    { start: .25, end: .4, text: 'short two' },
    { start: .4, end: 2, text: 'still upcoming' },
  ]));
  await flush();
  const first = calls.find(call => call.texts.includes('short one'));
  assert.deepEqual(first.texts, ['short one', 'short two']);
  for (const time of [.1, .15, .249, .25, .3]) scheduler.advance(time);
  await flush();
  assert.equal(first.signal.aborted, false);
  assert.equal(calls.filter(call => call.texts.includes('short two')).length, 1);
  first.resolve(['短句一', '短句二']);
  await flush();
  assert.equal(scheduler.get('short two'), '短句二');
});

test('same-track timeline refresh preserves a near-prefetch that just became active', async t => {
  const { scheduler, calls } = controlled(t, { concurrency: 3 });
  const cues = normalizeCues([
    { start: 1, end: 1.4, text: 'now active' },
    { start: 2, end: 2.4, text: 'still near' },
  ]);
  scheduler.setCues(cues);
  await flush();
  assert.deepEqual(calls[0].texts, ['now active', 'still near']);
  const originalSignal = calls[0].signal;

  // A normal media-clock tick can make this cue active without representing a
  // seek. Replacing cues with equivalent objects must keep its useful request.
  scheduler.advance(1.05);
  scheduler.setCues(cues.map(cue => ({ ...cue })));
  await flush();

  assert.equal(originalSignal.aborted, false);
  assert.equal(calls.length, 1, 'the existing batch must not be cancelled and resent');
  calls[0].resolve(['已就绪', '后续']);
  await flush();
  assert.equal(scheduler.get('now active'), '已就绪');
  assert.equal(scheduler.get('still near'), '后续');
});

test('near captions use short batches while distant captions retain batch throughput', async t => {
  const { scheduler, calls } = controlled(t);
  scheduler.setCues(normalizeCues(Array.from({ length: 15 }, (_, i) => ({
    start: i < 2 ? i + 1 : 20 + i, end: i < 2 ? i + 2 : 21 + i, text: `line ${i}`,
  }))));
  await flush();
  assert.equal(calls[0].texts.length, 2);
  assert.equal(calls[1].texts.length, 6);
});

test('default prefetch extends to two minutes including short future cues', async t => {
  const { scheduler, calls } = controlled(t);
  scheduler.setCues(normalizeCues([
    { start: 90, end: 90.1, text: 'advance short cue' },
    { start: 120, end: 121, text: 'window edge' },
    { start: 121, end: 122, text: 'outside' },
  ]));
  await flush();
  assert.deepEqual(calls[0].texts, ['advance short cue', 'window edge']);
});

test('unannounced large clock jumps preempt obsolete work while normal ticks do not', async t => {
  const { scheduler, calls } = controlled(t, { concurrency: 1 });
  scheduler.setCues(normalizeCues([
    { start: 1, end: 2, text: 'old' },
    { start: 100, end: 102, text: 'destination' },
  ]));
  await flush();
  scheduler.advance(100);
  await flush();
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(calls[1].texts, ['destination']);
});
