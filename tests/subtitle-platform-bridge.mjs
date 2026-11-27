/** Passive platform bridge tests. Run: node tests/subtitle-platform-bridge.mjs */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
const source = await readFile(new URL('../src/content/page-bridge.js', import.meta.url), 'utf8');
const routes = [
  ['netflix', 'https://www.netflix.com/watch/A'],
  ['primevideo', 'https://www.primevideo.com/detail/A'],
  ['disneyplus', 'https://www.disneyplus.com/video/A'],
  ['vimeo', 'https://vimeo.com/123456'],
  ['ted', 'https://www.ted.com/talks/test'],
  ['coursera', 'https://www.coursera.org/learn/course/lecture/A'],
  ['udemy', 'https://www.udemy.com/course/test/learn/lecture/A'],
  ['khanacademy', 'https://www.khanacademy.org/science/test'],
];
const vtt = (text = 'Bound caption') => `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${text}`;
const tick = async () => { for (let n = 0; n < 6; n++) await setImmediate(); };
function track(language = 'en', mode = 'showing', text = 'Native caption') {
  const result = new EventTarget();
  Object.assign(result, { language, mode, kind: 'subtitles', label: language,
    cues: text == null ? [] : [{ startTime: 1, endTime: 2, text,
      getCueAsHTML() { assert.fail('No HTML cue sink'); } }] });
  return result;
}
function video(tracks = [], urls = []) {
  const result = new EventTarget();
  const list = [...tracks];
  const events = new EventTarget();
  list.addEventListener = events.addEventListener.bind(events);
  list.removeEventListener = events.removeEventListener.bind(events);
  const elements = tracks.map((item, index) => ({ track: item, src: urls[index] || '', default: false }));
  return Object.assign(result, { textTracks: list, currentSrc: 'blob:A', src: '', paused: false, ended: false,
    isConnected: true, elements, getBoundingClientRect: () => ({ width: 640, height: 360 }),
    querySelectorAll: (selector) => selector === 'track' ? elements : [],
    play() { assert.fail('No playback mutation'); }, pause() { assert.fail('No playback mutation'); } });
}
function harness(t, url, videos, fetcher = () => new Response(vtt())) {
  const location = new URL(url); const messages = []; const handlers = new Map();
  const intervals = []; const calls = []; const timers = new Set(); let token = 0;
  const window = { addEventListener(type, fn) { handlers.set(type, [...(handlers.get(type) || []), fn]); },
    postMessage(message) { messages.push(structuredClone(message)); },
    fetch(input, init) { calls.push({ input, init }); return Promise.resolve(fetcher(input, init)); } };
  const document = { querySelector: () => null, querySelectorAll: (selector) => selector === 'video' ? videos : [] };
  const context = vm.createContext({ window, document, location, URL, URLSearchParams, Promise,
    TextDecoder, AbortController, Date,
    DOMParser: class { constructor() { assert.fail('No DOMParser'); } },
    trustedTypes: { createPolicy() { assert.fail('No permissive Trusted Types policy'); } },
    setTimeout(fn, delay) { const id = globalThis.setTimeout(fn, delay); timers.add(id); return id; },
    clearTimeout(id) { globalThis.clearTimeout(id); timers.delete(id); },
    setInterval(fn) { intervals.push(fn); return intervals.length; } });
  vm.runInContext(source, context, { timeout: 1000 });
  t.after(() => { for (const id of timers) globalThis.clearTimeout(id); });
  return { window, messages, calls, location, videos,
    async request(type = 'qy-subtitle-platform-snapshot-request', resultType = 'qy-subtitle-platform-snapshot') {
      const id = `p-${++token}`;
      for (const fn of handlers.get('message') || []) fn({ source: window, data: { source: 'qingyi-content', type, token: id } });
      await tick();
      const result = messages.findLast((message) => message.type === resultType && message.token === id);
      assert.ok(result, `Missing ${resultType}`); return result;
    },
    async observe() { for (const fn of intervals) fn(); await tick(); },
    async capture(path, body = vtt()) { const previous = fetcher; fetcher = () => new Response(body); await window.fetch(new URL(path, location)); fetcher = previous; await tick(); },
  };
}
for (const [provider, url] of routes) {
  test(`${provider}: passive native track snapshot and token`, async (t) => {
    const en = track(); const h = harness(t, url, [video([en])]);
    const snapshot = await h.request();
    assert.equal(snapshot.provider, provider); assert.equal(snapshot.native, true);
    assert.equal(snapshot.pending, false); assert.equal(snapshot.off, false);
    assert.equal(snapshot.videoIndex, 0); assert.ok(snapshot.videoKey);
    assert.deepEqual(snapshot.cues, [{ start: 1, end: 2, text: 'Native caption' }]);
    assert.equal(snapshot.tracks[0].selected, true); assert.equal(en.mode, 'showing');
    const result = await h.request('qy-subtitle-cues-request', 'qy-subtitle-cues-result');
    assert.equal(result.native, true);
    assert.equal(h.messages.findLast((message) => message.type === 'qy-subtitle-cues-update' && message.cues)?.native, true);
    assert.equal(h.calls.length, 0);
  });
  test(`${provider}: exact DOM track URL fetch, no unrelated capture`, async (t) => {
    const en = track('en', 'hidden', null); const media = video([en], [`${new URL(url).origin}/captions/one.vtt?lang=en`]);
    const h = harness(t, url, [media]);
    await h.capture('/captions/foreign.vtt?lang=en', vtt('FOREIGN'));
    assert.equal((await h.request()).cues, null);
    const result = await h.request('qy-subtitle-cues-request', 'qy-subtitle-cues-result');
    assert.equal(result.cues[0].text, 'Bound caption');
    assert.equal(result.native, false);
    assert.equal((await h.request()).native, false);
    const calls = h.calls.length;
    const cached = await h.request('qy-subtitle-cues-request', 'qy-subtitle-cues-result');
    assert.equal(cached.native, false); assert.deepEqual(cached.cues, result.cues);
    assert.equal(h.calls.length, calls);
    assert.equal(h.messages.findLast((message) => message.type === 'qy-subtitle-cues-update' && message.cues)?.native, false);
    assert.equal(en.mode, 'hidden');
  });
  test(`${provider}: source/element identity replacement clears cached captions`, async (t) => {
    const media = video([track()]); const h = harness(t, url, [media]); const first = await h.request();
    media.currentSrc = ''; media.textTracks.length = 0; await h.observe();
    const next = await h.request(); assert.notEqual(next.mediaKey, first.mediaKey); assert.equal(next.cues, null);
    h.videos[0] = video([]); await h.observe(); const replaced = await h.request();
    assert.notEqual(replaced.videoKey, next.videoKey); assert.equal(replaced.cues, null);
  });
}
test('identical network and native cues retain explicit source through updates and cache', async (t) => {
  const en = track('en', 'hidden', null);
  const h = harness(t, routes[0][1], [video([en], ['https://www.netflix.com/captions/one.vtt?lang=en'])]);
  const network = await h.request('qy-subtitle-cues-request', 'qy-subtitle-cues-result');
  assert.equal(network.native, false);
  en.cues = [{ startTime: 1, endTime: 2, text: 'Bound caption' }];
  en.dispatchEvent(new Event('cuechange'));
  await tick();
  const update = h.messages.findLast((message) => message.type === 'qy-subtitle-cues-update' && message.cues);
  assert.equal(update.native, true); assert.deepEqual(update.cues, network.cues);
  assert.equal((await h.request('qy-subtitle-cues-request', 'qy-subtitle-cues-result')).native, true);
  assert.equal(h.calls.length, 1); assert.equal(en.mode, 'hidden');
});
test('unbound same-origin, foreign-directory and cross-origin captions never publish', async (t) => {
  const h = harness(t, routes[0][1], [video()]);
  for (const path of ['/captions/one.vtt?lang=en', '/captions/B/en.vtt?lang=en', '/captions/en.vtt?lang=en&mediaId=B', 'https://cdn.example.test/B/en.vtt?lang=en']) {
    await h.capture(path, vtt('FOREIGN VIDEO B'));
    assert.equal((await h.request()).cues, null, path);
  }
  assert.ok(!h.messages.some((message) => message.cues?.some((cue) => cue.text.includes('FOREIGN'))));
});
test('positive URL media binding is isolated from two players and other languages', async (t) => {
  const h = harness(t, routes[0][1], [video()]);
  await h.capture('/captions/en.vtt?lang=en&mediaId=A');
  assert.equal((await h.request()).cues[0].text, 'Bound caption');
  await h.capture('/captions/fr.vtt?lang=fr&mediaId=A', vtt('PREFETCH FRENCH'));
  assert.equal((await h.request()).cues[0].text, 'Bound caption');
  const other = harness(t, routes[0][1], [video(), video()]);
  await other.capture('/captions/en.vtt?lang=en&mediaId=A');
  assert.equal((await other.request()).cues, null);
});
test('all disabled is off; multiple showing is pending, no network', async (t) => {
  const en = track('en', 'disabled'); const fr = track('fr', 'disabled');
  const h = harness(t, routes[0][1], [video([en, fr])]);
  assert.equal((await h.request()).off, true); en.mode = fr.mode = 'showing'; await h.observe();
  const pending = await h.request(); assert.equal(pending.pending, true); assert.equal(pending.cues, null);
  assert.equal(h.calls.length, 0);
});
test('cuechange updates native text; old video listener cannot restore old media', async (t) => {
  const en = track(); const old = video([en]); const h = harness(t, routes[0][1], [old]);
  en.cues[0].text = 'Changed'; en.dispatchEvent(new Event('cuechange'));
  assert.equal((await h.request()).cues[0].text, 'Changed');
  h.videos[0] = video([]); await h.observe(); en.dispatchEvent(new Event('cuechange'));
  assert.equal((await h.request()).cues, null);
});
test('metadata must prove current media and cannot swap a native URL by language', async (t) => {
  const h = harness(t, routes[0][1], [video()]);
  await h.capture('/api/playback?videoId=B', JSON.stringify({ videoId: 'B', subtitles: [{ language: 'en', url: '/captions/B.vtt', selected: true }] }));
  await h.capture('/captions/B.vtt', vtt('FOREIGN'));
  assert.equal((await h.request()).cues, null);
  const selected = harness(t, routes[0][1], [video([track('en', 'showing', null)], ['https://www.netflix.com/captions/selected.vtt'])]);
  await selected.capture('/api/playback?videoId=A', JSON.stringify({ videoId: 'A', subtitles: [{ language: 'en', url: '/captions/wrong.vtt', selected: true }] }));
  await selected.capture('/captions/wrong.vtt', vtt('WRONG SAME LANGUAGE'));
  assert.equal((await selected.request()).cues, null);
});
