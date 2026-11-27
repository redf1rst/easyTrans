/**
 * 轻译 1.7.0 — 吸附水滴、进度条移除、获取模型「全选」
 *
 * 1) 悬浮球：球体下方的进度条已移除；拖到边缘吸附成水滴（贴边压平、悬停脱附回正圆）
 * 2) 供应商 → 获取模型列表：全选框反映当前搜索结果（全选 / 半选 / 全不选）
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BRAND, DEFAULT_SETTINGS } from '../src/common/constants.js';
import { resolveChrome, qaDir } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------ 浏览器夹具 ------------------------------ */

function startStaticServer(fixtures = {}) {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (fixtures[pathname]) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(fixtures[pathname]);
      return;
    }
    const file = path.resolve(root, `.${decodeURIComponent(pathname)}`);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    const type = file.endsWith('.js')
      ? 'text/javascript; charset=utf-8'
      : file.endsWith('.css')
        ? 'text/css; charset=utf-8'
        : file.endsWith('.html')
          ? 'text/html; charset=utf-8'
          : file.endsWith('.svg')
            ? 'image/svg+xml'
            : 'application/octet-stream';
    response.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(response);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function launchChrome({ width = 1000, height = 700 } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-170-'));
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${profile}`,
      '--remote-debugging-port=0',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const discovery = path.join(profile, 'DevToolsActivePort');
  let cdpPort = 0;
  for (let i = 0; i < 150; i++) {
    if (fs.existsSync(discovery)) {
      const lines = fs.readFileSync(discovery, 'utf8').trim().split(/\r?\n/);
      const candidate = Number(lines[0]);
      if (candidate > 0 && lines[1]?.startsWith('/devtools/browser/')) {
        cdpPort = candidate;
        break;
      }
    }
    await sleep(100);
  }
  let target = null;
  for (let i = 0; i < 60; i++) {
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    target = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
    if (target) break;
    await sleep(100);
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  const errors = [];
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params?.exceptionDetails?.exception?.description || 'exception');
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
      errors.push(message.params.args?.map((arg) => arg.description || arg.value).join(' '));
    }
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    if (message.error) item.reject(new Error(message.error.message));
    else item.resolve(message.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });

  return {
    send,
    evaluate,
    errors,
    async close() {
      try {
        socket.close();
      } catch {}
      try {
        execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {}
    },
  };
}

const WIDGET_FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;height:100vh;background:#fbfbf8}
</style></head><body>
<script>window.__saved=null;window.chrome={storage:{local:{get:async()=>({}),set:async(v)=>{window.__saved=v;}}}};</script>
<script type="module">
import { createWidget } from '/src/content/widget.js';
window.__widget = createWidget({});
window.__ready = Boolean(document.getElementById('qy-ui-widget'));
</script></body></html>`;

/* ---------------------------------- 测试 ---------------------------------- */

test('1.7.0 floating ball has no progress bar and docks as a water drop', async () => {
  assert.match(BRAND.version, /^1\.7\.\d+$/, 'version bumped to 1.7.x');
  const { origin, server } = await startStaticServer({ '/widget.html': WIDGET_FIXTURE });
  const browser = await launchChrome({ width: 960, height: 640 });
  try {
    await browser.send('Page.navigate', { url: `${origin}/widget.html` });
    for (let i = 0; i < 100; i++) {
      if (await browser.evaluate('Boolean(window.__ready)')) break;
      await sleep(50);
    }

    const base = await browser.evaluate(`(() => {
      const host = document.getElementById('qy-ui-widget');
      const root = host.shadowRoot;
      return {
        hasBar: Boolean(root.querySelector('.qy-orb__bar')),
        hasFilm: Boolean(root.querySelector('.qy-orb__film')),
        hasGloss: Boolean(root.querySelector('.qy-orb__gloss')),
        dock: host.dataset.dock || '',
      };
    })()`);
    assert.equal(base.hasBar, false, 'progress bar markup is gone');
    assert.equal(base.hasFilm, true, 'droplet contact film exists');
    assert.equal(base.hasGloss, true, 'droplet gloss exists');
    assert.equal(base.dock, '', 'starts undocked');

    // 进度接口保留为空实现，老调用方不会抛错
    const progressApi = await browser.evaluate(`(() => {
      try { window.__widget.setProgress(3, 10); return 'ok'; } catch (error) { return String(error); }
    })()`);
    assert.equal(progressApi, 'ok', 'setProgress stays callable');

    const orbCenter = () =>
      browser.evaluate(`(() => {
        const host = document.getElementById('qy-ui-widget');
        const orb = host.shadowRoot.querySelector('.qy-orb');
        const rect = orb.getBoundingClientRect();
        return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
      })()`);

    const dragTo = async (targetX, targetY) => {
      const start = await orbCenter();
      await browser.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: start.x,
        y: start.y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
      for (let i = 1; i <= 8; i++) {
        const x = Math.round(start.x + ((targetX - start.x) * i) / 8);
        const y = Math.round(start.y + ((targetY - start.y) * i) / 8);
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
        await sleep(16);
      }
      await browser.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: targetX,
        y: targetY,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
      await sleep(420);
    };

    const park = () => browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 200, y: 560, buttons: 0 });

    const shape = () =>
      browser.evaluate(`(() => {
        const host = document.getElementById('qy-ui-widget');
        const face = host.shadowRoot.querySelector('.qy-orb__face');
        const box = face.getBoundingClientRect();
        const style = getComputedStyle(face);
        return {
          dock: host.dataset.dock || '',
          radius: style.borderRadius,
          scale: style.scale,
          translate: style.translate,
          leftGap: Math.round(box.left),
          rightGap: Math.round(window.innerWidth - box.right),
          height: Math.round(box.height),
          width: Math.round(box.width),
          film: getComputedStyle(host.shadowRoot.querySelector('.qy-orb__film')).opacity,
          saved: window.__saved?.['qingyi.widget.pos.v2'] || null,
        };
      })()`);

    // 吸附右侧：贴边压平
    await dragTo(950, 300);
    await park();
    await sleep(420);
    const right = await shape();
    assert.equal(right.dock, 'right', 'snaps to the right edge');
    assert.ok(right.rightGap <= 3, `droplet touches the edge (gap=${right.rightGap})`);
    assert.notEqual(right.radius, '50%', `docked silhouette is not a circle (${right.radius})`);
    assert.match(right.radius, /^(5\d%|4\d%) 6%/, 'wall side stays nearly square');
    assert.ok(right.height > right.width, `droplet is taller than wide (${right.width}×${right.height})`);
    assert.ok(Number(right.film) > 0.5, 'contact film is visible while docked');
    assert.equal(right.saved?.dock, 'right', 'docked state persisted');

    // 悬停：脱离墙面，弹回正圆并向内滑
    const center = await orbCenter();
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: center.x, y: center.y, buttons: 0 });
    await sleep(420);
    const hovered = await shape();
    assert.equal(hovered.radius, '50%', 'hover restores the full circle');
    assert.equal(hovered.scale, '1', 'hover removes the squeeze');
    assert.match(hovered.translate, /-7px/, 'hover slides the ball inward');
    assert.ok(hovered.rightGap >= 4, `hovered circle is fully inside the viewport (gap=${hovered.rightGap})`);
    assert.equal(hovered.film, '0', 'contact film fades when detached');

    // 拖回中间：解除吸附
    await park();
    await sleep(120);
    await dragTo(480, 320);
    const centered = await shape();
    assert.equal(centered.dock, '', 'dropping in the middle clears the dock');
    assert.equal(centered.radius, '50%', 'undocked ball is a circle again');
    assert.equal(centered.saved?.dock, '', 'cleared dock persisted');

    // 吸附左侧
    await dragTo(12, 360);
    await park();
    await sleep(420);
    const left = await shape();
    assert.equal(left.dock, 'left', 'snaps to the left edge');
    assert.ok(left.leftGap <= 3, `droplet touches the left edge (gap=${left.leftGap})`);
    assert.match(left.radius, /^6% 5\d%/, 'left dock flattens the left side');

    const screenshot = await browser.send('Page.captureScreenshot', { format: 'png' });
    const outDir = qaDir('1.7.0');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'widget-docked-left.png'), Buffer.from(screenshot.data, 'base64'));

    assert.deepEqual(browser.errors, [], `no console errors: ${browser.errors.join(' | ')}`);
  } finally {
    await browser.close();
    server.close();
  }
});

test('1.7.0 model picker select-all reflects and toggles the whole list', async () => {
  const models = Array.from({ length: 9 }, (_, index) => ({
    id: index === 0 ? 'mock-fast' : `model-${index}`,
    name: `Model ${index}`,
    enabled: true,
  }));
  const config = {
    version: 1,
    settings: { ...DEFAULT_SETTINGS, providerId: 'p_demo', modelId: 'mock-fast' },
    providers: [
      {
        id: 'p_demo',
        name: 'Demo Provider',
        kind: 'openai',
        baseUrl: 'https://api.demo/v1',
        apiKey: 'k',
        headers: [],
        models: [{ id: 'mock-fast', name: 'Mock Fast', enabled: true }],
        defaultModel: 'mock-fast',
        temperature: 0.2,
        maxTokens: 81920,
        enabled: true,
        presetId: 'openai',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    prompt: { base: 'x', styleId: 'default', overrides: {}, userSuffix: '' },
    glossary: [],
    stats: { translatedChars: 0, requests: 0, since: 1 },
    meta: { installedAt: 1 },
  };

  const stub = `
    window.__savedConfig = ${JSON.stringify(JSON.stringify(config))};
    window.chrome = {
      runtime: {
        getManifest: () => ({ version: '1.7.0' }),
        getURL: (p) => '/' + p,
        sendMessage: async (message) => {
          const type = message?.type;
          if (type === 'QY_GET_CONFIG') return { ok: true, data: { config: JSON.parse(window.__savedConfig) } };
          if (type === 'QY_SAVE_CONFIG') {
            const current = JSON.parse(window.__savedConfig);
            window.__savedConfig = JSON.stringify({ ...current, ...(message.payload.patch || {}) });
            return { ok: true, data: { config: JSON.parse(window.__savedConfig) } };
          }
          if (type === 'QY_LIST_MODELS') return { ok: true, data: { models: ${JSON.stringify(models)} } };
          if (type === 'QY_STATS') return { ok: true, data: { cache: 0, version: '1.7.0' } };
          return { ok: true, data: {} };
        },
      },
      storage: {
        local: {
          get: async () => ({ qingyi: JSON.parse(window.__savedConfig) }),
          set: async () => {},
        },
        onChanged: { addListener() {}, removeListener() {} },
      },
    };
  `;

  const { origin, server } = await startStaticServer();
  const browser = await launchChrome({ width: 1180, height: 900 });
  try {
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: stub });
    await browser.send('Page.navigate', { url: `${origin}/src/options/options.html#providers` });
    for (let i = 0; i < 120; i++) {
      if (await browser.evaluate("Boolean(document.querySelector('.prov-card'))")) break;
      await sleep(60);
    }
    await browser.evaluate(`document.querySelector('.prov-card [data-act="edit"]').click()`);
    for (let i = 0; i < 120; i++) {
      if (await browser.evaluate("Boolean(document.querySelector('[data-act=\"fetch-models\"]'))")) break;
      await sleep(60);
    }
    await browser.evaluate(`document.querySelector('[data-act="fetch-models"]').click()`);
    for (let i = 0; i < 120; i++) {
      if (await browser.evaluate("Boolean(document.querySelector('.model-pick'))")) break;
      await sleep(60);
    }
    await sleep(200);

    const picker = () =>
      browser.evaluate(`(() => {
        const all = document.querySelector('[data-pick-all]');
        const rows = [...document.querySelectorAll('[data-pick-id]')];
        return {
          checked: all.checked,
          indeterminate: all.indeterminate,
          disabled: all.disabled,
          rows: rows.length,
          checkedRows: rows.filter(box => box.checked).length,
          count: document.querySelector('[data-pick-count]')?.textContent.trim() || '',
        };
      })()`);

    const initial = await picker();
    assert.equal(initial.rows, 9, 'all fetched models are listed');
    assert.equal(initial.checkedRows, 1, 'the already-added model is pre-checked');
    assert.equal(initial.checked, false, 'select-all starts unchecked');
    assert.equal(initial.indeterminate, false, 'select-all is not half-checked yet');

    // 全选
    await browser.evaluate(`(() => {
      const all = document.querySelector('[data-pick-all]');
      all.click();
    })()`);
    await sleep(150);
    const allOn = await picker();
    assert.equal(allOn.checked, true, 'select-all shows checked after selecting everything');
    assert.equal(allOn.indeterminate, false);
    assert.equal(allOn.checkedRows, 9, 'every row is checked');
    assert.match(allOn.count, /8 已选 \/ 8 个/, `counter tracks the new selection only (${allOn.count})`);

    // 取消全选
    await browser.evaluate(`document.querySelector('[data-pick-all]').click()`);
    await sleep(150);
    const allOff = await picker();
    assert.equal(allOff.checked, false, 'select-all can be turned off');
    assert.equal(allOff.checkedRows, 1, 'only the pre-existing model stays checked');
    assert.match(allOff.count, /0 已选/, `counter resets (${allOff.count})`);

    // 手动勾一行 → 半选
    await browser.evaluate(`(() => {
      const rows = [...document.querySelectorAll('[data-pick-id]')];
      const target = rows.find(box => box.dataset.pickId === 'model-3');
      target.click();
    })()`);
    await sleep(150);
    const partial = await picker();
    assert.equal(partial.checked, false, 'partial selection does not show a full check');
    assert.equal(partial.indeterminate, true, 'select-all becomes indeterminate');
    assert.match(partial.count, /1 已选/);

    // 半选状态下点全选 → 全选；再点 → 全不选
    await browser.evaluate(`document.querySelector('[data-pick-all]').click()`);
    await sleep(150);
    assert.equal((await picker()).checkedRows, 9, 'clicking a half-checked box selects everything');
    await browser.evaluate(`document.querySelector('[data-pick-all]').click()`);
    await sleep(150);
    const cleared = await picker();
    assert.equal(cleared.checked, false);
    assert.equal(cleared.checkedRows, 1, 'second click clears the whole selection');

    // 搜索过滤后全选只影响当前结果
    await browser.evaluate(`(() => {
      const box = document.querySelector('[data-pick-search]');
      box.value = 'model-2';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(150);
    const filtered = await picker();
    assert.equal(filtered.rows, 1, 'search narrows the list to one row');
    await browser.evaluate(`document.querySelector('[data-pick-all]').click()`);
    await sleep(150);
    const filteredAll = await picker();
    assert.equal(filteredAll.checked, true, 'select-all reflects the filtered subset');
    assert.match(filteredAll.count, /1 已选/, 'only the visible row got selected');

    const screenshot = await browser.send('Page.captureScreenshot', { format: 'png' });
    const outDir = qaDir('1.7.0');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'model-picker-select-all.png'), Buffer.from(screenshot.data, 'base64'));

    assert.deepEqual(browser.errors, [], `no console errors: ${browser.errors.join(' | ')}`);
  } finally {
    await browser.close();
    server.close();
  }
});
