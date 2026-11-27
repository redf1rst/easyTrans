/**
 * 轻译 — WebDAV 凭据存储
 *
 * 独立于配置对象（qingyi）单独存放，避免备份/导出时把服务器密码一起带出去；
 * 设置页与后台共用同一套读写逻辑。
 */

export const WEBDAV_KEY = 'qingyi.webdav';

export const DEFAULT_WEBDAV = {
  baseUrl: '',
  username: '',
  password: '',
  /** 远端目录，备份文件放在 <dir>/ 下 */
  dir: 'qingyi',
  /** 备份时是否包含供应商 API Key */
  includeKeys: true,
  updatedAt: 0,
};

export function normalizeWebdavSettings(raw = {}) {
  const baseUrl = String(raw.baseUrl || '').trim().replace(/\/+$/, '');
  const dir = String(raw.dir ?? DEFAULT_WEBDAV.dir)
    .trim()
    .replace(/^\/+|\/+$/g, '');
  return {
    baseUrl,
    username: String(raw.username || '').trim(),
    password: String(raw.password || ''),
    dir: dir || DEFAULT_WEBDAV.dir,
    includeKeys: raw.includeKeys !== false,
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

export async function readWebdavSettings() {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return { ...DEFAULT_WEBDAV };
    const data = await chrome.storage.local.get(WEBDAV_KEY);
    return normalizeWebdavSettings({ ...DEFAULT_WEBDAV, ...(data?.[WEBDAV_KEY] || {}) });
  } catch {
    return { ...DEFAULT_WEBDAV };
  }
}

export async function writeWebdavSettings(patch = {}) {
  const current = await readWebdavSettings();
  const next = normalizeWebdavSettings({ ...current, ...patch, updatedAt: Date.now() });
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    throw new Error('浏览器存储不可用，无法保存 WebDAV 配置');
  }
  await chrome.storage.local.set({ [WEBDAV_KEY]: next });
  return next;
}

/** 地址与目录齐全即可尝试连接（密码可留空，用于匿名/令牌写在 URL 里的服务器） */
export function isWebdavConfigured(settings) {
  return /^https?:\/\/[^/\s]+/i.test(String(settings?.baseUrl || ''));
}
