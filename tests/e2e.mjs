/**
 * 轻译 — 真实扩展端到端测试
 *
 * 1. 本地静态服务器托管 fixture，假 OpenAI 兼容服务提供 /v1/models 与 /v1/chat/completions
 * 2. Playwright Chromium 加载未打包扩展（品牌版 Chrome 137+ 已禁用 --load-extension）
 * 3. 覆盖：设置页、双语渲染、超链接保留、主题（含模糊/仅译文）、动态内容、还原、
 *          悬浮球（拖动/进度/菜单/主题切换）、划词、弹窗、自动翻译、错误与重试
 * 4. 可选 QY_REAL_URL 追加真实站点冒烟
 *
 * 用法：node tests/e2e.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { normalizeConfig } from '../src/common/storage.js';
import { contrastRatio, parseColor } from '../src/common/color.js';
import { qaDir } from './_browser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');
const QA_DIR = qaDir('e2e');

const STATIC_PORT = 8791;
const MOCK_PORT = 8790;
// Let Chromium select a free port; Windows may reserve whole port ranges.
let CDP_PORT = 0;

fs.mkdirSync(QA_DIR, { recursive: true });

/* ------------------------------ 断言 ------------------------------ */

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// Serialized into the fixture page so assertions inspect the rendered SVG and menu state.
function subtitleControlAppearance() {
  const host = document.getElementById('qy-ui-sub-control');
  const button = host?.shadowRoot.querySelector('button');
  const style = button && getComputedStyle(button);
  const rect = button?.getBoundingClientRect();
  const svg = button?.querySelector('svg')?.getBoundingClientRect();
  const frame = button?.querySelector('svg > rect.qy-control-frame');
  const svgElement = button?.querySelector('svg');
  const frameStyle = frame && getComputedStyle(frame);
  const glyphs = [...(button?.querySelectorAll('.qy-control-glyph path') || [])];
  const hostRect = host?.getBoundingClientRect();
  const native = host?.parentElement.querySelector('.bpx-player-ctrl-btn')?.getBoundingClientRect();
  const bar = host?.parentElement.getBoundingClientRect();
  const neighbor = native || bar;
  const menuHost = document.getElementById('qy-ui-subtitle');
  const menu = menuHost?.shadowRoot?.querySelector('#qy-sub-control-menu');
  return {
    width: rect?.width, height: rect?.height, svgWidth: svg?.width, svgHeight: svg?.height,
    barHeight: bar?.height, hostWidth: hostRect?.width, nativeWidth: native?.width, nativeHeight: native?.height,
    centerDelta: hostRect && neighbor ? hostRect.top + hostRect.height / 2 - neighbor.top - neighbor.height / 2 : 999,
    boxSizing: style?.boxSizing, radius: style?.borderRadius,
    borders: style && ['Top', 'Right', 'Bottom', 'Left'].map(side => style['border' + side + 'Width']),
    background: style?.backgroundColor, backgroundImage: style?.backgroundImage, boxShadow: style?.boxShadow, filter: style?.filter,
    enabled: button?.dataset.on === '1', pressed: button?.getAttribute('aria-pressed'), title: button?.title,
    expanded: button?.getAttribute('aria-expanded'), haspopup: button?.getAttribute('aria-haspopup'), controls: button?.getAttribute('aria-controls'),
    frameFill: frameStyle?.fill, hostPresent: !!host, subtitleHostPresent: !!menuHost,
    menuHidden: menu?.hidden, menuRole: menu?.getAttribute('role'), menuSwitchChecked: menuHost?.shadowRoot?.querySelector('.qy-sub-enabled')?.getAttribute('aria-checked'),
    frame: frame && {
      stroke: frameStyle.stroke, width: parseFloat(frameStyle.strokeWidth), rx: Number(frame.getAttribute('rx')),
      x: Number(frame.getAttribute('x')), y: Number(frame.getAttribute('y')),
      widthAttr: Number(frame.getAttribute('width')), heightAttr: Number(frame.getAttribute('height')),
    },
    viewBox: svgElement?.getAttribute('viewBox') || '',
    glyphs: glyphs.map(path => { const css = getComputedStyle(path); return { stroke: css.stroke, width: parseFloat(css.strokeWidth) }; }),
  };
}

function whiteControlFrame(control, enabled = control.enabled) {
  const glyphColor = enabled ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)';
  return control.viewBox === '-2 -2 28 28' && control.frame?.stroke === 'rgb(255, 255, 255)' &&
    Math.abs(control.frame.width - 2.4) < 1e-4 && Math.abs(control.frame.rx - 6.4) < 1e-4 &&
    Math.abs(control.frame.x + 0.4) < 1e-4 && Math.abs(control.frame.y + 0.4) < 1e-4 &&
    Math.abs(control.frame.widthAttr - 24.8) < 1e-4 && Math.abs(control.frame.heightAttr - 24.8) < 1e-4 &&
    control.glyphs?.length > 0 && control.glyphs.every(glyph =>
      glyph.stroke === glyphColor && Math.abs(glyph.width - 1.6) < 1e-4);
}

function controlBox(control, size) {
  return control.boxSizing === 'border-box' && Math.abs(parseFloat(control.radius) - size / 7) < 1e-4 &&
    control.borders?.every(width => width === '0px');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 15_000, interval = 250, label = 'condition' } = {}) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message}）` : ''}`);
}

/* ------------------------------ 静态服务器 ------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.vtt': 'text/vtt; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const staticServer = http.createServer((req, res) => {
  try {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    const filePath = path.resolve(EXT_ROOT, urlPath.replace(/^\/+/, '') || 'index.html');
    if (!filePath.startsWith(EXT_ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  } catch (error) {
    res.writeHead(500).end(String(error));
  }
});

/* ------------------------------ 假供应商 ------------------------------ */

const providerLog = { requests: 0, models: 0, lastAuth: '', lastModel: '', lastSystem: '', subtitleRequests: [], subtitleResponses: [], cancelStarted: 0, cancelAborted: 0 };

function writeE2eReport(error = null) {
  const version = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifest.json'), 'utf8')).version;
  const reportPath = qaDir(`e2e-${version}.json`);
  fs.writeFileSync(reportPath, JSON.stringify({
    version, passed, failed: failures.length + (error ? 1 : 0),
    provider_requests: providerLog.requests, model_requests: providerLog.models,
    failures, ...(error ? { fatal_error: error?.stack || String(error) } : {}),
  }, null, 2) + '\n');
  console.log(`  E2E report: ${reportPath}`);
}

const mockProvider = http.createServer((req, res) => {
  const send = (status, body) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
    });
    res.end(JSON.stringify(body));
  };

  if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
    providerLog.models++;
    providerLog.lastAuth = req.headers.authorization || '';
    return send(200, {
      object: 'list',
      data: [
        { id: 'mock-fast', object: 'model' },
        { id: 'mock-large', object: 'model' },
        { id: 'text-embedding-3-small', object: 'model' },
      ],
    });
  }

  if (req.method === 'POST' && req.url.startsWith('/v1/chat/completions')) {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      providerLog.requests++;
      providerLog.lastAuth = req.headers.authorization || '';
      let payload = {};
      try {
        payload = JSON.parse(body);
      } catch {
        return send(400, { error: { message: 'invalid json' } });
      }
      providerLog.lastModel = payload.model || '';
      const slow = payload.model === 'mock-slow';
      if (payload.model === 'mock-fail') {
        setTimeout(() => send(401, { error: { message: 'invalid api key (mock)' } }), 60);
        return undefined;
      }
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      providerLog.lastSystem = messages.find((m) => m.role === 'system')?.content || '';
      const userMessage = messages.find((m) => m.role === 'user')?.content || '{}';
      let items = [];
      try {
        items = JSON.parse(userMessage).items || [];
      } catch {
        items = [];
      }
      if (items.some((item) => item.context)) providerLog.subtitleRequests.push({ items, system: providerLog.lastSystem });
      if (items.some((item) => String(item.t).includes('__QY_CANCEL_TRANSLATION_TEST__'))) {
        providerLog.cancelStarted++;
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        // Keep response.json() pending so cancellation must reach the body reader.
        res.write('{"id":"chatcmpl-cancel-test","choices":[');
        const timer = setTimeout(() => res.end(']}'), 20_000);
        res.on('close', () => {
          clearTimeout(timer);
          if (!res.writableEnded) providerLog.cancelAborted++;
        });
        return undefined;
      }
      const tr = items.map((item) => {
        let text = `译：${item.t}`;
        // Simulate providers that translate HN titles but drop formatting markers
        // and, in the second case, the trailing domain label itself.
        if (String(item.t).includes('Windows Loudness Equalization')) {
          text = text.replace(/<\/?qy\d+>/gi, '');
        }
        if (String(item.t).includes('A second HN regression article')) {
          text = '译：第二篇新闻文章';
        }
        return { i: item.i, t: text };
      });
      setTimeout(() => {
        if (items.some(item => item.context)) providerLog.subtitleResponses.push({ items, tr });
        send(200, {
          id: 'chatcmpl-mock',
          object: 'chat.completion',
          model: payload.model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: JSON.stringify({ tr }) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
        });
      }, slow ? 1200 : 80);
    });
    return undefined;
  }

  return send(404, { error: { message: `not found: ${req.url}` } });
});

/* ------------------------------ CDP ------------------------------ */

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
        else resolve(message.result);
        return;
      }
      if (message.method) {
        for (const listener of this.listeners.get(message.method) || []) {
          try {
            listener(message.params);
          } catch {
            /* ignore */
          }
        }
      }
    });
  }

  static async connect(wsUrl) {
    const socket = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('WebSocket 连接失败')), { once: true });
    });
    return new Cdp(socket);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`CDP 超时：${method}`));
      }, 30_000);
    });
  }

  on(event, listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(listener);
  }

  close() {
    try {
      this.socket.close();
    } catch {
      /* ignore */
    }
  }
}

async function evaluate(cdp, expression, { awaitPromise = true } = {}) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluate 异常',
    );
  }
  return result.result?.value;
}

async function getTargets() {
  const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
  return response.json();
}

// Exercise production host/media identity checks with local responses only.
// Extension resources continue normally; other requests are fulfilled or blocked.
async function openPlatformFixture(extCdp, fixture, marker, platform = 'youtube', timedtext = null) {
  const platformHost = platform === 'bilibili' ? 'www.bilibili.com' : 'www.youtube.com';
  const platformPath = platform === 'bilibili' ? '/video/BVqyfixture' : '/watch';
  const blankUrl = `about:blank#${marker}`;
  const tabId = await evaluate(extCdp,
    `chrome.tabs.create({ url: ${JSON.stringify(blankUrl)}, active: true }).then((tab) => tab.id)`);
  const target = await waitFor(async () => (await getTargets()).find(
    (item) => item.type === 'page' && item.url === blankUrl), { label: `${marker} target` });
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  cdpClients.push(cdp);
  cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
    try {
      const url = new URL(request.url);
      if (url.protocol === 'chrome-extension:') {
        await cdp.send('Fetch.continueRequest', { requestId });
        return;
      }
      if (timedtext && url.hostname === platformHost && url.pathname === '/api/timedtext') {
        await cdp.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(JSON.stringify(timedtext)).toString('base64'),
        });
        return;
      }
      const relative = url.pathname === platformPath ? `src/dev/${fixture}` :
        url.pathname === '/api/timedtext' ? 'src/dev/subtitle-fixture.json3' : url.pathname.replace(/^\/+/, '');
      const file = path.resolve(EXT_ROOT, relative);
      const local = url.hostname === platformHost && file.startsWith(EXT_ROOT + path.sep) &&
        fs.existsSync(file) && fs.statSync(file).isFile();
      await cdp.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: local ? 200 : 404,
        responseHeaders: [{ name: 'Content-Type', value: MIME[path.extname(file)] || 'application/json' }],
        body: Buffer.from(local ? fs.readFileSync(file) : 'not found').toString('base64'),
      });
    } catch (error) {
      console.error(`${marker} local response: ${error.message}`);
      await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
    }
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: `https://${platformHost}${platformPath}?v=${marker}` });
  return { tabId, cdp };
}

/* ------------------------------ Chromium ------------------------------ */

function findChromium() {
  if (process.env.QY_CHROME && fs.existsSync(process.env.QY_CHROME)) return process.env.QY_CHROME;
  const roots = [
    path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const dirs = fs
      .readdirSync(root)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const dir of dirs) {
      for (const rel of [path.join('chrome-win64', 'chrome.exe'), path.join('chrome-win', 'chrome.exe')]) {
        const candidate = path.join(root, dir, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

/* ------------------------------ 主流程 ------------------------------ */

let chromeProcess = null;
const cdpClients = [];

function killChrome() {
  if (!chromeProcess) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(chromeProcess.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      chromeProcess.kill('SIGKILL');
    }
  } catch {
    /* ignore */
  }
  chromeProcess = null;
}

async function main() {
  const chromium = findChromium();
  if (!chromium) {
    console.error('找不到 Chromium。用 QY_CHROME 环境变量指向 chrome.exe。');
    process.exit(2);
  }
  console.log(`Chromium: ${chromium}`);

  await new Promise((resolve) => staticServer.listen(STATIC_PORT, '127.0.0.1', resolve));
  await new Promise((resolve) => mockProvider.listen(MOCK_PORT, '127.0.0.1', resolve));

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-e2e-'));
  chromeProcess = spawn(
    chromium,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--disable-search-engine-choice-screen',
      '--password-store=basic',
      '--use-mock-keychain',
      '--disable-features=Translate,MediaRouter',
      `--user-data-dir=${profileDir}`,
      `--load-extension=${EXT_ROOT}`,
      `--disable-extensions-except=${EXT_ROOT}`,
      `--remote-debugging-port=${CDP_PORT}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  try {
    CDP_PORT = await waitFor(() => {
      const discoveryFile = path.join(profileDir, 'DevToolsActivePort');
      if (!fs.existsSync(discoveryFile)) return null;
      const port = Number(fs.readFileSync(discoveryFile, 'utf8').split(/\r?\n/)[0]);
      return Number.isInteger(port) && port > 0 ? port : null;
    }, { timeout: 15_000, label: 'Chromium 自动调试端口' });
    console.log('等待扩展 Service Worker…');
    const extId = await waitFor(
      async () => {
        const worker = (await getTargets()).find(
          (target) => target.type === 'service_worker' && /service-worker\.js/.test(target.url),
        );
        return worker?.url.match(/chrome-extension:\/\/([a-p]{32})\//)?.[1] || null;
      },
      { timeout: 25_000, label: '扩展 Service Worker' },
    );
    console.log(`扩展 ID: ${extId}`);

    const optionsUrl = `chrome-extension://${extId}/src/options/options.html`;
    let extTarget = (await getTargets()).find(
      (target) => target.type === 'page' && target.url.startsWith('chrome-extension://'),
    );
    if (!extTarget) {
      const blank = (await getTargets()).find(
        (target) => target.type === 'page' && target.url === 'about:blank',
      );
      if (!blank) throw new Error('没有可用的页面 target');
      const blankCdp = await Cdp.connect(blank.webSocketDebuggerUrl);
      await blankCdp.send('Page.enable');
      await blankCdp.send('Page.navigate', { url: optionsUrl });
      blankCdp.close();
      extTarget = await waitFor(
        async () =>
          (await getTargets()).find(
            (target) => target.type === 'page' && target.url.startsWith(optionsUrl),
          ),
        { timeout: 10_000, label: '扩展页面' },
      );
    } else if (!extTarget.url.startsWith(optionsUrl)) {
      const pageCdp = await Cdp.connect(extTarget.webSocketDebuggerUrl);
      await pageCdp.send('Page.enable');
      await pageCdp.send('Page.navigate', { url: optionsUrl });
      pageCdp.close();
    }

    const extCdp = await Cdp.connect(extTarget.webSocketDebuggerUrl);
    cdpClients.push(extCdp);
    await extCdp.send('Runtime.enable');
    await extCdp.send('Page.enable');

    const extensionErrors = [];
    extCdp.on('Runtime.exceptionThrown', (event) => {
      extensionErrors.push(
        event.exceptionDetails?.exception?.description || event.exceptionDetails?.text,
      );
    });

    await extCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await extCdp.send('Page.reload');
    await sleep(1200);
    await waitFor(
      () =>
        evaluate(extCdp, 'document.readyState === "complete" && Boolean(document.querySelector("#nav a"))'),
      { timeout: 10_000, label: '设置页渲染' },
    );
    const optionsState = await evaluate(
      extCdp,
      `(() => ({ navCount: document.querySelectorAll('#nav a, #nav button').length, text: document.body.innerText }))()`,
    );
    check('设置页 8 个导航项', optionsState.navCount === 8, String(optionsState.navCount));
    const missing = ['通用', '供应商', '提示词', '划词', '字幕', '关于'].filter(
      (label) => !optionsState.text.includes(label),
    );
    check('设置页六个分区文案齐全', missing.length === 0, missing.join(','));
    check('设置页提供悬浮球开关', optionsState.text.includes('页面悬浮球'));
    check('设置页无未捕获异常', extensionErrors.length === 0, extensionErrors.slice(0, 2).join(' | '));

    const freshDefaults = await evaluate(extCdp, `chrome.runtime.sendMessage({type:'QY_GET_CONFIG'}).then(r=>r.data?.config || r.config)`);
    check('真实扩展新配置默认朴素主题', freshDefaults?.settings?.theme === 'plain', freshDefaults?.settings?.theme);
    check('真实扩展新配置并发为5且默认单preset单模型',
      freshDefaults?.settings?.concurrency === 5 && freshDefaults?.providers?.length === 1 &&
      freshDefaults.providers[0].presetId !== '' && freshDefaults.providers[0].models?.length === 1 &&
      freshDefaults.providers[0].models[0].enabled === true &&
      freshDefaults.providers[0].defaultModel === freshDefaults.providers[0].models[0].id &&
      freshDefaults.settings.modelId === freshDefaults.providers[0].models[0].id,
      JSON.stringify({ concurrency: freshDefaults?.settings?.concurrency, providers: freshDefaults?.providers?.map(p => ({ presetId: p.presetId, models: p.models, defaultModel: p.defaultModel })), modelId: freshDefaults?.settings?.modelId }));
    check('真实扩展新供应商默认81920 tokens', freshDefaults?.providers?.length > 0 && freshDefaults.providers.every(p=>p.maxTokens === 81920));
    await evaluate(extCdp, `location.hash = '#providers'`);
    await waitFor(() => evaluate(extCdp, `Boolean(document.querySelector('[data-act="edit"]'))`), {label:'供应商编辑入口'});
    await evaluate(extCdp, `document.querySelector('[data-act="edit"]').click()`);
    const tokenField = await waitFor(() => evaluate(extCdp, `(()=>{const i=document.querySelector('[data-draft="maxTokens"]');return i&&{value:i.value,max:i.max}})()`), {label:'高级tokens字段'});
    check('高级设置显示81920且输入上限支持81920', tokenField.value === '81920' && tokenField.max === '81920', JSON.stringify(tokenField));
    await evaluate(extCdp, `document.querySelector('[data-act="save"]').click()`);
    const tokenSaved = await waitFor(async () => {
      if (!await evaluate(extCdp, `Boolean(document.querySelector('[data-act="edit"]'))`)) return null;
      return evaluate(extCdp, `chrome.runtime.sendMessage({type:'QY_GET_CONFIG'}).then(r=>(r.data?.config || r.config)?.providers)`);
    }, {label:'高级tokens设置保存'});
    check('高级设置保存81920未被旧上限截断', tokenSaved?.[0]?.maxTokens === 81920, JSON.stringify(tokenSaved?.map(p=>p.maxTokens)));
    await evaluate(extCdp, `location.hash = '#general'`);

    /* -------------------- 写入配置 -------------------- */

    const config = normalizeConfig({
      settings: {
        targetLang: 'zh-CN',
        sourceLang: 'en',
        batchItems: 8,
        batchChars: 2400,
        concurrency: 2,
        subtitle: { enabled: false },
        selection: { enabled: true },
      },
      providers: [
        {
          id: 'p_e2e',
          name: 'E2E Mock',
          kind: 'openai',
          baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
          apiKey: 'test-key',
          models: [
            { id: 'mock-fast', name: 'Mock Fast', enabled: true },
            { id: 'mock-slow', name: 'Mock Slow', enabled: true },
            { id: 'mock-fail', name: 'Mock Fail', enabled: true },
          ],
          defaultModel: 'mock-fast',
          temperature: 0,
          maxTokens: 1024,
        },
      ],
    });
    config.settings.providerId = 'p_e2e';
    config.settings.modelId = 'mock-fast';

    await evaluate(
      extCdp,
      `chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: ${JSON.stringify({
        settings: config.settings,
        providers: config.providers,
        prompt: config.prompt,
        glossary: [],
      })} } }).then((response) => {
        if (!response || response.ok !== true) throw new Error('save failed: ' + JSON.stringify(response));
        return true;
      })`,
    );
    check('配置通过 QY_SAVE_CONFIG 写入', true);

    /* -------------------- fixture 页面 -------------------- */

    const fixtureUrl = `http://127.0.0.1:${STATIC_PORT}/src/dev/e2e-fixture.html`;
    const tabId = await evaluate(
      extCdp,
      `chrome.tabs.create({ url: ${JSON.stringify(fixtureUrl)}, active: true }).then((tab) => tab.id)`,
    );
    const pageTarget = await waitFor(
      async () =>
        (await getTargets()).find(
          (target) => target.type === 'page' && target.url.includes('e2e-fixture.html'),
        ),
      { timeout: 15_000, label: 'fixture target' },
    );
    const pageCdp = await Cdp.connect(pageTarget.webSocketDebuggerUrl);
    cdpClients.push(pageCdp);
    await pageCdp.send('Runtime.enable');
    await pageCdp.send('Page.enable');
    await pageCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1180,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const pageErrors = [];
    pageCdp.on('Runtime.exceptionThrown', (event) => {
      pageErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text);
    });
    pageCdp.on('Runtime.consoleAPICalled', (event) => {
      const text = (event.args || [])
        .map((arg) => arg.value ?? arg.description ?? arg.unserializableValue ?? '')
        .join(' ');
      if (event.type === 'error' || event.type === 'warning') pageErrors.push(`[console.${event.type}] ${text}`);
    });
    await waitFor(() => evaluate(pageCdp, 'document.readyState === "complete"'), {
      label: '页面加载',
    });

    const ping = await waitFor(
      async () => {
        const response = await evaluate(
          extCdp,
          "chrome.runtime.sendMessage({ type: 'QY_PAGE_STATUS', payload: {} })",
        );
        return response?.ok ? response : null;
      },
      { timeout: 20_000, label: '内容脚本就绪' },
    );
    check('内容脚本注入并响应状态', Boolean(ping?.data?.ready));

    /* -------------------- HN / 邮件最小结构回归 -------------------- */

    await evaluate(pageCdp, `(() => {
      const section = document.createElement('section');
      section.id = 'page-regressions';
      section.innerHTML = '<div id="hn-markerless" class="titleline"><a href="https://example.com/pipewire">Windows Loudness Equalization, reverse-engineered and ported to PipeWire</a> <span class="sitebit comhead">(<a href="https://github.com/xoxorwr"><span class="sitestr">github.com/xoxorwr</span></a>)</span></div><div id="hn-missing-domain" class="titleline"><a href="https://example.com/second">A second HN regression article</a> (<a href="https://example.org/source">example.org/source</a>)</div><div id="mail-shadow-host"></div>';
      document.querySelector('main').prepend(section);
      const root = section.querySelector('#mail-shadow-host').attachShadow({ mode: 'open' });
      // Sanitized structural reproduction only: no sender, recipient, token or private URL.
      root.innerHTML = '<style>.shadow-content{font:16px/1.5 Arial;color:#222}td{padding:8px}</style><div class="shadow-content"><table><tbody><tr><td><span id="mail-body">Please update your <a href="https://www.f6s.com/">F6S page</a> now so they can confirm you&#39;re eligible</span></td></tr></tbody></table></div>';
      return true;
    })()`);

    /* -------------------- 翻译 -------------------- */

    const translateResponse = await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'translate' } })",
    );
    check('QY_PAGE_COMMAND 翻译返回成功', translateResponse?.ok === true);

    await waitFor(
      async () =>
        Number(
          await evaluate(
            pageCdp,
            'document.querySelectorAll(".qy-tr:not(.is-loading):not(.is-error)").length',
          ),
        ) >= 5,
      { timeout: 25_000, label: '译文出现' },
    );

    const translated = await evaluate(
      pageCdp,
      `(() => {
        const nodes = [...document.querySelectorAll('.qy-tr')];
        const errors = [...document.querySelectorAll('.qy-tr.is-error')];
        const sample = nodes.find((node) => !node.classList.contains('is-error'));
        const mutedNode = document.querySelector('#muted-line .qy-tr');
        return {
          count: nodes.length,
          errorCount: errors.length,
          errorText: errors.slice(0, 3).map((node) => node.textContent).join(' | '),
          text: document.body.innerText,
          sampleText: sample?.textContent || '',
          pageAttr: document.documentElement.getAttribute('data-qy-page'),
          hiddenTranslated: Boolean(document.querySelector('.hidden .qy-tr')),
          styleApplied: Boolean(sample) && getComputedStyle(sample).display === 'block',
          mutedColor: mutedNode ? getComputedStyle(mutedNode).color : '',
        };
      })()`,
    );
    check('译文节点 ≥ 5', translated.count >= 5, `count=${translated.count}`);
    check('没有错误态译文', translated.errorCount === 0, translated.errorText);
    check('译文内容来自供应商', translated.text.includes('译：'), translated.sampleText.slice(0, 60));
    check('html[data-qy-page] 已标记', Boolean(translated.pageAttr));
    check('隐藏元素未被翻译', translated.hiddenTranslated === false);
    const flexInfo = await evaluate(
      pageCdp,
      `(() => ({
        flex: document.querySelector('#flex-line .qy-tr')?.textContent || '',
        flex2: document.querySelector('#flex-line-2 .qy-tr')?.textContent || '',
        cv: document.querySelector('#cv-line .qy-tr')?.textContent || '',
      }))()`,
    );
    check(
      'flex column 富文本段落被翻译',
      flexInfo.flex.includes('译：') && flexInfo.flex2.includes('译：'),
      JSON.stringify(flexInfo),
    );
    check('content-visibility 离屏段落被翻译', flexInfo.cv.includes('译：'), flexInfo.cv.slice(0, 60));

    await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `document.querySelector('#sidenote-line .qy-tr')?.textContent?.includes('译：')`,
        ),
      { timeout: 20_000, label: 'aria-hidden 旁注翻译' },
    );
    check('aria-hidden 旁注正文被翻译', true);
    check('content.css 生效（块级译文）', translated.styleApplied === true);
    check('供应商收到请求', providerLog.requests > 0);
    check('请求使用配置的模型', providerLog.lastModel === 'mock-fast', providerLog.lastModel);
    check('请求携带 API Key', providerLog.lastAuth === 'Bearer test-key', providerLog.lastAuth);
    check(
      '系统提示包含输出契约',
      providerLog.lastSystem.includes('Output Format') &&
        providerLog.lastSystem.includes('Simplified Chinese') &&
        providerLog.lastSystem.includes('<qy0>'),
      providerLog.lastSystem.slice(0, 80),
    );

    const muted = parseColor(translated.mutedColor);
    check(
      '站点浅灰文字被修正为可读墨色',
      Boolean(muted) && contrastRatio(muted, { r: 255, g: 255, b: 255, a: 1 }) >= 4.4,
      String(translated.mutedColor),
    );

    /* -------------------- 真实供应商请求取消 -------------------- */

    const cancelStartedBefore = providerLog.cancelStarted;
    const cancelAbortedBefore = providerLog.cancelAborted;
    await evaluate(extCdp, `(async () => {
      const { sendBg } = await import(chrome.runtime.getURL('src/common/messaging.js'));
      window.qyCancelController = new AbortController();
      window.qyCancelResult = null;
      void sendBg('QY_TRANSLATE', {
        items: [{ id: 'cancel-network', text: 'Please translate this __QY_CANCEL_TRANSLATION_TEST__ caption.' }],
        sourceLang: 'en', targetLang: 'zh-CN', useCache: false,
      }, { signal: window.qyCancelController.signal, cancelType: 'QY_CANCEL_TRANSLATION' }).then(
        data => { window.qyCancelResult = { ok: true, data }; },
        error => { window.qyCancelResult = { ok: false, code: error.code, message: error.message }; },
      );
      return true;
    })()`);
    await waitFor(() => providerLog.cancelStarted > cancelStartedBefore, { label: '真实供应商返回未结束响应体' });
    await evaluate(extCdp, `(() => { window.qyCancelController.abort(); return true; })()`);
    const networkCancelResult = await waitFor(async () => {
      const result = await evaluate(extCdp, 'window.qyCancelResult');
      return result?.code === 'aborted' && providerLog.cancelAborted > cancelAbortedBefore ? result : null;
    }, { label: '取消消息终止后台供应商响应体读取和网络连接' });
    check('AbortSignal通过真实扩展消息取消供应商响应体网络读取',
      networkCancelResult.code === 'aborted' && providerLog.cancelAborted > cancelAbortedBefore);

    /* -------------------- 超链接 / 行内结构 -------------------- */

    const richInfo = await evaluate(
      pageCdp,
      `(() => {
        const line = document.querySelector('#rich-line');
        const tr = line?.querySelector('.qy-tr');
        const link = tr?.querySelector('a');
        return {
          translation: Boolean(tr),
          linkHref: link?.getAttribute('href') || '',
          linkRel: link?.getAttribute('rel') || '',
          linkCount: tr?.querySelectorAll('a').length || 0,
          linkText: link?.textContent || '',
          hasStrong: Boolean(tr?.querySelector('strong')),
          hasCode: Boolean(tr?.querySelector('code')),
          srcCount: line?.querySelectorAll('.qy-src').length || 0,
          markerLeak: /<\\/?qy\\d+>/i.test(tr?.textContent || ''),
        };
      })()`,
    );
    check(
      '译文保留超链接',
      richInfo.linkHref === 'https://example.com/docs' &&
        richInfo.linkCount === 1 &&
        richInfo.linkRel.includes('noopener'),
      JSON.stringify(richInfo),
    );
    check('译文保留加粗 / 行内代码', richInfo.hasStrong && richInfo.hasCode, JSON.stringify(richInfo));
    check('译文不泄漏标记', richInfo.markerLeak === false);
    check('源文整块包裹（1 个 .qy-src）', richInfo.srcCount === 1, `srcCount=${richInfo.srcCount}`);

    await waitFor(() => evaluate(pageCdp, `(() => {
      const root = document.querySelector('#mail-shadow-host').shadowRoot;
      return root.querySelector('.qy-tr:not(.is-loading):not(.is-error)')?.textContent.includes('译：') && document.querySelector('#hn-missing-domain .qy-tr:not(.is-loading)');
    })()`), { timeout: 20_000, label: 'HN 和 open shadow 邮件翻译' });
    const pageRegression = await evaluate(pageCdp, `(() => {
      const root = document.querySelector('#mail-shadow-host').shadowRoot;
      const tr = root.querySelector('.qy-tr');
      return {
        markerlessHref: document.querySelector('#hn-markerless .qy-tr a[href="https://github.com/xoxorwr"]')?.href,
        missingHref: document.querySelector('#hn-missing-domain .qy-tr a[href="https://example.org/source"]')?.href,
        missingLabel: document.querySelector('#hn-missing-domain .qy-tr')?.textContent,
        markerLeak: /<\\/?qy\\d+>/i.test(document.querySelector('#page-regressions').textContent),
        mail: tr?.textContent,
        mailHref: tr?.querySelector('a')?.href,
        mailDisplay: tr ? getComputedStyle(tr).display : '',
        mailStyle: Boolean(root.querySelector('style[data-qy-shadow-style]')),
        mailSourceCount: root.querySelectorAll('.qy-src').length,
      };
    })()`);
    check('HN 模型遗漏标记后域名链接仍可点击', pageRegression.markerlessHref === 'https://github.com/xoxorwr', JSON.stringify(pageRegression));
    check('HN 模型遗漏域名文字时仍保留原域名链接', pageRegression.missingHref === 'https://example.org/source' && pageRegression.missingLabel.includes('example.org/source'));
    check('HN 译文无内部标记泄漏', !pageRegression.markerLeak);
    check('邮件 open shadow 内嵌表格正文被翻译', pageRegression.mail.includes("confirm you're eligible"), pageRegression.mail);
    check('邮件译文保留 F6S 超链接', pageRegression.mailHref === 'https://www.f6s.com/');
    check('邮件 shadow 译文样式生效且源文只包裹一次', pageRegression.mailDisplay === 'block' && pageRegression.mailSourceCount === 1, JSON.stringify(pageRegression));
    const pageRegressionShot = await pageCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-page-regressions.png'), Buffer.from(pageRegressionShot.data, 'base64'));

    const shot1 = await pageCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-bilingual.png'), Buffer.from(shot1.data, 'base64'));

    /* -------------------- 主题 / 仅译文 -------------------- */

    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { theme: 'highlight', displayMode: 'translationOnly' } } } })",
    );
    await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `document.documentElement.getAttribute('data-qy-theme') === 'highlight' &&
           document.documentElement.getAttribute('data-qy-page') === 'only'`,
        ),
      { timeout: 8000, label: '主题热更新' },
    );
    check('主题 / 仅译文模式热更新生效', true);

    const onlyMode = await evaluate(
      pageCdp,
      `(() => {
        const source = document.querySelector('.qy-src');
        const translation = document.querySelector('.qy-tr:not(.is-error)');
        return {
          sourceHidden: Boolean(source) && getComputedStyle(source).display === 'none',
          translationVisible: Boolean(translation) && getComputedStyle(translation).display !== 'none',
          sourceLinkHeight: document.querySelector('#rich-line .qy-src a')?.getBoundingClientRect().height || 0,
        };
      })()`,
    );
    check('仅译文模式隐藏原文', onlyMode.sourceHidden === true);
    check('仅译文模式译文可见', onlyMode.translationVisible === true);
    const mailOnlyMode = await evaluate(pageCdp, `(() => {
      const root = document.querySelector('#mail-shadow-host').shadowRoot;
      return { source: getComputedStyle(root.querySelector('.qy-src')).display, translation: getComputedStyle(root.querySelector('.qy-tr')).display };
    })()`);
    check('邮件 shadow 内仅译文模式同步隐藏源文', mailOnlyMode.source === 'none' && mailOnlyMode.translation !== 'none', JSON.stringify(mailOnlyMode));
    check('仅译文模式链接随原文隐藏', onlyMode.sourceLinkHeight === 0, String(onlyMode.sourceLinkHeight));

    await pageCdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'dark' }],
    });
    await sleep(400);
    const darkShot = await pageCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-dark-only.png'), Buffer.from(darkShot.data, 'base64'));
    await pageCdp.send('Emulation.setEmulatedMedia', { features: [] });

    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { theme: 'underline', displayMode: 'bilingual' } } } })",
    );
    await sleep(400);

    /* -------------------- 模糊主题 -------------------- */

    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { theme: 'blur' } } } })",
    );
    await waitFor(
      async () => evaluate(pageCdp, "document.documentElement.getAttribute('data-qy-theme') === 'blur'"),
      { timeout: 6000, label: '模糊主题生效' },
    );
    const blurInfo = await evaluate(
      pageCdp,
      `(() => {
        const line = document.querySelector('#rich-line');
        const source = line?.querySelector('.qy-src');
        return {
          count: line?.querySelectorAll('.qy-src').length || 0,
          filter: source ? getComputedStyle(source).filter : '',
          linkFilter: source?.querySelector('a') ? getComputedStyle(source.querySelector('a')).filter : '',
        };
      })()`,
    );
    check(
      '模糊主题整段均匀模糊（单个包裹）',
      blurInfo.count === 1 && blurInfo.filter.includes('blur'),
      JSON.stringify(blurInfo),
    );
    await sleep(500);
    const blurShot = await pageCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-blur.png'), Buffer.from(blurShot.data, 'base64'));

    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { theme: 'underline' } } } })",
    );
    await sleep(300);

    /* -------------------- 模型列表 -------------------- */

    const modelsResponse = await evaluate(
      extCdp,
      `chrome.runtime.sendMessage({ type: 'QY_LIST_MODELS', payload: { provider: ${JSON.stringify(
        config.providers[0],
      )} } })`,
    );
    check(
      '获取模型列表成功',
      modelsResponse?.ok && modelsResponse.data.models.some((model) => model.id === 'mock-fast'),
      JSON.stringify(modelsResponse).slice(0, 200),
    );
    check(
      '模型列表过滤非对话模型',
      !modelsResponse?.data?.models?.some((model) => model.id.includes('embedding')),
    );

    /* -------------------- 动态内容 -------------------- */

    await evaluate(
      pageCdp,
      `(() => {
        const paragraph = document.createElement('p');
        paragraph.id = 'dynamic-paragraph';
        paragraph.textContent = 'A newly inserted paragraph should be translated automatically by the observer.';
        document.querySelector('main').append(paragraph);
        paragraph.scrollIntoView({ block: 'center' });
        return true;
      })()`,
    );
    await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `document.querySelector('#dynamic-paragraph .qy-tr')?.textContent?.includes('译：')`,
        ),
      { timeout: 20_000, label: '动态翻译' },
    );
    check('动态插入内容被增量翻译', true);
    await evaluate(pageCdp, `(() => {
      const root = document.querySelector('#mail-shadow-host').shadowRoot;
      const paragraph = document.createElement('p');
      paragraph.id = 'dynamic-mail';
      paragraph.textContent = 'A newly loaded email paragraph inside the shadow tree also needs translation.';
      root.querySelector('.shadow-content').append(paragraph);
      paragraph.scrollIntoView({ block: 'center' });
      return true;
    })()`);
    await waitFor(() => evaluate(pageCdp, `document.querySelector('#mail-shadow-host').shadowRoot.querySelector('#dynamic-mail .qy-tr')?.textContent.includes('译：')`), { timeout: 20_000, label: '邮件 shadow 动态翻译' });
    check('邮件 shadow 内动态新增正文被增量翻译', true);

    /* -------------------- 还原 -------------------- */

    const restoreResponse = await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'restore' } })",
    );
    check('还原指令成功', restoreResponse?.ok === true);
    await waitFor(
      async () => Number(await evaluate(pageCdp, 'document.querySelectorAll(".qy-tr").length')) === 0,
      { timeout: 10_000, label: '译文清空' },
    );
    const restored = await evaluate(
      pageCdp,
      `({
        units: document.querySelectorAll('[data-qy-unit]').length,
        wrapped: document.querySelectorAll('.qy-src').length,
        pageAttr: document.documentElement.getAttribute('data-qy-page'),
        text: document.querySelector('main p').textContent,
        link: document.querySelector('#rich-line a')?.getAttribute('href') || '',
      })`,
    );
    check('还原后无译文节点', restored.units === 0 && restored.wrapped === 0, JSON.stringify(restored));
    check('还原后页面属性清理', restored.pageAttr === null);
    check('还原后原文完整', restored.text.includes('A good interface does not announce itself'));
    check('还原后超链接仍在', restored.link === 'https://example.com/docs');
    const mailRestored = await evaluate(pageCdp, `(() => {
      const host = document.querySelector('#mail-shadow-host');
      const root = host.shadowRoot;
      return { dirty: root.querySelectorAll('.qy-tr,.qy-src,[data-qy-unit]').length, text: root.querySelector('#mail-body').textContent, href: root.querySelector('#mail-body a').href, hostPage: host.getAttribute('data-qy-page') };
    })()`);
    check('邮件还原清除 shadow 译文和源文包装', mailRestored.dirty === 0 && mailRestored.hostPage === null, JSON.stringify(mailRestored));
    check('邮件还原保留原正文和链接', mailRestored.text === "Please update your F6S page now so they can confirm you're eligible" && mailRestored.href === 'https://www.f6s.com/');

    /* -------------------- 悬浮球 -------------------- */

    const widgetState = await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `(() => {
            const host = document.getElementById('qy-ui-widget');
            const root = host?.shadowRoot;
            const ball = root?.querySelector('.qy-orb');
            const face = ball?.querySelector('.qy-orb__face');
            const more = root?.querySelector('.qy-orb__more');
            if (!host || !ball || !more) return null;
            const orbRect = ball.getBoundingClientRect();
            const moreRect = more.getBoundingClientRect();
            const hasBar = Boolean(root.querySelector('.qy-orb__bar'));
            return {
              visible: !host.hidden,
              state: ball.dataset.state,
              borderWidth: face ? parseFloat(getComputedStyle(face).borderTopWidth) : 0,
              faceBg: face ? getComputedStyle(face).backgroundImage : '',
              hasRing: Boolean(root.querySelector('.qy-orb__progress')),
              hasMeta: Boolean(root.querySelector('.qy-orb__frac, .qy-orb__pct')),
              moreTopLeft:
                moreRect.left + moreRect.width / 2 < orbRect.left + orbRect.width / 2 &&
                moreRect.top + moreRect.height / 2 < orbRect.top + orbRect.height / 2,
              hasBar,
              pill: Boolean(document.getElementById('qy-ui')?.shadowRoot?.querySelector('.qy-pill')),
            };
          })()`,
        ),
      { timeout: 8000, label: '悬浮球注入' },
    );
    check('页面注入悬浮球', widgetState.visible === true, JSON.stringify(widgetState));
    check('未翻译悬浮球有清晰描边', widgetState.state === 'idle' && widgetState.borderWidth >= 1, JSON.stringify(widgetState));
    check('悬浮球不再显示环形进度', widgetState.hasRing === false);
    check('悬浮球内不再显示分数或百分比', widgetState.hasMeta === false);
    check('更多操作气泡位于左上角', widgetState.moreTopLeft === true, JSON.stringify(widgetState));
    check('球体下方不再有进度条', widgetState.hasBar === false, JSON.stringify(widgetState));
    check('旧页面进度胶囊已移除', widgetState.pill === false);

    const ballBox = await evaluate(
      pageCdp,
      `(() => {
        const rect = document.getElementById('qy-ui-widget').shadowRoot.querySelector('.qy-orb').getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      })()`,
    );
    await pageCdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: ballBox.x,
      y: ballBox.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await pageCdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: ballBox.x - 150,
      y: ballBox.y - 120,
      button: 'left',
      buttons: 1,
    });
    await pageCdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: ballBox.x - 150,
      y: ballBox.y - 120,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
    await sleep(300);
    const dragResult = await evaluate(
      pageCdp,
      `(() => {
        const host = document.getElementById('qy-ui-widget');
        const rect = host.shadowRoot.querySelector('.qy-orb').getBoundingClientRect();
        return { x: Math.round(rect.x), y: Math.round(rect.y), transform: host.style.transform };
      })()`,
    );
    const savedPos = await evaluate(
      extCdp,
      "chrome.storage.local.get('qingyi.widget.pos.v2').then((result) => result['qingyi.widget.pos.v2'] || null)",
    );
    check(
      '悬浮球可拖动并记忆位置',
      Boolean(dragResult.transform) &&
        Math.abs(dragResult.x - (ballBox.x - 150 - 27)) < 40 &&
        Boolean(savedPos),
      JSON.stringify({ dragResult, savedPos }),
    );

    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { modelId: 'mock-slow' } } } })",
    );
    await evaluate(extCdp, "chrome.runtime.sendMessage({ type: 'QY_CLEAR_CACHE' })");
    await sleep(400);
    await evaluate(
      pageCdp,
      `(() => {
        document.getElementById('qy-ui-widget').shadowRoot.querySelector('.qy-orb').click();
        return true;
      })()`,
    );
    await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `document.getElementById('qy-ui-widget').shadowRoot.querySelector('.qy-orb').dataset.state === 'running'`,
        ),
      { timeout: 8000, label: '悬浮球进入翻译状态' },
    );
    await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `document.getElementById('qy-ui-widget').shadowRoot.querySelector('.qy-orb__cloth')?.dataset.motion === 'running'`,
        ),
      { timeout: 12_000, label: '水波动效启动' },
    );
    const runInfo = await evaluate(
      pageCdp,
      `(() => {
        const root = document.getElementById('qy-ui-widget').shadowRoot;
        const ball = root.querySelector('.qy-orb');
        return {
          state: ball.dataset.state,
          accent: getComputedStyle(ball).getPropertyValue('--qy-accent').trim(),
          glyph: Boolean(root.querySelector('.qy-orb__glyph svg')),
          clothMotion: root.querySelector('.qy-orb__cloth')?.dataset.motion,
          waving: root.querySelector('.qy-orb__face').classList.contains('is-waving'),
          faceBg: getComputedStyle(root.querySelector('.qy-orb__face')).backgroundImage,
          hasBar: Boolean(root.querySelector('.qy-orb__bar')),
          hasMeta: Boolean(root.querySelector('.qy-orb__frac, .qy-orb__pct')),
          loadingMaxHeight: Math.max(0, ...[...document.querySelectorAll('.qy-tr.is-loading')].map((el) => el.getBoundingClientRect().height)),
        };
      })()`,
    );
    check(
      '翻译中中心扩散立体水波且球体保持原色',
      runInfo.state === 'running' &&
        runInfo.glyph === true &&
        runInfo.clothMotion === 'running' && runInfo.waving === true &&
        runInfo.faceBg === 'none' && runInfo.accent === '#0054ff',
      JSON.stringify(runInfo),
    );
    check(
      '翻译中也不再出现进度条',
      runInfo.hasBar === false,
      JSON.stringify(runInfo),
    );
    check('翻译中仍不显示分数或百分比', runInfo.hasMeta === false);
    check('译文未到时不预留空白高度', runInfo.loadingMaxHeight < 1, String(runInfo.loadingMaxHeight));
    const runningShot = await pageCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-widget-running.png'), Buffer.from(runningShot.data, 'base64'));

    await waitFor(
      async () =>
        Number(
          await evaluate(pageCdp, 'document.querySelectorAll(".qy-tr:not(.is-loading):not(.is-error)").length'),
        ) > 0,
      { timeout: 20_000, label: '悬浮球触发翻译' },
    );
    check('点击悬浮球触发翻译', true);

    await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `document.getElementById('qy-ui-widget').shadowRoot.querySelector('.qy-orb').dataset.state === 'translated'`,
        ),
      { timeout: 25_000, label: '悬浮球完成态' },
    );
    await sleep(450);
    const doneInfo = await evaluate(
      pageCdp,
      `(() => {
        const root = document.getElementById('qy-ui-widget').shadowRoot;
        const orb = root.querySelector('.qy-orb');
        return {
          state: orb.dataset.state,
          accent: getComputedStyle(orb).getPropertyValue('--qy-accent').trim(),
          glyph: Boolean(root.querySelector('.qy-orb__glyph svg')),
          clothMotion: root.querySelector('.qy-orb__cloth')?.dataset.motion,
          waving: root.querySelector('.qy-orb__face').classList.contains('is-waving'),
          clothDisplay: getComputedStyle(root.querySelector('.qy-orb__cloth')).display,
          hasMeta: Boolean(root.querySelector('.qy-orb__frac, .qy-orb__pct')),
          hasBar: Boolean(root.querySelector('.qy-orb__bar')),
        };
      })()`,
    );
    check(
      '完成后悬浮球转为绿色系且保留品牌图标',
      doneInfo.state === 'translated' &&
        doneInfo.glyph === true &&
        doneInfo.accent === '#0f9d63' &&
        doneInfo.clothMotion === 'static' && doneInfo.waving === false &&
        doneInfo.hasMeta === false,
      JSON.stringify(doneInfo),
    );
    check(
      '完成后水波停止且没有进度条',
      doneInfo.clothDisplay === 'none' && doneInfo.hasBar === false,
      JSON.stringify(doneInfo),
    );
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { modelId: 'mock-fast' } } } })",
    );
    const doneShot = await pageCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-widget-done.png'), Buffer.from(doneShot.data, 'base64'));

    const menuInfo = await evaluate(
      pageCdp,
      `(() => {
        const root = document.getElementById('qy-ui-widget').shadowRoot;
        root.querySelector('.qy-orb__more').click();
        const menu = root.querySelector('.qy-menu');
        return {
          open: !menu.hidden,
          text: menu.textContent,
          overflow: menu.scrollWidth - menu.clientWidth,
          themes: menu.querySelectorAll('[data-theme]').length,
        };
      })()`,
    );
    check('悬浮球菜单可展开', menuInfo.open === true);
    check(
      '悬浮球菜单含划词 / 字幕 / 设置',
      /划词翻译/.test(menuInfo.text) && /字幕翻译/.test(menuInfo.text) && /全部设置/.test(menuInfo.text),
    );
    check('悬浮球菜单无横向溢出', menuInfo.overflow <= 1, `overflow=${menuInfo.overflow}`);
    check('悬浮球菜单含 6 种译文主题', menuInfo.themes === 6, String(menuInfo.themes));

    await evaluate(
      pageCdp,
      `(() => {
        document.getElementById('qy-ui-widget').shadowRoot.querySelector('[data-theme="highlight"]').click();
        return true;
      })()`,
    );
    await waitFor(
      async () => evaluate(pageCdp, "document.documentElement.getAttribute('data-qy-theme') === 'highlight'"),
      { timeout: 6000, label: '菜单切换主题' },
    );
    check('悬浮球菜单可切换译文主题', true);
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { theme: 'underline' } } } })",
    );

    await sleep(400);
    const shotWidget = await pageCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-widget.png'), Buffer.from(shotWidget.data, 'base64'));

    await evaluate(
      pageCdp,
      `(() => {
        document.getElementById('qy-ui-widget').shadowRoot.querySelector('.qy-orb').click();
        return true;
      })()`,
    );
    await waitFor(
      async () => Number(await evaluate(pageCdp, 'document.querySelectorAll(".qy-tr").length')) === 0,
      { timeout: 15_000, label: '悬浮球还原' },
    );
    check('再次点击悬浮球还原页面', true);

    // 悬停：更多按钮只换状态色；球面只抬升加描边，不再整颗反色
    await pageCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' });
    await sleep(300);
    const idleFace = await evaluate(
      pageCdp,
      `(() => {
        const root = document.getElementById('qy-ui-widget').shadowRoot;
        const face = root.querySelector('.qy-orb__face');
        const m = root.querySelector('.qy-orb__more').getBoundingClientRect();
        const style = getComputedStyle(face);
        return {
          bg: style.backgroundImage,
          shadow: style.boxShadow,
          moreBg: getComputedStyle(root.querySelector('.qy-orb__more')).backgroundColor,
          more: { left: m.left, right: m.right, top: m.top, bottom: m.bottom },
        };
      })()`,
    );
    await pageCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (idleFace.more.left + idleFace.more.right) / 2, y: (idleFace.more.top + idleFace.more.bottom) / 2, button: 'none' });
    await sleep(300);
    const moreHover = await evaluate(
      pageCdp,
      `(() => {
        const root = document.getElementById('qy-ui-widget').shadowRoot;
        return {
          faceBg: getComputedStyle(root.querySelector('.qy-orb__face')).backgroundImage,
          moreBg: getComputedStyle(root.querySelector('.qy-orb__more')).backgroundColor,
        };
      })()`,
    );
    check('悬停更多按钮时球体不变色', moreHover.faceBg === idleFace.bg, moreHover.faceBg.slice(0, 60));
    check(
      '更多按钮悬停使用当前状态色',
      moreHover.moreBg !== idleFace.moreBg && /0, 84, 255/.test(moreHover.moreBg),
      moreHover.moreBg,
    );
    const orbRect = await evaluate(
      pageCdp,
      `(() => { const r = document.getElementById('qy-ui-widget').shadowRoot.querySelector('.qy-orb').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    await pageCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: orbRect.x, y: orbRect.y, button: 'none' });
    await sleep(300);
    const faceHover = await evaluate(
      pageCdp,
      `(() => {
        const face = document.getElementById('qy-ui-widget').shadowRoot.querySelector('.qy-orb__face');
        const style = getComputedStyle(face);
        return { bg: style.backgroundImage, shadow: style.boxShadow };
      })()`,
    );
    check(
      '悬停球面只抬升描边、不变色',
      faceHover.bg === idleFace.bg && faceHover.shadow !== idleFace.shadow,
      JSON.stringify(faceHover).slice(0, 120),
    );
    await pageCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' });

    await pageCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' });

    await pageCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' });
    await sleep(400);
    const shotIdle = await pageCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-widget-idle.png'), Buffer.from(shotIdle.data, 'base64'));

    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { widget: { enabled: false } } } } })",
    );
    await waitFor(
      async () => evaluate(pageCdp, "document.getElementById('qy-ui-widget')?.hidden === true"),
      { timeout: 6000, label: '悬浮球隐藏' },
    );
    check('设置可隐藏悬浮球', true);
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { widget: { enabled: true } } } } })",
    );
    await waitFor(
      async () => evaluate(pageCdp, "document.getElementById('qy-ui-widget')?.hidden === false"),
      { timeout: 6000, label: '悬浮球恢复' },
    );
    check('设置可恢复悬浮球', true);

    const subtitleToggle = await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'toggleSubtitle' } })",
    );
    check(
      'Alt+S 字幕开关指令生效',
      subtitleToggle?.ok === true && subtitleToggle?.data?.subtitle === true,
      JSON.stringify(subtitleToggle).slice(0, 120),
    );
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'toggleSubtitle' } })",
    );

    /* -------------------- 视频字幕（媒体时钟与滑动预译窗口） -------------------- */

    const subTabId = await evaluate(
      extCdp,
      `chrome.tabs.create({ url: 'http://127.0.0.1:${STATIC_PORT}/src/dev/subtitle-fixture.html', active: true }).then((tab) => tab.id)`,
    );
    const subTarget = await waitFor(
      async () =>
        (await getTargets()).find(
          (target) => target.type === 'page' && target.url.includes('subtitle-fixture.html'),
        ),
      { timeout: 15_000, label: '字幕 fixture target' },
    );
    const subCdp = await Cdp.connect(subTarget.webSocketDebuggerUrl);
    cdpClients.push(subCdp);
    await subCdp.send('Runtime.enable');
    await subCdp.send('Page.enable');
    await subCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1000,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await waitFor(() => evaluate(subCdp, 'document.readyState === "complete"'), {
      label: '字幕 fixture 加载',
    });
    await waitFor(
      async () =>
        (await evaluate(extCdp, "chrome.runtime.sendMessage({ type: 'QY_PAGE_STATUS', payload: {} })"))
          ?.ok,
      { timeout: 15_000, label: '字幕页内容脚本' },
    );
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'setSubtitle', value: true } })",
    );
    const subBrand = await waitFor(
      async () =>
        evaluate(
          subCdp,
          `(() => {
            const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
            const brand = root?.querySelector('.qy-sub-brand');
            return brand && !brand.hidden
              ? { text: brand.textContent.replace(/\\s+/g, ' ').trim() }
              : null;
          })()`,
        ),
      { timeout: 12_000, label: '字幕品牌标识' },
    );
    check('视频下方出现轻译字幕标识', /轻译字幕/.test(subBrand.text), subBrand.text);
    await waitFor(
      async () =>
        evaluate(
          subCdp,
          `document.getElementById('qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-brand__meta')?.textContent?.includes('已就绪')`,
        ),
      { timeout: 20_000, label: '当前播放窗口预翻译完成' },
    );
    const subState = await evaluate(
      subCdp,
      `(() => {
        const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
        return {
          meta: root.querySelector('.qy-sub-brand__meta')?.textContent || '',
          orig: root.querySelector('.qy-sub-orig')?.textContent || '',
          tr: root.querySelector('.qy-sub-tr')?.textContent || '',
          brandName: root.querySelector('.qy-sub-brand__name')?.textContent || '',
          nativeHidden: document.documentElement.classList.contains('qy-sub-native-hide'),
          trVisible: (() => { const el = root.querySelector('.qy-sub-tr'); if (!el) return false; const rect = el.getBoundingClientRect(); return rect.height > 0 && getComputedStyle(el).visibility !== 'hidden'; })(),
          trackMode: (() => { const video = document.querySelector('video'); return video?.textTracks?.[0]?.mode || 'none'; })(),
        };
      })()`,
    );
    check(
      '播放窗口内字幕提前完成翻译',
      subState.meta.includes('已就绪') && subState.meta.includes('3'),
      subState.meta,
    );
    check(
      '字幕原文与译文同帧渲染',
      subState.orig.includes('Hello there') && subState.tr.includes('译：'),
      JSON.stringify(subState).slice(0, 160),
    );
    check('字幕标识显示品牌名', subState.brandName === '轻译字幕', subState.brandName);
    check('开启字幕时隐藏平台原生字幕', subState.nativeHidden === true);
    check('字幕译文行实际可见（未被控件遮挡）', subState.trVisible === true);
    check('原生字幕轨道保持可恢复（未被禁用）', subState.trackMode !== 'disabled', subState.trackMode);
    const subShot = await subCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-subtitle.png'), Buffer.from(subShot.data, 'base64'));
    const subPop = await evaluate(
      subCdp,
      `(() => {
        const root = document.getElementById('qy-ui-subtitle').shadowRoot;
        root.querySelector('.qy-sub-brand__chip').click();
        const pop = root.querySelector('.qy-sub-pop');
        return { open: !pop.hidden, text: pop.textContent, overflow: pop.getBoundingClientRect().right - innerWidth };
      })()`,
    );
    check(
      '字幕标识可展开设置气泡',
      subPop.open === true && /双语对照/.test(subPop.text) && subPop.overflow <= 1,
      JSON.stringify(subPop).slice(0, 120),
    );
    await evaluate(
      subCdp,
      `(() => { document.getElementById('qy-ui-subtitle').shadowRoot.querySelector('.qy-sub-bilingual').click(); return true; })()`,
    );
    await waitFor(
      async () =>
        evaluate(
          subCdp,
          `document.getElementById('qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-orig')?.hidden === true`,
        ),
      { timeout: 4000, label: '字幕仅译文切换' },
    );
    check('字幕气泡可切换仅译文', true);
    await evaluate(subCdp, `(() => {
      const video = document.querySelector('video');
      const track = video.textTracks[0];
      for (const cue of [...track.cues]) track.removeCue(cue);
      for (let index = 0; index < 1205; index++) track.addCue(new VTTCue(index * 3, index * 3 + 2, 'Long timeline cue ' + index));
      // Native media state is shared with the extension's isolated world;
      // a page-world own-property override would only change this test's view.
      video.currentTime = 3000.25;
      video.dispatchEvent(new Event('seeking'));
    })()`);
    try {
      await waitFor(() => evaluate(subCdp, `(() => {
        const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
        return !root?.querySelector('.qy-sub-lines')?.hidden &&
          root?.querySelector('.qy-sub-tr')?.textContent === '译：Long timeline cue 1000';
      })()`), { label: '真实扩展跳转到1205句时间轴的第1001句' });
    } catch (error) {
      console.error('Long timeline state:', await evaluate(subCdp, `(() => {
        const video = document.querySelector('video');
        const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
        return {
          time: video?.currentTime,
          tracks: [...(video?.textTracks || [])].map(track => ({ mode: track.mode, count: track.cues?.length })),
          meta: root?.querySelector('.qy-sub-brand__meta')?.textContent,
          hidden: root?.querySelector('.qy-sub-lines')?.hidden,
          source: root?.querySelector('.qy-sub-orig')?.textContent,
          translation: root?.querySelector('.qy-sub-tr')?.textContent,
        };
      })()`));
      throw error;
    }
    check('长时间轴跳转不受旧800句限制', true);
    await evaluate(subCdp, `(() => {
      const track = document.querySelector('video').textTracks[0];
      track.cues[1000].text = 'Corrected long timeline cue 1000';
    })()`);
    await waitFor(() => evaluate(subCdp, `(() => {
      const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
      return !root?.querySelector('.qy-sub-lines')?.hidden &&
        root?.querySelector('.qy-sub-orig')?.textContent === 'Corrected long timeline cue 1000' &&
        root?.querySelector('.qy-sub-tr')?.textContent === '译：Corrected long timeline cue 1000';
    })()`), { label: '非末条原生cue原地修改文本后刷新原译文' });
    check('原生轨道数量和末条不变时当前句文本修订仍刷新', true);
    await evaluate(subCdp, `(() => {
      const cue = document.querySelector('video').textTracks[0].cues[1000];
      cue.startTime = 3001;
      cue.endTime = 3001.75;
    })()`);
    await waitFor(() => evaluate(subCdp, `(() => {
      const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
      return root?.querySelector('.qy-sub-lines')?.hidden && !document.querySelector('[data-qy-sub-player]');
    })()`), { label: '非末条原生cue移出当前时间后清除字幕并恢复原生CC' });
    const nativeCueRestoredOnSeek = await evaluate(subCdp, `(() => {
      const video = document.querySelector('video');
      const cue = video.textTracks[0].cues[1000];
      cue.startTime = 3000;
      cue.endTime = 3002;
      video.dispatchEvent(new Event('seeking'));
      const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
      return !root?.querySelector('.qy-sub-lines')?.hidden &&
        root?.querySelector('.qy-sub-tr')?.textContent === '译：Corrected long timeline cue 1000' &&
        Boolean(document.querySelector('[data-qy-sub-player]'));
    })()`);
    check('原生cue时间修订形成间隙后清除旧句且seek立即同步恢复', nativeCueRestoredOnSeek);
    const nativeCueClearedOnTrackChange = await evaluate(subCdp, `(() => {
      const video = document.querySelector('video');
      const track = video.textTracks[0];
      track.removeCue(track.cues[1000]);
      track.addCue(new VTTCue(3000, 3002, 'Replacement long timeline cue 1000'));
      video.textTracks.dispatchEvent(new Event('change'));
      const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
      const lines = root?.querySelector('.qy-sub-lines');
      const orig = root?.querySelector('.qy-sub-orig')?.textContent || '';
      const tr = root?.querySelector('.qy-sub-tr')?.textContent || '';
      // 旧句必须同步失效：要么整行隐藏，要么不再展示旧原文/旧译文。
      const staleGone = lines?.hidden === true ||
        (!orig.includes('Corrected long timeline cue 1000') && !tr.includes('Corrected long timeline cue 1000'));
      return track.cues.length === 1205 && track.cues[1204].text === 'Long timeline cue 1204' && staleGone;
    })()`);
    await waitFor(() => evaluate(subCdp, `(() => {
      const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
      return !root?.querySelector('.qy-sub-lines')?.hidden &&
        root?.querySelector('.qy-sub-orig')?.textContent === 'Replacement long timeline cue 1000' &&
        root?.querySelector('.qy-sub-tr')?.textContent === '译：Replacement long timeline cue 1000';
    })()`), { label: '非末条原生cue等量替换后刷新原译文' });
    check('原生cue等量替换时trackchange立即清掉旧句', nativeCueClearedOnTrackChange);
    await evaluate(subCdp, `(() => {
      const video = document.querySelector('video');
      for (const cue of [...video.textTracks[0].cues]) video.textTracks[0].removeCue(cue);
    })()`);
    await waitFor(() => evaluate(subCdp,
      "document.getElementById('qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-lines')?.hidden && !document.querySelector('[data-qy-sub-player]')"),
    { label: '清空原生轨道后清除旧字幕' });
    check('清空字幕轨道后不残留旧译文', true);
    await evaluate(subCdp, `(() => {
      const oldStage = document.querySelector('.stage');
      const stage = document.createElement('div'); stage.className = 'stage';
      const video = document.createElement('video'); stage.append(video);
      const track = video.addTextTrack('subtitles', 'Replacement', 'en'); track.mode = 'showing';
      track.addCue(new VTTCue(0, 5, 'Replacement video caption.'));
      oldStage.replaceWith(stage);
    })()`);
    await waitFor(() => evaluate(subCdp, `(() => {
      const host = document.getElementById('qy-ui-subtitle');
      const root = host?.shadowRoot;
      return host?.parentElement === document.querySelector('.stage') &&
        !root?.querySelector('.qy-sub-lines')?.hidden &&
        root?.querySelector('.qy-sub-tr')?.textContent === '译：Replacement video caption.';
    })()`), { label: '真实扩展在播放器节点替换后重新挂载' });
    check('整套播放器替换后字幕自动重新挂载', true);
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'setSubtitle', value: false } })",
    );
    await waitFor(
      async () =>
        evaluate(
          subCdp,
          `!document.getElementById('qy-ui-subtitle') && !document.documentElement.classList.contains('qy-sub-native-hide')`,
        ),
      { timeout: 6000, label: '字幕关闭清理' },
    );
    check('关闭字幕后清理注入节点与样式', true);
    await evaluate(extCdp, `chrome.tabs.remove(${subTabId}).catch(() => {})`);
    await evaluate(extCdp, `chrome.tabs.update(${tabId}, { active: true }).catch(() => {})`);
    await sleep(300);

    /* -------------------- 字幕：页面世界桥（YouTube 路线） -------------------- */

    await evaluate(extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { subtitle: { bilingual: true } } } } })");
    const { tabId: ytTabId, cdp: ytCdp } = await openPlatformFixture(
      extCdp, 'youtube-fixture.html', 'qy-fixture');
    await ytCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1000,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await waitFor(() => evaluate(ytCdp, 'document.readyState === "complete"'), {
      label: 'YouTube fixture 加载',
    });
    await waitFor(
      async () =>
        (await evaluate(extCdp, "chrome.runtime.sendMessage({ type: 'QY_PAGE_STATUS', payload: {} })"))
          ?.ok,
      { timeout: 15_000, label: 'YouTube fixture 内容脚本' },
    );
    await evaluate(ytCdp, `window.qyBridgeMessages = []; window.addEventListener('message', event => {
      if (event.data?.source === 'qingyi-page') window.qyBridgeMessages.push(event.data);
    });`);
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'setSubtitle', value: true } })",
    );
    try {
      await waitFor(
        async () => evaluate(ytCdp,
          `document.getElementById('qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-brand__meta')?.textContent?.includes('已就绪')`),
        { timeout: 25_000, label: 'YouTube 路线播放窗口预翻译' },
      );
    } catch (error) {
      console.error('YouTube bridge state:', JSON.stringify(await evaluate(ytCdp, `({
        url: location.href, bridge: window.__QY_PAGE_BRIDGE__,
        response: window.ytInitialPlayerResponse,
        meta: document.getElementById('qy-ui-subtitle')?.shadowRoot?.textContent,
        messages: window.qyBridgeMessages,
      })`)));
      throw error;
    }
    const ytState = await evaluate(
      ytCdp,
      `(() => {
        const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
        const brandEl = root.querySelector('.qy-sub-brand');
        const bar = document.querySelector('.ytp-chrome-bottom')?.getBoundingClientRect();
        const control = document.getElementById('qy-ui-sub-control');
        const controlRect = control?.getBoundingClientRect();
        const chip = controlRect || brandEl?.getBoundingClientRect();
        return {
          meta: root.querySelector('.qy-sub-brand__meta')?.textContent || '',
          orig: root.querySelector('.qy-sub-orig')?.textContent || '',
          tr: root.querySelector('.qy-sub-tr')?.textContent || '',
          brand: root.querySelector('.qy-sub-brand__name')?.textContent || '',
          inbar: Boolean(
            bar && chip && chip.top >= bar.top - 1 && chip.bottom <= bar.bottom + 1,
          ),
          inbarFlag: brandEl?.dataset.inbar || '',
          controlParent: control?.parentElement?.className || '',
          controlVisible: Boolean(control && !control.hidden),
        };
      })()`,
    );
    check('YouTube 路线经页面桥读取并预译字幕', ytState.meta.includes('3'), ytState.meta);
    check(
      'YouTube 路线原文来自页面桥 timedtext',
      ytState.orig.includes('page bridge'),
      ytState.orig.slice(0, 60),
    );
    check('YouTube 路线译文与原文同帧', ytState.tr.includes('译：'), ytState.tr.slice(0, 60));
    const ytContextRequest = providerLog.subtitleRequests.find(request => request.items.some(item => item.t === 'This cue came through the page bridge.'));
    const ytContextItem = ytContextRequest?.items.find(item => item.t === 'This cue came through the page bridge.');
    check('字幕前后文经页面到后台真实链路到达供应商且仅当前段为翻译目标',
      ytContextItem?.context?.before?.length === 0 &&
      ytContextItem?.context?.after?.[0] === 'YouTube captions are now preloaded before playback.' &&
      ytContextItem?.context?.after?.[1] === 'The translation should appear in the same frame.' &&
      ytContextRequest.system.includes('natural target-language word order') &&
      ytContextRequest.system.includes('Translate only each item'), JSON.stringify(ytContextItem));
    check('YouTube 路线显示轻译字幕标识', ytState.brand === '轻译字幕', ytState.brand);
    check(
      '轻译字幕按钮是控制栏的真实子元素',
      ytState.controlVisible === true &&
        ytState.controlParent.includes('ytp-right-controls') &&
        ytState.inbar === true,
      JSON.stringify({
        inbar: ytState.inbar,
        flag: ytState.inbarFlag,
        parent: ytState.controlParent,
      }),
    );
    const ytControl = await evaluate(ytCdp, `(${subtitleControlAppearance})()`);
    check('YouTube 字幕按钮与SVG均为26px且居中适配控制栏', ytControl.width === 26 && ytControl.height === 26 && ytControl.svgWidth === 26 && ytControl.svgHeight === 26 && ytControl.height <= ytControl.barHeight && Math.abs(ytControl.centerDelta) < 1, JSON.stringify(ytControl));
    check('YouTube 字幕按钮无CSS边框且圆角按外尺寸缩放', controlBox(ytControl, 26), JSON.stringify(ytControl));
    check('YouTube 字幕SVG外框2.4描边/6.4圆角且字形1.6描边', whiteControlFrame(ytControl), JSON.stringify(ytControl));
    check('YouTube 字幕按钮透明且保持扁平无阴影渐变', ytControl.background === 'rgba(0, 0, 0, 0)' && ytControl.backgroundImage === 'none' && ytControl.boxShadow === 'none' && ytControl.filter === 'none', JSON.stringify(ytControl));
    check('YouTube 字幕菜单按钮保持白框；开启态为白底黑字形', whiteControlFrame(ytControl, true) && controlBox(ytControl, 26) && ytControl.enabled && ytControl.pressed === null && ytControl.expanded === 'false' && ytControl.haspopup === 'dialog' && ytControl.controls === 'qy-sub-control-menu' && ytControl.frameFill === 'rgb(255, 255, 255)' && ytControl.title === '轻译字幕菜单，字幕翻译已开启', JSON.stringify(ytControl));
    await evaluate(ytCdp, `document.getElementById('qy-ui-sub-control').shadowRoot.querySelector('button').click()`);
    const ytMenuOpen = await waitFor(async () => {
      const value = await evaluate(ytCdp, `(${subtitleControlAppearance})()`);
      return value.expanded === 'true' && value.subtitleHostPresent && value.menuHidden === false && value.menuRole === 'dialog' && value.menuSwitchChecked === 'true' && value.enabled && value.pressed === null && value;
    }, { label: 'YouTube 控件点击打开菜单且字幕状态不变' });
    const ytAfterMenuOpen = await evaluate(ytCdp, `({ orig: document.getElementById('qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-orig')?.textContent || '', tr: document.getElementById('qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-tr')?.textContent || '' })`);
    check('YouTube 点击只打开字幕菜单，不改变已显示字幕', ytMenuOpen.enabled && ytAfterMenuOpen.orig === ytState.orig && ytAfterMenuOpen.tr === ytState.tr, JSON.stringify({ control: ytMenuOpen, subtitles: ytAfterMenuOpen }));
    await evaluate(ytCdp, `document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,composed:true}))`);
    const ytMenuDismissed = await waitFor(async () => {
      const value = await evaluate(ytCdp, `(${subtitleControlAppearance})()`);
      return value.expanded === 'false' && value.subtitleHostPresent && value.enabled && value;
    }, { label: 'YouTube 外部点击关闭菜单但保留字幕host' });
    check('YouTube 外部点击仅关闭菜单，字幕与host仍保留', ytMenuDismissed.menuHidden === true && ytMenuDismissed.enabled && ytMenuDismissed.subtitleHostPresent, JSON.stringify(ytMenuDismissed));
    await evaluate(ytCdp, `document.getElementById('qy-ui-sub-control').shadowRoot.querySelector('button').click()`);
    await waitFor(() => evaluate(ytCdp, `document.getElementById('qy-ui-subtitle')?.shadowRoot?.querySelector('#qy-sub-control-menu')?.hidden === false`), { label: 'YouTube 重开字幕菜单' });
    await evaluate(ytCdp, `document.getElementById('qy-ui-subtitle').shadowRoot.querySelector('#qy-sub-control-menu .qy-sub-enabled').click()`);
    const ytControlOff = await waitFor(async () => {
      const value = await evaluate(ytCdp, `(${subtitleControlAppearance})()`);
      return value.hostPresent && !value.enabled && value.pressed === null && value.expanded === 'false' && value.title === '轻译字幕菜单，字幕翻译已关闭' && value.frameFill === 'rgba(0, 0, 0, 0)' && !value.subtitleHostPresent && value;
    }, { label: 'YouTube 菜单开关关闭字幕并清理字幕host，控件保留' });
    check('YouTube 菜单关闭字幕后白框透明控件保留、字幕host按stop清理', whiteControlFrame(ytControlOff, false) && controlBox(ytControlOff, 26) && ytControlOff.frameFill === 'rgba(0, 0, 0, 0)' && ytControlOff.expanded === 'false', JSON.stringify(ytControlOff));
    await evaluate(ytCdp, `document.getElementById('qy-ui-sub-control').shadowRoot.querySelector('button').click()`);
    const ytDisabledMenu = await waitFor(async () => {
      const value = await evaluate(ytCdp, `(${subtitleControlAppearance})()`);
      return value.expanded === 'true' && value.subtitleHostPresent && value.menuHidden === false && value.menuSwitchChecked === 'false' && !value.enabled && value;
    }, { label: 'YouTube 关闭态控件仍可打开菜单' });
    check('YouTube 关闭态菜单开关反映关闭状态且无aria-pressed', ytDisabledMenu.pressed === null && ytDisabledMenu.menuSwitchChecked === 'false', JSON.stringify(ytDisabledMenu));
    await evaluate(ytCdp, `document.getElementById('qy-ui-subtitle').shadowRoot.querySelector('#qy-sub-control-menu .qy-sub-enabled').click()`);
    const ytControlOn = await waitFor(async () => {
      const value = await evaluate(ytCdp, `(${subtitleControlAppearance})()`);
      return value.enabled && value.pressed === null && value.expanded === 'false' && value.frameFill === 'rgb(255, 255, 255)' && value.title === '轻译字幕菜单，字幕翻译已开启' && value;
    }, { label: 'YouTube 菜单开关恢复字幕' });
    check('YouTube 再次开启为白底黑字形且字幕host恢复', whiteControlFrame(ytControlOn, true) && controlBox(ytControlOn, 26) && ytControlOn.subtitleHostPresent && ytControlOn.backgroundImage === 'none' && ytControlOn.boxShadow === 'none' && ytControlOn.filter === 'none', JSON.stringify(ytControlOn));
    const hiddenWithBar = await evaluate(
      ytCdp,
      `(() => {
        const bar = document.querySelector('.ytp-chrome-bottom');
        const control = document.getElementById('qy-ui-sub-control');
        bar.style.display = 'none';
        const hiddenHeight = control.getBoundingClientRect().height;
        bar.style.display = '';
        return hiddenHeight;
      })()`,
    );
    check('控制栏隐藏时标识一起隐藏', hiddenWithBar === 0, String(hiddenWithBar));
    const ytShot = await ytCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-subtitle-youtube.png'), Buffer.from(ytShot.data, 'base64'));
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'setSubtitle', value: false } })",
    );
    await evaluate(extCdp, `chrome.tabs.remove(${ytTabId}).catch(() => {})`);
    await evaluate(extCdp, `chrome.tabs.update(${tabId}, { active: true }).catch(() => {})`);
    await sleep(300);

    /* -------------------- 字幕：B 站页面桥、选轨与关闭 -------------------- */

    await evaluate(extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { subtitle: { bilingual: true } } } } })");
    const { tabId: biliTabId, cdp: biliCdp } = await openPlatformFixture(
      extCdp, 'bilibili-fixture.html', 'qy-bilibili-fixture', 'bilibili');
    await biliCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1000, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await waitFor(() => evaluate(biliCdp, 'document.readyState === "complete"'), { label: 'B 站 fixture 加载' });
    await waitFor(async () => (await evaluate(extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_STATUS', payload: {} })"))?.ok,
    { label: 'B 站 fixture 内容脚本' });
    await evaluate(extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'setSubtitle', value: true } })");
    const biliRead = `(() => {
      const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
      return { orig: root?.querySelector('.qy-sub-orig')?.textContent || '',
        tr: root?.querySelector('.qy-sub-tr')?.textContent || '',
        hidden: root?.querySelector('.qy-sub-lines')?.hidden,
        origHidden: root?.querySelector('.qy-sub-orig')?.hidden,
        nativeHidden: document.querySelector('.bpx-player-container')?.classList.contains('qy-sub-native-hide'),
        controlParent: document.getElementById('qy-ui-sub-control')?.parentElement?.className || '' };
    })()`;
    const biliEnglish = await waitFor(async () => {
      const value = await evaluate(biliCdp, biliRead);
      return value.orig.includes('English captions') && value.tr.includes('译：') && !value.hidden && value;
    }, { label: 'B 站英文字幕时间轴' });
    check('B 站页面桥字幕双语同帧显示', !biliEnglish.origHidden && biliEnglish.nativeHidden, JSON.stringify(biliEnglish));
    check('B 站字幕按钮嵌入原生控制栏', biliEnglish.controlParent.includes('bpx-player-control-bottom-right'), biliEnglish.controlParent);
    const biliControlRead = `(${subtitleControlAppearance})()`;
    const biliFlat = await evaluate(biliCdp, biliControlRead);
    check('B 站字幕按钮上移5px且为透明扁平样式', Math.abs(biliFlat.centerDelta + 5) < 1 && biliFlat.background === 'rgba(0, 0, 0, 0)' && biliFlat.backgroundImage === 'none' && biliFlat.boxShadow === 'none' && biliFlat.filter === 'none', JSON.stringify(biliFlat));
    check('B 站字幕按钮与SVG均为22px且与近邻原生控件一致', biliFlat.width === 22 && biliFlat.height === 22 && biliFlat.width === biliFlat.nativeWidth && biliFlat.height === biliFlat.nativeHeight && biliFlat.hostWidth === 36 && biliFlat.svgWidth === 22 && biliFlat.svgHeight === 22, JSON.stringify(biliFlat));
    check('B 站字幕按钮无CSS边框且圆角按外尺寸缩放', controlBox(biliFlat, 22), JSON.stringify(biliFlat));
    check('B 站字幕SVG外框2.4描边/6.4圆角且字形1.6描边', whiteControlFrame(biliFlat), JSON.stringify(biliFlat));
    check('B 站字幕菜单按钮开启时白框、黑字形、白填充且无aria-pressed', whiteControlFrame(biliFlat, true) && biliFlat.enabled && biliFlat.pressed === null && biliFlat.expanded === 'false' && biliFlat.haspopup === 'dialog' && biliFlat.controls === 'qy-sub-control-menu' && biliFlat.frameFill === 'rgb(255, 255, 255)' && biliFlat.title === '轻译字幕菜单，字幕翻译已开启', JSON.stringify(biliFlat));
    await evaluate(biliCdp, `document.getElementById('qy-ui-sub-control').shadowRoot.querySelector('button').click()`);
    const biliMenuOpen = await waitFor(async () => {
      const value = await evaluate(biliCdp, biliControlRead);
      return value.expanded === 'true' && value.subtitleHostPresent && value.menuHidden === false && value.menuRole === 'dialog' && value.menuSwitchChecked === 'true' && value.enabled && value.pressed === null && value;
    }, { label: 'B 站控件点击打开菜单且字幕状态不变' });
    check('B 站字幕按钮点击仅开菜单，原字幕轨道仍显示', biliMenuOpen.enabled && !(await evaluate(biliCdp, biliRead)).hidden, JSON.stringify(biliMenuOpen));
    await evaluate(biliCdp, `document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,composed:true}))`);
    const biliMenuDismissed = await waitFor(async () => {
      const value = await evaluate(biliCdp, biliControlRead);
      return value.expanded === 'false' && value.subtitleHostPresent && value.enabled && value;
    }, { label: 'B 站外部点击关闭菜单但保留字幕host' });
    check('B 站外部点击仅关闭菜单，字幕与host仍保留', biliMenuDismissed.menuHidden === true && biliMenuDismissed.enabled && biliMenuDismissed.subtitleHostPresent, JSON.stringify(biliMenuDismissed));
    await evaluate(biliCdp, `document.getElementById('qy-ui-sub-control').shadowRoot.querySelector('button').click()`);
    await waitFor(() => evaluate(biliCdp, `document.getElementById('qy-ui-subtitle')?.shadowRoot?.querySelector('#qy-sub-control-menu')?.hidden === false`), { label: 'B 站重开字幕菜单' });
    await evaluate(biliCdp, `document.getElementById('qy-ui-subtitle').shadowRoot.querySelector('#qy-sub-control-menu .qy-sub-enabled').click()`);
    const biliControlOff = await waitFor(async () => {
      const value = await evaluate(biliCdp, biliControlRead);
      return value.hostPresent && !value.enabled && value.pressed === null && value.expanded === 'false' && value.title === '轻译字幕菜单，字幕翻译已关闭' && value.frameFill === 'rgba(0, 0, 0, 0)' && !value.subtitleHostPresent && value;
    }, { label: 'B 站菜单开关关闭字幕并清理字幕host，控件保留' });
    check('B 站菜单关闭字幕后白框透明控件保留、字幕host按stop清理', whiteControlFrame(biliControlOff, false) && controlBox(biliControlOff, 22) && biliControlOff.frameFill === 'rgba(0, 0, 0, 0)' && biliControlOff.expanded === 'false', JSON.stringify(biliControlOff));
    await evaluate(biliCdp, `document.getElementById('qy-ui-sub-control').shadowRoot.querySelector('button').click()`);
    const biliDisabledMenu = await waitFor(async () => {
      const value = await evaluate(biliCdp, biliControlRead);
      return value.expanded === 'true' && value.subtitleHostPresent && value.menuHidden === false && value.menuSwitchChecked === 'false' && !value.enabled && value;
    }, { label: 'B 站关闭态控件仍可打开菜单' });
    check('B 站关闭态菜单开关反映关闭状态且无aria-pressed', biliDisabledMenu.pressed === null && biliDisabledMenu.menuSwitchChecked === 'false', JSON.stringify(biliDisabledMenu));
    await evaluate(biliCdp, `document.getElementById('qy-ui-subtitle').shadowRoot.querySelector('#qy-sub-control-menu .qy-sub-enabled').click()`);
    const biliControlOn = await waitFor(async () => {
      const value = await evaluate(biliCdp, biliControlRead);
      return value.enabled && value.pressed === null && value.expanded === 'false' && value.frameFill === 'rgb(255, 255, 255)' && value.title === '轻译字幕菜单，字幕翻译已开启' && value;
    }, { label: 'B 站菜单开关恢复字幕' });
    check('B 站再次开启为白底黑字形且字幕host恢复', whiteControlFrame(biliControlOn, true) && controlBox(biliControlOn, 22) && biliControlOn.subtitleHostPresent && biliControlOn.backgroundImage === 'none' && biliControlOn.boxShadow === 'none' && biliControlOn.filter === 'none', JSON.stringify(biliControlOn));
    const biliShot = await biliCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-subtitle-bilibili.png'), Buffer.from(biliShot.data, 'base64'));
    await evaluate(biliCdp, `(() => {
      const mount = document.querySelector('.bpx-player-control-bottom-right');
      Object.assign(mount.style, { display: 'block', lineHeight: '40px', textAlign: 'right', transform: 'scale(.85)', transformOrigin: 'right center' });
      Object.assign(mount.querySelector('.bpx-player-ctrl-btn').style, { display: 'inline-block', verticalAlign: 'middle' });
    })()`);
    const biliInline = await waitFor(async () => { const value = await evaluate(biliCdp, biliControlRead); return Math.abs(value.centerDelta + 5 * .85) < .2 && value; }, { label: 'B 站行内及缩放控制栏保留上移5px' });
    check('B 站行内布局及缩放后保留5px本地偏移', Math.abs(biliInline.centerDelta + 5 * .85) < .2, JSON.stringify(biliInline));
    check('B 站缩放后字幕按钮与原生控件尺寸仍一致', Math.abs(biliInline.width - biliInline.nativeWidth) < .1 && Math.abs(biliInline.height - biliInline.nativeHeight) < .1, JSON.stringify(biliInline));
    const biliInlineShot = await biliCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-subtitle-bilibili-inline-scaled.png'), Buffer.from(biliInlineShot.data, 'base64'));
    await evaluate(biliCdp, "window.selectFixtureTrack('de')");
    const biliGerman = await waitFor(async () => {
      const value = await evaluate(biliCdp, biliRead);
      return value.orig.includes('Deutsche Untertitel') && value.tr.includes('Deutsche Untertitel') && !value.hidden && value;
    }, { label: 'B 站切换字幕语言' });
    check('B 站切换语言后无旧轨译文', !biliGerman.tr.includes('English captions'), biliGerman.tr);
    await evaluate(biliCdp, "window.selectFixtureTrack('off')");
    await waitFor(async () => {
      const value = await evaluate(biliCdp, biliRead);
      return value.hidden === true && value.nativeHidden === false;
    }, { label: 'B 站关闭原生 CC' });
    check('B 站关闭 CC 后清字幕并恢复原生显示', true);
    await evaluate(extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'setSubtitle', value: false } })");
    await waitFor(() => evaluate(biliCdp,
      "!document.getElementById('qy-ui-subtitle') && document.getElementById('qy-ui-sub-control')?.shadowRoot.querySelector('button')?.getAttribute('aria-expanded') === 'false' && document.getElementById('qy-ui-sub-control')?.shadowRoot.querySelector('button')?.getAttribute('aria-pressed') === null && document.getElementById('qy-ui-sub-control')?.shadowRoot.querySelector('button')?.dataset.on === '0' && !document.querySelector('[data-qy-sub-player]')"),
    { label: 'B 站关闭清理并保留入口' });
    check('B 站关闭后清理字幕与隐藏标记并保留关闭态按钮', true);
    await evaluate(extCdp, `chrome.tabs.remove(${biliTabId}).catch(() => {})`);
    await evaluate(extCdp, `chrome.tabs.update(${tabId}, { active: true }).catch(() => {})`);

    /* -------------------- 字幕：ASR 完整句候选到真实 provider 请求 -------------------- */

    const sentenceFragments = ['When the engineer', 'who designed the bridge', 'reviewed the measurements,',
      'she realized that', 'the foundations needed', 'additional support.'];
    const sentenceFixture = { events: [...sentenceFragments, 'The next sentence stays separate.'].map((text, index) => ({
      tStartMs: index * 1500, dDurationMs: 1500, segs: [{ utf8: text }],
    })) };
    const { tabId: sentenceTabId, cdp: sentenceCdp } = await openPlatformFixture(
      extCdp, 'youtube-fixture.html', 'qy-sentence-fixture', 'youtube', sentenceFixture);
    await waitFor(() => evaluate(sentenceCdp, 'document.readyState === "complete"'), { label: 'ASR fixture 加载' });
    await waitFor(async () => (await evaluate(extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_STATUS', payload: {} })"))?.ok,
    { label: 'ASR fixture 内容脚本' });
    await evaluate(extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'setSubtitle', value: true } })");
    const sentenceRequest = await waitFor(() => providerLog.subtitleRequests.find(request =>
      request.items.some(item => item.t === sentenceFragments[0])), { label: '完整句候选抵达供应商' });
    const sentenceItem = sentenceRequest.items.find(item => item.t === sentenceFragments[0]);
    const candidate = sentenceItem?.context?.sentence;
    check('真实供应商收到六片完整句候选且排除下一句',
      JSON.stringify(candidate?.segments) === JSON.stringify(sentenceFragments) && candidate?.focus === 0 &&
      candidate?.startOpen === false && candidate?.endOpen === false, JSON.stringify(sentenceItem));
    check('完整句参考超过两片且邻句上下文最多两片', candidate?.segments?.length === 6 &&
      sentenceItem?.context?.before?.length === 0 &&
      JSON.stringify(sentenceItem?.context?.after) === JSON.stringify(sentenceFragments.slice(1, 3)), JSON.stringify(sentenceItem));
    check('首次 cue 按原片段请求且保留句子参考', sentenceRequest.items.length === 1 &&
      sentenceRequest.items[0].t === sentenceFragments[0] && sentenceRequest.system.includes('context.sentence') &&
      sentenceRequest.system.includes('Translate only each item'), JSON.stringify(sentenceRequest));
    check('字幕请求不携带语义份额和整句归属协议',
      !/placement|semantic information share|parts\[\]/i.test(sentenceRequest.system) &&
      !JSON.stringify(sentenceRequest.items).includes('placement'), JSON.stringify(sentenceRequest));
    await waitFor(() => evaluate(sentenceCdp, `(() => {
      const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
      return root?.querySelector('.qy-sub-orig')?.textContent === ${JSON.stringify(sentenceFragments[0])} &&
        root?.querySelector('.qy-sub-tr')?.textContent === ${JSON.stringify('译：' + sentenceFragments[0])};
    })()`), { label: '首片直接显示自己的译文' });
    check('首片收到普通 t 即显示译文，无需整句结果', true);
    await evaluate(extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'setSubtitle', value: false } })");
    await evaluate(extCdp, `chrome.tabs.remove(${sentenceTabId}).catch(() => {})`);
    await evaluate(extCdp, `chrome.tabs.update(${tabId}, { active: true }).catch(() => {})`);
    await sleep(300);

    /* -------------------- 字幕：实时兜底 + 原生字幕保护 -------------------- */

    const { tabId: liveTabId, cdp: liveCdp } = await openPlatformFixture(
      extCdp, 'youtube-live-fixture.html', 'qy-live-fixture');
    await liveCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1000,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await waitFor(() => evaluate(liveCdp, 'document.readyState === "complete"'), {
      label: '实时字幕 fixture 加载',
    });
    await waitFor(
      async () =>
        (await evaluate(extCdp, "chrome.runtime.sendMessage({ type: 'QY_PAGE_STATUS', payload: {} })"))
          ?.ok,
      { timeout: 15_000, label: '实时字幕 fixture 内容脚本' },
    );
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'setSubtitle', value: true } })",
    );
    await waitFor(
      async () =>
        evaluate(
          liveCdp,
          `document.getElementById('qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-brand')?.dataset.mode === 'live'`,
        ),
      { timeout: 20_000, label: '字幕进入实时兜底' },
    );
    const beforeNative = await evaluate(
      liveCdp,
      "document.documentElement.classList.contains('qy-sub-native-hide')",
    );
    check('没有可译字幕时不隐藏原生字幕', beforeNative === false);

    await evaluate(
      liveCdp,
      `(() => {
        const host = document.querySelector('.ytp-caption-window-container');
        host.innerHTML = '<div class="caption-window"><span class="ytp-caption-segment">Live caption line one.</span></div>';
        return true;
      })()`,
    );
    await waitFor(
      async () =>
        evaluate(
          liveCdp,
          `document.getElementById('qy-ui-subtitle')?.shadowRoot?.querySelector('.qy-sub-tr')?.textContent?.includes('译：')`,
        ),
      { timeout: 20_000, label: '实时字幕翻译' },
    );
    const liveState = await evaluate(
      liveCdp,
      `(() => {
        const root = document.getElementById('qy-ui-subtitle')?.shadowRoot;
        return {
          orig: root.querySelector('.qy-sub-orig')?.textContent || '',
          tr: root.querySelector('.qy-sub-tr')?.textContent || '',
          nativeHidden: document.documentElement.classList.contains('qy-sub-native-hide'),
        };
      })()`,
    );
    check('实时兜底读取原生 CC 并翻译', liveState.orig.includes('Live caption') && liveState.tr.includes('译：'), JSON.stringify(liveState).slice(0, 120));
    check('译文就绪后才隐藏原生字幕', liveState.nativeHidden === true);

    await evaluate(
      liveCdp,
      `(() => { document.querySelector('.ytp-caption-window-container').innerHTML = ''; return true; })()`,
    );
    await waitFor(
      async () =>
        evaluate(
          liveCdp,
          "document.documentElement.classList.contains('qy-sub-native-hide') === false",
        ),
      { timeout: 6000, label: '原生字幕恢复' },
    );
    check('字幕间隙恢复原生字幕', true);
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'setSubtitle', value: false } })",
    );
    await evaluate(extCdp, `chrome.tabs.remove(${liveTabId}).catch(() => {})`);
    await evaluate(extCdp, `chrome.tabs.update(${tabId}, { active: true }).catch(() => {})`);
    await sleep(300);

    /* -------------------- 划词 -------------------- */

    await evaluate(
      pageCdp,
      `(() => {
        const paragraph = document.querySelector('main p');
        const range = document.createRange();
        range.selectNodeContents(paragraph);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 400, clientY: 300 }));
        return true;
      })()`,
    );
    const selectionHost = await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `(() => {
            const root = document.getElementById('qy-ui-selection')?.shadowRoot;
            if (!root) return null;
            const buttons = [...root.querySelectorAll('button, [role="button"]')];
            return buttons.length ? { count: buttons.length } : null;
          })()`,
        ),
      { timeout: 5000, interval: 300, label: '划词触发按钮' },
    );
    if (selectionHost) {
      await evaluate(
        pageCdp,
        `(() => {
          const root = document.getElementById('qy-ui-selection').shadowRoot;
          const buttons = [...root.querySelectorAll('button, [role="button"]')];
          (buttons.find((el) => /翻译|译/.test(el.textContent || '')) || buttons[0]).click();
          return true;
        })()`,
      );
      await sleep(1800);
      const bubbleText = await evaluate(
        pageCdp,
        "document.getElementById('qy-ui-selection')?.shadowRoot?.textContent || ''",
      );
      const shotSelection = await pageCdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(QA_DIR, 'extension-selection.png'), Buffer.from(shotSelection.data, 'base64'));
      check('划词气泡可打开并显示译文', bubbleText.includes('译：'), bubbleText.slice(0, 120));
    } else {
      check('划词气泡可打开并显示译文', false, '未找到触发按钮');
    }
    await pageCdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    });
    await pageCdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    });

    /* -------------------- 弹窗 -------------------- */

    const popupUrl = `chrome-extension://${extId}/src/popup/popup.html`;
    const knownTargetIds = new Set((await getTargets()).map((target) => target.id));
    const popupTabId = await evaluate(
      extCdp,
      "chrome.tabs.create({ url: 'about:blank', active: false }).then((tab) => tab.id)",
    );
    const popupTarget = await waitFor(
      async () =>
        (await getTargets()).find((target) => target.type === 'page' && !knownTargetIds.has(target.id)),
      { timeout: 8000, label: '弹窗标签页' },
    );
    const popupCdp = await Cdp.connect(popupTarget.webSocketDebuggerUrl);
    cdpClients.push(popupCdp);
    await popupCdp.send('Runtime.enable');
    await popupCdp.send('Page.enable');
    await popupCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 400,
      height: 596,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const popupErrors = [];
    popupCdp.on('Runtime.exceptionThrown', (event) => {
      popupErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text);
    });
    await popupCdp.send('Page.navigate', { url: popupUrl });
    await waitFor(() => evaluate(popupCdp, 'document.readyState === "complete"'), {
      timeout: 10_000,
      label: '弹窗加载',
    });
    await sleep(1200);

    const popupState = await evaluate(
      popupCdp,
      `(() => {
        const text = document.body.innerText;
        return {
          text,
          scrollHeight: document.documentElement.scrollHeight,
          hasTranslateButton: /翻译此页面|还原原文/.test(text),
          hasMode: /显示模式|双语对照/.test(text),
          hasFooter: /全部设置|Alt/.test(text),
        };
      })()`,
    );
    check('弹窗渲染主按钮', popupState.hasTranslateButton === true, popupState.text.slice(0, 100));
    check('弹窗渲染显示模式', popupState.hasMode === true);
    check('弹窗渲染底部操作', popupState.hasFooter === true);
    check('弹窗高度不溢出（≤ 620）', popupState.scrollHeight <= 620, `scrollHeight=${popupState.scrollHeight}`);
    check('弹窗无未捕获异常', popupErrors.length === 0, popupErrors.slice(0, 2).join(' | '));
    const popupShot = await popupCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(QA_DIR, 'extension-popup.png'), Buffer.from(popupShot.data, 'base64'));

    await evaluate(extCdp, `chrome.tabs.update(${tabId}, { active: true }).then(() => true)`);
    await sleep(400);
    await evaluate(popupCdp, "document.querySelector('#btnMain')?.click()");
    await waitFor(
      async () => Number(await evaluate(pageCdp, 'document.querySelectorAll(".qy-tr").length')) > 0,
      { timeout: 20_000, label: '弹窗触发翻译' },
    );
    check('弹窗主按钮触发页面翻译', true);
    await evaluate(popupCdp, "document.querySelector('#btnMain')?.click()");
    await waitFor(
      async () => Number(await evaluate(pageCdp, 'document.querySelectorAll(".qy-tr").length')) === 0,
      { timeout: 15_000, label: '弹窗触发还原' },
    );
    check('弹窗主按钮可还原页面', true);
    await evaluate(extCdp, `chrome.tabs.remove(${popupTabId}).catch(() => {})`);

    /* -------------------- 自动翻译 -------------------- */

    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { autoTranslateSites: ['127.0.0.1'] } } } })",
    );
    await sleep(300);
    await pageCdp.send('Page.reload');
    await waitFor(() => evaluate(pageCdp, 'document.readyState === "complete"'), {
      label: '重载完成',
    });
    await waitFor(
      async () =>
        Number(await evaluate(pageCdp, 'document.querySelectorAll(".qy-tr").length')) > 0,
      { timeout: 25_000, label: '自动翻译启动' },
    );
    check('站点规则自动翻译生效', true);
    const autoStatus = await evaluate(
      extCdp,
      `chrome.tabs.update(${tabId}, { active: true }).then(() =>
        chrome.runtime.sendMessage({ type: 'QY_PAGE_STATUS', payload: {} })
      )`,
    );
    check('页面状态报告 autoSite', autoStatus?.data?.autoSite === true);
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { autoTranslateSites: [] } } } })",
    );
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'restore' } })",
    );

    /* -------------------- 错误与重试 -------------------- */

    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { modelId: 'mock-fail', batchItems: 1, concurrency: 2 } } } })",
    );
    await evaluate(extCdp, "chrome.runtime.sendMessage({ type: 'QY_CLEAR_CACHE' })");
    await pageCdp.send('Page.reload');
    await waitFor(() => evaluate(pageCdp, 'document.readyState === "complete"'), { label: '错误态重载' });
    await waitFor(
      async () =>
        (await evaluate(extCdp, "chrome.runtime.sendMessage({ type: 'QY_PAGE_STATUS', payload: {} })"))?.ok,
      { timeout: 15_000, label: '重载后内容脚本' },
    );
    await evaluate(
      extCdp,
      `chrome.tabs.update(${tabId}, { active: true }).then(() =>
        chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'translate' } })
      )`,
    );
    await waitFor(
      async () => Number(await evaluate(pageCdp, 'document.querySelectorAll(".qy-tr.is-error").length')) > 0,
      { timeout: 20_000, label: '错误态渲染' },
    );
    await waitFor(
      async () => {
        const status = await evaluate(extCdp, "chrome.runtime.sendMessage({ type: 'QY_PAGE_STATUS', payload: {} })");
        return Boolean(status?.data?.fatal) && status.data.running === false;
      },
      { timeout: 10_000, label: 'fatal 翻译状态收尾' },
    );
    check('供应商致命错误后页面翻译运行态已结束', true);
    const errorInfo = await evaluate(
      pageCdp,
      `(() => {
        const node = document.querySelector('.qy-tr.is-error');
        return { text: node?.textContent || '', hasRetry: Boolean(node?.querySelector('.qy-tr__retry')) };
      })()`,
    );
    check('供应商 401 显示错误态', errorInfo.text.includes('API Key'), errorInfo.text.slice(0, 60));
    check('错误态提供重试入口', errorInfo.hasRetry === true);
    const hasPendingRecoveryTarget = await evaluate(
      pageCdp,
      `(() => {
        const target = [...document.querySelectorAll('[data-qy-state="pending"]')]
          .find((el) => el.getBoundingClientRect().top < window.innerHeight);
        if (!target) return false;
        window.__qyPendingRecoveryTarget = target;
        return true;
      })()`,
    );
    check('fatal 停止后仍有未处理的初始页面单元', hasPendingRecoveryTarget === true);
    await evaluate(
      pageCdp,
      `(() => {
        const node = document.createElement('p');
        node.id = 'qy-post-fatal-dynamic';
        node.textContent = 'A paragraph inserted after fatal translation stopped.';
        document.body.append(node);
      })()`,
    );

    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_SAVE_CONFIG', payload: { patch: { settings: { modelId: 'mock-fast' } } } })",
    );
    await sleep(500);
    const retryTriggered = await evaluate(
      pageCdp,
      `(() => {
        const node = document.querySelector('.qy-tr.is-error');
        const unitEl = node?.closest('[data-qy-unit]');
        if (!unitEl) return false;
        window.__qyRetryTarget = unitEl;
        node.querySelector('.qy-tr__retry')?.click();
        return true;
      })()`,
    );
    check('点击重试触发请求', retryTriggered === true);
    await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `(() => {
            const el = window.__qyRetryTarget;
            if (!el) return false;
            const node = el.querySelector('.qy-tr');
            return (
              el.getAttribute('data-qy-state') === 'done' &&
              Boolean(node) &&
              !node.classList.contains('is-error') &&
              node.textContent.includes('译：')
            );
          })()`,
        ),
      { timeout: 20_000, label: '单条重试成功' },
    );
    check('重试后该条恢复译文', true);
    await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `(() => {
            const el = window.__qyPendingRecoveryTarget;
            return Boolean(el) && el.getAttribute('data-qy-state') === 'done';
          })()`,
        ),
      { timeout: 20_000, label: 'fatal 后初始 pending 恢复' },
    );
    check('fatal 重试恢复初始 pending 单元', true);
    await waitFor(
      async () =>
        evaluate(
          pageCdp,
          `(() => {
            const el = document.getElementById('qy-post-fatal-dynamic');
            return Boolean(el?.querySelector('.qy-tr')) && el.getAttribute('data-qy-state') === 'done';
          })()`,
        ),
      { timeout: 20_000, label: 'fatal 后动态内容恢复发现' },
    );
    check('fatal 重试恢复动态内容发现', true);
    await evaluate(
      extCdp,
      "chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'restore' } })",
    );

    /* -------------------- 真实站点（可选） -------------------- */

    if (process.env.QY_REAL_URL) {
      const realUrl = process.env.QY_REAL_URL;
      console.log(`\n  [真实站点] ${realUrl}`);
      const realTabId = await evaluate(
        extCdp,
        `chrome.tabs.create({ url: ${JSON.stringify(realUrl)}, active: true }).then((tab) => tab.id)`,
      );
      const origin = new URL(realUrl).origin;
      const realTarget = await waitFor(
        async () =>
          (await getTargets()).find((target) => target.type === 'page' && target.url.startsWith(origin)),
        { timeout: 25_000, label: '真实站点 target' },
      );
      const realCdp = await Cdp.connect(realTarget.webSocketDebuggerUrl);
      cdpClients.push(realCdp);
      await realCdp.send('Runtime.enable');
      await realCdp.send('Page.enable');
      await realCdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const realErrors = [];
      realCdp.on('Runtime.exceptionThrown', (event) => {
        realErrors.push(event.exceptionDetails?.exception?.description || event.exceptionDetails?.text);
      });
      await waitFor(() => evaluate(realCdp, 'document.readyState === "complete"'), {
        timeout: 30_000,
        label: '真实站点加载',
      });
      await sleep(1500);
      await evaluate(
        extCdp,
        `chrome.tabs.update(${realTabId}, { active: true }).then(() =>
          chrome.runtime.sendMessage({ type: 'QY_PAGE_COMMAND', payload: { action: 'translate' } })
        )`,
      );
      try {
        await waitFor(
          async () =>
            Number(
              await evaluate(
                realCdp,
                'document.querySelectorAll(".qy-tr:not(.is-loading):not(.is-error)").length',
              ),
            ) >= 3,
          { timeout: 45_000, label: '真实站点译文' },
        );
      } catch {
        /* 继续截图与断言 */
      }
      const realInfo = await evaluate(
        realCdp,
        `({
          count: document.querySelectorAll('.qy-tr:not(.is-loading):not(.is-error)').length,
          errorCount: document.querySelectorAll('.qy-tr.is-error').length,
          links: document.querySelectorAll('.qy-tr a').length,
          sample: document.querySelector('.qy-tr:not(.is-loading)')?.textContent?.slice(0, 60) || '',
        })`,
      );
      const realShot = await realCdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(
        path.join(QA_DIR, `real-site-${new URL(realUrl).hostname}.png`),
        Buffer.from(realShot.data, 'base64'),
      );
      check('真实站点出现译文', realInfo.count >= 3, `count=${realInfo.count}`);
      check('真实站点无错误态', realInfo.errorCount === 0, `errors=${realInfo.errorCount}`);
      check('真实站点无未捕获异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

      if (/seangoedecke\.com/.test(realUrl)) {
        await waitFor(
          async () =>
            evaluate(
              realCdp,
              `[...document.querySelectorAll('.sidenote .qy-tr')].some((el) => el.textContent.includes('译：'))`,
            ),
          { timeout: 20_000, label: '真实站点旁注翻译' },
        );
        check('真实站点旁注注释被翻译', true);
      }

      if (/news\.ycombinator\.com/.test(realUrl)) {
        const contrastInfo = await evaluate(
          realCdp,
          `(() => {
            const parse = (value) => {
              const nums = String(value).match(/[0-9.]+/g);
              if (!nums) return null;
              return { r: +nums[0], g: +nums[1], b: +nums[2], a: nums[3] === undefined ? 1 : +nums[3] };
            };
            const bgOf = (node) => {
              const layers = [];
              let el = node;
              while (el && el.nodeType === 1 && layers.length < 24) {
                const bg = parse(getComputedStyle(el).backgroundColor);
                if (bg && bg.a > 0.02) {
                  layers.push(bg);
                  if (bg.a >= 0.98) break;
                }
                el = el.parentElement;
              }
              let base = { r: 255, g: 255, b: 255, a: 1 };
              for (let i = layers.length - 1; i >= 0; i -= 1) {
                const l = layers[i];
                base = {
                  r: l.r * l.a + base.r * (1 - l.a),
                  g: l.g * l.a + base.g * (1 - l.a),
                  b: l.b * l.a + base.b * (1 - l.a),
                };
              }
              return base;
            };
            const chan = (v) => {
              const s = Math.min(255, Math.max(0, v)) / 255;
              return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            };
            const lum = (c) => 0.2126 * chan(c.r) + 0.7152 * chan(c.g) + 0.0722 * chan(c.b);
            const ratio = (a, b) => {
              const l1 = lum(a);
              const l2 = lum(b);
              return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            };
            const items = [...document.querySelectorAll('.qy-tr:not(.is-loading):not(.is-error)')].slice(0, 24);
            const ratios = items
              .map((node) => {
                const fg = parse(getComputedStyle(node).color);
                return fg ? ratio(fg, bgOf(node)) : NaN;
              })
              .filter((v) => Number.isFinite(v));
            return { min: ratios.length ? Math.min(...ratios) : 0, count: ratios.length };
          })()`,
        );
        check(
          'HN 译文对比度 ≥ 4.4',
          contrastInfo.count > 0 && contrastInfo.min >= 4.4,
          `min=${contrastInfo.min.toFixed(2)} count=${contrastInfo.count}`,
        );
      }
      console.log(`  · 真实站点译文示例：${realInfo.sample} · 链接 ${realInfo.links} 个`);
    }

    /* -------------------- 错误收集 -------------------- */

    const relevantErrors = [...extensionErrors, ...pageErrors].filter(
      (message) => message && !/favicon|net::ERR/.test(message),
    );
    check('无未捕获异常', relevantErrors.length === 0, relevantErrors.slice(0, 3).join(' | '));
    console.log(`\n  Provider requests=${providerLog.requests}, models=${providerLog.models}`);
  } finally {
    for (const client of cdpClients) client.close();
    killChrome();
    staticServer.close();
    mockProvider.close();
  }

  console.log(`\n${failures.length ? '✗' : '✓'} ${passed} passed, ${failures.length} failed`);
  writeE2eReport();
  if (failures.length) {
    for (const failure of failures) console.error(`  ✗ ${failure}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('\nE2E 执行失败：', error?.stack || error);
  writeE2eReport(error);
  killChrome();
  staticServer.close();
  mockProvider.close();
  process.exit(1);
});

