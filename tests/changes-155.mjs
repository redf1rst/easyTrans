import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, BRAND } from '../src/common/constants.js';
import { normalizeConfig } from '../src/common/storage.js';
import { resolveChrome } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('1.5.5 version and subtitle download settings defaults/normalization', () => {
  assert.match(BRAND.version, /^1\.[5-7]\.\d+$/, 'version stays on the 1.5/1.6 line');
  assert.equal(DEFAULT_SETTINGS.subtitle.downloadTranslation, true);
  assert.equal(DEFAULT_SETTINGS.subtitle.downloadMerged, true);

  const normalizedOff = normalizeConfig({
    settings: { subtitle: { downloadTranslation: false, downloadMerged: false } },
  });
  assert.equal(normalizedOff.settings.subtitle.downloadTranslation, false);
  assert.equal(normalizedOff.settings.subtitle.downloadMerged, false);
});

test('1.5.5 browser UI: subtitle menu download button (merged vs separate vs source-only) & options toggles', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-155-'));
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

    const ytHtml = `<!doctype html><meta charset="utf-8"><title>Demo Lecture - YouTube</title><style>
      body { margin: 0; background: #111; color: #fff; }
      #movie_player { position: relative; width: 800px; height: 450px; background: #000; }
      video { position: absolute; inset: 0; width: 800px; height: 450px; }
      .ytp-chrome-bottom { position: absolute; left: 0; right: 0; bottom: 0; height: 48px; }
      .ytp-right-controls { position: absolute; right: 8px; bottom: 8px; display: flex; height: 32px; }
      .ytp-caption-window-container { position: absolute; bottom: 60px; left: 10%; width: 80%; }
    </style>
    <div id="movie_player">
      <video class="html5-main-video"></video>
      <div class="ytp-caption-window-container"><span class="ytp-caption-segment"></span></div>
      <div class="ytp-chrome-bottom"><div class="ytp-right-controls"></div></div>
    </div>
    <script type="module">
      window.downloads = [];
      const origCreateObjectURL = URL.createObjectURL.bind(URL);
      const blobMap = new Map();
      URL.createObjectURL = (blob) => {
        const u = origCreateObjectURL(blob);
        blobMap.set(u, blob);
        return u;
      };
      HTMLAnchorElement.prototype.click = function() {
        const blob = blobMap.get(this.href);
        if (blob) {
          blob.text().then((text) => {
            window.downloads.push({ filename: this.download, text });
          });
        }
      };

      window.chrome = { runtime: { sendMessage: async () => ({ ok: true, data: {} }) } };
      window.appConfig = {
        settings: {
          targetLang: 'zh-CN',
          subtitle: {
            enabled: true,
            bilingual: true,
            fontSize: 25,
            position: 'bottom',
            opacity: 0.92,
            concurrency: 6,
            downloadTranslation: true,
            downloadMerged: true,
          },
        },
      };

      window.addEventListener('message', (e) => {
        if (e.data?.source === 'qingyi-content' && e.data?.type === 'qy-subtitle-cues-request') {
          window.postMessage({
            source: 'qingyi-page',
            type: 'qy-subtitle-cues-result',
            token: e.data.token,
            pageKey: location.href.split('#')[0],
            mediaKey: 'youtube:demo155',
            trackKey: 'youtube:en',
            language: 'en',
            cues: [
              { start: 1.0, end: 3.5, text: 'First line' },
              { start: 4.0, end: 6.2, text: 'Second line' },
            ],
          }, '*');
        }
      });

      const { initSubtitleTranslation } = await import('/src/content/subtitle.js');
      window.sub = initSubtitleTranslation({
        getConfig: () => window.appConfig,
        isTopFrame: true,
        translateTexts: async (texts) => texts.map((t) => (t === 'First line' ? '第一句' : '第二句')),
      });
      window.ready = true;
    </script>`;

    await send('Page.enable');
    await send('Runtime.enable');
    listeners.set('Fetch.requestPaused', async (req) => {
      const url = new URL(req.request.url);
      let body = '';
      let type = 'text/javascript';
      if (url.hostname.includes('youtube.com') && url.pathname === '/watch') {
        body = ytHtml;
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

    // 1. Test subtitle control click menu & merged download
    await send('Page.navigate', { url: 'https://www.youtube.com/watch?v=demo155' });
    for (let i = 0; i < 50; i++) {
      if (await evaluate(`Boolean(window.ready && window.sub?.status().cues === 2)`)) break;
      await sleep(40);
    }

    // Open control menu via control button click, verify download button exists, click it
    await evaluate(`document.querySelector('#qy-ui-sub-control').shadowRoot.querySelector('button').click()`);
    const hasDownloadBtn = await evaluate(`(() => {
      const pop = document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-pop');
      const btn = pop.querySelector('[data-act="download"]');
      return !pop.hidden && Boolean(btn) && btn.textContent.includes('下载字幕');
    })()`);
    assert.equal(hasDownloadBtn, true, 'click menu contains 下载字幕 button');

    await evaluate(`document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('[data-act="download"]').click()`);
    await sleep(120);
    const mergedDownloads = await evaluate(`window.downloads.splice(0)`);
    assert.equal(mergedDownloads.length, 1, 'merged mode downloads 1 file');
    assert.equal(mergedDownloads[0].filename, 'Demo Lecture.en-zh-CN.srt');
    assert.ok(mergedDownloads[0].text.includes('00:00:01,000 --> 00:00:03,500\nFirst line\n第一句'), 'merged SRT pairs original and translation');
    assert.ok(mergedDownloads[0].text.includes('00:00:04,000 --> 00:00:06,200\nSecond line\n第二句'));

    // 2. Test separate files mode (downloadTranslation: true, downloadMerged: false)
    await evaluate(`window.appConfig.settings.subtitle.downloadMerged = false`);
    await evaluate(`document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('[data-act="download"]').click()`);
    await sleep(320); // 180ms stagger between two files
    const separateDownloads = await evaluate(`window.downloads.splice(0)`);
    assert.equal(separateDownloads.length, 2, 'separate mode downloads 2 files (original + translation)');
    assert.equal(separateDownloads[0].filename, 'Demo Lecture.en.srt');
    assert.ok(separateDownloads[0].text.includes('First line') && !separateDownloads[0].text.includes('第一句'), 'first file is source only');
    assert.equal(separateDownloads[1].filename, 'Demo Lecture.zh-CN.srt');
    assert.ok(separateDownloads[1].text.includes('第一句') && !separateDownloads[1].text.includes('First line'), 'second file is translation only');

    // 3. Test source-only mode (downloadTranslation: false)
    await evaluate(`window.appConfig.settings.subtitle.downloadTranslation = false`);
    await evaluate(`document.querySelector('#qy-ui-subtitle').shadowRoot.querySelector('[data-act="download"]').click()`);
    await sleep(100);
    const sourceOnlyDownloads = await evaluate(`window.downloads.splice(0)`);
    assert.equal(sourceOnlyDownloads.length, 1, 'downloadTranslation=false downloads 1 source file');
    assert.equal(sourceOnlyDownloads[0].filename, 'Demo Lecture.en.srt');
    assert.ok(sourceOnlyDownloads[0].text.includes('First line') && !sourceOnlyDownloads[0].text.includes('第一句'));

    // 4. Verify Options UI renders both toggles and persists changes
    await send('Page.navigate', { url: 'https://local.test/src/options/options.html#subtitle' });
    for (let i = 0; i < 50; i++) {
      if (await evaluate(`Boolean(document.querySelector('[data-toggle="subtitle-download-merged"]'))`)) break;
      await sleep(40);
    }
    const optionsCheck = await evaluate(`(async () => {
      const t1 = document.querySelector('[data-toggle="subtitle-download-translation"]');
      const t2 = document.querySelector('[data-toggle="subtitle-download-merged"]');
      const initial = [t1?.checked, t2?.checked];
      t2.click();
      await new Promise(r => setTimeout(r, 100));
      const { getConfig } = await import('/src/common/storage.js');
      const cfg = await getConfig({ force: true });
      return { initial, savedMerged: cfg.settings.subtitle.downloadMerged };
    })()`);
    assert.deepEqual(optionsCheck.initial, [true, true]);
    assert.equal(optionsCheck.savedMerged, false);
  } finally {
    try { socket?.close(); } catch {}
    if (chrome?.pid) {
      try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
  }
});
