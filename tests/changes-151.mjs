import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, BRAND } from '../src/common/constants.js';
import { normalizeConfig } from '../src/common/storage.js';
import { SubtitleScheduler, normalizeCues } from '../src/content/subtitle-engine.js';
import { chat } from '../src/background/providers.js';
import { resolveChrome } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('1.5.1 version & independent subtitle concurrency defaults', () => {
  assert.match(BRAND.version, /^1\.[5-7]\.\d+$/, 'version stays on the 1.5/1.6 line');
  assert.equal(DEFAULT_SETTINGS.concurrency, 5);
  assert.equal(DEFAULT_SETTINGS.subtitle.concurrency, 6);

  const normalized = normalizeConfig({ settings: { concurrency: 4, subtitle: { concurrency: 10 } } });
  assert.equal(normalized.settings.concurrency, 4);
  assert.equal(normalized.settings.subtitle.concurrency, 10);

  const clamped = normalizeConfig({ settings: { subtitle: { concurrency: 99 } } });
  assert.equal(clamped.settings.subtitle.concurrency, 12);

  // Engine defaults stay conservative; subtitle.js explicitly passes 6/8/3.
  const scheduler = new SubtitleScheduler({ translate: async () => [] });
  assert.equal(scheduler.concurrency, 3);
  assert.equal(scheduler.batchSize, 6);
  assert.equal(scheduler.nearBatchSize, 2);
  scheduler.stop();
});

test('1.5.1 lowThinking heuristics and automatic 400 fallback for non-preset models', async () => {
  const realFetch = globalThis.fetch;
  try {
    const bodies = [];
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (body.enable_thinking === false) {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ error: { message: 'unknown parameter enable_thinking' } }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: '译文' }, finish_reason: 'stop' }] }),
      };
    };

    const provider = {
      kind: 'openai',
      baseUrl: 'https://custom-proxy.example/v1',
      apiKey: 'test-key',
      temperature: 0.2,
      maxTokens: 4096,
    };

    // First call tries enable_thinking: false, gets 400, falls back cleanly
    const first = await chat({
      provider,
      model: 'Qwen/Qwen3-32B',
      messages: { system: 'Translate', user: 'Hi' },
      lowThinking: true,
    });
    assert.equal(first.text, '译文');
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].enable_thinking, false);
    assert.equal('enable_thinking' in bodies[1], false);

    // Second call remembers unsupported endpoint+model and sends 1 request directly
    bodies.length = 0;
    const second = await chat({
      provider,
      model: 'Qwen/Qwen3-32B',
      messages: { system: 'Translate', user: 'Hi' },
      lowThinking: true,
    });
    assert.equal(second.text, '译文');
    assert.equal(bodies.length, 1);
    assert.equal('enable_thinking' in bodies[0], false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('1.5.1 browser UI: subtitle fit-content, unanchored bottom, min 2-line height, pending text, and right-middle widget', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-151-'));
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

    const html = `<!doctype html><meta charset="utf-8"><style>
      body { margin: 0; background: #171a20; color: #fff; font: 16px sans-serif; }
      #movie_player { position: relative; margin: 20px; width: 800px; height: 450px; background: #111; }
      video { position: absolute; inset: 0; width: 800px; height: 450px; }
      .ytp-chrome-bottom { position: absolute; left: 0; right: 0; bottom: 0; height: 48px; }
      .ytp-right-controls { position: absolute; right: 8px; bottom: 8px; display: flex; height: 32px; }
      .ytp-caption-window-container { position: absolute; bottom: 60px; left: 10%; width: 80%; text-align: center; }
    </style>
    <div id="movie_player">
      <video class="html5-main-video"></video>
      <div class="ytp-caption-window-container"><span id="nat" class="ytp-caption-segment"></span></div>
      <div class="ytp-chrome-bottom"><div class="ytp-right-controls"></div></div>
    </div>
    <script type="module">
      window.jobs = [];
      window.chrome = { runtime: { sendMessage: async () => ({ ok: true, data: {} }) }, storage: { local: { get: async () => ({}), set: async () => {} } } };
      const { initSubtitleTranslation } = await import('/src/content/subtitle.js');
      const { createWidget } = await import('/src/content/widget.js');
      window.widget = createWidget();
      window.config = { settings: { targetLang: 'zh-CN', subtitle: { enabled: true, bilingual: true, fontSize: 20, position: 'bottom', opacity: 0.92, concurrency: 6 } } };
      window.sub = initSubtitleTranslation({
        getConfig: () => window.config,
        isTopFrame: true,
        translateTexts: (texts, options) => new Promise((resolve) => {
          window.jobs.push({ texts, options, resolve });
        }),
      });
      window.ready = true;
    </script>`;

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false });
    listeners.set('Fetch.requestPaused', async (req) => {
      const url = new URL(req.request.url);
      let body = '';
      let type = 'text/javascript';
      if (url.pathname === '/watch') {
        body = html;
        type = 'text/html';
      } else if (url.pathname.startsWith('/src/')) {
        const file = path.resolve(root, `.${url.pathname}`);
        body = fs.readFileSync(file);
        if (url.pathname.endsWith('.css')) type = 'text/css';
      }
      await send('Fetch.fulfillRequest', {
        requestId: req.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: `${type}; charset=utf-8` }],
        body: Buffer.from(body).toString('base64'),
      });
    });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    await send('Page.navigate', { url: 'https://www.youtube.com/watch?v=test151' });

    for (let i = 0; i < 60; i++) {
      if (await evaluate('Boolean(window.ready && window.sub?.status().enabled)')) break;
      await sleep(50);
    }

    // 1. Check widget initial position: right middle of 1000x700 viewport (ORB_SIZE=54 -> x=924, y=(700-54)/2=323)
    const widgetPos = await evaluate(`(() => {
      const host = document.querySelector('#qy-ui-widget');
      const m = host.style.transform.match(/translate3d\\(([-\\d.]+)px,\\s*([-\\d.]+)px/);
      return { x: Number(m[1]), y: Number(m[2]), menu: host.dataset.menu };
    })()`);
    assert.equal(widgetPos.x, 924, `widget at right side: ${widgetPos.x}`);
    assert.equal(widgetPos.y, 323, `widget vertically centered: ${widgetPos.y}`);

    // 2. Short source text -> pending state
    await evaluate(`document.querySelector('#nat').textContent = 'Hi'`);
    for (let i = 0; i < 40; i++) {
      const orig = await evaluate(`document.querySelector('#qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-orig')?.textContent`);
      if (orig === 'Hi') break;
      await sleep(50);
    }

    const pendingState = await evaluate(`(() => {
      const s = document.querySelector('#qy-ui-subtitle').shadowRoot;
      const l = s.querySelector('.qy-sub-lines').getBoundingClientRect();
      const o = s.querySelector('.qy-sub-orig');
      const t = s.querySelector('.qy-sub-tr');
      return {
        lines: { x: l.x, y: l.y, width: l.width, height: l.height, bottom: l.bottom },
        origText: o.textContent,
        trText: t.textContent,
        trPending: t.dataset.pending,
        origHidden: o.hidden,
        trHidden: t.hidden,
      };
    })()`);

    assert.equal(pendingState.origText, 'Hi');
    assert.equal(pendingState.trText, '正在准备翻译中');
    assert.equal(pendingState.trPending, '1');
    assert.equal(pendingState.origHidden, false);
    assert.equal(pendingState.trHidden, false);
    // Width adapts to short text ("正在准备翻译中" ~7 chars * 20px + 24px padding < 240px, not 92% of 800px = 736px)
    assert.ok(pendingState.lines.width < 260, `width adapts to short text: ${pendingState.lines.width}`);
    // Min height at least 2 lines (20 * 1.32 * 2 + 11 = 63.8px)
    assert.ok(pendingState.lines.height >= 63, `min 2 lines height: ${pendingState.lines.height}`);

    // 3. Resolve with short 1-char translation -> width shrinks further & min 2-line height preserved!
    for (let i = 0; i < 40; i++) {
      if (await evaluate(`window.jobs.length > 0`)) break;
      await sleep(30);
    }
    await evaluate(`window.jobs.at(-1).resolve(['好'])`);
    await sleep(60);
    const shortDone = await evaluate(`(() => {
      const s = document.querySelector('#qy-ui-subtitle').shadowRoot;
      const l = s.querySelector('.qy-sub-lines').getBoundingClientRect();
      const t = s.querySelector('.qy-sub-tr');
      return {
        lines: { x: l.x, y: l.y, width: l.width, height: l.height, bottom: l.bottom },
        trText: t.textContent,
        trPending: t.dataset.pending,
      };
    })()`);
    assert.equal(shortDone.trText, '好');
    assert.equal(shortDone.trPending, '0');
    assert.ok(shortDone.lines.width < pendingState.lines.width, `width shrinks for 'Hi'/'好': ${shortDone.lines.width} < ${pendingState.lines.width}`);
    assert.ok(Math.abs(shortDone.lines.height - pendingState.lines.height) <= 1.5, 'still 2 lines tall');
    assert.ok(Math.abs(shortDone.lines.y - pendingState.lines.y) <= 1, 'top edge stable');

    // 4. Multi-line long translation -> top stays anchored, bottom expands downward (unanchored bottom)
    await evaluate(`document.querySelector('#nat').textContent = 'A longer sentence that produces a multi-line translation below it.'`);
    for (let i = 0; i < 40; i++) {
      if (await evaluate(`window.jobs.some(j => j.texts[0]?.startsWith('A longer'))`)) break;
      await sleep(50);
    }
    await evaluate(`window.jobs.findLast(j => j.texts[0]?.startsWith('A longer')).resolve(['这是一段明显超过两行宽度的长译文，用来验证字幕框宽度最大不超过画面限制，同时底边不再固定，而是顶边固定向下自然扩展。'.repeat(2)])`);
    await sleep(60);
    const longDone = await evaluate(`(() => {
      const s = document.querySelector('#qy-ui-subtitle').shadowRoot;
      const l = s.querySelector('.qy-sub-lines').getBoundingClientRect();
      return { x: l.x, y: l.y, width: l.width, height: l.height, bottom: l.bottom };
    })()`);
    assert.ok(longDone.width > 600 && longDone.width <= 800 * 0.92 + 1, `long width capped at 92%: ${longDone.width}`);
    assert.ok(Math.abs(longDone.y - shortDone.lines.y) <= 1, `top remains anchored (${longDone.y} vs ${shortDone.lines.y})`);
    assert.ok(longDone.bottom > shortDone.lines.bottom + 20, `bottom edge is NOT fixed; expands downward (${longDone.bottom} vs ${shortDone.lines.bottom})`);
  } finally {
    try { socket?.close(); } catch {}
    if (chrome?.pid) {
      try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
  }
});
