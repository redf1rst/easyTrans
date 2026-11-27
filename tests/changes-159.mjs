import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveChrome, qaDir } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 一个「React Native Web / Expo」风格的页面：
 * - 侧边栏导航行：flex row + 可点控件 + 单行短标签（应跳过）
 * - 卡片：flex column 里放标题与 60 字说明（之前被误跳过，现在必须翻译）
 * - 图标字体（私用区码位）与纯符号块（必须跳过）
 */
function fixtureHtml() {
  const rows = [
    ['Git', 'Clone repos, branch, commit, diff, PR workflows via bash+git'],
    ['Code Review', 'Systematic code review — bugs, security, style, improvements'],
    ['Python Dev', 'Write, run, debug Python; venvs, pip, package management'],
  ]
    .map(
      ([title, desc]) => `
      <div class="row-item" tabindex="0">
        <div class="row-icon" style="font-family: material">&#xe4b2;</div>
        <div class="row-text">
          <div class="row-title">${title}</div>
          <div class="row-desc">${desc}</div>
        </div>
      </div>`,
    )
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html, body { height: 100%; margin: 0; }
    body { overflow: hidden; font-family: Inter, system-ui, sans-serif; }
    .shell { display: flex; height: 100%; }
    .sidebar { width: 220px; border-right: 1px solid #ddd; }
    .nav-row { display: flex; align-items: center; gap: 12px; padding: 8px 12px; }
    .nav-row .nav-icon { font-family: material; font-size: 18px; }
    .main { flex: 1; display: flex; flex-direction: column; padding: 24px; }
    .card { display: flex; flex-direction: column; }
    .row-item { display: flex; align-items: center; padding: 10px; }
    .row-icon { align-self: flex-start; }
    .row-text { display: flex; flex-direction: column; }
    .row-title { font-weight: 600; }
    .row-desc { color: #666; font-size: 12px; }
    .glyph { font-family: material; }
  </style></head><body>
    <div class="shell">
      <aside class="sidebar">
        <div class="nav-row"><div class="nav-icon">&#xe8b8;</div><div>Dashboard</div></div>
        <div class="nav-row"><div class="nav-icon">&#xe8b8;</div><div>Settings</div></div>
        <div class="nav-row"><a href="/pricing">Pricing</a></div>
        <div class="nav-row"><button type="button">Sign out</button></div>
      </aside>
      <main class="main">
        <div class="card">
          <div class="card-title">Choose what your agent can do. Skills teach it specific workflows.</div>
          <div class="rows">${rows}</div>
        </div>
        <div class="glyph">&#xe4b2;&#xe4b3;</div>
        <div class="punct">→</div>
        <div class="num">1,234</div>
      </main>
    </div>
    <script type="module">
      import { collectUnits } from '/src/content/dom-walker.js';
      const units = collectUnits(document.body).map((unit) => unit.text);
      window.__units = units;
    </script>
  </body></html>`;
}

test('1.5.9 walker translates flex-column card copy instead of stopping at one screen of text', async () => {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/walker-fixture.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(fixtureHtml());
      return;
    }
    const file = path.resolve(root, `.${decodeURIComponent(pathname)}`);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'content-type': file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/octet-stream',
    });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-159-'));
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
  ], { stdio: 'ignore' });

  let socket;
  try {
    const discovery = path.join(profile, 'DevToolsActivePort');
    let cdpPort = 0;
    for (let i = 0; i < 150; i++) {
      if (fs.existsSync(discovery)) {
        const lines = fs.readFileSync(discovery, 'utf8').trim().split(/\r?\n/);
        const port0 = Number(lines[0]);
        if (port0 > 0 && lines[1]?.startsWith('/devtools/browser/')) {
          cdpPort = port0;
          break;
        }
      }
      await sleep(100);
    }
    assert.ok(cdpPort > 0, 'Chromium DevTools port ready');

    let page = null;
    for (let i = 0; i < 60; i++) {
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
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
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message));
      else item.resolve(message.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      }
      return result.result.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/walker-fixture.html` });
    for (let i = 0; i < 120; i++) {
      if (await evaluate('Array.isArray(window.__units)')) break;
      await sleep(50);
    }
    const units = await evaluate('window.__units');
    assert.ok(Array.isArray(units), 'walker ran');

    // 卡片正文（含 60 字以内的说明）必须被发现
    for (const text of [
      'Clone repos, branch, commit, diff, PR workflows via bash+git',
      'Systematic code review — bugs, security, style, improvements',
      'Write, run, debug Python; venvs, pip, package management',
    ]) {
      assert.ok(units.includes(text), `flex-column card copy discovered: ${text}`);
    }
    assert.ok(
      units.some((text) => text.startsWith('Choose what your agent can do.')),
      'card headline discovered',
    );
    assert.ok(units.includes('Git') && units.includes('Code Review'), 'card titles discovered');

    // 图标字体 / 纯符号 / 纯数字不进入翻译队列
    assert.equal(units.some((text) => /[\uE000-\uF8FF]/.test(text)), false, 'icon-font glyphs skipped');
    assert.equal(units.includes('→'), false, 'punctuation-only block skipped');
    assert.equal(units.includes('1,234'), false, 'numeric-only block skipped');

    // 纯文本导航行（div 布局）照常翻译；只有「flex row + 真实链接/按钮 + 单行短标签」
    // 这类工具栏行才跳过，避免撑高导航条。
    assert.ok(units.includes('Dashboard'), 'text-only nav row is translated');
    assert.ok(units.includes('Settings'), 'text-only nav row is translated');
    assert.equal(units.includes('Pricing'), false, 'link row inside a flex toolbar stays untouched');

    // 截图留档，便于人工比对布局
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const outDir = qaDir('1.5.9');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'walker-fixture.png'), Buffer.from(shot.data, 'base64'));
  } finally {
    try { socket?.close(); } catch {}
    try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    server.close();
  }
});
