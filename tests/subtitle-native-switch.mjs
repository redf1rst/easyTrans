/**
 * 轻译 — 回归测试：视频网站未打开原生字幕开关时不显示翻译字幕
 *
 * 覆盖：
 * 1) YouTube 原生 CC 按钮未开启（aria-pressed="false"）或无明确开启信号时，不拉取/不渲染字幕；
 *    即使页面存在残留或隐藏的 .ytp-caption-segment 也不兜底渲染；开启原生 CC 后立即正常渲染双语字幕。
 * 2) YouTube 播放中关闭原生 CC 后，立即清空并隐藏双语字幕，不拦截/不隐藏原生区。
 * 3) Bilibili 未打开原生字幕开关（无 active 项 / 关闭按钮激活 / 列表存在但无选中项）时，不拉取/不渲染字幕；
 *    切换至具体语言轨后正常渲染；切回关闭字幕后立即清空。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveChrome } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('browser: YouTube & Bilibili stay silent until native caption switch is turned on, and clear when turned off', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-sub-switch-'));
  let chrome;
  let socket;
  try {
    chrome = spawn(chromePath, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', `--user-data-dir=${profile}`,
      '--remote-debugging-port=0', 'about:blank',
    ], { stdio: 'ignore' });

    const discovery = path.join(profile, 'DevToolsActivePort');
    let port = 0;
    for (let i = 0; i < 150; i++) {
      if (fs.existsSync(discovery)) {
        const lines = fs.readFileSync(discovery, 'utf8').trim().split(/\r?\n/);
        const candidate = Number(lines[0]);
        if (Number.isInteger(candidate) && candidate > 0 && lines[1]?.startsWith('/devtools/browser/')) {
          port = candidate;
          break;
        }
      }
      await sleep(100);
    }
    assert.ok(port > 0, 'Chromium DevTools port ready');

    let page = null;
    for (let i = 0; i < 60; i++) {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = targets.find((item) => item.type === 'page');
      if (page?.webSocketDebuggerUrl) break;
      await sleep(100);
    }
    assert.ok(page?.webSocketDebuggerUrl, 'page target available');

    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    const listeners = new Map();
    socket.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (!msg.id) {
        listeners.get(msg.method)?.(msg.params);
        return;
      }
      const item = pending.get(msg.id);
      pending.delete(msg.id);
      if (!item) return;
      if (msg.error) item.reject(new Error(msg.error.message));
      else item.resolve(msg.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      return res.result.value;
    };

    const ytJson3 = JSON.stringify({
      events: [{ tStartMs: 0, dDurationMs: 60_000, segs: [{ utf8: 'YouTube bridge caption.' }] }],
    });
    const biliJson = JSON.stringify({
      body: [{ from: 0, to: 60, content: 'Bilibili bridge caption.' }],
    });

    const ytHtml = `<!doctype html><meta charset="utf-8"><style>
      body { margin: 0; background: #111; }
      #movie_player { position: relative; width: 800px; height: 450px; background: #000; }
      video { position: absolute; inset: 0; width: 800px; height: 450px; }
      .ytp-chrome-bottom { position: absolute; left: 0; right: 0; bottom: 0; height: 48px; }
      .ytp-right-controls { position: absolute; right: 8px; bottom: 8px; display: flex; height: 32px; }
      .ytp-caption-window-container { position: absolute; bottom: 60px; left: 10%; width: 80%; }
    </style>
    <div id="movie_player">
      <video class="html5-main-video"></video>
      <div class="ytp-caption-window-container"><span class="ytp-caption-segment">Stale native text</span></div>
      <div class="ytp-chrome-bottom">
        <div class="ytp-right-controls">
          <button class="ytp-subtitles-button" aria-pressed="false" type="button">CC</button>
        </div>
      </div>
    </div>
    <script>
      window.ytInitialPlayerResponse = {
        videoDetails: { videoId: 'sw-yt' },
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: [{
              baseUrl: location.origin + '/api/timedtext?v=sw-yt&lang=en&fmt=json3',
              vssId: '.en',
              languageCode: 'en',
              kind: '',
              name: { simpleText: 'English' },
            }],
          },
        },
      };
      const mp = document.getElementById('movie_player');
      let ccOn = false;
      mp.getVideoData = () => ({ video_id: 'sw-yt' });
      mp.getPlayerResponse = () => window.ytInitialPlayerResponse;
      mp.isSubtitlesOn = () => ccOn;
      mp.getOption = (_m, opt) => {
        const tracks = window.ytInitialPlayerResponse.captions.playerCaptionsTracklistRenderer.captionTracks;
        // Simulate YouTube keeping track metadata even while CC is toggled off
        if (opt === 'track') return ccOn ? tracks[0] : {};
        if (opt === 'tracklist') return tracks;
        return null;
      };
      window.setNativeCC = (on) => {
        ccOn = Boolean(on);
        document.querySelector('.ytp-subtitles-button').setAttribute('aria-pressed', ccOn ? 'true' : 'false');
      };
    </script>
    <script src="/src/content/page-bridge.js"></script>
    <script type="module">
      window.chrome = { runtime: { sendMessage: async () => ({ ok: true, data: {} }) } };
      window.__translatedCalls = [];
      const { initSubtitleTranslation } = await import('/src/content/subtitle.js');
      window.sub = initSubtitleTranslation({
        getConfig: () => ({ settings: { targetLang: 'zh-CN', subtitle: { enabled: true, bilingual: true } } }),
        isTopFrame: true,
        translateTexts: async (texts) => {
          window.__translatedCalls.push(...texts);
          return texts.map((t) => '译：' + t);
        },
      });
    </script>`;

    const biliHtml = `<!doctype html><meta charset="utf-8"><style>
      body { margin: 0; background: #111; }
      .bpx-player-container { position: relative; width: 800px; height: 450px; background: #000; }
      video { position: absolute; inset: 0; width: 800px; height: 450px; }
      .bpx-player-control-bottom { position: absolute; left: 0; right: 0; bottom: 0; height: 44px; }
      .bpx-player-control-bottom-right { position: absolute; right: 8px; bottom: 6px; display: flex; height: 32px; }
      .bpx-player-subtitle-wrap { position: absolute; bottom: 60px; left: 10%; width: 80%; }
    </style>
    <div class="bpx-player-container">
      <video></video>
      <div class="bpx-player-subtitle-wrap"></div>
      <div class="bpx-player-control-bottom"><div class="bpx-player-control-bottom-right"></div></div>
    </div>
    <div id="menu" hidden>
      <div class="bpx-player-ctrl-subtitle-language-item" data-lan="en" data-id="101">English</div>
      <div class="bpx-player-ctrl-subtitle-close-switch bpx-state-active">关闭字幕</div>
    </div>
    <script>
      window.__INITIAL_STATE__ = {
        videoData: {
          bvid: 'BVswtest', aid: 777, cid: 888,
          pages: [{ page: 1, cid: 888 }],
          subtitle: { list: [
            { id: 101, lan: 'en', lan_doc: 'English', subtitle_url: location.origin + '/bfs/subtitle/en.json' },
          ] },
        },
      };
      window.setBiliSubtitle = (mode) => {
        const en = document.querySelector('.bpx-player-ctrl-subtitle-language-item');
        const close = document.querySelector('.bpx-player-ctrl-subtitle-close-switch');
        en.classList.toggle('bpx-state-active', mode === 'en');
        close.classList.toggle('bpx-state-active', mode === 'off');
      };
    </script>
    <script src="/src/content/page-bridge.js"></script>
    <script type="module">
      window.chrome = { runtime: { sendMessage: async () => ({ ok: true, data: {} }) } };
      window.__translatedCalls = [];
      const { initSubtitleTranslation } = await import('/src/content/subtitle.js');
      window.sub = initSubtitleTranslation({
        getConfig: () => ({ settings: { targetLang: 'zh-CN', subtitle: { enabled: true, bilingual: true } } }),
        isTopFrame: true,
        translateTexts: async (texts) => {
          window.__translatedCalls.push(...texts);
          return texts.map((t) => '译：' + t);
        },
      });
    </script>`;

    let timedtextHits = 0;
    let biliJsonHits = 0;

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false });
    listeners.set('Fetch.requestPaused', async (req) => {
      const url = new URL(req.request.url);
      let body = '';
      let type = 'text/javascript';
      if (url.hostname.includes('youtube.com') && url.pathname === '/watch') {
        body = ytHtml;
        type = 'text/html';
      } else if (url.pathname === '/api/timedtext') {
        timedtextHits += 1;
        body = ytJson3;
        type = 'application/json';
      } else if (url.hostname.includes('bilibili.com') && url.pathname.startsWith('/video/')) {
        body = biliHtml;
        type = 'text/html';
      } else if (url.pathname === '/bfs/subtitle/en.json') {
        biliJsonHits += 1;
        body = biliJson;
        type = 'application/json';
      } else {
        const rel = url.pathname.replace(/^\/+/, '');
        const file = path.resolve(root, rel);
        if (fs.existsSync(file) && fs.statSync(file).isFile()) {
          body = fs.readFileSync(file);
          if (rel.endsWith('.css')) type = 'text/css';
        }
      }
      await send('Fetch.fulfillRequest', {
        requestId: req.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: `${type}; charset=utf-8` }],
        body: Buffer.from(body).toString('base64'),
      });
    });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });

    const readSubState = `(() => {
      const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
      const lines = root?.querySelector('.qy-sub-lines');
      return {
        hidden: lines ? lines.hidden : true,
        orig: root?.querySelector('.qy-sub-orig')?.textContent || '',
        tr: root?.querySelector('.qy-sub-tr')?.textContent || '',
        translatedCalls: (window.__translatedCalls || []).length,
      };
    })()`;

    // --- A. YouTube ---
    await send('Page.navigate', { url: 'https://www.youtube.com/watch?v=sw-yt' });
    await sleep(1200);
    const ytOff = await evaluate(readSubState);
    assert.equal(ytOff.hidden, true, `YouTube must keep subtitles hidden while native CC is off: ${JSON.stringify(ytOff)}`);
    assert.equal(ytOff.translatedCalls, 0, 'YouTube must not send translation requests while native CC is off');
    assert.equal(timedtextHits, 0, 'YouTube must not fetch timedtext while native CC is off');

    // Turn native CC ON
    await evaluate('window.setNativeCC(true)');
    let ytOn = null;
    for (let i = 0; i < 60; i++) {
      const current = await evaluate(readSubState);
      if (!current.hidden && current.tr.includes('译：YouTube bridge caption.')) {
        ytOn = current;
        break;
      }
      await sleep(100);
    }
    assert.ok(ytOn, 'YouTube shows translated subtitle once native CC is enabled');
    assert.equal(ytOn.orig, 'YouTube bridge caption.');

    // Turn native CC OFF again
    await evaluate('window.setNativeCC(false)');
    let ytCleared = false;
    for (let i = 0; i < 40; i++) {
      const current = await evaluate(readSubState);
      if (current.hidden) {
        ytCleared = true;
        break;
      }
      await sleep(80);
    }
    assert.equal(ytCleared, true, 'YouTube hides translated subtitle after native CC is turned off');

    // --- B. Bilibili ---
    await send('Page.navigate', { url: 'https://www.bilibili.com/video/BVswtest' });
    await sleep(1200);
    const biliOff = await evaluate(readSubState);
    assert.equal(biliOff.hidden, true, `Bilibili must keep subtitles hidden while native switch is off: ${JSON.stringify(biliOff)}`);
    assert.equal(biliOff.translatedCalls, 0, 'Bilibili must not send translation requests while native switch is off');
    assert.equal(biliJsonHits, 0, 'Bilibili must not fetch subtitle JSON while native switch is off');

    // Turn Bilibili subtitle ON
    await evaluate('window.setBiliSubtitle("en")');
    let biliOn = null;
    for (let i = 0; i < 60; i++) {
      const current = await evaluate(readSubState);
      if (!current.hidden && current.tr.includes('译：Bilibili bridge caption.')) {
        biliOn = current;
        break;
      }
      await sleep(100);
    }
    assert.ok(biliOn, 'Bilibili shows translated subtitle once a language track is enabled');
    assert.equal(biliOn.orig, 'Bilibili bridge caption.');

    // Turn Bilibili subtitle OFF again
    await evaluate('window.setBiliSubtitle("off")');
    let biliCleared = false;
    for (let i = 0; i < 40; i++) {
      const current = await evaluate(readSubState);
      if (current.hidden) {
        biliCleared = true;
        break;
      }
      await sleep(80);
    }
    assert.equal(biliCleared, true, 'Bilibili hides translated subtitle after native switch is turned off');
    // --- C. Bilibili initial load when native subtitle menu DOM is not rendered yet ---
    const biliNoMenuHtml = biliHtml.replace(/<div id="menu"[\s\S]*?<\/div>\s*<\/div>/, '');
    await send('Fetch.disable');
    listeners.set('Fetch.requestPaused', async (req) => {
      const url = new URL(req.request.url);
      let body = '';
      let type = 'text/javascript';
      if (url.hostname.includes('bilibili.com') && url.pathname.startsWith('/video/')) {
        body = biliNoMenuHtml;
        type = 'text/html';
      } else if (url.pathname === '/bfs/subtitle/en.json') {
        biliJsonHits += 1;
        body = biliJson;
        type = 'application/json';
      } else {
        const rel = url.pathname.replace(/^\/+/, '');
        const file = path.resolve(root, rel);
        if (fs.existsSync(file) && fs.statSync(file).isFile()) {
          body = fs.readFileSync(file);
          if (rel.endsWith('.css')) type = 'text/css';
        }
      }
      await send('Fetch.fulfillRequest', {
        requestId: req.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: `${type}; charset=utf-8` }],
        body: Buffer.from(body).toString('base64'),
      });
    });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    const hitsBeforeNoMenu = biliJsonHits;
    await send('Page.navigate', { url: 'https://www.bilibili.com/video/BVnomenu' });
    await sleep(1200);
    const biliNoMenu = await evaluate(readSubState);
    assert.equal(biliNoMenu.hidden, true, `Bilibili must not auto-show subtitles before menu/switch is opened: ${JSON.stringify(biliNoMenu)}`);
    assert.equal(biliNoMenu.translatedCalls, 0, 'Bilibili must not translate before native switch is opened');
    assert.equal(biliJsonHits, hitsBeforeNoMenu, 'Bilibili must not fetch subtitle JSON before native switch is opened');
  } finally {
    try { socket?.close(); } catch {}
    if (chrome?.pid) {
      try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
});
