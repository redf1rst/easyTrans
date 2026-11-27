import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BRAND, DEFAULT_SETTINGS } from '../src/common/constants.js';
import { defaultConfig } from '../src/common/storage.js';
import { buildProvidersExport, mergeProviders } from '../src/options/views/providers.js';
import { resolveChrome } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nativeFetch = globalThis.fetch.bind(globalThis);

/* ------------------------------ chrome.storage 模拟 ------------------------------ */

function installStorageMock(config) {
  const data = new Map([['qingyi', JSON.parse(JSON.stringify(config))]]);
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          if (key == null) return Object.fromEntries(data);
          if (typeof key === 'string') return data.has(key) ? { [key]: data.get(key) } : {};
          if (Array.isArray(key)) {
            return Object.fromEntries(key.filter((k) => data.has(k)).map((k) => [k, data.get(k)]));
          }
          return {};
        },
        async set(values) {
          for (const [k, v] of Object.entries(values)) data.set(k, JSON.parse(JSON.stringify(v)));
        },
        async remove(key) {
          data.delete(key);
        },
      },
      onChanged: { addListener() {}, removeListener() {} },
    },
    runtime: { sendMessage() {} },
  };
  return data;
}

function providerConfig() {
  const config = defaultConfig();
  config.providers = [{
    id: 'p_test',
    name: 'Test Provider',
    kind: 'openai',
    baseUrl: 'https://api.test/v1',
    apiKey: 'sk-test',
    headers: [],
    models: [{ id: 'm1', name: 'm1', enabled: true }],
    defaultModel: 'm1',
    temperature: 0.2,
    maxTokens: 81920,
    enabled: true,
    presetId: 'openai',
    createdAt: 1,
    updatedAt: 1,
  }];
  config.settings = {
    ...config.settings,
    providerId: 'p_test',
    modelId: 'm1',
    targetLang: 'zh-CN',
    sourceLang: 'en',
    skipSameLang: false,
    batchItems: 16,
    batchChars: 6400,
    concurrency: 2,
  };
  return config;
}

/** 模拟 OpenAI 兼容响应；contentFor 决定每次返回哪些条目 */
function mockProvider(contentFor) {
  let call = 0;
  globalThis.fetch = async (url, init) => {
    call += 1;
    const body = JSON.parse(init.body);
    const content = contentFor(body, call);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 10 },
      }),
    };
  };
  return () => call;
}

function requestedItems(body) {
  // user message 是 { items: [{ i, t }] } 的 JSON
  const user = body.messages.find((message) => message.role === 'user')?.content || '{}';
  try {
    return JSON.parse(user).items || [];
  } catch {
    return [];
  }
}

const texts = [
  'First paragraph about dependency injection in large applications.',
  'Second paragraph explaining how caching interacts with invalidation.',
  'Third paragraph on measuring latency across the request pipeline.',
  'Fourth paragraph about observability and structured logging.',
  'Fifth paragraph about graceful shutdown of background workers.',
  'Sixth paragraph covering retries and idempotency keys.',
  'Seventh paragraph on rate limiting strategies for public APIs.',
  'Eighth paragraph that the model tends to drop from long batches.',
];

/* ---------------------------------- 测试 ---------------------------------- */

test('1.6.0 provider export/import round-trips without leaking keys unless requested', () => {
  assert.match(BRAND.version, /^1\.[5-7]\.\d+$/, 'version stays on the 1.x line');

  const config = providerConfig();
  const withoutKeys = buildProvidersExport(config, false);
  assert.equal(withoutKeys.format, 'qingyi.providers');
  assert.equal(withoutKeys.includesApiKeys, false);
  assert.equal(withoutKeys.providers.length, 1);
  assert.equal('apiKey' in withoutKeys.providers[0], false, 'keys omitted by default');
  assert.equal(withoutKeys.providers[0].baseUrl, 'https://api.test/v1');
  assert.equal(withoutKeys.active.providerId, 'p_test');

  const withKeys = buildProvidersExport(config, true);
  assert.equal(withKeys.providers[0].apiKey, 'sk-test');

  // 导入：新增 + 覆盖同名同地址 + 保留本地 Key + 跳过无地址 + id 冲突重排
  const existing = config.providers;
  const incoming = [
    { name: 'Test Provider', baseUrl: 'https://api.test/v1', kind: 'openai', models: [{ id: 'm2', enabled: true }] },
    { id: 'p_test', name: 'Second Provider', baseUrl: 'https://api.second/v1', kind: 'anthropic', apiKey: 'sk-2', models: ['claude-x'] },
    { name: 'Broken', baseUrl: '' },
  ];
  const merged = mergeProviders(existing, incoming);
  assert.equal(merged.added, 1);
  assert.equal(merged.updated, 1);
  assert.equal(merged.skipped, 1);
  assert.equal(merged.providers.length, 2);
  const updated = merged.providers.find((item) => item.id === 'p_test');
  assert.equal(updated.apiKey, 'sk-test', 'local key kept when import has none');
  assert.deepEqual(updated.models.map((model) => model.id), ['m2'], 'imported config overrides models');
  const added = merged.providers[1];
  assert.notEqual(added.id, 'p_test', 'duplicate id re-generated');
  assert.equal(added.apiKey, 'sk-2');
  assert.deepEqual(added.models.map((model) => model.id), ['claude-x']);
});

test('1.6.0 translator recovers an incomplete batch instead of showing incomplete_result', async () => {
  installStorageMock(providerConfig());
  // 第一次整批少一条，之后的补译请求都返回完整条目
  mockProvider((body, call) => {
    const items = requestedItems(body);
    const keep = call === 1 ? items.slice(0, -1) : items;
    return JSON.stringify(Object.fromEntries(keep.map((item) => [String(item.i), `译：${item.t}`])));
  });

  const { translateItems } = await import('../src/background/translator.js');
  const data = await translateItems({
    items: texts.map((text, index) => ({ id: `u${index}`, text })),
    context: { title: 'Test page', url: 'https://example.com/a' },
    useCache: false,
  });

  assert.equal(data.results.length, texts.length);
  const failed = data.results.filter((result) => result.error);
  assert.equal(failed.length, 0, `no item should stay untranslated (failed: ${JSON.stringify(failed)})`);
  for (const result of data.results) {
    assert.ok(result.text && result.text.startsWith('译：'), `translated: ${result.id}`);
  }
});

test('1.6.0 translator reports incomplete_result only after both recovery passes fail', async () => {
  installStorageMock(providerConfig());
  // 所有请求都漏掉最后一条，纯文本兜底也返回空
  mockProvider((body, call) => {
    const items = requestedItems(body);
    if (!items.length) return '';
    if (items.length === 1) return '   ';
    return JSON.stringify(Object.fromEntries(items.slice(0, -1).map((item) => [String(item.i), `译：${item.t}`])));
  });

  const { translateItems } = await import('../src/background/translator.js');
  const data = await translateItems({
    items: texts.slice(0, 4).map((text, index) => ({ id: `v${index}`, text })),
    context: { title: 'Test page' },
    useCache: false,
  });

  const failed = data.results.filter((result) => result.error);
  assert.equal(failed.length, 1, 'exactly the dropped item stays failed');
  assert.equal(failed[0].errorCode, 'incomplete_result');
  assert.match(failed[0].errorDetail, /重试/, 'detail explains the automatic retries');
  assert.equal(data.results.filter((result) => result.text).length, 3);
});

test('1.6.0 popup pins 管理供应商与模型 and exposes the selection trigger switch', async () => {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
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

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-160-'));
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
        const candidate = Number(lines[0]);
        if (candidate > 0 && lines[1]?.startsWith('/devtools/browser/')) {
          cdpPort = candidate;
          break;
        }
      }
      await sleep(100);
    }
    let page = null;
    for (let i = 0; i < 60; i++) {
      const targets = await (await nativeFetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      page = targets.find((item) => item.type === 'page');
      if (page?.webSocketDebuggerUrl) break;
      await sleep(100);
    }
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
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 596, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: `${origin}/src/popup/popup.html` });
    await sleep(900);

    const models = Array.from({ length: 25 }, (_, i) => ({ id: `m${i}`, name: `Model ${i}`, enabled: true }));
    const config = {
      ...providerConfig(),
      providers: [{ ...providerConfig().providers[0], id: 'p_demo', name: 'Demo Provider', apiKey: 'k', models, defaultModel: 'm0' }],
      settings: { ...providerConfig().settings, providerId: 'p_demo', modelId: 'm0', selection: { ...DEFAULT_SETTINGS.selection, trigger: 'button' } },
      meta: { installedAt: 1, mockSeeded: true },
    };
    await evaluate(`localStorage.setItem('qy_mock_store_v1', ${JSON.stringify(JSON.stringify({ qingyi: config }))})`);
    await send('Page.navigate', { url: `${origin}/src/popup/popup.html` });
    await sleep(900);

    const pinned = await evaluate(`(async () => {
      document.getElementById('btnEngine').click();
      await new Promise(r => setTimeout(r, 150));
      const panel = document.querySelector('.qy-menu--pop');
      const pinnedBox = panel.querySelector('.qy-menu__pinned');
      const list = panel.querySelector('.qy-menu__list');
      const before = pinnedBox.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      return {
        hasPinned: Boolean(pinnedBox),
        pinnedText: pinnedBox?.textContent.trim(),
        pinnedTop: Math.round(before.top - panelRect.top),
        listScrollable: list.scrollHeight > list.clientHeight,
        center: { x: Math.round(panelRect.x + panelRect.width / 2), y: Math.round(panelRect.y + panelRect.height / 2) },
      };
    })()`);
    assert.equal(pinned.hasPinned, true, 'pinned pinned zone exists');
    assert.match(pinned.pinnedText, /管理供应商与模型/);
    assert.ok(pinned.listScrollable, 'model list is scrollable');

    for (let i = 0; i < 4; i++) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x: pinned.center.x, y: pinned.center.y, deltaX: 0, deltaY: 180, pointerType: 'mouse',
      });
      await sleep(120);
    }

    const afterScroll = await evaluate(`(() => {
      const panel = document.querySelector('.qy-menu--pop');
      const pinnedBox = panel.querySelector('.qy-menu__pinned');
      const list = panel.querySelector('.qy-menu__list');
      const panelRect = panel.getBoundingClientRect();
      const box = pinnedBox.getBoundingClientRect();
      return {
        listScrollTop: list.scrollTop,
        pinnedTop: Math.round(box.top - panelRect.top),
        pinnedVisible: box.top >= panelRect.top - 1 && box.bottom <= panelRect.bottom + 1,
        pinnedText: pinnedBox.textContent.trim(),
        firstItemLabel: panel.querySelector('.qy-menu__list .qy-menu__item')?.textContent.trim() || '',
      };
    })()`);
    assert.ok(afterScroll.listScrollTop > 100, `list scrolled (scrollTop=${afterScroll.listScrollTop})`);
    assert.equal(afterScroll.pinnedTop, pinned.pinnedTop, 'pinned row does not move while the list scrolls');
    assert.equal(afterScroll.pinnedVisible, true, 'pinned row stays visible');
    assert.match(afterScroll.pinnedText, /管理供应商与模型/);

    // 划词触发行与上下开关行严格对齐：文字左缘对齐、分段控件右缘与开关右缘对齐
    const alignment = await evaluate(`(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { left: +r.left.toFixed(1), right: +r.right.toFixed(1) }; };
      return {
        selection: box(document.querySelector('#selectionRow .qy-toggle-row__label')),
        subtitle: box(document.querySelector('#subtitleRow .qy-toggle-row__label')),
        trigger: box(document.querySelector('#selectionTriggerRow .qy-prefs__title')),
        switch: box(document.querySelector('#selectionRow .qy-switch')),
        seg: box(document.getElementById('selectionTriggerSeg')),
      };
    })()`);
    assert.equal(alignment.trigger.left, alignment.selection.left, '划词触发 label aligns with 划词翻译 label');
    assert.equal(alignment.trigger.left, alignment.subtitle.left, '划词触发 label aligns with 字幕翻译 label');
    assert.equal(alignment.seg.right, alignment.switch.right, 'trigger control right edge aligns with the switch');

    // 划词触发方式：默认按钮态，点击「选中即译」后写入配置
    const trigger = await evaluate(`(async () => {
      const seg = document.getElementById('selectionTriggerSeg');
      const buttons = [...seg.querySelectorAll('[data-trigger]')];
      const before = buttons.map(b => ({ id: b.dataset.trigger, active: b.classList.contains('is-active'), pressed: b.getAttribute('aria-pressed') }));
      buttons.find(b => b.dataset.trigger === 'auto').click();
      await new Promise(r => setTimeout(r, 250));
      const stored = JSON.parse(localStorage.getItem('qy_mock_store_v1'))['qingyi'];
      return {
        before,
        after: buttons.map(b => ({ id: b.dataset.trigger, active: b.classList.contains('is-active') })),
        stored: stored?.settings?.selection?.trigger,
        disabledWhenOff: null,
      };
    })()`);
    assert.deepEqual(trigger.before.map((item) => item.active), [true, false], '先显示按钮 is the default');
    assert.equal(trigger.stored, 'auto', 'trigger persisted');
    assert.deepEqual(trigger.after.map((item) => item.active), [false, true]);
  } finally {
    try { socket?.close(); } catch {}
    try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    server.close();
  }
});
