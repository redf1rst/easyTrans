import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BRAND } from '../src/common/constants.js';
import { appendErrorLog, clearErrorLog, errorInfo, readErrorLog } from '../src/common/error-log.js';
import { SubtitleScheduler, normalizeCues } from '../src/content/subtitle-engine.js';
import { resolveChrome } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* 后台/内容脚本之外的最小 chrome.storage 模拟，用于日志模块单测 */
function installStorageMock() {
  const data = new Map();
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          if (key == null) return Object.fromEntries(data);
          if (typeof key === 'string') return data.has(key) ? { [key]: data.get(key) } : {};
          if (Array.isArray(key)) return Object.fromEntries(key.filter((k) => data.has(k)).map((k) => [k, data.get(k)]));
          return {};
        },
        async set(values) {
          for (const [k, v] of Object.entries(values)) data.set(k, JSON.parse(JSON.stringify(v)));
        },
        async remove(key) {
          data.delete(key);
        },
      },
    },
  };
  return data;
}

test('1.5.7 errorInfo normalizes code/status and error log keeps a bounded newest-first buffer', async () => {
  assert.match(BRAND.version, /^1\.[5-7]\.\d+$/, 'version stays on the 1.5/1.6 line');
  installStorageMock();

  const plain = errorInfo(new Error('网络中断'));
  assert.equal(plain.code, 'error');
  assert.equal(plain.status, 0);
  assert.equal(plain.label, 'error');
  assert.equal(plain.message, '网络中断');

  const provider = errorInfo({
    message: 'API Key 无效或已过期',
    code: 'provider_error',
    status: 401,
    detail: 'invalid api key',
  });
  assert.equal(provider.label, 'HTTP 401');
  assert.equal(provider.code, 'provider_error');
  assert.equal(provider.detail, 'invalid api key');

  assert.deepEqual(await readErrorLog(), []);

  await appendErrorLog({ scope: 'page', ...provider, provider: 'OpenAI', model: 'gpt-6-luna', host: 'example.com' });
  await appendErrorLog({ scope: 'subtitle', code: 'timeout', status: 0, message: '请求超时', detail: '' });

  let entries = await readErrorLog();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].scope, 'subtitle', 'newest entry first');
  assert.equal(entries[1].status, 401);
  assert.equal(entries[1].provider, 'OpenAI');
  assert.equal(entries[1].host, 'example.com');
  assert.ok(entries[0].at >= entries[1].at);

  for (let i = 0; i < 130; i++) {
    await appendErrorLog({ scope: 'page', code: 'network', message: `失败 ${i}` });
  }
  entries = await readErrorLog();
  assert.equal(entries.length, 120, 'buffer is capped at 120 entries');
  assert.equal(entries[0].message, '失败 129', 'newest kept');

  await clearErrorLog();
  assert.deepEqual(await readErrorLog(), []);
});

test('1.5.7 subtitle engine reports consecutive failures so the caption can point at the log', async (t) => {
  const scheduler = new SubtitleScheduler({
    concurrency: 1,
    timeoutMs: 500,
    translate: async () => {
      throw new Error('provider down');
    },
  });
  t.after(() => scheduler.stop());
  scheduler.setCues(normalizeCues([{ start: 0, end: 5, text: 'failing caption' }]));
  await sleep(20);
  assert.equal(scheduler.get('failing caption'), '');
  assert.ok(scheduler.failureCount('failing caption') >= 1, 'failure attempts are tracked');
  assert.equal(scheduler.failureCount('other caption'), 0);
});

test('1.5.7 browser: page error node shows code and expands details, settings log lists and clears entries', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-157-'));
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
    const page = targets.find((item) => item.type === 'page');
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    const listeners = new Map();
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (!message.id) {
        listeners.get(message.method)?.(message.params);
        return;
      }
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (!item) return;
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

    listeners.set('Fetch.requestPaused', async (req) => {
      const url = new URL(req.request.url);
      let body = '';
      let type = 'text/javascript';
      const relative = url.pathname.replace(/^\/+/, '');
      const file = path.resolve(root, relative);
      if (relative && fs.existsSync(file) && fs.statSync(file).isFile()) {
        body = fs.readFileSync(file);
        if (relative.endsWith('.html')) type = 'text/html';
        else if (relative.endsWith('.css')) type = 'text/css';
        else if (relative.endsWith('.svg')) type = 'image/svg+xml';
      } else if (!relative) {
        body = '<!doctype html><meta charset="utf-8"><title>blank</title>';
        type = 'text/html';
      }
      await send('Fetch.fulfillRequest', {
        requestId: req.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: `${type}; charset=utf-8` }],
        body: Buffer.from(body).toString('base64'),
      });
    });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });

    // 1) 页面译文错误节点：错误码 + 可点开的详情
    const fixture = `<!doctype html><meta charset="utf-8"><style>
      html[data-qy-page] .qy-tr.is-error{display:flex;flex-wrap:wrap;gap:.4em}
      .qy-tr__error-panel[hidden]{display:none}
    </style>
    <div id="para">Some english paragraph</div>
    <script type="module">
      import { createRenderer } from '/src/content/renderer.js';
      const renderer = createRenderer({ onRetry: () => { window.retried = true; } });
      renderer.setStyleText('');
      renderer.setActive(true);
      const el = document.querySelector('#para');
      el.setAttribute('data-qy-unit', 'u1');
      window.retried = false;
      window.renderer = renderer;
      renderer.showError(el, 'u1', 'API Key 无效或已过期', false, {
        code: 'provider_error', status: 401, detail: 'invalid x-api-key',
      });
      const node = el.querySelector('.qy-tr.is-error');
      await new Promise(r => setTimeout(r, 30));
      window.initial = {
        label: node.querySelector('.qy-tr__error-label').textContent,
        code: node.querySelector('.qy-tr__error-code').textContent,
        message: node.querySelector('.qy-tr__error-message').textContent,
        toggle: node.querySelector('.qy-tr__error-toggle').textContent,
        expanded: node.querySelector('.qy-tr__error-toggle').getAttribute('aria-expanded'),
        panelHidden: node.querySelector('.qy-tr__error-panel').hidden,
        rowCount: node.querySelectorAll('.qy-tr__error-row').length,
      };
      node.querySelector('.qy-tr__error-toggle').click();
      await new Promise(r => setTimeout(r, 20));
      window.expanded = {
        toggle: node.querySelector('.qy-tr__error-toggle').textContent,
        expanded: node.querySelector('.qy-tr__error-toggle').getAttribute('aria-expanded'),
        panelHidden: node.querySelector('.qy-tr__error-panel').hidden,
        text: node.querySelector('.qy-tr__error-panel').textContent,
      };
      node.querySelector('.qy-tr__retry').click();
      window.ready = true;
    </script>`;

    fs.writeFileSync(path.join(root, 'tests', '.tmp-error-fixture.html'), fixture);
    await send('Page.navigate', { url: 'https://local.test/tests/.tmp-error-fixture.html' });
    for (let i = 0; i < 100; i++) {
      if (await evaluate('Boolean(window.ready)')) break;
      await sleep(40);
    }
    const initial = await evaluate('window.initial');
    const expanded = await evaluate('window.expanded');
    const retried = await evaluate('window.retried');

    assert.equal(initial.label, '翻译失败');
    assert.equal(initial.code, 'HTTP 401');
    assert.equal(initial.message, 'API Key 无效或已过期');
    assert.equal(initial.toggle, '详情');
    assert.equal(initial.expanded, 'false');
    assert.equal(initial.panelHidden, true, 'details stay collapsed until the user opens them');
    assert.equal(initial.rowCount, 4, 'code/status/detail/time rows');

    assert.equal(expanded.toggle, '收起');
    assert.equal(expanded.expanded, 'true');
    assert.equal(expanded.panelHidden, false);
    assert.ok(expanded.text.includes('provider_error'));
    assert.ok(expanded.text.includes('invalid x-api-key'));
    assert.equal(retried, true, 'retry still works next to the details toggle');

    fs.unlinkSync(path.join(root, 'tests', '.tmp-error-fixture.html'));

    // 2) 设置页错误日志：预置日志后渲染条目
    const seeded = [
      {
        at: 1_760_000_000_000, scope: 'subtitle', code: 'provider_error', status: 429,
        message: '请求过于频繁或额度不足', detail: 'rate limit exceeded',
        provider: 'OpenAI', model: 'gpt-6-luna', host: 'www.youtube.com',
      },
      {
        at: 1_759_999_000_000, scope: 'page', code: 'timeout', status: 0,
        message: '请求超时', detail: 'request aborted after 15000ms',
        provider: 'DeepSeek', model: 'deepseek-flash', host: 'news.ycombinator.com',
      },
    ];
    await send('Page.navigate', { url: 'https://local.test/' });
    await sleep(120);
    await evaluate(`localStorage.setItem('qy_mock_store_v1', ${JSON.stringify(JSON.stringify({ 'qingyi.errorLog': seeded }))})`);

    await send('Page.navigate', { url: 'https://local.test/src/options/options.html#logs' });
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (await evaluate(`document.querySelectorAll('.log-item').length > 0`)) {
        ready = true;
        break;
      }
      await sleep(50);
    }
    assert.equal(ready, true, 'log entries rendered');

    const logs = await evaluate(`(() => {
      const items = [...document.querySelectorAll('.log-item')];
      const first = items[0];
      first.querySelector('summary').click();
      return {
        count: items.length,
        nav: [...document.querySelectorAll('#nav a, #nav button')].some(n => /错误日志/.test(n.textContent)),
        countText: document.querySelector('[data-log-count]').textContent,
        scopes: items.map(i => i.querySelector('.qy-badge').textContent),
        codes: items.map(i => i.querySelector('.log-code').textContent),
        message: first.querySelector('.log-message').textContent,
        detailsOpen: first.querySelector('.log-details').open,
        detailsText: first.querySelector('.log-rows').textContent,
        hasClear: Boolean(document.querySelector('[data-act="clear"]')),
      };
    })()`);

    assert.equal(logs.count, 2);
    assert.equal(logs.nav, true, 'settings navigation exposes 错误日志');
    assert.ok(logs.countText.includes('2'));
    assert.deepEqual(logs.scopes, ['字幕', '网页']);
    assert.deepEqual(logs.codes, ['HTTP 429', 'timeout']);
    assert.equal(logs.message, '请求过于频繁或额度不足');
    assert.equal(logs.detailsOpen, true);
    assert.ok(logs.detailsText.includes('rate limit exceeded'));
    assert.ok(logs.detailsText.includes('gpt-6-luna'));
    assert.equal(logs.hasClear, true);
  } finally {
    try { socket?.close(); } catch {}
    if (chrome?.pid) {
      try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
  }
});
