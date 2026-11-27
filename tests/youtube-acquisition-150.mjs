import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/content/page-bridge.js', import.meta.url), 'utf8');
const API_KEY = 'AIzaSyAaaaaaaaaaaaaaaaaaaaaaaaa';
const TRACK = { languageCode: 'en', kind: 'asr', vssId: 'a.en', baseUrl: 'https://www.youtube.com/api/timedtext?v=one&lang=en&kind=asr' };
const MANUAL = { languageCode: 'en', vssId: '.en', baseUrl: 'https://www.youtube.com/api/timedtext?v=one&lang=en' };
const empty = () => new Response('', { status: 200 });
const transcript = (startMs, text, continuation) => ({ transcriptSearchPanelRenderer: {
  body: { transcriptSegmentListRenderer: {
    initialSegments: [{ transcriptSegmentRenderer: {
      startMs: String(startMs), endMs: String(startMs + 1000), snippet: { runs: [{ text }] },
    } }],
    ...(continuation ? { continuations: [{ nextContinuationData: { continuation } }] } : {}),
  } },
  footer: { languageMenu: { subMenuItems: [{ title: { simpleText: 'English (auto-generated)' }, selected: true }] } },
} });
const nextWithTranscript = { engagementPanels: [{ panelIdentifier: 'engagement-panel-searchable-transcript', content: {
  continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'transcript-start' } } },
} }] };

function harness({ tracks = [TRACK], fetcher, withConfig = true, url = 'https://www.youtube.com/watch?v=one' } = {}) {
  const messages = [];
  const calls = [];
  const handlers = new Map();
  const data = { videoId: 'one', responseId: 'one', selected: tracks[0], tracks };
  const location = new URL(url);
  const player = {
    getVideoData: () => ({ video_id: data.videoId }),
    getPlayerResponse: () => ({ videoDetails: { videoId: data.responseId }, captions: { playerCaptionsTracklistRenderer: { captionTracks: data.tracks } } }),
    getOption: (_module, option) => option === 'track' ? data.selected : [],
    isSubtitlesOn: () => true,
  };
  let requestNumber = 0;
  const window = {
    ytcfg: withConfig ? {
      data_: { INNERTUBE_CONTEXT: { client: { clientName: 'WEB', clientVersion: '2.20250101.00.00' } }, INNERTUBE_API_KEY: API_KEY },
      get(key) { return this.data_[key]; },
    } : undefined,
    fetch(input, init) {
      const url = String(input?.url || input);
      calls.push({ url, init });
      requestNumber += 1;
      return Promise.resolve(fetcher(url, init, requestNumber));
    },
    postMessage(message) { messages.push(structuredClone(message)); },
    addEventListener(name, callback) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(callback);
    },
    XMLHttpRequest: undefined,
  };
  const document = { querySelector(selector) {
    if (selector === '#movie_player') return player;
    return null;
  } };
  const context = vm.createContext({ window, document, location, URL, URLSearchParams, TextDecoder, AbortController,
    Promise, Response, navigator: { language: 'en-US' }, Intl, Date, setTimeout, clearTimeout,
    setInterval: () => 1, clearInterval: () => {}, DOMParser: class { constructor() { throw new Error('DOMParser forbidden'); } },
  });
  vm.runInContext(source, context, { filename: 'page-bridge.js' });
  function request() {
    const token = `test-${messages.length + 1}`;
    for (const callback of handlers.get('message') || []) callback({ source: window, data: { source: 'qingyi-content', type: 'qy-subtitle-cues-request', token } });
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        const result = messages.find((message) => message.type === 'qy-subtitle-cues-result' && message.token === token);
        if (result) { clearInterval(timer); resolve(result); }
      }, 1);
    });
  }
  return { calls, messages, data, request, navigate() {
    for (const callback of handlers.get('yt-navigate-start') || []) callback();
  } };
}

test('empty timedtext falls back to current WEB next/get_transcript and converts milliseconds', async () => {
  const h = harness({ fetcher: (url) => {
    if (url.includes('/api/timedtext')) return empty();
    if (url.includes('/youtubei/v1/next')) return Response.json(nextWithTranscript);
    if (url.includes('/youtubei/v1/get_transcript')) return Response.json(transcript(1500, 'one'));
    throw new Error(`unexpected request: ${url}`);
  } });
  const result = await h.request();
  assert.deepEqual(result.cues, [{ start: 1.5, end: 2.5, text: 'one' }]);
  assert.deepEqual(h.calls.map((call) => new URL(call.url).pathname), [
    '/api/timedtext', '/api/timedtext', '/youtubei/v1/next', '/youtubei/v1/get_transcript',
  ]);
  assert.equal(h.calls[2].init.method, 'POST');
  assert.match(h.calls[2].init.body, /"clientName":"WEB"/);
});

test('transcript pagination is complete before publishing', async () => {
  const h = harness({ fetcher: (url, init) => {
    if (url.includes('/api/timedtext')) return empty();
    if (url.includes('/youtubei/v1/next')) return Response.json(nextWithTranscript);
    if (url.includes('/youtubei/v1/get_transcript')) {
      const body = JSON.parse(init?.body || '{}');
      return Response.json(body.params === 'transcript-start' ? transcript(1500, 'one', 'page-2') : transcript(3000, 'two'));
    }
    throw new Error(`unexpected request: ${url}`);
  } });
  const result = await h.request();
  assert.deepEqual(result.cues, [{ start: 1.5, end: 2.5, text: 'one' }, { start: 3, end: 4, text: 'two' }]);
});

test('missing page context returns no cues without inventing a client', async () => {
  const h = harness({ withConfig: false, fetcher: (url) => {
    assert.match(url, /timedtext/);
    return empty();
  } });
  const result = await h.request();
  assert.equal(result.cues, null);
  assert.equal(h.calls.length, 2);
});

test('manual track does not accept an ASR transcript label', async () => {
  const h = harness({ tracks: [MANUAL], fetcher: (url) => {
    if (url.includes('/api/timedtext')) return empty();
    if (url.includes('/youtubei/v1/next')) return Response.json(nextWithTranscript);
    if (url.includes('/youtubei/v1/get_transcript')) return Response.json(transcript(0, 'wrong'));
    throw new Error(`unexpected request: ${url}`);
  } });
  const result = await h.request();
  assert.equal(result.cues, null);
});

test('bounded timeout returns without publishing a partial result', { timeout: 6000 }, async () => {
  const h = harness({ fetcher: () => new Promise(() => {}) });
  const result = await h.request();
  assert.equal(result.cues, null);
  assert.ok(h.calls.some((call) => call.url.includes('/api/timedtext')));
});

test('navigation invalidates a late response from the previous embed video', async () => {
  let release;
  const oldResponse = new Promise((resolve) => { release = resolve; });
  const h = harness({ url: 'https://www.youtube.com/embed/one', withConfig: false, fetcher: (url) => {
    if (url.includes('v=one')) return oldResponse;
    return empty();
  } });
  const pending = h.request();
  await new Promise((resolve) => setTimeout(resolve, 0));
  h.data.videoId = 'two';
  h.data.responseId = 'two';
  h.data.tracks = [{ ...TRACK, baseUrl: TRACK.baseUrl.replace('one', 'two') }];
  h.data.selected = h.data.tracks[0];
  h.navigate();
  release(Response.json({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'stale' }] }] }));
  const result = await pending;
  assert.equal(result.cues, null);
  assert.equal(h.messages.some((message) => message.cues?.some((cue) => cue.text === 'stale')), false);
});

test('localized player ASR label matches the localized transcript menu', async () => {
  const label = '英语（自动生成）';
  const h = harness({ tracks: [{ ...TRACK, name: { simpleText: label } }], fetcher: (url) => {
    if (url.includes('/api/timedtext')) return empty();
    if (url.includes('/youtubei/v1/next')) return Response.json(nextWithTranscript);
    const body = transcript(0, 'localized original');
    body.transcriptSearchPanelRenderer.footer.languageMenu.subMenuItems[0].title.simpleText = label;
    return Response.json(body);
  } });
  assert.deepEqual((await h.request()).cues, [{ start: 0, end: 1, text: 'localized original' }]);
});

for (const ignoredSwitch of [false, true]) {
  test(`language switch ${ignoredSwitch ? 'rejects a response still selecting the wrong track' : 'accepts a confirmed selected track'}`, async () => {
    const h = harness({ fetcher: (url, init) => {
      if (url.includes('/api/timedtext')) return empty();
      if (url.includes('/youtubei/v1/next')) return Response.json(nextWithTranscript);
      const initial = JSON.parse(init?.body || '{}').params === 'transcript-start';
      const body = transcript(0, 'correct English');
      if (initial || ignoredSwitch) {
        const items = body.transcriptSearchPanelRenderer.footer.languageMenu.subMenuItems;
        items[0].selected = false;
        items[0].continuation = 'select-English';
        items.push({ title: { simpleText: 'French (auto-generated)' }, selected: true });
        body.transcriptSearchPanelRenderer.body.transcriptSegmentListRenderer.initialSegments[0].transcriptSegmentRenderer.snippet.runs[0].text = 'wrong French';
      }
      return Response.json(body);
    } });
    const result = await h.request();
    assert.deepEqual(result.cues, ignoredSwitch ? null : [{ start: 0, end: 1, text: 'correct English' }]);
    assert.equal(h.calls.filter((call) => call.url.includes('/get_transcript')).length, 2);
  });
}

test('bounded object traversal rejects a partial transcript instead of publishing its prefix', async () => {
  const oversized = { padding: Array.from({ length: 110_000 }, () => ({})), ...transcript(0, 'partial prefix') };
  const h = harness({ fetcher: (url) => {
    if (url.includes('/api/timedtext')) return empty();
    if (url.includes('/youtubei/v1/next')) return Response.json(nextWithTranscript);
    return Response.json(oversized);
  } });
  assert.equal((await h.request()).cues, null);
  assert.equal(h.messages.some((message) => message.cues?.some((cue) => cue.text === 'partial prefix')), false);
});
