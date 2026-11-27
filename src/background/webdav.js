/**
 * 轻译 — WebDAV 备份客户端
 *
 * 只依赖 fetch（所有请求由 service worker 发出，不受 CORS 限制）。
 * 目录里只认 `qingyi-backup-*.json` 前缀的文件，避免碰到用户自己的文件。
 *
 * 备份内容：供应商（含可选 API Key）、全部设置、提示词、术语表。
 */

import { BRAND, DEFAULT_SETTINGS } from '../common/constants.js';
import { normalizeWebdavSettings, isWebdavConfigured } from '../common/webdav-store.js';

export const BACKUP_PREFIX = 'qingyi-backup-';
export const BACKUP_FORMAT = 'qingyi.backup';
export const BACKUP_FORMAT_VERSION = 1;

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>`;

/* ------------------------------ URL / 认证 ------------------------------ */

function joinPath(...parts) {
  return parts
    .map((part) => String(part || '').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
}

function encodePath(path) {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** file 是相对服务器根目录的路径（已包含配置的目录段） */
export function buildWebdavUrl(settings, file = '') {
  const base = String(settings?.baseUrl || '').trim().replace(/\/+$/, '');
  const tail = String(file || '').replace(/^\/+|\/+$/g, '');
  return tail ? `${base}/${encodePath(tail)}` : base;
}

/** 备份文件在远端目录里的相对路径 */
export function backupPath(settings, name = '') {
  return joinPath(settings?.dir || '', name);
}

/** 非 ASCII 用户名/密码也要能正确进 Basic 头 */
export function basicAuthHeader(settings) {
  const user = String(settings?.username || '');
  const pass = String(settings?.password || '');
  if (!user && !pass) return '';
  const raw = `${user}:${pass}`;
  const utf8 = unescape(encodeURIComponent(raw));
  return `Basic ${btoa(utf8)}`;
}

/* ------------------------------ 响应解析 ------------------------------ */

/** PROPFIND multistatus → [{ href, isDir, size, modified }] */
export function parsePropfind(xml) {
  const text = String(xml || '');
  const blocks = text.match(/<(?:[a-z]+:)?response\b[\s\S]*?<\/(?:[a-z]+:)?response>/gi) || [];
  return blocks
    .map((block) => {
      const href = /<(?:[a-z]+:)?href>([\s\S]*?)<\/(?:[a-z]+:)?href>/i.exec(block)?.[1] || '';
      if (!href) return null;
      let decoded = href.trim();
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        /* href 里可能有非法转义，保持原样 */
      }
      const isDir =
        /<(?:[a-z]+:)?collection\b/i.test(block) || /\/$/.test(decoded);
      const size = Number(
        /<(?:[a-z]+:)?getcontentlength>([\s\S]*?)<\/(?:[a-z]+:)?getcontentlength>/i.exec(block)?.[1] ||
          0,
      );
      const modified =
        /<(?:[a-z]+:)?getlastmodified>([\s\S]*?)<\/(?:[a-z]+:)?getlastmodified>/i.exec(block)?.[1]?.trim() ||
        '';
      const name = decoded.replace(/\/+$/, '').split('/').pop() || '';
      return { href: decoded, name, isDir, size: Number.isFinite(size) ? size : 0, modified };
    })
    .filter(Boolean);
}

/** 从目录列表里挑出备份文件，按修改时间倒序；缺失的元信息用文件名兜底 */
export function pickBackups(entries) {
  return (entries || [])
    .filter(
      (entry) =>
        !entry.isDir &&
        entry.name.startsWith(BACKUP_PREFIX) &&
        entry.name.toLowerCase().endsWith('.json'),
    )
    .map((entry) => {
      const meta = parseBackupName(entry.name);
      const serverTime = Date.parse(entry.modified || '') || 0;
      const mtime = serverTime || meta.mtime;
      return {
        name: entry.name,
        size: Number(entry.size) || 0,
        // 服务器没给 Last-Modified 时用文件名里的时间，保证列表上不会出现空白
        modified: entry.modified || (mtime ? new Date(mtime).toUTCString() : ''),
        mtime,
        version: meta.version,
        createdAt: meta.createdAt,
      };
    })
    .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
}

/* ------------------------------ 备份负载 ------------------------------ */

export function buildBackupPayload(config, { includeKeys = true } = {}) {
  const providers = (config?.providers || []).map((provider) => {
    const clone = { ...provider };
    if (!includeKeys) delete clone.apiKey;
    return clone;
  });
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    app: BRAND.name,
    version: BRAND.version,
    createdAt: new Date().toISOString(),
    includesApiKeys: Boolean(includeKeys),
    config: {
      settings: config?.settings || {},
      providers,
      prompt: config?.prompt || {},
      glossary: config?.glossary || [],
    },
  };
}

/** 校验并取出可恢复的内容；格式不对时抛出可读错误 */
export function parseBackupPayload(text) {
  let parsed;
  try {
    parsed = typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    throw new Error('备份文件不是有效的 JSON');
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('备份文件内容为空');
  if (parsed.format !== BACKUP_FORMAT) {
    throw new Error('这不是轻译的备份文件（缺少 format 标记）');
  }
  const config = parsed.config;
  if (!config || typeof config !== 'object') throw new Error('备份文件缺少 config 内容');
  if (!Array.isArray(config.providers)) throw new Error('备份文件里的供应商列表无效');
  return {
    format: parsed.format,
    formatVersion: Number(parsed.formatVersion) || 0,
    version: String(parsed.version || ''),
    createdAt: String(parsed.createdAt || ''),
    includesApiKeys: parsed.includesApiKeys !== false,
    config: {
      settings: config.settings && typeof config.settings === 'object' ? config.settings : {},
      providers: config.providers,
      prompt: config.prompt && typeof config.prompt === 'object' ? config.prompt : {},
      glossary: Array.isArray(config.glossary) ? config.glossary : [],
    },
  };
}

export function backupFileName(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  // 文件名里带上版本与时间（精确到毫秒），既避免同秒备份互相覆盖，
  // 也让服务器不返回 getlastmodified / getcontentlength 时列表仍有时间与版本可显示。
  return `${BACKUP_PREFIX}${BRAND.version}-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}${String(
    date.getMilliseconds(),
  ).padStart(3, '0')}.json`;
}

const BACKUP_NAME_RE =
  /^qingyi-backup-(?:(\d+\.\d+\.\d+)-)?(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})(\d{2,3})?\.json$/;

/** 从文件名推断版本与创建时间（本地时间），兼容不带版本的旧文件名 */
export function parseBackupName(name) {
  const match = BACKUP_NAME_RE.exec(String(name || ''));
  if (!match) return { version: '', createdAt: '', mtime: 0, valid: false };
  const [, version, year, month, day, hour, minute, second, fraction] = match;
  // 旧文件名的尾段是两位数（10ms 精度），新文件名是三位毫秒
  const millis = fraction ? (fraction.length === 3 ? Number(fraction) : Number(fraction) * 10) : 0;
  const time = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    millis,
  );
  const valid = Number.isFinite(time.getTime());
  return {
    version: version || '',
    createdAt: valid ? time.toISOString() : '',
    mtime: valid ? time.getTime() : 0,
    valid: true,
  };
}

/* ------------------------------ 请求 ------------------------------ */

function describeStatus(status, action) {
  if (status === 401 || status === 403) return `${action}失败：认证失败（HTTP ${status}），请检查用户名与密码`;
  if (status === 404) return `${action}失败：远端路径不存在（HTTP 404），请检查地址与目录`;
  if (status === 507) return `${action}失败：远端空间不足（HTTP 507）`;
  return `${action}失败：HTTP ${status}`;
}

export async function webdavRequest(settings, { method = 'GET', file = '', body, headers = {}, depth } = {}) {
  const normalized = normalizeWebdavSettings(settings);
  if (!isWebdavConfigured(normalized)) throw new Error('请先填写 WebDAV 服务器地址');
  const url = buildWebdavUrl(normalized, file);
  const requestHeaders = { ...headers };
  const auth = basicAuthHeader(normalized);
  if (auth) requestHeaders.Authorization = auth;
  if (depth !== undefined) requestHeaders.Depth = String(depth);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: requestHeaders,
      body,
      signal: controller.signal,
      credentials: 'omit',
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('连接超时：服务器 20 秒内没有响应');
    throw new Error(`无法连接 WebDAV 服务器：${error?.message || '网络错误'}`);
  } finally {
    clearTimeout(timer);
  }
  return { response, url };
}

async function ensureCollection(settings, segments) {
  let current = '';
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    const { response } = await webdavRequest(settings, { method: 'MKCOL', file: current });
    // 405 = 已存在；409 = 父目录还没建好（理论上不会发生，因为按顺序创建）
    if (!response.ok && response.status !== 405) {
      throw new Error(describeStatus(response.status, '创建远端目录'));
    }
  }
}

/** 测试连接：对备份目录做 Depth:0 的 PROPFIND，顺带确认目录可写 */
export async function testWebdav(settings) {
  const normalized = normalizeWebdavSettings(settings);
  if (!isWebdavConfigured(normalized)) throw new Error('请先填写 WebDAV 服务器地址');
  await ensureCollection(normalized, [normalized.dir]);
  const { response, url } = await webdavRequest(normalized, {
    method: 'PROPFIND',
    file: normalized.dir,
    depth: 0,
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
    body: PROPFIND_BODY,
  });
  if (!response.ok) throw new Error(describeStatus(response.status, '连接测试'));
  return { ok: true, url };
}

/** 列出备份文件（按时间倒序） */
export async function listBackups(settings) {
  const normalized = normalizeWebdavSettings(settings);
  await ensureCollection(normalized, [normalized.dir]);
  const { response, url } = await webdavRequest(normalized, {
    method: 'PROPFIND',
    file: normalized.dir,
    depth: 1,
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
    body: PROPFIND_BODY,
  });
  if (!response.ok) throw new Error(describeStatus(response.status, '读取备份列表'));
  const xml = await response.text();
  const entries = parsePropfind(xml);
  const backups = await enrichBackups(normalized, pickBackups(entries));
  return { backups, entries, url };
}

/**
 * 有些服务器（或某些 WebDAV 网关）在 PROPFIND 里不返回 getlastmodified /
 * getcontentlength，列表就会只剩文件名。这里对缺字段的条目补读一次文件本身：
 * 体积取 Content-Length（没有就按字节数），时间取 Last-Modified，版本取 JSON 里的 version。
 * 限量执行，避免备份很多时拖慢列表。
 */
async function enrichBackups(settings, backups, limit = 8) {
  const pending = backups.filter((item) => !item.size || !item.version).slice(0, limit);
  await Promise.all(
    pending.map(async (item) => {
      try {
        const { response } = await webdavRequest(settings, {
          method: 'GET',
          file: backupPath(settings, item.name),
        });
        if (!response.ok) return;
        const text = await response.text();
        if (!item.size) {
          const length = Number(response.headers.get('content-length'));
          item.size = Number.isFinite(length) && length > 0 ? length : new TextEncoder().encode(text).length;
        }
        const lastModified = response.headers.get('last-modified');
        if (!item.mtime && lastModified) {
          item.modified = lastModified;
          item.mtime = Date.parse(lastModified) || item.mtime;
        }
        try {
          const payload = JSON.parse(text);
          if (!item.version && payload?.version) item.version = String(payload.version);
          if (!item.createdAt && payload?.createdAt) item.createdAt = String(payload.createdAt);
        } catch {
          /* 不是 JSON 就只保留体积/时间 */
        }
      } catch {
        /* 单个文件读失败不影响整张列表 */
      }
    }),
  );
  return backups;
}

/** 新建备份并上传，返回上传后的文件信息 */
export async function createBackup(settings, config, { includeKeys } = {}) {
  const normalized = normalizeWebdavSettings(settings);
  const withKeys = includeKeys === undefined ? normalized.includeKeys : Boolean(includeKeys);
  await ensureCollection(normalized, [normalized.dir]);
  const payload = buildBackupPayload(config, { includeKeys: withKeys });
  const text = JSON.stringify(payload, null, 2);
  const name = backupFileName();
  const { response } = await webdavRequest(normalized, {
    method: 'PUT',
    file: backupPath(normalized, name),
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: text,
  });
  if (!response.ok) throw new Error(describeStatus(response.status, '上传备份'));
  return {
    name,
    size: new TextEncoder().encode(text).length,
    createdAt: payload.createdAt,
    includesApiKeys: withKeys,
    version: payload.version,
  };
}

/** 下载并校验备份 */
export async function readBackup(settings, name) {
  const normalized = normalizeWebdavSettings(settings);
  if (!name || !name.startsWith(BACKUP_PREFIX)) throw new Error('备份文件名无效');
  const { response } = await webdavRequest(normalized, {
    method: 'GET',
    file: backupPath(normalized, name),
  });
  if (response.status === 404) throw new Error('这个备份已经不存在了，请刷新列表');
  if (!response.ok) throw new Error(describeStatus(response.status, '下载备份'));
  const text = await response.text();
  return parseBackupPayload(text);
}

/** 删除备份 */
export async function deleteBackup(settings, name) {
  const normalized = normalizeWebdavSettings(settings);
  if (!name || !name.startsWith(BACKUP_PREFIX)) throw new Error('备份文件名无效');
  const { response } = await webdavRequest(normalized, {
    method: 'DELETE',
    file: backupPath(normalized, name),
  });
  if (response.status === 404) throw new Error('这个备份已经不存在了，请刷新列表');
  if (!response.ok && response.status !== 204) {
    throw new Error(describeStatus(response.status, '删除备份'));
  }
  return { deleted: name };
}

/** 供设置页展示：把设置同步到「当前生效的默认值」上，避免展示 undefined */
export function describeBackupForRestore(payload) {
  const settings = { ...DEFAULT_SETTINGS, ...(payload?.config?.settings || {}) };
  return {
    createdAt: payload?.createdAt || '',
    version: payload?.version || '',
    providerCount: payload?.config?.providers?.length || 0,
    includesApiKeys: Boolean(payload?.includesApiKeys),
    targetLang: settings.targetLang || 'zh-CN',
  };
}
