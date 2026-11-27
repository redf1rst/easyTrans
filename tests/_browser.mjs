/**
 * 轻译 — 测试用 Chromium 定位
 *
 * 优先读环境变量 QY_CHROME；否则在常见安装位置与 Playwright 缓存里找一个 Chromium。
 * 品牌版 Chrome 137+ 已禁用 --load-extension，请使用 Chromium / Playwright 自带的 Chromium。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function playwrightCandidates() {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright'),
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ].filter(Boolean);
  const found = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root)) {
      if (!entry.startsWith('chromium-')) continue;
      found.push(
        path.join(root, entry, 'chrome-win64', 'chrome.exe'),
        path.join(root, entry, 'chrome-win', 'chrome.exe'),
        path.join(root, entry, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(root, entry, 'chrome-linux', 'chrome'),
      );
    }
  }
  return found;
}

function systemCandidates() {
  if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
      .filter(Boolean);
    return roots.flatMap((root) => [
      path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(root, 'Chromium', 'Application', 'chrome.exe'),
      path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]);
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ];
  }
  return ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];
}

export function resolveChrome() {
  const explicit = process.env.QY_CHROME;
  if (explicit && fs.existsSync(explicit)) return explicit;
  const candidate = [...playwrightCandidates(), ...systemCandidates()].find((file) => fs.existsSync(file));
  if (candidate) return candidate;
  throw new Error(
    '找不到可用的 Chromium：请设置环境变量 QY_CHROME 指向 Chromium/Chrome 可执行文件（需支持 --load-extension）',
  );
}

/** 测试截图/报告输出目录：默认写到系统临时目录，可用 QY_QA_DIR 覆盖，避免污染仓库 */
export function qaDir(...parts) {
  const base = process.env.QY_QA_DIR || path.join(os.tmpdir(), 'qingyi-qa');
  return path.join(base, ...parts);
}
