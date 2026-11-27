import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BRAND } from '../src/common/constants.js';
import { resolveChrome } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('1.5.8 popup engine menu scrolls internally instead of closing, and about page copy is trimmed', async () => {
  assert.match(BRAND.version, /^1\.[5-7]\.\d+$/, 'version stays on the 1.5/1.6 line');

  // 本地静态服务器（而不是 Fetch 拦截）：滚轮滚动需要真实的 HTTP 文档上下文
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><meta charset="utf-8"><title>seed</title>');
      return;
    }
    const file = path.resolve(root, `.${decodeURIComponent(pathname)}`);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    const type = file.endsWith('.js') ? 'text/javascript; charset=utf-8'
      : file.endsWith('.css') ? 'text/css; charset=utf-8'
        : file.endsWith('.html') ? 'text/html; charset=utf-8'
          : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
    response.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-158-'));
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
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      }
      return result.result.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 596, deviceScaleFactor: 1, mobile: false });

    // 25 个模型：菜单必然超出弹窗高度
    await send('Page.navigate', { url: `${origin}/src/popup/popup.html` });
    await sleep(900);
    const models = Array.from({ length: 25 }, (_, i) => ({ id: `model-${String(i).padStart(2, '0')}`, name: `Model ${i}`, enabled: true }));
    const config = {
      version: 1,
      settings: {
        providerId: 'p_demo', modelId: 'model-00', targetLang: 'zh-CN', sourceLang: 'auto',
        enabled: true, displayMode: 'bilingual', theme: 'plain', batchChars: 6400, batchItems: 16, concurrency: 5,
      },
      providers: [{
        id: 'p_demo', name: 'Demo Provider', kind: 'openai', baseUrl: 'https://api.openai.com/v1',
        apiKey: 'test-key', models, defaultModel: 'model-00', enabled: true, headers: [],
        temperature: 0.2, maxTokens: 81920, presetId: 'openai', createdAt: 1, updatedAt: 1,
      }],
      prompt: { base: 'Translate {{to}}', styleId: 'default', overrides: {}, userSuffix: '' },
      glossary: [],
      stats: { translatedChars: 0, requests: 0, since: 1 },
      meta: { installedAt: 1, mockSeeded: true },
    };
    await evaluate(`localStorage.setItem('qy_mock_store_v1', ${JSON.stringify(JSON.stringify({ qingyi: config }))})`);

    // 注意：这里必须重新导航（而不是 Page.reload）。headless 下 reload 之后
    // CDP 合成滚轮事件不会作用到页面滚动链，会让「滚轮能滚动」的断言失效。
    await send('Page.navigate', { url: `${origin}/src/popup/popup.html` });
    await sleep(900);
    for (let i = 0; i < 100; i++) {
      const ready = await evaluate(`(() => {
        const btn = document.getElementById('btnEngine');
        return Boolean(btn && !/^—$/.test(document.getElementById('engineName')?.textContent || '—'));
      })()`);
      if (ready) break;
      await sleep(50);
    }

    const menu = await evaluate(`(async () => {
      document.getElementById('btnEngine').click();
      await new Promise(r => setTimeout(r, 120));
      const panel = document.querySelector('.qy-menu--pop');
      if (!panel) return { error: 'menu did not open' };
      const rect = panel.getBoundingClientRect();
      const list = panel.querySelector('.qy-menu__list') || panel;
      return {
        metrics: { scrollHeight: list.scrollHeight, clientHeight: list.clientHeight },
        overflowY: getComputedStyle(list).overflowY,
        itemCount: panel.querySelectorAll('.qy-menu__item').length,
        center: { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) },
      };
    })()`);

    assert.equal(menu.error, undefined, menu.error);
    assert.ok(menu.itemCount >= 25, `all models rendered (${menu.itemCount})`);
    assert.ok(menu.metrics.scrollHeight > menu.metrics.clientHeight, 'menu overflows its max height and can scroll');
    assert.notEqual(menu.overflowY, 'hidden', 'menu must not clip its scrollable area');

    // 真实滚轮输入：菜单必须滚动且保持打开，弹窗主体不能滚动
    const wheelAt = menu.center;
    for (let i = 0; i < 4; i++) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x: wheelAt.x, y: wheelAt.y, deltaX: 0, deltaY: 160, pointerType: 'mouse',
      });
      await sleep(120);
    }
    const wheeled = await evaluate(`(() => {
      const panel = document.querySelector('.qy-menu--pop');
      const list = panel?.querySelector('.qy-menu__list');
      const view = document.getElementById('view');
      return {
        open: Boolean(panel),
        scrollTop: list?.scrollTop ?? 0,
        pageScroll: view?.scrollTop ?? 0,
        hitItem: Boolean(document.elementFromPoint(${wheelAt.x}, ${wheelAt.y})?.closest('.qy-menu__item')),
      };
    })()`);
    assert.equal(wheeled.open, true, 'wheel scrolling inside the menu keeps it open');
    assert.ok(wheeled.scrollTop > 200, `wheel scrolls the model list (scrollTop=${wheeled.scrollTop})`);
    assert.equal(wheeled.pageScroll, 0, 'the popup body must not scroll instead of the menu');
    assert.equal(wheeled.hitItem, true, 'menu items stay under the pointer');

    // 页面/弹窗自身滚动仍然收起菜单
    const afterPageScroll = await evaluate(`(async () => {
      document.dispatchEvent(new Event('scroll'));
      await new Promise(r => setTimeout(r, 40));
      return Boolean(document.querySelector('.qy-menu--pop'));
    })()`);
    assert.equal(afterPageScroll, false, 'page scroll still dismisses the menu');

    // 关于页文案精简
    await send('Page.navigate', { url: `${origin}/src/options/options.html#about` });
    for (let i = 0; i < 100; i++) {
      if (await evaluate(`Boolean(document.querySelector('.about-hero'))`)) break;
      await sleep(50);
    }
    const about = await evaluate(`(() => {
      const text = document.querySelector('#view-root')?.textContent || '';
      return { desc: document.querySelector('.qy-page-desc')?.textContent || '', text };
    })()`);

    assert.equal(about.desc, '轻量、克制的沉浸式翻译。');
    assert.ok(about.text.includes('不会上传到任何中转服务。'));
    assert.equal(about.text.includes('请求直接从本机发往你配置的供应商'), false, 'trailing provider sentence removed');
    assert.equal(about.text.includes('原生 ES Module 直接加载'), false, 'ES module sentence removed');
    assert.equal(about.text.includes('输出格式契约固定追加'), false, 'output contract sentence removed');
    assert.ok(about.text.includes('Manifest V3 · 零构建 · 零依赖。'));
    assert.ok(about.text.includes('提示词可完全自定义。'));
  } finally {
    try { socket?.close(); } catch {}
    try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    server.close();
  }
});
