/**
 * 轻译 — 设置页 · 关于
 * 版本、使用统计、本地数据清理、恢复全部默认与项目说明。
 */

import { BRAND, MESSAGE } from '../../common/constants.js';
import { defaultConfig } from '../../common/storage.js';
import { sendBg } from '../../common/messaging.js';
import { confirmDialog } from '../../common/dom-ui.js';
import { iconHtml } from '../../common/icons.js';
import { escapeHtml } from '../../common/utils.js';

const escape = escapeHtml;

function readVersion() {
  try {
    return chrome.runtime.getManifest?.().version || BRAND.version;
  } catch {
    return BRAND.version;
  }
}

function formatCount(value) {
  return (Number(value) || 0).toLocaleString('zh-CN');
}

function formatChars(value) {
  const num = Number(value) || 0;
  if (num >= 100000) return `${(num / 10000).toFixed(0)} 万`;
  if (num >= 10000) return `${(num / 10000).toFixed(1)} 万`;
  return formatCount(num);
}

export function render(root, ctx) {
  const { ui } = ctx;
  const config = ctx.config;
  const stats = config.stats || {};
  const version = readVersion();

  root.innerHTML = `
    ${ui.pageHead({
      title: '关于',
      desc: '轻量、克制的沉浸式翻译。',
    })}

    <section class="qy-card about-hero">
      <span class="about-hero__mark"><img class="about-hero__logo" src="../../icons/logo.svg" alt="" aria-hidden="true" /></span>
      <div class="qy-grow">
        <div class="about-hero__name">
          <span>${escape(BRAND.name)}</span>
          <span class="about-hero__en">${escape(BRAND.nameEn)}</span>
          <span class="qy-badge qy-badge--pri">v${escape(version)}</span>
        </div>
        <div class="about-hero__slogan">${escape(BRAND.slogan)}</div>
      </div>
    </section>

    <div class="stats-grid">
      <section class="qy-card stat">
        <span class="stat__value" data-stat="chars">${formatChars(stats.translatedChars)}</span>
        <span class="stat__label">已翻译字符</span>
      </section>
      <section class="qy-card stat">
        <span class="stat__value" data-stat="requests">${formatCount(stats.requests)}</span>
        <span class="stat__label">翻译请求</span>
      </section>
      <section class="qy-card stat">
        <span class="stat__value" data-stat="cache">—</span>
        <span class="stat__label">本地缓存条目</span>
      </section>
    </div>

    ${ui.card({
      title: '数据与隐私',
      icon: 'shield',
      body: `
        <div class="about-list">
          <div class="about-item">${iconHtml('lock', 'qy-icon qy-icon--sm')}<div><strong>密钥仅保存在本地。</strong>API Key 写入浏览器的 <code class="qy-code">chrome.storage.local</code>，不会上传到任何中转服务。</div></div>
          <div class="about-item">${iconHtml('activity', 'qy-icon qy-icon--sm')}<div><strong>原文只会发送给供应商。</strong>译文缓存同样只保存在本机，可在下方随时清除。</div></div>
        </div>`,
    })}

    ${ui.card({
      title: '维护',
      icon: 'sliders',
      body: `<div class="about-actions">
        <button type="button" class="qy-btn" data-act="clear-cache">
          ${iconHtml('trash', 'qy-icon qy-icon--sm')}清除译文缓存
        </button>
        <button type="button" class="qy-btn qy-btn--danger" data-act="reset">
          ${iconHtml('undo', 'qy-icon qy-icon--sm')}恢复全部默认
        </button>
      </div>
      <div class="qy-hint" style="margin-top: 12px">
        恢复全部默认会重置所有设置、提示词、术语与供应商（含已填写的 API Key），操作不可撤销。
      </div>`,
    })}

    ${ui.card({
      title: '项目说明',
      icon: 'info',
      body: `<div class="about-list">
        <div class="about-item">${iconHtml('layers', 'qy-icon qy-icon--sm')}<div><strong>Manifest V3 · 零构建 · 零依赖。</strong></div></div>
        <div class="about-item">${iconHtml('wand', 'qy-icon qy-icon--sm')}<div><strong>提示词可完全自定义。</strong></div></div>
        <div class="about-item">${iconHtml('terminal', 'qy-icon qy-icon--sm')}<div><strong>快捷键：</strong><span class="qy-kbd">Alt</span> + <span class="qy-kbd">A</span> 翻译整页 · <span class="qy-kbd">Alt</span> + <span class="qy-kbd">S</span> 字幕开关 · <span class="qy-kbd">Alt</span> + <span class="qy-kbd">Q</span> 划词翻译</div></div>
      </div>`,
    })}
  `;

  // 缓存条目数优先取后台统计，不可用时回退到本地存储键计数
  const loadCacheCount = async () => {
    try {
      const data = await sendBg(MESSAGE.stats, {});
      if (data?.cache != null) return Number(data.cache);
    } catch {
      /* 后台未提供统计时继续回退 */
    }
    try {
      const all = await chrome.storage.local.get(null);
      return Object.keys(all || {}).filter((key) => key.startsWith('qy_cache_')).length;
    } catch {
      return null;
    }
  };

  loadCacheCount().then((count) => {
    const el = root.querySelector('[data-stat="cache"]');
    if (el && count != null) el.textContent = formatCount(count);
  });

  const clearBtn = root.querySelector('[data-act="clear-cache"]');
  clearBtn?.addEventListener('click', async () => {
    clearBtn.disabled = true;
    clearBtn.classList.add('is-loading');
    try {
      await sendBg(MESSAGE.clearCache, {});
      const el = root.querySelector('[data-stat="cache"]');
      if (el) el.textContent = '0';
      ctx.toast('译文缓存已清除', { type: 'ok' });
    } catch (error) {
      ctx.toast(`清除失败：${error.message}`, { type: 'er' });
    } finally {
      clearBtn.disabled = false;
      clearBtn.classList.remove('is-loading');
    }
  });

  const resetBtn = root.querySelector('[data-act="reset"]');
  resetBtn?.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: '恢复全部默认',
      message:
        '将重置所有设置、提示词、术语表与供应商配置（包括 API Key），此操作不可撤销。\n确定要继续吗？',
      confirmText: '恢复默认',
      danger: true,
    });
    if (!confirmed) return;
    resetBtn.disabled = true;
    resetBtn.classList.add('is-loading');
    const fresh = defaultConfig();
    const config = await ctx.save({
      settings: fresh.settings,
      providers: fresh.providers,
      prompt: fresh.prompt,
      glossary: fresh.glossary,
    });
    resetBtn.disabled = false;
    resetBtn.classList.remove('is-loading');
    if (!config) return;
    ctx.toast('已恢复全部默认设置', { type: 'ok' });
  });
}
