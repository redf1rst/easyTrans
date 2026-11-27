/**
 * 轻译 1.7.0 — WebDAV 备份
 * 1) 纯函数：URL / Basic 认证 / PROPFIND 解析 / 文件名解析 / 备份负载与校验
 * 2) 端到端：对本地假 WebDAV 服务器做 测试连接 / 新建 / 列出 / 下载 / 删除
 * 3) 属性缺失兜底：服务器不返回 getlastmodified / getcontentlength 时列表仍有时间/大小/版本
 * 4) 浏览器：设置页「备份」视图渲染三张卡片、列表三列有值、无控制台异常
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BRAND } from '../src/common/constants.js';
import {
  BACKUP_FORMAT,
  BACKUP_PREFIX,
  backupFileName,
  backupPath,
  basicAuthHeader,
  buildBackupPayload,
  buildWebdavUrl,
  createBackup,
  deleteBackup,
  listBackups,
  parseBackupName,
  parseBackupPayload,
  parsePropfind,
  pickBackups,
  readBackup,
  testWebdav,
} from '../src/background/webdav.js';
import { resolveChrome, qaDir } from './_browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = resolveChrome();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SETTINGS = {
  baseUrl: 'http://127.0.0.1:1/dav',
  username: 'user',
  password: 'pass',
  dir: 'qingyi',
  includeKeys: true,
};

function sampleConfig() {
  return {
    settings: {
      targetLang: 'zh-CN',
      sourceLang: 'en',
      displayMode: 'bilingual',
      selection: { enabled: true, trigger: 'auto' },
      widget: { enabled: true },
    },
    providers: [
      {
        id: 'p_test',
        name: 'Test',
        kind: 'openai',
        baseUrl: 'https://api.test/v1',
        apiKey: 'sk-test',
        headers: [],
        models: [{ id: 'm1', name: 'm1', enabled: true }],
        defaultModel: 'm1',
        enabled: true,
      },
    ],
    prompt: { base: 'x', styleId: 'default', overrides: {}, userSuffix: '' },
    glossary: [{ source: 'LLM', target: '大模型' }],
  };
}

/**
 * 极简假 WebDAV。
 * minimalProps: 模拟不返回 getcontentlength / getlastmodified 的服务器。
 * stale: 预先放一个「旧命名」的备份文件，用来验证版本回填。
 */
function startFakeWebdav({ minimalProps = false, stale = null } = {}) {
  const files = new Map(); // '/dav/qingyi/a.json' -> { body: Buffer, mtime: Date }
  const dirs = new Set(['/dav']);
  const seen = [];

  if (stale) {
    files.set(`/dav/qingyi/${stale.name}`, { body: Buffer.from(stale.json), mtime: new Date(stale.mtime) });
  }

  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(request.url, 'http://127.0.0.1');
      const target = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';
      seen.push({
        method: request.method,
        path: target,
        depth: request.headers.depth || '',
        auth: request.headers.authorization || '',
        body,
      });

      if (request.headers.authorization !== basicAuthHeader({ username: 'user', password: 'pass' })) {
        response.writeHead(401).end('unauthorized');
        return;
      }

      const respondXml = (entries) => {
        const xml = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:">
${entries
  .map(
    (entry) => `  <d:response>
    <d:href>${entry.href}</d:href>
    <d:propstat><d:prop>
      <d:resourcetype>${entry.dir ? '<d:collection/>' : ''}</d:resourcetype>
      ${entry.dir || minimalProps ? '' : `<d:getcontentlength>${entry.size}</d:getcontentlength>`}
      ${entry.dir || minimalProps ? '' : `<d:getlastmodified>${entry.mtime.toUTCString()}</d:getlastmodified>`}
    </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>`,
  )
  .join('\n')}
</d:multistatus>`;
        response.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' }).end(xml);
      };

      if (request.method === 'MKCOL') {
        const parent = target.slice(0, target.lastIndexOf('/')) || '/';
        if (!dirs.has(parent)) {
          response.writeHead(409).end();
          return;
        }
        if (dirs.has(target) || files.has(target)) {
          response.writeHead(405).end();
          return;
        }
        dirs.add(target);
        response.writeHead(201).end();
        return;
      }

      if (request.method === 'PROPFIND') {
        const prefix = target === '/' ? '/' : `${target}/`;
        const entries = [{ href: prefix, dir: true, mtime: new Date() }];
        if (request.headers.depth !== '0') {
          for (const [file, meta] of files) {
            if (!file.startsWith(prefix)) continue;
            entries.push({ href: file, dir: false, size: meta.body.length, mtime: meta.mtime });
          }
        }
        respondXml(entries);
        return;
      }

      if (request.method === 'PUT') {
        files.set(target, { body, mtime: new Date() });
        response.writeHead(201).end();
        return;
      }

      if (request.method === 'GET') {
        const meta = files.get(target);
        if (!meta) {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, {
          'content-type': 'application/json',
          'content-length': String(meta.body.length),
          'last-modified': meta.mtime.toUTCString(),
        }).end(meta.body);
        return;
      }

      if (request.method === 'DELETE') {
        if (!files.delete(target)) {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(204).end();
        return;
      }

      response.writeHead(405).end();
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        port,
        files,
        dirs,
        seen,
        settings: { ...SETTINGS, baseUrl: `http://127.0.0.1:${port}/dav` },
      });
    });
  });
}

/* ------------------------------ 纯函数 ------------------------------ */

test('1.7.0 webdav url / auth / propfind / file name helpers', () => {
  assert.match(BRAND.version, /^1\.[67]\.\d+$/, 'version stays on the 1.7 line');

  assert.equal(
    buildWebdavUrl({ baseUrl: 'https://dav.example.com/dav/', dir: 'qingyi' }, 'qingyi/a b.json'),
    'https://dav.example.com/dav/qingyi/a%20b.json',
  );
  assert.equal(
    buildWebdavUrl({ baseUrl: 'https://dav.example.com/dav', dir: '' }, ''),
    'https://dav.example.com/dav',
  );
  assert.equal(backupPath({ dir: 'qingyi/backups' }, 'x.json'), 'qingyi/backups/x.json');

  const header = basicAuthHeader({ username: 'user', password: 'pass' });
  assert.equal(header, 'Basic ' + Buffer.from('user:pass').toString('base64'));
  const unicode = basicAuthHeader({ username: '张三', password: '密码:1' });
  assert.equal(
    Buffer.from(unicode.replace(/^Basic /, ''), 'base64').toString('utf8'),
    '张三:密码:1',
    'non-ascii credentials round-trip',
  );
  assert.equal(basicAuthHeader({ username: '', password: '' }), '');

  const xmlUpper = `<D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/dav/qingyi/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
    <D:response><D:href>/dav/qingyi/qingyi-backup-2026-11-27-120000.json</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>2048</D:getcontentlength><D:getlastmodified>Wed, 27 Nov 2026 04:00:00 GMT</D:getlastmodified></D:prop></D:propstat></D:response>
  </D:multistatus>`;
  const entries = parsePropfind(xmlUpper);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].isDir, true);
  assert.equal(entries[1].name, 'qingyi-backup-2026-11-27-120000.json');
  assert.equal(entries[1].size, 2048);
  assert.equal(entries[1].isDir, false);

  const xmlLower = `<d:multistatus xmlns:d="DAV:">
    <d:response><d:href>/dav/qingyi/qingyi-backup-2026-11-26-090000.json</d:href><d:propstat><d:prop>
      <d:resourcetype/><d:getcontentlength>512</d:getcontentlength><d:getlastmodified>Thu, 26 Nov 2026 01:00:00 GMT</d:getlastmodified>
    </d:prop></d:propstat></d:response>
  </d:multistatus>`;
  const lower = parsePropfind(xmlLower);
  assert.equal(lower.length, 1, 'lowercase namespace prefix parsed');
  assert.equal(lower[0].size, 512);

  const picked = pickBackups([
    ...entries,
    ...lower,
    { name: 'notes.txt', isDir: false, size: 10, modified: '' },
    { name: 'qingyi-backup-old.json', isDir: false, size: 1, modified: 'Wed, 01 Jan 2020 00:00:00 GMT' },
  ]);
  assert.deepEqual(
    picked.map((item) => item.name),
    [
      'qingyi-backup-2026-11-27-120000.json',
      'qingyi-backup-2026-11-26-090000.json',
      'qingyi-backup-old.json',
    ],
    'only backup json files, newest first',
  );

  // 文件名带版本与时间
  assert.match(
    backupFileName(new Date('2026-11-27T13:05:09.120')),
    /^qingyi-backup-1\.[67]\.\d+-2026-11-27-130509120\.json$/,
  );
  const named = parseBackupName(backupFileName(new Date('2026-11-27T13:05:09.120')));
  assert.equal(named.version, BRAND.version);
  assert.equal(named.mtime, new Date('2026-11-27T13:05:09.120').getTime());
  const legacyName = parseBackupName('qingyi-backup-2026-11-26-090000.json');
  assert.equal(legacyName.version, '', 'old names have no version segment');
  assert.equal(legacyName.mtime, new Date(2026, 10, 26, 9, 0, 0, 0).getTime());

  // 服务器不给体积/时间时，pickBackups 用文件名兜底
  const fallback = pickBackups([
    { name: 'qingyi-backup-1.7.0-2026-11-27-120000120.json', isDir: false, size: 0, modified: '' },
  ]);
  assert.equal(fallback[0].version, '1.7.0');
  assert.notEqual(fallback[0].modified, '', 'time filled from the file name');
  assert.equal(fallback[0].mtime, new Date(2026, 10, 27, 12, 0, 0, 120).getTime());
});

test('1.7.0 backup payload keeps keys only when asked', () => {
  const withKeys = buildBackupPayload(sampleConfig(), { includeKeys: true });
  assert.equal(withKeys.format, BACKUP_FORMAT);
  assert.equal(withKeys.formatVersion, 1);
  assert.equal(withKeys.includesApiKeys, true);
  assert.equal(withKeys.config.providers[0].apiKey, 'sk-test');
  assert.equal(withKeys.config.settings.selection.trigger, 'auto');
  assert.deepEqual(withKeys.config.glossary.map((item) => item.source), ['LLM']);
  assert.match(withKeys.createdAt, /^\d{4}-\d{2}-\d{2}T/);

  const withoutKeys = buildBackupPayload(sampleConfig(), { includeKeys: false });
  assert.equal(withoutKeys.includesApiKeys, false);
  assert.equal('apiKey' in withoutKeys.config.providers[0], false);
  assert.equal(JSON.stringify(withoutKeys).includes('sk-test'), false, 'no key material in payload');

  const roundTrip = parseBackupPayload(JSON.stringify(withKeys));
  assert.equal(roundTrip.config.providers.length, 1);
  assert.equal(roundTrip.version, BRAND.version);

  assert.throws(() => parseBackupPayload('not json'), /不是有效的 JSON/);
  assert.throws(() => parseBackupPayload('{"format":"other"}'), /不是轻译的备份文件/);
  assert.throws(
    () => parseBackupPayload(JSON.stringify({ format: BACKUP_FORMAT, config: { providers: 'x' } })),
    /供应商列表无效/,
  );
});

/* ------------------------------ 端到端 ------------------------------ */

test('1.7.0 webdav create / list / restore / delete against a fake server', async () => {
  const fake = await startFakeWebdav();
  try {
    const { settings } = fake;

    const tested = await testWebdav(settings);
    assert.equal(tested.ok, true);
    const mkcol = fake.seen.filter((item) => item.method === 'MKCOL');
    assert.ok(mkcol.length >= 1, 'creates the remote directory');
    assert.equal(mkcol[0].path, '/dav/qingyi');
    assert.equal(mkcol[0].auth, basicAuthHeader({ username: 'user', password: 'pass' }));
    const propfind0 = fake.seen.filter((item) => item.method === 'PROPFIND');
    assert.equal(propfind0.at(-1).depth, '0');
    assert.equal(propfind0.at(-1).path, '/dav/qingyi');

    const testedAgain = await testWebdav(settings);
    assert.equal(testedAgain.ok, true, 'MKCOL 405 counts as existing directory');

    const created = await createBackup(settings, sampleConfig(), { includeKeys: true });
    assert.match(
      created.name,
      new RegExp(`^${BACKUP_PREFIX}1\\.[67]\\.\\d+-\\d{4}-\\d{2}-\\d{2}-\\d{9}\\.json$`),
    );
    assert.ok(created.size > 100, `uploaded payload has a size (${created.size})`);
    assert.equal(fake.files.has(`/dav/qingyi/${created.name}`), true, 'PUT landed in the remote dir');

    const listed = await listBackups(settings);
    assert.equal(listed.backups.length, 1);
    const item = listed.backups[0];
    assert.equal(item.name, created.name);
    assert.equal(item.size, created.size, 'reported size matches the upload');
    assert.ok(item.mtime > 0, 'mtime parsed from getlastmodified');
    assert.equal(item.version, BRAND.version, 'version comes from the file name');
    assert.match(item.modified, /GMT/, 'modified rendered as an HTTP date');

    const restored = await readBackup(settings, created.name);
    assert.equal(restored.config.providers[0].id, 'p_test');
    assert.equal(restored.config.providers[0].apiKey, 'sk-test');
    assert.equal(restored.config.settings.selection.trigger, 'auto');
    assert.equal(restored.includesApiKeys, true);

    const plain = await createBackup(settings, sampleConfig(), { includeKeys: false });
    const plainRestored = await readBackup(settings, plain.name);
    assert.equal('apiKey' in plainRestored.config.providers[0], false);
    assert.equal((await listBackups(settings)).backups.length, 2);

    await deleteBackup(settings, plain.name);
    const afterDelete = await listBackups(settings);
    assert.equal(afterDelete.backups.length, 1);
    assert.equal(afterDelete.backups[0].name, created.name);

    await assert.rejects(() => deleteBackup(settings, plain.name), /不存在/);
    await assert.rejects(() => readBackup(settings, 'bad-name.json'), /文件名无效/);
    await assert.rejects(() => listBackups({ ...settings, password: 'wrong' }), /认证失败/);
    await assert.rejects(
      () => testWebdav({ ...settings, baseUrl: `${settings.baseUrl}-missing` }),
      (error) => /失败/.test(error.message),
    );
  } finally {
    fake.server.close();
  }
});

test('1.7.0 list still shows time / size / version when the server omits properties', async () => {
  const staleJson = JSON.stringify(
    buildBackupPayload(sampleConfig(), { includeKeys: true }),
  );
  const fake = await startFakeWebdav({
    minimalProps: true,
    stale: {
      name: 'qingyi-backup-2026-11-20-101500.json', // 旧命名，没有版本段
      json: staleJson,
      mtime: new Date('2026-11-20T02:15:00Z'),
    },
  });
  try {
    const { settings } = fake;
    // 新命名 + 旧命名各一份；PROPFIND 完全不返回体积与时间
    const created = await createBackup(settings, sampleConfig(), { includeKeys: true });
    const listed = await listBackups(settings);
    assert.equal(listed.backups.length, 2);

    const newest = listed.backups[0];
    assert.equal(newest.name, created.name);
    assert.ok(newest.size > 0, `size recovered without PROPFIND props (${newest.size})`);
    assert.ok(newest.mtime > 0, 'time recovered without PROPFIND props');
    assert.equal(newest.version, BRAND.version, 'version read from the file name');

    const legacy = listed.backups.find((entry) => entry.name.startsWith('qingyi-backup-2026-11-20'));
    assert.ok(legacy, 'legacy backup still listed');
    assert.ok(legacy.size > 0, `legacy size recovered via GET (${legacy.size})`);
    assert.ok(legacy.mtime > 0, 'legacy time recovered via GET');
    assert.equal(legacy.version, BRAND.version, 'legacy version read from the payload');

    // 每次列目录不该重复下载所有文件：新命名文件已带版本，只有缺版本的那份需要 GET
    const downloads = fake.seen.filter(
      (entry) => entry.method === 'GET' && entry.path.endsWith('.json'),
    );
    assert.ok(downloads.length >= 1, 'fallback read happened');
    assert.ok(downloads.length <= listed.backups.length, 'no redundant downloads');
  } finally {
    fake.server.close();
  }
});

/* ------------------------------ 浏览器 ------------------------------ */

test('1.7.0 settings page shows the backup view without console errors', async () => {
  const backups = [
    {
      name: 'qingyi-backup-1.7.0-2026-11-27-17564912.json',
      size: 8421,
      modified: 'Fri, 27 Nov 2026 09:56:49 GMT',
      mtime: Date.parse('Fri, 27 Nov 2026 09:56:49 GMT'),
      version: '1.7.0',
    },
    {
      name: 'qingyi-backup-1.7.0-2026-11-26-09150012.json',
      size: 20480,
      modified: 'Thu, 26 Nov 2026 01:15:00 GMT',
      mtime: Date.parse('Thu, 26 Nov 2026 01:15:00 GMT'),
      version: '1.7.0',
    },
  ];
  const config = {
    version: 1,
    settings: { providerId: 'p', modelId: 'm', targetLang: 'zh-CN' },
    providers: [],
    prompt: {},
    glossary: [],
    stats: { translatedChars: 0, requests: 0, since: 1 },
    meta: { installedAt: 1 },
  };
  const stub = `
    window.__config = ${JSON.stringify(JSON.stringify(config))};
    window.chrome = {
      runtime: {
        getManifest: () => ({ version: '1.7.0' }),
        getURL: (p) => '/' + p,
        sendMessage: async (message) => {
          const type = message?.type;
          if (type === 'QY_GET_CONFIG') return { ok: true, data: { config: JSON.parse(window.__config) } };
          if (type === 'QY_WEBDAV_LIST') return { ok: true, data: { backups: ${JSON.stringify(backups)}, dir: 'qingyi' } };
          if (type === 'QY_WEBDAV_TEST') return { ok: true, data: { ok: true, url: 'https://dav.example.com/dav/qingyi' } };
          return { ok: true, data: {} };
        },
      },
      storage: {
        local: {
          get: async (key) => key === 'qingyi.webdav'
            ? { 'qingyi.webdav': { baseUrl: 'https://dav.example.com/dav', username: 'u', password: 'p', dir: 'qingyi', includeKeys: true } }
            : { qingyi: JSON.parse(window.__config) },
          set: async () => {},
        },
        onChanged: { addListener() {}, removeListener() {} },
      },
    };
  `;

  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qy-161-'));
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
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      page = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) break;
      await sleep(100);
    }
    socket = new WebSocket(page.webSocketDebuggerUrl);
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
      width: 1100,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: stub });
    await send('Page.navigate', { url: `${origin}/src/options/options.html#backup` });
    for (let i = 0; i < 120; i++) {
      if (await evaluate("document.querySelectorAll('.backup-row').length > 0")) break;
      await sleep(60);
    }
    await sleep(300);

    const view = await evaluate(`(() => {
      const page = document.querySelector('.backup-page');
      const rows = [...page.querySelectorAll('.backup-row')];
      return {
        cards: page.querySelectorAll('.qy-card').length,
        titles: [...page.querySelectorAll('.qy-card__title')].map(node => node.textContent.trim()),
        navActive: document.querySelector('.nav__item.is-active')?.dataset.route || '',
        hasBaseUrl: Boolean(page.querySelector('[data-webdav="baseUrl"]')),
        hasPassword: page.querySelector('[data-webdav="password"]')?.type || '',
        hasIncludeKeys: Boolean(page.querySelector('[data-webdav-toggle="includeKeys"]')),
        buttons: [...page.querySelectorAll('[data-act]')].map(node => node.dataset.act),
        notes: page.querySelectorAll('.backup-notes li').length,
        rows: rows.map((row) => ({
          time: row.querySelector('.backup-row__time')?.textContent.trim() || '',
          size: row.querySelector('.backup-row__size')?.textContent.trim() || '',
          version: row.querySelector('.backup-row__version')?.textContent.trim() || '',
          title: row.getAttribute('title') || '',
        })),
        header: [...page.querySelectorAll('.backup-table__head span')].map(node => node.textContent.trim()),
      };
    })()`);

    assert.equal(view.cards, 3, 'three cards rendered');
    assert.deepEqual(view.titles, ['WebDAV 服务器', '备份文件', '说明']);
    assert.equal(view.navActive, 'backup', 'sidebar points at 备份');
    assert.equal(view.hasBaseUrl, true);
    assert.equal(view.hasPassword, 'password', 'password field is masked');
    assert.equal(view.hasIncludeKeys, true);
    assert.ok(view.buttons.includes('test') && view.buttons.includes('create'), 'test/create buttons exist');
    assert.ok(view.notes >= 3, 'notes card explains what is backed up');
    assert.deepEqual(view.header, ['时间', '大小', '版本', '操作'], 'table header keeps all columns');

    assert.equal(view.rows.length, 2, 'both backups listed');
    assert.equal(view.rows[0].time, '2026-11-27 17:56', `time column has a value (${view.rows[0].time})`);
    assert.equal(view.rows[0].size, '8.2 KB', `size column has a value (${view.rows[0].size})`);
    assert.equal(view.rows[0].version, '1.7.0', `version column has a value (${view.rows[0].version})`);
    assert.equal(view.rows[1].time, '2026-11-26 09:15');
    assert.equal(view.rows[1].size, '20 KB');
    assert.equal(view.rows[1].version, '1.7.0');
    assert.match(view.rows[0].title, /^qingyi-backup-/, 'row tooltip shows the file name');

    const toggleReveal = await evaluate(`(() => {
      const button = document.querySelector('.backup-page [data-act="toggle-password"]');
      button.click();
      const input = document.querySelector('.backup-page [data-webdav="password"]');
      return { type: input.type, pressed: button.getAttribute('aria-pressed') };
    })()`);
    assert.equal(toggleReveal.type, 'text', 'reveal toggles the password field');
    assert.equal(toggleReveal.pressed, 'true');

    const screenshot = await send('Page.captureScreenshot', { format: 'png' });
    const outDir = qaDir('1.7.0');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'backup-list.png'), Buffer.from(screenshot.data, 'base64'));

    assert.deepEqual(errors, [], `no console errors: ${errors.join(' | ')}`);
  } finally {
    try {
      socket?.close();
    } catch {}
    try {
      execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {}
    server.close();
  }
});
