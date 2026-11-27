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

test('1.5.2 version, batchChars=6400 default, and redesigned blue logo assets', () => {
  assert.match(BRAND.version, /^1\.[5-7]\.\d+$/, 'version stays on the 1.5/1.6 line');
  assert.equal(DEFAULT_SETTINGS.batchChars, 6400);

  const fresh = defaultConfig();
  assert.equal(fresh.settings.batchChars, 6400);

  const fallback = normalizeConfig({ settings: { batchChars: 0 } });
  assert.equal(fallback.settings.batchChars, 6400);

  const logoSvg = fs.readFileSync(path.join(root, 'icons/logo.svg'), 'utf8');
  assert.ok(logoSvg.includes('#1B6BFF') && logoSvg.includes('#003ECA') && logoSvg.includes('#0052E8'), 'redesigned blue gradient & glyph colors present');
  for (const size of [16, 32, 48, 128]) {
    const buf = fs.readFileSync(path.join(root, `icons/${size}.png`));
    assert.equal(buf.readUInt32BE(16), size, `${size}.png width`);
    assert.equal(buf.readUInt32BE(20), size, `${size}.png height`);
  }
});

test('1.5.2 browser UI: YouTube & Bilibili control-bar lift/drop interaction and provider first-added model auto-switch', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-152-'));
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
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      return res.result.value;
    };

    const ytHtml = `<!doctype html><meta charset="utf-8"><style>
      * { transition: none !important; }
      body { margin: 0; background: #111; color: #fff; }
      #movie_player { position: relative; width: 800px; height: 450px; background: #000; }
      video { position: absolute; inset: 0; width: 800px; height: 450px; }
      .ytp-chrome-bottom { position: absolute; left: 0; right: 0; bottom: 0; height: 48px; opacity: 1; }
      #movie_player.ytp-autohide .ytp-chrome-bottom { opacity: 0; }
      .ytp-right-controls { position: absolute; right: 8px; bottom: 8px; display: flex; height: 32px; }
      .ytp-caption-window-container { position: absolute; bottom: 60px; left: 10%; width: 80%; }
    </style>
    <div id="movie_player">
      <video class="html5-main-video"></video>
      <div class="ytp-caption-window-container"><span id="nat" class="ytp-caption-segment">Hello world</span></div>
      <div class="ytp-chrome-bottom"><div class="ytp-right-controls"></div></div>
    </div>
    <script type="module">
      window.chrome = { runtime: { sendMessage: async () => ({ ok: true, data: {} }) } };
      const { initSubtitleTranslation } = await import('/src/content/subtitle.js');
      window.sub = initSubtitleTranslation({
        getConfig: () => ({ settings: { targetLang: 'zh-CN', subtitle: { enabled: true, bilingual: true, fontSize: 20, position: 'bottom', opacity: 0.92, concurrency: 6 } } }),
        isTopFrame: true,
        translateTexts: async () => ['你好世界'],
      });
      // Disable Shadow DOM CSS transition in test for instant rect measurement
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

    const biliHtml = `<!doctype html><meta charset="utf-8"><style>
      * { transition: none !important; }
      body { margin: 0; background: #111; color: #fff; }
      .bpx-player-container { position: relative; width: 800px; height: 450px; background: #000; }
      video { position: absolute; inset: 0; width: 800px; height: 450px; }
      .bpx-player-control-wrap { position: absolute; left: 0; right: 0; bottom: 0; height: 52px; opacity: 1; }
      .bpx-player-control-wrap.bpx-state-hide { opacity: 0; pointer-events: none; }
      .bpx-player-control-bottom { position: absolute; left: 0; right: 0; bottom: 0; height: 44px; }
      .bpx-player-control-bottom-right { position: absolute; right: 8px; bottom: 6px; display: flex; height: 32px; }
      .bpx-player-subtitle-wrap { position: absolute; bottom: 60px; left: 10%; width: 80%; }
    </style>
    <div class="bpx-player-container">
      <video></video>
      <div class="bpx-player-subtitle-wrap"><span class="bpx-player-subtitle-panel-text">Bili hello</span></div>
      <div class="bpx-player-control-wrap">
        <div class="bpx-player-control-bottom"><div class="bpx-player-control-bottom-right"></div></div>
      </div>
    </div>
    <script type="module">
      window.chrome = { runtime: { sendMessage: async () => ({ ok: true, data: {} }) } };
      const { initSubtitleTranslation } = await import('/src/content/subtitle.js');
      window.sub = initSubtitleTranslation({
        getConfig: () => ({ settings: { targetLang: 'zh-CN', subtitle: { enabled: true, bilingual: true, fontSize: 20, position: 'bottom', opacity: 0.92, concurrency: 6 } } }),
        isTopFrame: true,
        translateTexts: async () => ['B站你好'],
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

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 720, deviceScaleFactor: 1, mobile: false });
    listeners.set('Fetch.requestPaused', async (req) => {
      const url = new URL(req.request.url);
      let body = '';
      let type = 'text/javascript';
      if (url.hostname.includes('youtube.com') && url.pathname === '/watch') {
        body = ytHtml;
        type = 'text/html';
      } else if (url.hostname.includes('bilibili.com') && url.pathname.startsWith('/video/')) {
        body = biliHtml;
        type = 'text/html';
      } else {
        const rel = url.pathname.replace(/^\/+/, '');
        const file = path.resolve(root, rel);
        if (fs.existsSync(file) && fs.statSync(file).isFile()) {
          body = fs.readFileSync(file);
          if (rel.endsWith('.html')) type = 'text/html';
          else if (rel.endsWith('.css')) type = 'text/css';
          else if (rel.endsWith('.svg')) type = 'image/svg+xml';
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

    // --- A. YouTube control-bar lift / drop ---
    await send('Page.navigate', { url: 'https://www.youtube.com/watch?v=ctrl152' });
    for (let i = 0; i < 50; i++) {
      if (await evaluate(`Boolean(window.ready && !document.querySelector('#qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-lines')?.hidden)`)) break;
      await sleep(40);
    }
    const ytShownY = await evaluate(`document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-lines').getBoundingClientRect().y`);
    await evaluate(`document.querySelector('#movie_player').classList.add('ytp-autohide')`);
    await sleep(160); // >100ms control-bar poll
    const ytHiddenY = await evaluate(`document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-lines').getBoundingClientRect().y`);
    assert.ok(ytHiddenY - ytShownY >= 40, `YouTube subtitle drops when control bar hides (${ytShownY} -> ${ytHiddenY})`);

    await evaluate(`document.querySelector('#movie_player').classList.remove('ytp-autohide')`);
    await sleep(160);
    const ytRestoredY = await evaluate(`document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-lines').getBoundingClientRect().y`);
    assert.equal(ytRestoredY, ytShownY, `YouTube subtitle lifts back when control bar reappears (${ytRestoredY})`);

    // --- B. Bilibili control-bar lift / drop ---
    await send('Page.navigate', { url: 'https://www.bilibili.com/video/BV152ctrl' });
    for (let i = 0; i < 50; i++) {
      if (await evaluate(`Boolean(window.ready && !document.querySelector('#qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-lines')?.hidden)`)) break;
      await sleep(40);
    }
    const biliShownY = await evaluate(`document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-lines').getBoundingClientRect().y`);
    await evaluate(`document.querySelector('.bpx-player-control-wrap').classList.add('bpx-state-hide')`);
    await sleep(160);
    const biliHiddenY = await evaluate(`document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-lines').getBoundingClientRect().y`);
    assert.ok(biliHiddenY - biliShownY >= 38, `Bilibili subtitle drops when control bar hides (${biliShownY} -> ${biliHiddenY})`);

    await evaluate(`document.querySelector('.bpx-player-control-wrap').classList.remove('bpx-state-hide')`);
    await sleep(160);
    const biliRestoredY = await evaluate(`document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-lines').getBoundingClientRect().y`);
    assert.equal(biliRestoredY, biliShownY, `Bilibili subtitle lifts back when control bar reappears (${biliRestoredY})`);

    // --- C. Providers view: adding models switches defaultModel (and active modelId) to the first added model ---
    await send('Page.navigate', { url: 'https://local.test/src/options/options.html#providers' });
    for (let i = 0; i < 50; i++) {
      if (await evaluate(`Boolean(document.querySelector('.prov-card.is-active [data-act="edit"]'))`)) break;
      await sleep(50);
    }
    const activeProvId = await evaluate(`document.querySelector('.prov-card.is-active').dataset.provId`);
    await evaluate(`document.querySelector('.prov-card.is-active [data-act="edit"]').click()`);
    await sleep(50);

    // Add two models manually on the active provider: 'my-first-model', then 'my-second-model'.
    const afterManualAdd = await evaluate(`(async () => {
      const input = document.querySelector('[data-model-input]');
      const btn = document.querySelector('[data-act="add-model"]');
      input.value = 'my-first-model';
      btn.click();
      input.value = 'my-second-model';
      btn.click();
      const defaultRow = document.querySelector('.model-row__star.is-default')?.closest('[data-model-id]')?.dataset.modelId;
      document.querySelector('[data-act="save"]').click();
      await new Promise(r => setTimeout(r, 120));
      const { getConfig } = await import('/src/common/storage.js');
      const cfg = await getConfig({ force: true });
      const activeProv = cfg.providers.find(p => p.id === ${JSON.stringify(activeProvId)});
      return {
        defaultRow,
        savedDefault: activeProv.defaultModel,
        activeModelId: cfg.settings.modelId,
      };
    })()`);

    assert.equal(afterManualAdd.defaultRow, 'my-first-model', 'UI immediately marks the first newly added model as default');
    assert.equal(afterManualAdd.savedDefault, 'my-first-model', 'provider defaultModel saved as first added model');
    assert.equal(afterManualAdd.activeModelId, 'my-first-model', 'active settings.modelId switched to first added model');
  } finally {
    try { socket?.close(); } catch {}
    if (chrome?.pid) {
      try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
  }
});
