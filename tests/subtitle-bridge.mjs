/**
 * Page-world bridge regressions using Node built-ins only.
 * Run: node tests/subtitle-bridge.mjs
 *
 * The bridge runs unchanged in a VM. Assertions use postMessage, fetch and XHR,
 * not private bridge functions. DOMParser and policy creation throw so the XML
 * path cannot silently depend on sinks prohibited by strict Trusted Types.
 * Network time and the identity observer are advanced explicitly by each test.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../src/content/page-bridge.js', import.meta.url), 'utf8');
const ASR = {
  languageCode: 'en', kind: 'asr', vssId: 'a.en',
  baseUrl: 'https://www.youtube.com/api/timedtext?v=one&lang=en&kind=asr',
};
const MANUAL = {
  languageCode: 'en', vssId: '.en',
  baseUrl: 'https://www.youtube.com/api/timedtext?v=one&lang=en',
};
const EN = { id: 1, lan: 'en', lan_doc: 'English', subtitle_url: 'https://aisubtitle.hdslb.com/bfs/subtitle/en.json' };
const FR = { id: 2, lan: 'fr', lan_doc: 'French', subtitle_url: 'https://aisubtitle.hdslb.com/bfs/subtitle/fr.json' };
const json3 = (text = 'Hello') => ({ events: [{ tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: text }] }] });
const biliBody = (text = 'Bili') => ({ body: [{ from: 0, to: 1, content: text }] });
const check = (name, run) => test(name, { concurrency: false, timeout: 3000 }, run);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function settle() {
  for (let count = 0; count < 6; count += 1) await nextTurn();
}

function xmlEntities(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity) => {
    if (entity[0] !== '#') return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[entity.toLowerCase()];
    const hex = entity[1].toLowerCase() === 'x';
    return String.fromCodePoint(Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10));
  });
}

class XmlElement {
  constructor(tagName, attributes, parentElement) {
    this.nodeType = 1;
    this.tagName = tagName;
    this.localName = tagName.split(':').at(-1);
    this.attributes = attributes;
    this.parentElement = parentElement;
    this.childNodes = [];
  }
  hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
  getAttribute(name) { return this.attributes[name] ?? null; }
}

class FixtureDOMParser {
  parseFromString(xml, type) {
    assert.equal(type, 'text/xml');
    const stack = [];
    const elements = [];
    let malformed = false;
    let root = null;
    const tokens = xml.match(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<[^>]+>|[^<]+/g) || [];
    for (const token of tokens) {
      if (token.startsWith('<?') || token.startsWith('<!--')) continue;
      if (token.startsWith('</')) {
        if (stack.pop()?.tagName !== token.slice(2, -1).trim()) malformed = true;
      } else if (token.startsWith('<![CDATA[')) {
        stack.at(-1)?.childNodes.push({ nodeType: 4, nodeValue: token.slice(9, -3) });
      } else if (token.startsWith('<')) {
        const tag = token.match(/^<([\w:.-]+)/)?.[1];
        if (!tag) { malformed = true; continue; }
        const attributes = {};
        for (const match of token.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/gs)) attributes[match[1]] = xmlEntities(match[3]);
        const parent = stack.at(-1) || null;
        const node = new XmlElement(tag, attributes, parent);
        if (parent) parent.childNodes.push(node);
        else if (root) malformed = true;
        else root = node;
        elements.push(node);
        if (!token.endsWith('/>')) stack.push(node);
      } else if (stack.length) {
        stack.at(-1).childNodes.push({ nodeType: 3, nodeValue: xmlEntities(token) });
      } else if (token.trim()) {
        malformed = true;
      }
    }
    malformed ||= stack.length > 0 || !root;
    return {
      documentElement: root,
      getElementsByTagName(name) {
        if (name === 'parsererror') return malformed ? [{}] : [];
        return name === '*' ? elements : elements.filter((node) => node.tagName === name);
      },
    };
  }
}

function harness(t, {
  provider = 'youtube', url, initial, tracks = [ASR, MANUAL], biliTracks = [],
  fetcher = () => Response.json(json3()),
  selected = { languageCode: 'en', kind: 'asr', vssId: 'a.en' },
  pressed = 'true',
  menu = true,
  activeLan = 'en',
  activeId = '',
} = {}) {
  const messages = [];
  const calls = [];
  const waiters = new Set();
  const handlers = new Map();
  const timers = new Map();
  const intervals = new Set();
  const timerDelays = [];
  const data = {
    selected, tracks,
    videoId: 'one', responseId: 'one', pressed, menu, activeLan, activeId,
  };
  const location = new URL(url || (provider === 'youtube'
    ? 'https://www.youtube.com/watch?v=one#ignored'
    : 'https://www.bilibili.com/video/BVone?p=1#ignored'));
  const player = {
    getVideoData: () => ({ video_id: data.videoId }),
    getPlayerResponse: () => ({
      videoDetails: { videoId: data.responseId },
      captions: { playerCaptionsTracklistRenderer: { captionTracks: data.tracks } },
    }),
    getOption: (_module, option) => option === 'track' ? data.selected : [],
    setOption() { assert.fail('The bridge must never switch the player track'); },
    pauseVideo() { assert.fail('The bridge must never pause playback'); },
  };
  class Xhr extends EventTarget {
    open(method, requestUrl) { this.method = method; this.url = requestUrl; }
    send(body) { this.sentBody = body; }
    get responseText() {
      this.textReads = (this.textReads || 0) + 1;
      if (this.responseType === 'json') throw new Error('responseText must not be read for JSON XHR');
      return this.text || '';
    }
    finish(value, type = 'json', status = 200) {
      this.status = status;
      this.responseType = type;
      this.response = value;
      this.text = typeof value === 'string' ? value : JSON.stringify(value);
      this.dispatchEvent(new Event('load'));
      this.dispatchEvent(new Event('loadend'));
    }
  }
  let handler = fetcher;
  const window = {
    XMLHttpRequest: Xhr,
    postMessage(message) {
      const cloned = structuredClone(message);
      messages.push(cloned);
      for (const waiter of [...waiters]) {
        if (!waiter.predicate(cloned)) continue;
        waiters.delete(waiter);
        waiter.resolve(cloned);
      }
    },
    addEventListener(name, callback) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(callback);
    },
    fetch(input, init) {
      const call = { input, init, receiver: this };
      calls.push(call);
      call.promise = Promise.resolve(handler(input, init));
      return call.promise;
    },
  };
  window.__INITIAL_STATE__ = initial === undefined ? {
    videoData: { aid: 100, bvid: 'BVone', cid: 11, pages: [{ page: 1, cid: 11 }, { page: 2, cid: 22 }], subtitle: { list: biliTracks } },
  } : initial;
  const document = {
    querySelector(selector) {
      if (selector === '#movie_player') return provider === 'youtube' ? player : null;
      if (selector === '#shorts-player') return provider === 'youtube' && data.shortsPlayer ? data.shortsPlayer : null;
      if (selector.includes('ytp-subtitles-button')) return data.pressed == null ? null : { getAttribute: () => data.pressed };
      if (selector.includes('bpx-player-ctrl-subtitle-close-switch')) {
        return data.biliCloseActive ? { getAttribute: () => null, textContent: '关闭字幕' } : null;
      }
      if (selector.includes('bpx-player') && data.menu) return {
        getAttribute: (name) => name === 'data-lan' ? data.activeLan : name === 'data-id' ? data.activeId : null,
        textContent: data.activeLan,
        querySelector: () => null,
      };
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '.bpx-player-ctrl-subtitle-language-item' && data.biliMenuItems) return data.biliMenuItems;
      return [];
    },
  };
  let now = Date.now();
  let serial = 0;
  class ClockDate extends Date { static now() { return now; } }
  const context = vm.createContext({
    window, document, location, URL, URLSearchParams, TextDecoder, AbortController,
    // Native browser fetch and MAIN-world Promise share a realm. Keep that
    // property in this VM so Promise assimilation cannot delay response.clone().
    Promise,
    DOMParser: class { constructor() { assert.fail('No DOMParser sink may be used under strict Trusted Types'); } },
    trustedTypes: { createPolicy() { assert.fail('The bridge must not create a Trusted Types policy'); } },
    Date: ClockDate,
    setTimeout(callback, delay) {
      timerDelays.push(delay);
      const id = ++serial;
      timers.set(id, { callback, at: now + delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval(callback) { intervals.add(callback); return ++serial; },
  });
  vm.runInContext(source, context, { filename: 'page-bridge.js' });
  const dispatch = (type, token = type) => {
    for (const callback of handlers.get('message') || []) callback({ source: window, data: { source: 'qingyi-content', type, token } });
  };
  const waitFor = (predicate) => new Promise((resolve) => waiters.add({ predicate, resolve }));
  let token = 0;
  const request = (type = 'qy-subtitle-cues-request', resultType = 'qy-subtitle-cues-result') => {
    const requestToken = `test-${++token}`;
    const answer = waitFor((message) => message.type === resultType && message.token === requestToken);
    dispatch(type, requestToken);
    return answer;
  };
  t.after(() => { timers.clear(); intervals.clear(); waiters.clear(); });
  return {
    window, data, location, messages, calls, timerDelays, dispatch,
    request,
    language: () => request('qy-subtitle-lang-request', 'qy-subtitle-lang-result'),
    updates: () => messages.filter((message) => message.type === 'qy-subtitle-cues-update'),
    nextUpdate: () => waitFor((message) => message.type === 'qy-subtitle-cues-update' && message.cues),
    setFetch: (next) => { handler = next; },
    observe: () => { for (const callback of intervals) callback(); },
    advance(milliseconds) {
      now += milliseconds;
      for (;;) {
        const due = [...timers].find(([, timer]) => timer.at <= now);
        if (!due) break;
        timers.delete(due[0]);
        due[1].callback();
      }
    },
    xhr(urlValue) {
      const xhr = new window.XMLHttpRequest();
      xhr.open('GET', urlValue);
      xhr.send();
      return xhr;
    },
  };
}

function assertIdentity(result, expected = {}) {
  for (const field of ['provider', 'cues', 'language', 'mediaKey', 'trackKey', 'pageKey']) assert.ok(Object.hasOwn(result, field), field);
  assert.equal(result.source, 'qingyi-page');
  for (const [field, value] of Object.entries(expected)) assert.deepEqual(result[field], value, field);
}

check('json3 merges append deltas, honors offsets and ends before the next new line', async (t) => {
  const payload = { events: [
    { tStartMs: 0, id: 1, wpWinPosId: 1 },
    { tStartMs: 0, dDurationMs: 12000, wWinId: 1, segs: [{ utf8: 'Hello', tOffsetMs: 250 }] },
    { tStartMs: 500, dDurationMs: 8000, wWinId: 1, aAppend: 1, segs: [{ utf8: ' world' }] },
    { tStartMs: 1000, wWinId: 1, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 1500, dDurationMs: 5000, wWinId: 1, segs: [{ utf8: 'Next line' }] },
  ] };
  const h = harness(t, { fetcher: () => Response.json(payload) });
  const result = await h.request();
  assert.deepEqual(result.cues, [
    { start: 0.25, end: 1.5, text: 'Hello world' },
    { start: 1.5, end: 6.5, text: 'Next line' },
  ]);
  assertIdentity(result, { provider: 'youtube', language: 'en', mediaKey: 'youtube:one', pageKey: 'https://www.youtube.com/watch?v=one' });
});

check('json3 removes a rolling previous line but retains genuine repeated captions', async (t) => {
  const payload = { events: [
    { tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: 'Old line' }] },
    { tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: 'Old line\n' }, { utf8: 'New line', tOffsetMs: 700 }] },
    { tStartMs: 2500, dDurationMs: 5000, segs: [{ utf8: 'New line' }] },
  ] };
  const h = harness(t, { fetcher: () => Response.json(payload) });
  const result = await h.request();
  assert.deepEqual(result.cues, [
    { start: 0, end: 1.7, text: 'Old line' },
    { start: 1.7, end: 2.5, text: 'New line' },
    { start: 2.5, end: 7.5, text: 'New line' },
  ]);
});

check('VTT supports settings, entities, tags and short cues without stretching duration', async (t) => {
  const vtt = 'WEBVTT\n\nNOTE ignored\ncomment\n\nidentifier\n00:00:01.250 --> 00:00:01.400 align:start\n<c>Hello &amp; bye</c>\n\n00:00:02.000 --> 00:00:03.100\nNext';
  const h = harness(t, { fetcher: () => new Response(vtt) });
  assert.deepEqual((await h.request()).cues, [
    { start: 1.25, end: 1.4, text: 'Hello & bye' },
    { start: 2, end: 3.1, text: 'Next' },
  ]);
});

check('XML handles both timedtext milliseconds and legacy seconds', async (t) => {
  const xml = '<timedtext><body><p t="1250" d="1750"><s>Hello</s><s> &amp; bye</s></p><text start="4.5" dur="0.4">legacy text</text></body></timedtext>';
  const h = harness(t, { fetcher: () => new Response(xml) });
  assert.deepEqual((await h.request()).cues, [
    { start: 1.25, end: 3, text: 'Hello & bye' },
    { start: 4.5, end: 4.9, text: 'legacy text' },
  ]);
});

check('TTML handles inherited begins, end/dur, frames, ticks, namespaces and br', async (t) => {
  const xml = '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ttp:frameRate="25" ttp:tickRate="10"><body begin="1s"><div begin="500ms"><p begin="00:00:01.250" end="00:00:02.500">A<br/>B</p><p begin="100f" dur="5t">Frames and ticks</p></div></body></tt>';
  const h = harness(t, { fetcher: () => new Response(xml) });
  assert.deepEqual((await h.request()).cues, [
    { start: 2.75, end: 4, text: 'A B' },
    { start: 5.5, end: 6, text: 'Frames and ticks' },
  ]);
});

check('Bili JSON retains 51000 cues instead of the old 800-cue prefix', async (t) => {
  const payload = { body: Array.from({ length: 51_000 }, (_, index) => ({ from: index, to: index + 0.5, content: `Cue ${index}` })) };
  const h = harness(t, { provider: 'bilibili', biliTracks: [EN], fetcher: () => Response.json(payload) });
  const result = await h.request();
  assert.equal(result.cues.length, 51_000);
  assert.deepEqual(result.cues.at(-1), { start: 50_999, end: 50_999.5, text: 'Cue 50999' });
  assertIdentity(result, { provider: 'bilibili', language: 'en', mediaKey: 'bilibili:BVone:cid:11' });
});

check('URL-object fetch preserves the native promise and readable body, and captured pushes deduplicate', async (t) => {
  const h = harness(t);
  const update = h.nextUpdate();
  const input = new URL(ASR.baseUrl);
  const init = { credentials: 'omit' };
  const promise = h.window.fetch(input, init);
  assert.equal(promise, h.calls[0].promise);
  assert.equal(h.calls[0].input, input);
  assert.equal(h.calls[0].init, init);
  assert.equal(h.calls[0].receiver, h.window);
  assert.deepEqual(await (await promise).json(), json3());
  await settle();
  assert.equal(h.updates().filter((message) => message.cues).length, 1, 'native capture must publish its timeline');
  assertIdentity(await update, { provider: 'youtube', language: 'en' });
  const count = h.updates().length;
  await h.window.fetch(input);
  await settle();
  assert.equal(h.updates().length, count);
  assert.equal((await h.request()).cues[0].text, 'Hello');
  assert.equal(h.calls.length, 2, 'a cached request must not issue another fetch');
});

check('owned fetch bypasses capture and reports the same identity through language requests', async (t) => {
  const h = harness(t);
  const result = await h.request();
  await settle();
  assert.equal(h.updates().filter((message) => message.cues).length, 1);
  assert.ok(h.calls.length <= 2);
  const language = await h.language();
  assertIdentity(language, { language: result.language, mediaKey: result.mediaKey, trackKey: result.trackKey, pageKey: result.pageKey, cues: null });
});

check('YouTube matching isolates v, lang, kind and tlang', async (t) => {
  const h = harness(t);
  await h.request();
  h.data.selected = { languageCode: 'en', vssId: '.en' };
  const manual = await h.language();
  assert.equal(h.updates().at(-1).cues, null);
  await h.window.fetch(ASR.baseUrl);
  await settle();
  assert.equal(h.updates().at(-1).cues, null, 'ASR must not fill a manual track');
  h.data.selected = { languageCode: 'en', kind: 'asr', vssId: 'a.en', translationLanguage: { languageCode: 'de' } };
  const translated = await h.language();
  assert.notEqual(manual.trackKey, translated.trackKey);
  assert.equal(translated.language, 'de');
  for (const url of [ASR.baseUrl, `${ASR.baseUrl}&tlang=fr`, ASR.baseUrl.replace('v=one', 'v=two'), ASR.baseUrl.replace('lang=en', 'lang=fr')]) await h.window.fetch(url);
  await settle();
  assert.equal(h.updates().at(-1).cues, null);
  const update = h.nextUpdate();
  await h.window.fetch(`${ASR.baseUrl}&tlang=de`);
  assertIdentity(await update, { language: 'de', trackKey: translated.trackKey });
});

check('captions off has a stable identity, clears the timeline and does not fetch', async (t) => {
  const h = harness(t);
  await h.request();
  const count = h.calls.length;
  h.data.pressed = 'false';
  const first = await h.language();
  const second = await h.language();
  assert.equal(first.trackKey, 'youtube:off');
  assert.equal(first.off, true);
  assert.equal(second.trackKey, first.trackKey);
  assert.equal(h.updates().at(-1).cues, null);
  assert.equal(h.updates().at(-1).off, true);
  assert.equal((await h.request()).cues, null);
  assert.equal(h.calls.length, count);
});

check('YouTube without native CC enabled stays pending and does not auto-fetch captions', async (t) => {
  const h = harness(t, { selected: null, pressed: null });
  const result = await h.request();
  assert.equal(result.trackKey, 'youtube:pending');
  assert.equal(result.cues, null);
  assert.equal(h.calls.length, 0);
  // Background timedtext prefetch while CC is not on must not publish or leak cues
  await h.window.fetch(ASR.baseUrl);
  await settle();
  assert.equal(h.updates().filter((m) => m.cues).length, 0);
  // Once native CC is enabled, captions load normally (and don't use stale suppressed ASR)
  h.data.pressed = 'true';
  const enabledResult = await h.request();
  assert.ok(enabledResult.cues?.length > 0);
  assert.equal(h.calls.length > 1, true);
});

check('Bilibili without native subtitle enabled stays pending and does not auto-fetch captions', async (t) => {
  const h = harness(t, { provider: 'bilibili', biliTracks: [EN, FR], menu: false, fetcher: () => Response.json(biliBody()) });
  const result = await h.request();
  assert.equal(result.trackKey, 'bilibili:pending');
  assert.equal(result.cues, null);
  assert.equal(h.calls.length, 0);
  // Background Bilibili subtitle XHR while native switch is not open must not publish captions
  h.xhr(EN.subtitle_url).finish(biliBody('Prefetched while off'));
  assert.equal(h.updates().filter((m) => m.cues).length, 0);
  // When menu items exist with none active, treat as explicitly off
  h.data.biliMenuItems = [{}];
  const offResult = await h.language();
  assert.equal(offResult.trackKey, 'bilibili:off');
  assert.equal(offResult.off, true);
  assert.equal((await h.request()).cues, null);
  assert.equal(h.calls.length, 0);
  // When close-switch is active, also treat as explicitly off
  h.data.biliMenuItems = [];
  h.data.biliCloseActive = true;
  const closeSwitchResult = await h.language();
  assert.equal(closeSwitchResult.trackKey, 'bilibili:off');
  assert.equal(closeSwitchResult.off, true);
  // Once a language track is selected, captions load normally
  h.data.biliCloseActive = false;
  h.data.menu = true;
  h.data.activeLan = 'en';
  const onResult = await h.request();
  assert.equal(onResult.cues[0].text, 'Bili');
  assert.equal(onResult.off, false);
});

check('transient native menu absence preserves the last selected track', async (t) => {
  const h = harness(t);
  h.data.selected = { languageCode: 'en', kind: 'asr', vssId: 'a.en', translationLanguage: { languageCode: 'de' } };
  const selected = await h.language();
  h.data.selected = null;
  h.data.pressed = null;
  assert.equal((await h.language()).trackKey, selected.trackKey);
});

check('late native fetch responses from the previous media never push a timeline', async (t) => {
  const pending = deferred();
  const h = harness(t, { fetcher: () => pending.promise });
  const request = h.window.fetch(new URL(ASR.baseUrl));
  h.location.href = 'https://www.youtube.com/watch?v=two';
  assert.equal((await h.language()).mediaKey, 'youtube:two');
  const count = h.updates().length;
  pending.resolve(Response.json(json3('Old video')));
  await request;
  await settle();
  assert.equal(h.updates().length, count);
  assert.equal(h.updates().at(-1).cues, null);
});

check('fixed embed URLs follow the active player video and discard old cached/native captions', async (t) => {
  const h = harness(t, { url: 'https://www.youtube.com/embed/one?enablejsapi=1#ignored' });
  const original = await h.request();
  const fixedPageKey = original.pageKey;
  const pending = deferred();
  h.setFetch(() => pending.promise);
  const oldFetch = h.window.fetch(ASR.baseUrl);
  const oldXhr = h.xhr(ASR.baseUrl);
  h.data.videoId = 'two'; // loadVideoById changes the player without changing the iframe URL.
  h.observe();
  const next = await h.language();
  assertIdentity(next, { mediaKey: 'youtube:two', pageKey: fixedPageKey, cues: null });
  assertIdentity(h.updates().at(-1), { mediaKey: 'youtube:two', cues: null });
  const count = h.updates().length;
  pending.resolve(Response.json(json3('Old embed fetch')));
  await oldFetch;
  oldXhr.finish(json3('Old embed XHR'));
  await settle();
  assert.equal(h.updates().length, count, 'late captions must not restore the old embed timeline');
  h.data.responseId = 'two';
  h.data.tracks = [{ ...ASR, baseUrl: ASR.baseUrl.replace('v=one', 'v=two') }];
  h.setFetch(() => Response.json(json3('New embed video')));
  const calls = h.calls.length;
  const current = await h.request();
  assertIdentity(current, { mediaKey: 'youtube:two', pageKey: fixedPageKey });
  assert.equal(current.cues[0].text, 'New embed video');
  assert.ok(h.calls.slice(calls).every((call) => new URL(call.input).searchParams.get('v') === 'two'));
});

check('embed player changes abort owned loads while retaining URL fallback before player initialization', async (t) => {
  const requests = [];
  const h = harness(t, {
    url: 'https://www.youtube-nocookie.com/embed/one?enablejsapi=1',
    fetcher: () => { const pending = deferred(); requests.push(pending); return pending.promise; },
  });
  h.data.videoId = '';
  assert.equal((await h.language()).mediaKey, 'youtube:one');
  h.data.videoId = 'one';
  const old = h.request();
  assert.ok(h.calls.length > 0);
  h.data.videoId = 'two';
  const selected = await h.language();
  assert.equal(selected.mediaKey, 'youtube:two');
  assert.ok(h.calls.every((call) => call.init.signal.aborted));
  assertIdentity(await old, { mediaKey: 'youtube:two', cues: null });
  for (const request of requests) request.resolve(Response.json(json3('Late owned embed response')));
  await settle();
  assert.equal(h.updates().filter((message) => message.cues).length, 0);
});

check('watch navigation keeps the new URL authoritative while the player and response are stale', async (t) => {
  const h = harness(t);
  await h.request();
  h.location.href = 'https://www.youtube.com/watch?v=two';
  assert.equal(h.data.videoId, 'one');
  assert.equal(h.data.responseId, 'one');
  for (let count = 0; count < 3; count += 1) {
    assertIdentity(await h.language(), { mediaKey: 'youtube:two', cues: null });
    h.observe();
  }
  const calls = h.calls.length;
  assertIdentity(await h.request(), { mediaKey: 'youtube:two', cues: null });
  assert.equal(h.calls.length, calls, 'stale player metadata must not issue an old video request');
  await h.window.fetch(ASR.baseUrl);
  await settle();
  assertIdentity(h.updates().at(-1), { mediaKey: 'youtube:two', cues: null });
  h.data.videoId = 'two';
  h.data.responseId = 'two';
  h.data.tracks = [{ ...ASR, baseUrl: ASR.baseUrl.replace('v=one', 'v=two') }];
  h.setFetch(() => Response.json(json3('New watch video')));
  const current = await h.request();
  assertIdentity(current, { mediaKey: 'youtube:two', pageKey: 'https://www.youtube.com/watch?v=two' });
  assert.equal(current.cues[0].text, 'New watch video');
});

check('media and track changes abort owned requests even if fetch ignores abort', async (t) => {
  const requests = [];
  const h = harness(t, { fetcher: () => { const pending = deferred(); requests.push(pending); return pending.promise; } });
  const old = h.request();
  assert.ok(h.calls.length > 0);
  h.data.selected = { languageCode: 'en', vssId: '.en' };
  const selected = await h.language();
  const result = await old;
  assert.equal(result.trackKey, selected.trackKey);
  assert.equal(result.cues, null);
  assert.ok(h.calls.every((call) => call.init.signal.aborted));
  for (const request of requests) request.resolve(Response.json(json3('Late ASR')));
  await settle();
  assert.equal(h.updates().at(-1).cues, null);
  h.setFetch(() => Response.json(json3('Current manual')));
  assert.equal((await h.request()).cues[0].text, 'Current manual');
});

check('XHR JSON capture never reads responseText and observes only the selected Bili track', async (t) => {
  const h = harness(t, { provider: 'bilibili', biliTracks: [EN, FR], fetcher: () => Response.json(biliBody()) });
  const xhr = h.xhr(EN.subtitle_url);
  xhr.finish(biliBody('Native JSON'));
  assert.equal(xhr.textReads || 0, 0);
  assert.equal(h.updates().at(-1).cues[0].text, 'Native JSON');
  h.data.activeLan = 'fr';
  const selected = await h.language();
  h.xhr(EN.subtitle_url).finish(biliBody('Wrong language'));
  assert.equal(h.updates().at(-1).cues, null);
  assertIdentity(await h.request(), { language: 'fr', trackKey: selected.trackKey });
  h.data.menu = false;
  assert.equal((await h.language()).trackKey, selected.trackKey);
});

check('Bili part switches discard late XHR responses and stale initial subtitle lists', async (t) => {
  const h = harness(t, { provider: 'bilibili', biliTracks: [EN, FR] });
  const xhr = h.xhr(EN.subtitle_url);
  h.location.search = '?p=2';
  const selected = await h.language();
  assert.equal(selected.mediaKey, 'bilibili:BVone:cid:22');
  assert.equal(selected.trackKey, 'bilibili:en:');
  const count = h.updates().length;
  xhr.finish(biliBody('Old part'));
  assert.equal(h.updates().length, count);
  assert.equal(h.updates().at(-1).cues, null);
});

check('Bili metadata discovery performs WBI key, info and subtitle requests', async (t) => {
  const h = harness(t, {
    provider: 'bilibili',
    fetcher: (url) => {
      const text = String(url);
      if (text.includes('/x/web-interface/nav')) return Response.json({ data: {} });
      if (text.includes('/x/player/v2')) return Response.json({ data: { aid: 100, cid: 11, subtitle: { subtitles: [EN] } } });
      return Response.json(biliBody('Discovered'));
    },
  });
  assert.equal((await h.request()).cues[0].text, 'Discovered');
  await settle();
  assert.equal(h.calls.length, 3);
  assert.ok(String(h.calls[0].input).includes('/x/web-interface/nav'));
  assert.ok(String(h.calls[1].input).includes('/x/player/v2'));
  assert.equal(String(h.calls[2].input), EN.subtitle_url);
});

check('Bili subtitles captured before metadata are reconciled only to a matching track', async (t) => {
  const h = harness(t, { provider: 'bilibili' });
  h.xhr(EN.subtitle_url).finish(biliBody('Before metadata'));
  assert.equal(h.updates().length, 0);
  h.xhr('https://api.bilibili.com/x/player/v2?aid=100&cid=11').finish({ data: { aid: 100, cid: 11, subtitle: { subtitles: [EN] } } });
  assert.equal(h.updates().at(-1).cues[0].text, 'Before metadata');
});

for (const [query, mediaKey] of [
  ['bvid=BVembed&cid=77', 'bilibili:BVembed:cid:77'],
  ['aid=123&cid=77', 'bilibili:av123:cid:77'],
  ['bvid=BVembed&aid=123&cid=77', 'bilibili:BVembed:cid:77'],
]) {
  check(`Bili embed uses stable bvid/aid/cid identity: ${query}`, async (t) => {
    const h = harness(t, {
      provider: 'bilibili', initial: null, url: `https://player.bilibili.com/player.html?${query}#ignored`,
      fetcher: (url) => {
        const text = String(url);
        if (text.includes('/x/web-interface/nav')) return Response.json({ data: {} });
        if (text.includes('/x/player/v2')) return Response.json({ data: { aid: 123, cid: 77, bvid: 'BVembed', subtitle: { subtitles: [EN] } } });
        return Response.json(biliBody('Embedded'));
      },
    });
    const result = await h.request();
    assertIdentity(result, { mediaKey, pageKey: h.location.href.split('#')[0] });
    assert.equal(result.cues[0].text, 'Embedded');
    const infoCall = h.calls.find((call) => String(call.input).includes('/x/player/'));
    assert.ok(infoCall, 'requested player subtitle metadata');
    assert.equal(h.calls.length, 3);
    assert.equal(new URL(infoCall.input).searchParams.get('cid'), '77');
  });
}

check('Bili matching keeps query language discriminators while ignoring refreshed authentication', async (t) => {
  const english = { ...EN, subtitle_url: 'https://aisubtitle.hdslb.com/bfs/subtitle/shared.json?lan=en&auth_key=old' };
  const french = { ...FR, subtitle_url: 'https://aisubtitle.hdslb.com/bfs/subtitle/shared.json?lan=fr&auth_key=new' };
  const h = harness(t, { provider: 'bilibili', biliTracks: [english, french] });
  h.xhr(french.subtitle_url).finish(biliBody('Wrong query language'));
  assert.equal(h.updates().length, 0);
  h.xhr(english.subtitle_url.replace('auth_key=old', 'auth_key=renewed')).finish(biliBody('Correct English'));
  assert.equal(h.updates().at(-1).cues[0].text, 'Correct English');
  assert.equal(h.updates().at(-1).language, 'en');
});

check('owned requests time out, abort and return promptly without serial/background polling', async (t) => {
  const requests = [];
  const h = harness(t, { fetcher: () => { const pending = deferred(); requests.push(pending); return pending.promise; } });
  let settled = false;
  const answer = h.request().then((result) => { settled = true; return result; });
  assert.ok(h.calls.length <= 2);
  h.advance(2199);
  await settle();
  assert.equal(settled, false);
  h.advance(1);
  assert.equal((await answer).cues, null);
  assert.ok(h.calls.every((call) => call.init.signal.aborted));
  assert.ok(h.timerDelays.includes(2200));
  const count = h.calls.length;
  h.advance(10_000);
  h.observe();
  await settle();
  assert.equal(h.calls.length, count, 'identity polling must not poll the network');
  for (const pending of requests) pending.resolve(Response.json(json3('Late timed-out body')));
  await settle();
  assert.equal(h.updates().filter((message) => message.cues).length, 0);
});

check('malformed payloads and oversized bodies return empty results with complete identity', async (t) => {
  const invalid = harness(t, { fetcher: () => new Response('<tt><p begin="1s">broken</tt>') });
  assertIdentity(await invalid.request(), { cues: null, provider: 'youtube', mediaKey: 'youtube:one' });
  const oversized = harness(t, { fetcher: () => new Response(JSON.stringify(json3()), { headers: { 'content-length': String(40 * 1024 * 1024) } }) });
  assertIdentity(await oversized.request(), { cues: null, provider: 'youtube', mediaKey: 'youtube:one' });
});

check('XML comments dispatch as XML and CDATA stays literal without DOMParser or policies', async (t) => {
  const h = harness(t, { fetcher: () => new Response('<tt><!-- caption --><body><p begin="1s" end="2s"><![CDATA[Use <b> literally &amp;]]></p></body></tt>') });
  assert.deepEqual((await h.request()).cues, [{ start: 1, end: 2, text: 'Use <b> literally &amp;' }]);
});

check('TTML ancestor clipping, timed spans, frame multiplier/subframes and default ticks', async (t) => {
  const xml = '<tt xmlns:ttp="urn:tt" ttp:frameRate="30" ttp:frameRateMultiplier="1000 1001" ttp:subFrameRate="2"><body begin="1s" end="4s"><div begin="1s" dur="1s"><p begin="0s" end="4s">A<span begin="0.25s" dur="0.25s">B</span>C</p></div><p begin="30t" dur="30t">Ticks</p></body></tt>';
  const h = harness(t, { fetcher: () => new Response(xml) }); const cues = (await h.request()).cues;
  assert.ok(Math.abs(cues[0].start - 1.5005) < 1e-9);
  assert.ok(Math.abs(cues[0].end - 2.001) < 1e-9);
  assert.equal(cues[0].text, 'Ticks');
  assert.deepEqual(cues.slice(1, 3), [{ start: 2, end: 2.25, text: 'AC' }, { start: 2.25, end: 2.5, text: 'ABC' }]);
  assert.deepEqual(cues.at(-1), { start: 2.5, end: 3, text: 'AC' });
});

check('TTML rejects unsupported sequential/clock timing, DTD, malformed attributes and excessive depth', async (t) => {
  for (const xml of [
    '<!DOCTYPE tt [<!ENTITY x "X">]><tt><p begin="1s" end="2s">&x;</p></tt>',
    '<tt timeBase="smpte"><p begin="1s" end="2s">X</p></tt>',
    '<tt><body timeContainer="seq"><p begin="1s" end="2s">X</p></body></tt>',
    '<tt><p begin=1s end="2s">X</p></tt>',
    '<tt><p begin="1s" begin="2s" end="3s">X</p></tt>',
    `<tt>${'<div>'.repeat(65)}<p begin="1s" end="2s">X</p>${'</div>'.repeat(65)}</tt>`,
  ]) {
    const h = harness(t, { fetcher: () => new Response(xml) }); assert.equal((await h.request()).cues, null, xml.slice(0, 80));
  }
});

check('XML token/attribute and normalization adversaries stay bounded', async (t) => {
  for (const body of [
    '<' + 'a'.repeat(100_000),
    `<tt ${Array.from({ length: 4000 }, (_, n) => `a${n}=""`).join(' ')}${' '.repeat(40_000)}><p begin="1s" end="2s">X</p></tt>`,
  ]) {
    const h = harness(t, { fetcher: () => new Response(body) }); assert.equal((await h.request()).cues, null);
  }
  const h = harness(t, { fetcher: () => Response.json(json3('<'.repeat(100_000))) });
  assert.ok((await h.request()).cues[0].text.length <= 12_000);
});

check('legacy nested cue aggregation rejects repeated leaf expansion before join', async (t) => {
  const xml = '<transcript>' + '<text start="1" dur="2">'.repeat(60) + 'x'.repeat(128 * 1024) + '</text>y'.repeat(60) + '</transcript>';
  const h = harness(t, { fetcher: () => new Response(xml) });
  assert.equal((await h.request()).cues, null);
});

check('overlapping timed spans reject work expansion instead of quadratic rendering', async (t) => {
  const spans = Array.from({ length: 4000 }, (_, n) => `<span begin="${n}ms" dur="10s">x</span>`).join('');
  const h = harness(t, { fetcher: () => new Response(`<tt><p begin="0s" end="20s">${spans}</p></tt>`) });
  assert.equal((await h.request()).cues, null);
});
