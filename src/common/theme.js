/**
 * 轻译 — 扩展页面外观（主题 / 动效）
 */

import { getConfig, onConfigChange } from './storage.js';

export function systemTheme() {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function resolveTheme(uiTheme = 'auto') {
  if (uiTheme === 'light' || uiTheme === 'dark') return uiTheme;
  return systemTheme();
}

export function applyAppearance({ uiTheme = 'auto', motion = true } = {}) {
  const root = document.documentElement;
  root.dataset.theme = resolveTheme(uiTheme);
  root.dataset.motion = motion ? 'on' : 'off';
  root.dataset.uiTheme = uiTheme;
}

/**
 * 初始化外观并保持同步。返回取消订阅函数。
 */
export async function initAppearance() {
  let config = await getConfig();
  applyAppearance(config.settings);

  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const onSystemChange = () => {
    if (document.documentElement.dataset.uiTheme === 'auto') {
      applyAppearance({ ...config.settings, uiTheme: 'auto' });
    }
  };
  try {
    media.addEventListener('change', onSystemChange);
  } catch {
    media.addListener?.(onSystemChange);
  }

  const offConfig = onConfigChange((next) => {
    config = next;
    applyAppearance(next.settings);
  });

  return () => {
    try {
      media.removeEventListener('change', onSystemChange);
    } catch {
      media.removeListener?.(onSystemChange);
    }
    offConfig();
  };
}
