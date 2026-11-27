import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { setImmediate as flush } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BRAND } from '../src/common/constants.js';
import { SubtitleScheduler, normalizeCues } from '../src/content/subtitle-engine.js';
import { resolveChrome } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('1.5.6 a seek into an uncached stretch reclaims one saturated lane and restarts translation from the playhead forward', async (t) => {
  assert.match(BRAND.version, /^1\.[5-7]\.\d+$/, 'version stays on the 1.5/1.6 line');

  const calls = [];
  const scheduler = new SubtitleScheduler({
    concurrency: 3,
    lookAhead: 120,
    batchSize: 4,
    nearBatchSize: 1,
    timeoutMs: 5000,
    translate(texts, { signal }) {
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      calls.push({ texts: [...texts], signal, resolve });
      return promise;
    },
  });
  t.after(() => scheduler.stop());

  const timeline = normalizeCues(
    Array.from({ length: 151 }, (_, i) => ({ start: i * 4, end: i * 4 + 2, text: `cue-${i * 4}` })),
  );

  // Playhead at 300s, all lanes busy with near work that stays inside the
  // window after dragging back to 200s but is far from the new playhead.
  scheduler.seek(300);
  scheduler.setCues(timeline);
  await flush();
  assert.equal(scheduler.stats().active, 3, 'all three lanes saturated before the backward seek');
  assert.equal(scheduler.get('cue-200'), '', 'the destination is still untranslated');

  const before = calls.length;
  scheduler.seek(200);
  await flush();

  assert.equal(calls.filter((call) => call.signal.aborted).length, 1,
    'exactly one lane is reclaimed instead of waiting for the whole old window');
  const started = calls.slice(before).filter((call) => !call.signal.aborted);
  assert.ok(started.length, 'translation restarts immediately after the seek');
  assert.ok(started[0].texts.includes('cue-200'), `first request covers the new playhead (${started[0].texts.join(', ')})`);

  // Forward prefetch continues from the destination once that work resolves.
  started[0].resolve(started[0].texts.map(() => '译文'));
  await flush();
  assert.equal(scheduler.get('cue-200'), '译文');
  assert.ok(
    calls.slice(before).some((call) => call.texts.some((text) => Number(text.slice(4)) > 200)),
    'subsequent cues after the playhead keep pretranslating forward',
  );

  // A second `seeked` event at the same position must not reclaim another lane.
  scheduler.seek(200);
  await flush();
  assert.equal(calls.filter((call) => call.signal.aborted).length, 1, 'repeated seeks are idempotent');
});

test('1.5.6 options UI: unchecking downloadTranslation disables downloadMerged toggle and re-checking enables it', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-156-'));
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

    let wsUrl = '';
    for (let i = 0; i < 60 && !wsUrl; i++) {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      wsUrl = targets.find((t) => t.type === 'page')?.webSocketDebuggerUrl || '';
      if (!wsUrl) await sleep(100);
    }
    assert.ok(wsUrl, 'Chromium page target ready');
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

    await send('Page.enable');
    await send('Runtime.enable');
    listeners.set('Fetch.requestPaused', async (req) => {
      const url = new URL(req.request.url);
      let body = '';
      let type = 'text/javascript';
      const rel = url.pathname.replace(/^\/+/, '');
      const file = path.resolve(root, rel);
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        body = fs.readFileSync(file);
        if (rel.endsWith('.html')) type = 'text/html';
        else if (rel.endsWith('.css')) type = 'text/css';
        else if (rel.endsWith('.svg')) type = 'image/svg+xml';
      }
      await send('Fetch.fulfillRequest', {
        requestId: req.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: `${type}; charset=utf-8` }],
        body: Buffer.from(body).toString('base64'),
      });
    });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });

    await send('Page.navigate', { url: 'https://local.test/src/options/options.html#subtitle' });
    for (let i = 0; i < 50; i++) {
      if (await evaluate(`Boolean(document.querySelector('[data-toggle="subtitle-download-translation"]'))`)) break;
      await sleep(40);
    }

    const result = await evaluate(`(async () => {
      const dlTr = document.querySelector('[data-toggle="subtitle-download-translation"]');
      const dlMerged = document.querySelector('[data-toggle="subtitle-download-merged"]');
      const row = dlMerged.closest('.qy-toggle-row');

      const initialDisabled = dlMerged.disabled;

      // Uncheck downloadTranslation -> downloadMerged becomes disabled and uneditable
      dlTr.click();
      await new Promise(r => setTimeout(r, 60));
      const disabledAfterUncheck = dlMerged.disabled;
      const rowHasDisabledClass = row.classList.contains('is-disabled');
      const checkedBeforeBlockedClick = dlMerged.checked;
      dlMerged.click(); // Attempting to click disabled input should not toggle it
      const checkedAfterBlockedClick = dlMerged.checked;

      // Reload view check: stays disabled when saved as false
      location.hash = '#general';
      await new Promise(r => setTimeout(r, 60));
      location.hash = '#subtitle';
      await new Promise(r => setTimeout(r, 80));
      const dlTr2 = document.querySelector('[data-toggle="subtitle-download-translation"]');
      const dlMerged2 = document.querySelector('[data-toggle="subtitle-download-merged"]');
      const persistedDisabled = dlMerged2.disabled;

      // Re-check downloadTranslation -> downloadMerged becomes editable again
      dlTr2.click();
      await new Promise(r => setTimeout(r, 60));
      const reEnabled = !dlMerged2.disabled && !dlMerged2.closest('.qy-toggle-row').classList.contains('is-disabled');

      return {
        initialDisabled,
        disabledAfterUncheck,
        rowHasDisabledClass,
        unchangedWhenDisabled: checkedBeforeBlockedClick === checkedAfterBlockedClick,
        persistedDisabled,
        reEnabled,
      };
    })()`);

    assert.equal(result.initialDisabled, false);
    assert.equal(result.disabledAfterUncheck, true);
    assert.equal(result.rowHasDisabledClass, true);
    assert.equal(result.unchangedWhenDisabled, true);
    assert.equal(result.persistedDisabled, true);
    assert.equal(result.reEnabled, true);
  } finally {
    try { socket?.close(); } catch {}
    if (chrome?.pid) {
      try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
  }
});
