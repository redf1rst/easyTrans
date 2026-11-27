import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import {
  SUBTITLE_PLATFORM_DEFINITIONS,
  subtitleNativeCaptionSelectors,
  subtitlePlatformForHost,
} from '../src/content/subtitle-platforms.js';

const expected = [
  ['netflix', 'netflix.com', '.watch-video', '.player-timedtext'],
  ['primevideo', 'primevideo.com', '.webPlayerUIContainer', '.atvwebplayersdk-captions-text'],
  ['disneyplus', 'disneyplus.com', '.btm-media-client-element', '.hive-subtitle-renderer-line'],
  ['vimeo', 'vimeo.com', '.vp-player', '.vp-captions'],
  ['ted', 'ted.com', '.video-player', '.vjs-text-track-display'],
  ['coursera', 'coursera.org', '.rc-VideoPlayer', '.vjs-text-track-display'],
  ['udemy', 'udemy.com', '.video-player--container', '[data-purpose="captions-cue-text"]'],
  ['khanacademy', 'khanacademy.org', '.video-player', '.vjs-text-track-display'],
];

assert.equal(SUBTITLE_PLATFORM_DEFINITIONS.length, expected.length, 'all eight supported providers must have definitions');
for (const [platform, host, stageSelector, captionSelector] of expected) {
  test(`${platform}: UI platform registration and fixture selectors`, () => {
    const definition = SUBTITLE_PLATFORM_DEFINITIONS.find((item) => item.platform === platform);
    assert.ok(definition, `${platform}: definition exists`);
    assert.equal(definition.provider, platform, `${platform}: provider identity is stable`);
    assert.ok(definition.hosts.includes(host), `${platform}: canonical host is registered`);
    assert.ok(definition.stageSelectors.includes(stageSelector), `${platform}: fixture stage selector is registered`);
    assert.ok(definition.nativeCaptionSelectors.includes(captionSelector), `${platform}: fixture caption selector is registered`);
    assert.deepEqual(subtitlePlatformForHost(`www.${host}`), definition, `${platform}: www host resolves`);
    assert.deepEqual(subtitlePlatformForHost(`player.${host}`), definition, `${platform}: subdomain resolves`);
    assert.equal(subtitlePlatformForHost(`not${host}`), null, `${platform}: suffix lookalike is rejected`);
    assert.deepEqual(subtitleNativeCaptionSelectors(platform), definition.nativeCaptionSelectors,
      `${platform}: native caption selectors are exposed consistently`);
    assert.equal(definition.controlMountSelectors.length, 0,
      `${platform}: control uses the in-stage fallback when no stable native control mount is defined`);
    assert.ok(Object.isFrozen(definition) && Object.isFrozen(definition.hosts) &&
      Object.isFrozen(definition.stageSelectors) && Object.isFrozen(definition.nativeCaptionSelectors),
    `${platform}: registry entry and selector arrays are immutable`);
    if (platform === 'netflix') {
      assert.equal(subtitlePlatformForHost('not-a-platform.invalid'), null, 'unknown host remains unsupported');
    }
  });
}

const subtitleSource = await readFile(new URL('../src/content/subtitle.js', import.meta.url), 'utf8');
const bindBridgeSource = subtitleSource.match(/  function bindBridge\(\) \{[\s\S]*?\n  \}/)?.[0];
const requestPageStart = subtitleSource.indexOf('  function requestPage(');
const requestPageEnd = subtitleSource.indexOf('\n\n  function bridgeResultMatchesVideo', requestPageStart);
const requestPageSource = subtitleSource.slice(requestPageStart, requestPageEnd);
const loadTimelineStart = subtitleSource.indexOf('  async function loadTimeline(');
const loadTimelineEnd = subtitleSource.indexOf('\n\n  function reloadTimeline', loadTimelineStart);
const loadTimelineSource = subtitleSource.slice(loadTimelineStart, loadTimelineEnd);
assert.ok(bindBridgeSource && requestPageStart >= 0 && requestPageEnd > requestPageStart &&
  loadTimelineStart >= 0 && loadTimelineEnd > loadTimelineStart, 'bridge request/load functions are available');

for (const [platform] of expected) {
  test(`${platform}: empty correlated snapshot continues to cues request`, async () => {
    const listeners = new Map();
    const posted = [];
    const synced = [];
    const route = `https://${platform}.fixture/video`;
    const state = { bridgeHandler: null, enabled: true, destroyed: false, loadToken: 0, sourceLoading: false,
      platform, cues: [], mode: 'live' };
    const window = {
      addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) || []), listener]); },
      removeEventListener(type, listener) {
        listeners.set(type, (listeners.get(type) || []).filter((item) => item !== listener));
      },
      postMessage(message) {
        posted.push(message);
        queueMicrotask(() => {
          const snapshot = message.type === 'qy-subtitle-platform-snapshot-request';
          const resultType = snapshot ? 'qy-subtitle-platform-snapshot' : 'qy-subtitle-cues-result';
          const event = { source: window, data: { source: 'qingyi-page', type: resultType,
            pageKey: route, token: message.token, cues: [] } };
          for (const listener of [...(listeners.get('message') || [])]) listener(event);
        });
      },
    };
    const context = vm.createContext({
      state, window, Promise, Date, Math, setTimeout, clearTimeout, queueMicrotask,
      performance: { now: () => 100 },
      SUBTITLE_PLATFORM_DEFINITIONS: [{ platform }],
      pageKey: () => route,
      normalizeCues: (cues) => Array.isArray(cues) ? cues : [],
      acceptTimeline: () => true,
      syncNativeTimeline: () => synced.push(true),
      resetScheduler() {}, clearCaption() {}, updateBrand() {},
    });
    vm.runInContext(`${requestPageSource}\n${bindBridgeSource}\n${loadTimelineSource}\nbindBridge();`, context);

    await vm.runInContext('loadTimeline()', context);
    assert.deepEqual(posted.map((message) => message.type), [
      'qy-subtitle-platform-snapshot-request', 'qy-subtitle-cues-request',
    ], 'empty tokened snapshot must continue to a bridge cues request');
    assert.equal(state.loadToken, 1, 'the correlated response did not cancel the active load');
    assert.ok(synced.length >= 1, 'empty snapshot retains native fallback synchronization');
  });
}
