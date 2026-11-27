import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createScheduler, orderUnits } from '../src/content/scheduler.js';
import { resolveChrome } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const qaDir = path.join(os.tmpdir(), 'qingyi-page-order');
const reportPath = path.join(qaDir, 'report.json');
const chromePath = resolveChrome();
const storyTitles = [
  'Show HN: First story on Hacker News',
  'Second story: A database for local-first apps',
  'Third story: Understanding browser rendering',
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fixtureHtml() {
  const rows = storyTitles.map((title, index) => `
    <tr class="athing" id="${index + 1}"><td class="title"><span class="titleline"><a href="https://example.com/${index + 1}">${title}</a></span></td></tr>
    <tr><td class="subtext">${index + 1} points by author${index + 1}</td></tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <table id="hnmain"><tbody>${rows}</tbody></table>
    <script type="module">
      import { collectUnits } from '/src/content/dom-walker.js';
      import { createScheduler, orderUnits } from '/src/content/scheduler.js';
      const expected = ${JSON.stringify(storyTitles)};
      const discovered = collectUnits(document.body);
      const stories = discovered.filter((unit) => expected.includes(unit.text.trim()));
      const orderedUnits = stories.map((unit, order) => ({ ...unit, order, id: 'hn-' + order }));
      const ioUnits = orderUnits(orderedUnits.slice().reverse());
      const completionOrder = [];
      const commitOrder = [];
      const scheduler = createScheduler({
        batchItems: 1,
        concurrency: 3,
        translate: async ([unit]) => {
          await new Promise((resolve) => setTimeout(resolve, [90, 25, 5][unit.order]));
          completionOrder.push(unit.order);
          return { text: '译：' + unit.text };
        },
        onBatchResult(batch) { commitOrder.push(batch[0].order); },
      });
      scheduler.enqueue(ioUnits);
      await scheduler.flush();
      window.__pageOrderResult = {
        discovered: stories.map((unit) => unit.text.trim()),
        observerQueued: ioUnits.map((unit) => unit.text.trim()),
        completionOrder,
        commitOrder,
      };
    </script>
  </body></html>`;
}

async function withBrowserFixture() {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/page-order-fixture.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(fixtureHtml());
      return;
    }
    const filename = path.resolve(root, `.${decodeURIComponent(pathname)}`);
    if (!filename.startsWith(root + path.sep) || !fs.existsSync(filename)) {
      response.writeHead(404).end();
      return;
    }
    const type = filename.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/octet-stream';
    response.writeHead(200, { 'content-type': type });
    fs.createReadStream(filename).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-page-order-'));
  const browser = spawn(chromePath, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' });
  let socket;
  try {
    const activePort = path.join(profile, 'DevToolsActivePort');
    for (let attempt = 0; attempt < 200 && !fs.existsSync(activePort); attempt++) await sleep(50);
    assert.ok(fs.existsSync(activePort), 'Chromium must start its CDP endpoint');
    const cdpPort = Number(fs.readFileSync(activePort, 'utf8').split(/\r?\n/)[0]);
    let targets;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        if (targets.some((target) => target.type === 'page')) break;
      } catch {
        await sleep(50);
      }
    }
    const target = targets?.find((item) => item.type === 'page');
    assert.ok(target?.webSocketDebuggerUrl, 'Chromium page target must be available');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('CDP websocket connection failed')), { once: true });
    });
    let nextId = 1;
    const pending = new Map();
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (!pending.has(message.id)) return;
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 15000);
    });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result?.value;
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/page-order-fixture.html` });
    for (let attempt = 0; attempt < 200; attempt++) {
      const result = await evaluate('window.__pageOrderResult || null');
      if (result) return result;
      await sleep(50);
    }
    throw new Error('Chromium fixture did not finish');
  } finally {
    try { socket?.close(); } catch { /* ignore */ }
    browser.kill();
    if (browser.exitCode === null) await new Promise((resolve) => browser.once('exit', resolve));
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

const browserResult = await withBrowserFixture();
assert.deepEqual(browserResult.discovered, storyTitles, 'HN table DOM must be discovered top to bottom');
assert.deepEqual(browserResult.observerQueued, storyTitles, 'reversed IntersectionObserver entries must be reordered before enqueue');
assert.deepEqual(browserResult.completionOrder, [2, 1, 0], 'later HN requests must finish first in the fixture');
assert.deepEqual(browserResult.commitOrder, [0, 1, 2], 'out-of-order responses must commit in reading order');

const commitEvents = [];
const failedUnit = { id: 'hn-1', order: 1, text: storyTitles[1] };
let failOnce = true;
let active = 0;
let maxActive = 0;
const scheduler = createScheduler({
  batchItems: 1,
  concurrency: 3,
  translate: async ([unit]) => {
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      await sleep([45, 20, 5][unit.order]);
      if (unit.id === failedUnit.id && failOnce) {
        failOnce = false;
        throw new Error('mock batch failure');
      }
      return { text: `译：${unit.text}` };
    } finally {
      active--;
    }
  },
  onBatchResult(batch) { commitEvents.push(`commit:${batch[0].order}`); },
  onError(_error, batch) { commitEvents.push(`error:${batch[0].order}`); },
});
scheduler.enqueue(storyTitles.map((text, order) => ({ id: `hn-${order}`, order, text })));
await scheduler.flush();
assert.deepEqual(commitEvents, ['commit:0', 'error:1', 'commit:2'], 'a failed middle batch must not block later ordered commits');
scheduler.enqueue([failedUnit], { force: true });
await scheduler.flush();
assert.deepEqual(commitEvents, ['commit:0', 'error:1', 'commit:2', 'commit:1'], 'a forced retry must run after prior buffered batches');
assert.equal(maxActive, 3, 'ordered commits must preserve configured request concurrency');

const cancelResults = [];
const cancelScheduler = createScheduler({
  batchItems: 1,
  concurrency: 1,
  translate: async ([unit]) => {
    await sleep(40);
    return unit.text;
  },
  onBatchResult(_batch, result) { cancelResults.push(result); },
});
cancelScheduler.enqueue([{ id: 'cancel-me', text: 'cancel me' }]);
const pendingFlush = cancelScheduler.flush();
cancelScheduler.stop();
await pendingFlush;
await sleep(50);
assert.deepEqual(cancelResults, [], 'canceled in-flight batches must not commit results');

fs.mkdirSync(qaDir, { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify({
  test: 'Hacker News DOM discovery, observer order, concurrent commits, failure, retry, and cancel',
  discoveredOrder: browserResult.discovered,
  reversedObserverInput: browserResult.observerQueued.slice().reverse(),
  observerQueued: browserResult.observerQueued,
  completionOrder: browserResult.completionOrder,
  committedOrder: browserResult.commitOrder,
  failedMiddleBatch: commitEvents.slice(0, 3),
  retryAfterFailure: commitEvents.slice(3),
  maxConcurrency: maxActive,
  passed: 9,
  status: 'passed',
}, null, 2)}\n`);
console.log('PASS Chromium Hacker News table discovery is top-to-bottom');
console.log('PASS reversed IntersectionObserver entries are sorted before queueing');
console.log('PASS concurrent reverse responses commit in reading order');
console.log('PASS failed middle batch does not block later batches or forced retry');
console.log('PASS cancellation resolves flush and suppresses in-flight commits');
console.log(`QA report: ${reportPath}`);
