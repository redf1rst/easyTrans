import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, BRAND } from '../src/common/constants.js';
import { normalizeConfig, defaultConfig } from '../src/common/storage.js';
import { resolveChrome } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('1.5.3 version and default subtitle fontSize = 25px', () => {
  assert.match(BRAND.version, /^1\.[5-7]\.\d+$/, 'version stays on the 1.5/1.6 line');
  assert.equal(DEFAULT_SETTINGS.subtitle.fontSize, 25);
  assert.equal(defaultConfig().settings.subtitle.fontSize, 25);
  assert.equal(normalizeConfig({ settings: { subtitle: { fontSize: 0 } } }).settings.subtitle.fontSize, 25);
});

test('1.5.3 browser UI: Bilibili subtitle box lifted 15px higher than YouTube and uses 25px default font', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-153-'));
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

    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const wsUrl = targets.find((t) => t.type === 'page').webSocketDebuggerUrl;
    socket = new WebSocket(wsUrl);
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

    // Identical 800x450 geometry and 48px control bar on YouTube vs Bilibili to verify exact 15px lift
    const makeFixture = (platform) => {
      const yt = platform === 'youtube';
      return `<!doctype html><meta charset="utf-8"><style>
        * { transition: none !important; }
        body { margin: 0; background: #111; }
        .stage { position: relative; width: 800px; height: 450px; background: #000; }
        video { position: absolute; inset: 0; width: 800px; height: 450px; }
        .ctrl { position: absolute; left: 0; right: 0; bottom: 0; height: 48px; opacity: 1; }
        .ctrl.hide { opacity: 0; }
        .right { position: absolute; right: 8px; bottom: 8px; display: flex; height: 32px; }
        .cap { position: absolute; bottom: 60px; left: 10%; width: 80%; }
      </style>
      <div class="stage ${yt ? '' : 'bpx-player-container'}" ${yt ? 'id="movie_player"' : ''}>
        <video class="html5-main-video"></video>
        <div class="cap ${yt ? 'ytp-caption-window-container' : 'bpx-player-subtitle-wrap'}">
          <span class="${yt ? 'ytp-caption-segment' : 'bpx-player-subtitle-panel-text'}">Test line</span>
        </div>
        <div class="ctrl ${yt ? 'ytp-chrome-bottom' : 'bpx-player-control-bottom'}">
          <div class="right ${yt ? 'ytp-right-controls' : 'bpx-player-control-bottom-right'}"></div>
        </div>
      </div>
      <script type="module">
        window.chrome = { runtime: { sendMessage: async () => ({ ok: true, data: {} }) } };
        const { initSubtitleTranslation } = await import('/src/content/subtitle.js');
        window.sub = initSubtitleTranslation({
          getConfig: () => ({ settings: { targetLang: 'zh-CN', subtitle: {} } }),
          isTopFrame: true,
          translateTexts: async () => ['测试译文'],
        });
        setTimeout(() => {
          const s = document.querySelector('#qy-ui-subtitle')?.shadowRoot;
          if (s) {
            const st = document.createElement('style');
            st.textContent = '.qy-sub-lines { transition: none !important; }';
            s.append(st);
          }
          window.ready = true;
        }, 80);
      </script>`;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false });
    listeners.set('Fetch.requestPaused', async (req) => {
      const url = new URL(req.request.url);
      let body = '';
      let type = 'text/javascript';
      if (url.hostname.includes('youtube.com') && url.pathname === '/watch') {
        body = makeFixture('youtube');
        type = 'text/html';
      } else if (url.hostname.includes('bilibili.com') && url.pathname.startsWith('/video/')) {
        body = makeFixture('bilibili');
        type = 'text/html';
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

    await send('Page.navigate', { url: 'https://www.youtube.com/watch?v=lift153' });
    for (let i = 0; i < 50; i++) {
      if (await evaluate(`Boolean(window.ready && !document.querySelector('#qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-lines')?.hidden)`)) break;
      await sleep(40);
    }
    const ytInfo = await evaluate(`(() => {
      const l = document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-lines');
      return { y: l.getBoundingClientRect().y, fontSize: getComputedStyle(l).fontSize };
    })()`);
    assert.equal(ytInfo.fontSize, '25px', 'default subtitle fontSize is 25px');

    await send('Page.navigate', { url: 'https://www.bilibili.com/video/BV153lift' });
    for (let i = 0; i < 50; i++) {
      if (await evaluate(`Boolean(window.ready && !document.querySelector('#qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-lines')?.hidden)`)) break;
      await sleep(40);
    }
    const biliShown = await evaluate(`(() => {
      const l = document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-lines');
      return { y: l.getBoundingClientRect().y, fontSize: getComputedStyle(l).fontSize };
    })()`);
    assert.equal(biliShown.fontSize, '25px', 'Bilibili default subtitle fontSize is 25px');
    // 1.5.4 raised the Bilibili lift from 15px to 35px (clears the control bar + progress row).
    assert.equal(Math.round(ytInfo.y - biliShown.y), 35, `Bilibili subtitle is lifted 35px higher (${biliShown.y} vs ${ytInfo.y})`);

    // Control bar hide still drops smoothly while preserving the 15px lift offset
    await evaluate(`document.querySelector('.bpx-player-control-bottom').classList.add('bpx-state-hide')`);
    await sleep(160);
    const biliHiddenY = await evaluate(`document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-lines').getBoundingClientRect().y`);
    assert.equal(Math.round(biliHiddenY - biliShown.y), 48, `Bilibili drops by control bar height when hidden while keeping 15px lift`);
  } finally {
    try { socket?.close(); } catch {}
    if (chrome?.pid) {
      try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
  }
});
