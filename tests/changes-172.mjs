/**
 * 轻译 — 回归测试：
 * 1) maxTokens=0 时保留为 0，在 OpenAI / Anthropic / Gemini / FastModel 请求体中完全移除
 * 2) 每秒最大请求数（requestsPerSecond）超限时排队至下一秒，且网页翻译与字幕翻译共用
 * 3) 单批条目默认 10，字幕每批数量（subtitle.batchItems）默认 8 且可调、在翻译器与调度器中生效
 * 4) 429 响应遵循 Retry-After 头进行重试
 * 5) 译文颜色与排版（adjustReadableColor 保留灰阶/色相、实底渐变背景保护、plain 主题透明度、flex-column 不误判 inline）
 * 6) 设置页（通用 / 供应商 / 字幕）新控件渲染与保存往返
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_SETTINGS } from '../src/common/constants.js';
import { defaultConfig, invalidateConfigCache, normalizeConfig, normalizeProvider } from '../src/common/storage.js';
import { createRateLimiter } from '../src/common/utils.js';
import { adjustReadableColor, contrastRatio, parseColor } from '../src/common/color.js';
import { chat } from '../src/background/providers.js';
import { resetRateLimiter, translateItems } from '../src/background/translator.js';
import { resolveChrome } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nativeFetch = globalThis.fetch.bind(globalThis);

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
  invalidateConfigCache();
  return data;
}

test('defaults: batchItems=10, requestsPerSecond=0, subtitle.batchItems=8, maxTokens=0 preserved', () => {
  assert.equal(DEFAULT_SETTINGS.batchItems, 10);
  assert.equal(DEFAULT_SETTINGS.requestsPerSecond, 0);
  assert.equal(DEFAULT_SETTINGS.subtitle.batchItems, 8);

  const cfg = defaultConfig();
  assert.equal(cfg.settings.batchItems, 10);
  assert.equal(cfg.settings.requestsPerSecond, 0);
  assert.equal(cfg.settings.subtitle.batchItems, 8);

  assert.equal(normalizeConfig({ settings: { batchItems: 0 } }).settings.batchItems, 10);
  assert.equal(normalizeConfig({ settings: { requestsPerSecond: 3 } }).settings.requestsPerSecond, 3);
  assert.equal(normalizeConfig({ settings: { requestsPerSecond: -5 } }).settings.requestsPerSecond, 0);
  assert.equal(normalizeConfig({ settings: { requestsPerSecond: 999 } }).settings.requestsPerSecond, 60);
  assert.equal(normalizeConfig({ settings: { subtitle: { batchItems: 16 } } }).settings.subtitle.batchItems, 16);
  assert.equal(normalizeConfig({ settings: { subtitle: { batchItems: 99 } } }).settings.subtitle.batchItems, 40);
  assert.equal(normalizeProvider({ maxTokens: 0 }).maxTokens, 0);
});

test('maxTokens=0 omits max_tokens / max_completion_tokens / maxOutputTokens across all protocols', async (t) => {
  t.after(() => { globalThis.fetch = nativeFetch; });
  const cases = [
    { kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', resp: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] } },
    { kind: 'openai', baseUrl: 'https://proxy.example/v1', model: 'gpt-4o-mini', resp: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] } },
    { kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-haiku-4-5', resp: { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' } },
    { kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', resp: { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] } },
  ];
  for (const c of cases) {
    let payload;
    globalThis.fetch = async (_url, init) => {
      payload = JSON.parse(init.body);
      return new Response(JSON.stringify(c.resp), { status: 200 });
    };
    const res = await chat({
      provider: { kind: c.kind, name: 't', baseUrl: c.baseUrl, apiKey: 'sk-test', maxTokens: 0 },
      model: c.model,
      messages: { system: 's', user: 'u' },
    });
    assert.equal(res.text, 'ok');
    assert.equal('max_tokens' in payload, false, `${c.kind}/${c.model} must omit max_tokens`);
    assert.equal('max_completion_tokens' in payload, false, `${c.kind}/${c.model} must omit max_completion_tokens`);
    if (c.kind === 'gemini') {
      assert.equal('maxOutputTokens' in payload.generationConfig, false, 'gemini must omit maxOutputTokens');
    }
  }
});

test('chat auto-recovers from HTTP 400 non_streaming_token_limit and remembers the safe cap', async (t) => {
  t.after(() => { globalThis.fetch = nativeFetch; });
  const seen = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    if (!body.max_tokens || body.max_tokens > 4096) {
      return new Response(
        JSON.stringify({ error: { message: 'Bad request.', type: 'invalid_request_error', param: 'max_tokens', code: 'non_streaming_token_limit' } }),
        { status: 400 },
      );
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    }), { status: 200 });
  };

  // Case 1: default 81920 hits non_streaming_token_limit -> falls back to 4096 & remembers it
  const p1 = { kind: 'openai', name: 'cap1', baseUrl: 'https://cap1.example/v1', apiKey: 'sk-test', maxTokens: 81920 };
  const r1 = await chat({ provider: p1, model: 'claude-sonnet-proxy', messages: { system: 's', user: 'u' } });
  assert.equal(r1.text, 'ok');
  assert.equal(seen[0].max_tokens, 81920);
  assert.equal(seen[1].max_tokens, 4096);

  // Subsequent request goes straight to 4096 without triggering another 400
  const r1b = await chat({ provider: p1, model: 'claude-sonnet-proxy', messages: { system: 's', user: 'u2' } });
  assert.equal(r1b.text, 'ok');
  assert.equal(seen.length, 3);
  assert.equal(seen[2].max_tokens, 4096);

  // Case 2: even when maxTokens=0 (omitted), if server still rejects with non_streaming_token_limit, falls back to 4096
  const p2 = { kind: 'openai', name: 'cap2', baseUrl: 'https://cap2.example/v1', apiKey: 'sk-test', maxTokens: 0 };
  const r2 = await chat({ provider: p2, model: 'claude-sonnet-proxy', messages: { system: 's', user: 'u' } });
  assert.equal(r2.text, 'ok');
  assert.equal('max_tokens' in seen[3], false);
  assert.equal(seen[4].max_tokens, 4096);
});

test('createRateLimiter enforces fixed 1s window queue and supports AbortSignal', async () => {
  let currentMs = 10_100;
  const timers = [];
  const limiter = createRateLimiter({
    now: () => currentMs,
    setTimer: (fn, delay) => {
      const entry = { at: currentMs + delay, fn, cleared: false };
      timers.push(entry);
      return entry;
    },
    clearTimer: (entry) => {
      if (entry) entry.cleared = true;
    },
  });
  limiter.setLimit(2);

  const released = [];
  const p1 = limiter.acquire().then(() => released.push({ id: 1, at: currentMs }));
  const p2 = limiter.acquire().then(() => released.push({ id: 2, at: currentMs }));
  const ac = new AbortController();
  const pCanceled = limiter.acquire(ac.signal);
  const p3 = limiter.acquire().then(() => released.push({ id: 3, at: currentMs }));
  const p4 = limiter.acquire().then(() => released.push({ id: 4, at: currentMs }));
  const p5 = limiter.acquire().then(() => released.push({ id: 5, at: currentMs }));

  await Promise.all([p1, p2]);
  assert.deepEqual(released, [{ id: 1, at: 10_100 }, { id: 2, at: 10_100 }]);
  assert.equal(limiter.pending, 4);

  ac.abort();
  await assert.rejects(pCanceled, (err) => err?.name === 'AbortError');
  assert.equal(limiter.pending, 3);

  // Advance to next second boundary (11_000)
  const runNextTimer = () => {
    const active = timers.filter((item) => !item.cleared).sort((a, b) => a.at - b.at);
    assert.ok(active.length > 0, 'timer should be scheduled for next second');
    const next = active[0];
    next.cleared = true;
    currentMs = next.at;
    next.fn();
  };

  runNextTimer();
  await Promise.all([p3, p4]);
  assert.deepEqual(released.slice(2), [{ id: 3, at: 11_000 }, { id: 4, at: 11_000 }]);
  assert.equal(limiter.pending, 1);

  runNextTimer();
  await p5;
  assert.deepEqual(released[4], { id: 5, at: 12_000 });
  assert.equal(limiter.pending, 0);
});

test('translator enforces shared requestsPerSecond across page & subtitle and uses subtitle.batchItems', async (t) => {
  t.after(() => {
    globalThis.fetch = nativeFetch;
    resetRateLimiter();
  });
  resetRateLimiter();

  const config = defaultConfig();
  config.providers = [{
    id: 'p_rps',
    name: 'RPS',
    kind: 'openai',
    baseUrl: 'https://api.test/v1',
    apiKey: 'sk-test',
    headers: [],
    models: [{ id: 'm1', name: 'm1', enabled: true }],
    defaultModel: 'm1',
    temperature: 0.2,
    maxTokens: 0,
    enabled: true,
    presetId: 'openai',
    createdAt: 1,
    updatedAt: 1,
  }];
  config.settings = {
    ...config.settings,
    providerId: 'p_rps',
    modelId: 'm1',
    targetLang: 'zh-CN',
    sourceLang: 'en',
    skipSameLang: false,
    batchItems: 10,
    batchChars: 6400,
    concurrency: 5,
    requestsPerSecond: 2,
    subtitle: { ...config.settings.subtitle, concurrency: 6, batchItems: 3 },
  };
  installStorageMock(config);

  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal('max_tokens' in body, false, 'translator forwards maxTokens=0 and omits max_tokens');
    const user = body.messages.find((m) => m.role === 'user')?.content || '{}';
    const items = JSON.parse(user).items || [];
    calls.push({ second: Math.floor(Date.now() / 1000), count: items.length, at: Date.now() });
    const tr = items.map((item) => ({ i: item.i, t: `译:${item.t}` }));
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ tr }) }, finish_reason: 'stop' }],
    }), { status: 200 });
  };

  // Send 9 subtitle items with subtitle.batchItems = 3 -> 3 requests; plus 1 page item -> 4th request.
  // With requestsPerSecond = 2, at most 2 requests may fire in any 1-second bucket.
  const subItems = Array.from({ length: 9 }, (_, i) => ({
    id: `s${i}`,
    text: `Subtitle line number ${i} about distributed systems.`,
    subtitle: { before: [], after: [] },
  }));
  const pageItems = [{ id: 'p0', text: 'Standalone page paragraph about consensus.' }];

  const [subRes, pageRes] = await Promise.all([
    translateItems({ items: subItems, scope: 'subtitle', useCache: false }),
    translateItems({ items: pageItems, scope: 'page', useCache: false }),
  ]);

  assert.equal(subRes.results.length, 9);
  assert.equal(pageRes.results.length, 1);
  assert.equal(calls.length, 4, '9 subtitle items @ batch 3 -> 3 calls + 1 page call = 4 calls');
  assert.deepEqual(calls.map((c) => c.count).sort((a, b) => a - b), [1, 3, 3, 3]);

  const bySecond = new Map();
  for (const call of calls) {
    bySecond.set(call.second, (bySecond.get(call.second) || 0) + 1);
  }
  for (const [sec, count] of bySecond) {
    assert.ok(count <= 2, `second ${sec} exceeded RPS=2 with ${count} requests`);
  }
});

test('translator retries 429 honoring Retry-After header', async (t) => {
  t.after(() => {
    globalThis.fetch = nativeFetch;
    resetRateLimiter();
  });
  resetRateLimiter();

  const config = defaultConfig();
  config.providers = [{
    id: 'p_429',
    name: 'RateLimit',
    kind: 'openai',
    baseUrl: 'https://api.test/v1',
    apiKey: 'sk-test',
    headers: [],
    models: [{ id: 'm1', name: 'm1', enabled: true }],
    defaultModel: 'm1',
    temperature: 0.2,
    maxTokens: 0,
    enabled: true,
    presetId: 'openai',
    createdAt: 1,
    updatedAt: 1,
  }];
  config.settings = {
    ...config.settings,
    providerId: 'p_429',
    modelId: 'm1',
    targetLang: 'zh-CN',
    sourceLang: 'en',
    skipSameLang: false,
    requestsPerSecond: 0,
  };
  installStorageMock(config);

  const times = [];
  globalThis.fetch = async (_url, init) => {
    times.push(Date.now());
    if (times.length === 1) {
      return new Response(
        JSON.stringify({ error: { message: 'Rate limit exceeded; please retry shortly.', type: 'rate_limit_error', code: 'rate_limited' } }),
        { status: 429, headers: { 'Retry-After': '0.15' } },
      );
    }
    const body = JSON.parse(init.body);
    const items = JSON.parse(body.messages.find((m) => m.role === 'user').content).items;
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ tr: items.map((x) => ({ i: x.i, t: `译:${x.t}` })) }) }, finish_reason: 'stop' }],
    }), { status: 200 });
  };

  const res = await translateItems({
    items: [{ id: '1', text: 'Retry after rate limit.' }],
    useCache: false,
  });
  assert.equal(times.length, 2);
  assert.ok(times[1] - times[0] >= 120, `expected Retry-After delay >= 120ms, got ${times[1] - times[0]}ms`);
  assert.equal(res.results[0].text, '译:Retry after rate limit.');
});

test('adjustReadableColor preserves muted/hue hierarchy while reaching WCAG 4.5 contrast', () => {
  const lightBg = parseColor('#fafaf7');
  const darkBg = parseColor('#0a0810');

  // Invisible white on light surface -> dark ink fallback
  assert.equal(adjustReadableColor(parseColor('#ffffff'), lightBg), '#141413');

  // Muted tertiary grey on light surface -> slightly darkened purple-grey, NOT pitch black #141413
  const adjustedLightTertiary = adjustReadableColor(parseColor('rgb(138, 132, 148)'), lightBg);
  assert.notEqual(adjustedLightTertiary, '#141413');
  assert.ok(contrastRatio(parseColor(adjustedLightTertiary), lightBg) >= 4.5);

  // Muted tertiary grey on dark surface -> softly lightened grey, NOT bright white #f2f2ee
  const adjustedDarkTertiary = adjustReadableColor(parseColor('rgb(90, 84, 100)'), darkBg);
  assert.notEqual(adjustedDarkTertiary, '#f2f2ee');
  assert.ok(contrastRatio(parseColor(adjustedDarkTertiary), darkBg) >= 4.5);

  // Orange accent on light surface -> darkened orange (r >> b), NOT black
  const adjustedOrange = adjustReadableColor(parseColor('rgb(255, 94, 0)'), lightBg);
  const parsedOrange = parseColor(adjustedOrange);
  assert.ok(parsedOrange.r > 150 && parsedOrange.b < 30, `expected orange hue preserved, got ${adjustedOrange}`);
  assert.ok(contrastRatio(parsedOrange, lightBg) >= 4.5);

  // Already readable colors stay untouched
  assert.equal(adjustReadableColor(parseColor('rgb(90, 84, 100)'), lightBg), null);
  assert.equal(adjustReadableColor(parseColor('rgb(240, 237, 232)'), darkBg), null);
});

test('browser: flex-column skill list keeps consistent block layout, plain opacity, and color hierarchy; options UI saves new fields', async () => {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/fixture') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
      <html lang="en" class="light"><head><meta charset="utf-8"><style>
        body { margin: 0; background: rgb(250, 250, 247); color: rgb(26, 20, 36); font-family: system-ui, sans-serif; }
        .col { display: flex; flex-direction: column; }
        .row { display: flex; flex-direction: row; align-items: center; }
        .skill-name { font-size: 14px; font-weight: 500; color: rgb(255, 255, 255); }
        .skill-desc { font-size: 12px; font-weight: 400; color: rgb(138, 132, 148); }
        .grad-btn { background-image: linear-gradient(135deg, rgb(255, 94, 0), rgb(220, 38, 38)); color: rgb(255, 255, 255); padding: 8px 16px; }
      </style></head><body>
        <div class="col">
          <div class="skill-name" id="name1">Git</div>
          <div class="skill-desc" id="desc1">Clone repos, branch, commit, diff, PR workflows via bash+git</div>
        </div>
        <div class="col">
          <div class="skill-name" id="name2">Weather</div>
          <div class="skill-desc" id="desc2">Check current weather using wttr.in</div>
        </div>
        <div class="row">
          <div class="grad-btn" id="gradBtn">Deploy Now</div>
        </div>
      </body></html>`);
      return;
    }
    const file = path.resolve(root, `.${decodeURIComponent(pathname)}`);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    const mime = file.endsWith('.js') ? 'text/javascript; charset=utf-8'
      : file.endsWith('.css') ? 'text/css; charset=utf-8'
        : file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': mime });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-ratelimit-'));
  let chrome;
  let socket;
  try {
    chrome = spawn(chromePath, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', `--user-data-dir=${profile}`,
      '--remote-debugging-port=0', `${origin}/fixture`,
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
    assert.ok(port > 0, 'CDP ready');

    let page = null;
    for (let i = 0; i < 60; i++) {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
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
      const msg = JSON.parse(event.data);
      const item = pending.get(msg.id);
      if (!item) return;
      pending.delete(msg.id);
      if (msg.error) item.reject(new Error(msg.error.message));
      else item.resolve(msg.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: `${origin}/fixture` });
    await sleep(400);

    const result = await evaluate(`(async () => {
      const { prefersInlineUnit } = await import('${origin}/src/content/dom-walker.js');
      const { createRenderer } = await import('${origin}/src/content/renderer.js');
      const css = await (await fetch('${origin}/src/styles/content.css')).text();
      const style = document.createElement('style');
      style.textContent = css;
      document.head.append(style);

      const renderer = createRenderer();
      renderer.setTheme('plain');
      renderer.setMode('bilingual');
      renderer.setActive(true);

      const ids = ['name1', 'desc1', 'name2', 'desc2', 'gradBtn'];
      for (const id of ids) {
        const el = document.getElementById(id);
        renderer.showTranslation(el, id, '译文示例', prefersInlineUnit(el, el.innerText));
      }
      await new Promise((r) => setTimeout(r, 450));
      const out = {};
      for (const id of ids) {
        const el = document.getElementById(id);
        const tr = el.querySelector(':scope > .qy-tr');
        const cs = getComputedStyle(tr);
        out[id] = {
          inline: tr.classList.contains('is-inline'),
          display: cs.display,
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
          color: cs.color,
          opacity: cs.opacity,
          inlineColor: tr.style.color,
        };
      }
      return out;
    })()`);

    // Both short ("Check current weather using wttr.in") and long descriptions inside flex-column use block display
    assert.equal(result.desc1.inline, false);
    assert.equal(result.desc2.inline, false);
    assert.equal(result.name1.inline, false);
    assert.equal(result.name2.inline, false);
    // Horizontal flex-row short label still uses inline
    assert.equal(result.gradBtn.inline, true);
    // Gradient button keeps its readable white text instead of being forced dark
    assert.equal(result.gradBtn.inlineColor, '');
    assert.equal(result.gradBtn.color, 'rgb(255, 255, 255)');
    // Plain theme opacity 0.78 is actually honored after entrance animation finishes
    assert.equal(result.desc1.opacity, '0.78');
    // Skill name (white on light bg -> dark ink) vs skill desc (muted tertiary -> softened darker grey, distinct from name)
    assert.equal(result.name1.color, 'rgb(20, 20, 19)');
    assert.notEqual(result.desc1.color, result.name1.color);
    assert.equal(result.name1.fontSize, '14px');
    assert.equal(result.desc1.fontSize, '12px');

    // Verify Options views render new controls (requestsPerSecond, subtitle-batch-items, maxTokens min=0)
    const opts = await evaluate(`(async () => {
      const { ui } = await import('${origin}/src/options/options.js');
      const { defaultConfig } = await import('${origin}/src/common/storage.js');
      const general = await import('${origin}/src/options/views/general.js');
      const subtitle = await import('${origin}/src/options/views/subtitle.js');
      const providers = await import('${origin}/src/options/views/providers.js');

      const saves = [];
      const ctx = {
        ui,
        config: defaultConfig(),
        toast() {},
        async save(patch) {
          saves.push(patch);
          return ctx.config;
        },
      };

      const gHost = document.createElement('div');
      general.render(gHost, ctx);
      const rpsInput = gHost.querySelector('[data-num="requestsPerSecond"]');
      const batchInput = gHost.querySelector('[data-num="batchItems"]');
      rpsInput.value = '4';
      rpsInput.dispatchEvent(new Event('change', { bubbles: true }));

      const sHost = document.createElement('div');
      subtitle.render(sHost, ctx);
      const subBatchInput = sHost.querySelector('[data-num="subtitle-batch-items"]');
      subBatchInput.value = '12';
      subBatchInput.dispatchEvent(new Event('change', { bubbles: true }));

      const pHost = document.createElement('div');
      providers.render(pHost, ctx);
      pHost.querySelector('[data-act="edit"]').click();
      const maxTokensInput = pHost.querySelector('[data-draft="maxTokens"]');
      const minAttr = maxTokensInput?.getAttribute('min');
      maxTokensInput.value = '0';
      maxTokensInput.dispatchEvent(new Event('input', { bubbles: true }));
      pHost.querySelector('[data-act="save"]').click();

      await new Promise((r) => setTimeout(r, 50));
      return {
        batchDefault: batchInput?.value,
        rpsDefault: rpsInput ? Number(rpsInput.getAttribute('min')) : -1,
        subBatchDefault: subBatchInput?.getAttribute('min'),
        maxTokensMin: minAttr,
        saves,
      };
    })()`);

    assert.equal(opts.batchDefault, '10');
    assert.equal(opts.rpsDefault, 0);
    assert.equal(opts.subBatchDefault, '1');
    assert.equal(opts.maxTokensMin, '0');
    assert.ok(opts.saves.some((p) => p?.settings?.requestsPerSecond === 4), 'saves requestsPerSecond');
    assert.ok(opts.saves.some((p) => p?.settings?.subtitle?.batchItems === 12), 'saves subtitle.batchItems');
    assert.ok(opts.saves.some((p) => p?.providers?.[0]?.maxTokens === 0), 'saves provider maxTokens=0');
  } finally {
    socket?.close();
    chrome?.kill();
    await new Promise((r) => setTimeout(r, 200));
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Windows 偶发文件句柄滞后释放 */ }
  }
});
