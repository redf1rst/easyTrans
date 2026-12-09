/**
 * 轻译 — 设置页 · 通用
 * 语言、显示方式与主题、翻译行为、站点规则、批量参数、界面外观与本地数据。
 * 所有控件即时保存（QY_SAVE_CONFIG）。
 */

import {
  LANGUAGES,
  SOURCE_LANGUAGES,
  THEMES,
  DISPLAY_MODES,
  MESSAGE,
} from '../../common/constants.js';
import { sendBg } from '../../common/messaging.js';
import { iconHtml } from '../../common/icons.js';
import { escapeHtml } from '../../common/utils.js';

const escape = escapeHtml;

const TARGET_OPTIONS = LANGUAGES.map((lang) => ({
  value: lang.code,
  label: `${lang.name}（${lang.code}）`,
}));

const SOURCE_OPTIONS = SOURCE_LANGUAGES.map((lang) => ({
  value: lang.code,
  label: lang.code === 'auto' ? lang.name : `${lang.name}（${lang.code}）`,
}));

const UI_THEMES = [
  { id: 'auto', name: '跟随系统' },
  { id: 'light', name: '浅色' },
  { id: 'dark', name: '深色' },
];

function normalizeHost(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./, '')
    .replace(/:\d+$/, '')
    .trim();
}

function clampNumber(value, min, max, fallback) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function themeCard(theme, active) {
  return `<button type="button" class="theme-card${active ? ' is-active' : ''}" data-theme-id="${
    theme.id
  }" aria-pressed="${active}">
    <span class="theme-preview theme-preview--${theme.id}" aria-hidden="true">
      <span class="theme-preview__src">The quiet hum of the server room</span>
      <span class="theme-preview__tr">机房里安静的嗡鸣声</span>
    </span>
    <span class="theme-card__name">${escape(theme.name)}</span>
    <span class="theme-card__desc">${escape(theme.desc)}</span>
  </button>`;
}

function siteEditor(key, list, { placeholder, emptyText }) {
  const chips = list.length
    ? list
        .map(
          (host) => `<span class="qy-chip">${escape(host)}
            <button type="button" class="qy-chip__x" data-site-remove="${escape(
              host,
            )}" aria-label="移除 ${escape(host)}">${iconHtml('x', 'qy-icon qy-icon--sm')}</button>
          </span>`,
        )
        .join('')
    : `<span class="site-editor__empty">${escape(emptyText)}</span>`;

  return `<div class="site-editor" data-site-editor="${key}" data-empty="${escape(emptyText)}">
    <div class="site-editor__chips">${chips}</div>
    <div class="qy-input-group">
      <input class="qy-input" type="text" data-site-input placeholder="${escape(
        placeholder,
      )}" aria-label="添加站点域名" autocomplete="off" spellcheck="false" />
      <button type="button" class="qy-btn site-add" data-site-add>
        ${iconHtml('plus', 'qy-icon qy-icon--sm')}添加
      </button>
    </div>
  </div>`;
}

function paintChips(editor, ctx) {
  const key = editor.dataset.siteEditor;
  const list = Array.isArray(ctx.config.settings[key]) ? ctx.config.settings[key] : [];
  const holder = editor.querySelector('.site-editor__chips');
  if (!holder) return;
  holder.innerHTML = list.length
    ? list
        .map(
          (host) => `<span class="qy-chip">${escape(host)}
            <button type="button" class="qy-chip__x" data-site-remove="${escape(
              host,
            )}" aria-label="移除 ${escape(host)}">${iconHtml('x', 'qy-icon qy-icon--sm')}</button>
          </span>`,
        )
        .join('')
    : `<span class="site-editor__empty">${escape(editor.dataset.empty || '尚未添加站点')}</span>`;
}

async function addSite(editor, ctx, raw) {
  const key = editor.dataset.siteEditor;
  const host = normalizeHost(raw);
  if (!host || !host.includes('.') || !/^[a-z0-9.-]+$/.test(host)) {
    ctx.toast('请输入有效域名，例如 example.com', { type: 'er' });
    return;
  }
  const list = Array.isArray(ctx.config.settings[key]) ? ctx.config.settings[key] : [];
  if (list.includes(host)) {
    ctx.toast('该站点已在列表中');
    return;
  }
  const config = await ctx.save({ settings: { [key]: [...list, host] } });
  if (!config) return;
  const input = editor.querySelector('[data-site-input]');
  if (input) input.value = '';
  paintChips(editor, ctx);
}

async function removeSite(editor, ctx, host) {
  const key = editor.dataset.siteEditor;
  const list = (Array.isArray(ctx.config.settings[key]) ? ctx.config.settings[key] : []).filter(
    (item) => item !== host,
  );
  const config = await ctx.save({ settings: { [key]: list } });
  if (config) paintChips(editor, ctx);
}

function updateSwapState(root, settings) {
  const swap = root.querySelector('[data-act="swap-lang"]');
  if (!swap) return;
  const disabled = settings.sourceLang === 'auto';
  swap.disabled = disabled;
  swap.setAttribute('aria-disabled', String(disabled));
  swap.title = disabled ? '源语言为自动检测时无法互换' : '互换源语言与目标语言';
}

export function render(root, ctx) {
  const { ui } = ctx;
  const settings = ctx.config.settings;

  root.innerHTML = `
    ${ui.pageHead({
      title: '通用',
      desc: '翻译语言、译文呈现与运行参数。设置会即时保存，无需手动提交。',
    })}

    ${ui.card({
      title: '语言',
      icon: 'globe',
      sub: '源语言为自动检测时由模型判断原文语言',
      body: `<div class="lang-grid">
        ${ui.field({ label: '源语言', control: ui.select({ name: 'sourceLang', options: SOURCE_OPTIONS, value: settings.sourceLang, label: '源语言' }) })}
        <button type="button" class="qy-icon-btn qy-icon-btn--bordered lang-swap" data-act="swap-lang" aria-label="互换源语言与目标语言">
          ${iconHtml('refresh', 'qy-icon qy-icon--sm')}
        </button>
        ${ui.field({ label: '目标语言', control: ui.select({ name: 'targetLang', options: TARGET_OPTIONS, value: settings.targetLang, label: '目标语言' }) })}
      </div>`,
    })}

    ${ui.card({
      title: '显示方式',
      icon: 'layers',
      body: `${ui.rows(
        ui.fieldRow({
          label: '显示模式',
          hint: '双语对照在原文下方追加译文',
          control: ui.seg({
            name: 'displayMode',
            label: '显示模式',
            value: settings.displayMode,
            items: DISPLAY_MODES.map((mode) => ({ id: mode.id, name: mode.name })),
          }),
        }),
      )}
      <div class="sub-label">译文主题 <span class="qy-faint">只影响网页内译文的样式</span></div>
      <div class="theme-grid" data-theme-grid>
        ${THEMES.map((theme) => themeCard(theme, settings.theme === theme.id)).join('')}
      </div>`,
    })}

    ${ui.card({
      title: '翻译行为',
      icon: 'bolt',
      body: ui.rows(
        ui.toggle({
          name: 'translateDynamic',
          title: '动态翻译',
          desc: '页面滚动加载或内容更新时，自动翻译新增的文本',
          checked: settings.translateDynamic,
        }) +
          ui.toggle({
            name: 'skipSameLang',
            title: '跳过同语言内容',
            desc: '已是目标语言的段落不再送去翻译，节省请求与费用',
            checked: settings.skipSameLang,
          }),
      ),
    })}

    ${ui.card({
      title: '站点规则',
      icon: 'filter',
      sub: '禁止翻译优先于自动翻译',
      body: `
        <div class="sub-label">自动翻译站点 <span class="qy-faint">打开即翻译整页</span></div>
        ${siteEditor('autoTranslateSites', settings.autoTranslateSites || [], {
          placeholder: 'example.com',
          emptyText: '尚未添加站点，全部网站需手动触发翻译',
        })}
        <div class="sub-label">禁止翻译站点 <span class="qy-faint">这些网站不自动翻译</span></div>
        ${siteEditor('neverSites', settings.neverSites || [], {
          placeholder: 'example.com',
          emptyText: '尚未添加站点',
        })}
        ${ui.note({
          icon: 'info',
          html: '支持域名与子域匹配，例如添加 <code>wikipedia.org</code> 会同时命中 <code>en.wikipedia.org</code>。',
        })}`,
    })}

    ${ui.card({
      title: '批量与并发',
      icon: 'activity',
      sub: '网络较慢或遇到 429 限流时可下调并发或设置每秒请求上限',
      body: `<div class="qy-grid-2">
        ${ui.field({
          label: '单批条目',
          hint: '每次请求 1–60 条（默认 10 条）',
          control: ui.numField({ name: 'batchItems', value: settings.batchItems, min: 1, max: 60, unit: '条' }),
        })}
        ${ui.field({
          label: '单批字符',
          hint: '过长会拆分为多次请求',
          control: ui.numField({ name: 'batchChars', value: settings.batchChars, min: 600, max: 8000, step: 100, unit: '字符' }),
        })}
        ${ui.field({
          label: '并发请求',
          hint: '同一时间最多 1–8 个',
          control: ui.numField({ name: 'concurrency', value: settings.concurrency, min: 1, max: 8, unit: '个' }),
        })}
        ${ui.field({
          label: '每秒最大请求数',
          hint: '超出后排队至下一秒发送（0 为不限，网页与字幕共用）',
          control: ui.numField({ name: 'requestsPerSecond', value: settings.requestsPerSecond ?? 0, min: 0, max: 60, unit: '次/秒' }),
        })}
      </div>`,
    })}

    ${ui.card({
      title: '界面与动效',
      icon: 'sparkles',
      body: ui.rows(
        ui.fieldRow({
          label: '界面主题',
          hint: '跟随系统时会随系统外观实时切换',
          control: ui.seg({
            name: 'uiTheme',
            label: '界面主题',
            value: settings.uiTheme,
            items: UI_THEMES,
          }),
        }) +
          ui.toggle({
            name: 'widgetEnabled',
            title: '页面悬浮球',
            desc: '在网页右侧中间显示可拖动的轻译悬浮球，点击即翻译 / 还原',
            checked: settings.widget?.enabled !== false,
          }) +
          ui.toggle({
            name: 'motion',
            title: '界面动效',
            desc: '关闭后减少过渡与入场动画，系统「减弱动态效果」下自动关闭',
            checked: settings.motion,
          }),
      ),
    })}

    ${ui.card({
      title: '本地数据',
      icon: 'trash',
      body: ui.fieldRow({
        label: '译文缓存',
        hint: '缓存只保存在本机，清除后不会影响翻译设置',
        control: `<button type="button" class="qy-btn qy-btn--danger" data-act="clear-cache">${iconHtml('trash', 'qy-icon qy-icon--sm')}清除译文缓存</button>`,
      }),
    })}
  `;

  /* ------------------------------ 事件 ------------------------------ */

  ui.bindSelect(root, 'sourceLang', async (value) => {
    await ctx.save({ settings: { sourceLang: value } });
    updateSwapState(root, ctx.config.settings);
  });

  ui.bindSelect(root, 'targetLang', (value) => ctx.save({ settings: { targetLang: value } }));

  root.querySelector('[data-act="swap-lang"]')?.addEventListener('click', async () => {
    const current = ctx.config.settings;
    if (current.sourceLang === 'auto') return;
    const config = await ctx.save({
      settings: { sourceLang: current.targetLang, targetLang: current.sourceLang },
    });
    if (!config) return;
    root.querySelector('[data-field="sourceLang"]').value = config.settings.sourceLang;
    root.querySelector('[data-field="targetLang"]').value = config.settings.targetLang;
    updateSwapState(root, config.settings);
  });

  ui.bindSeg(root, 'displayMode', (value) => ctx.save({ settings: { displayMode: value } }));

  root.querySelector('[data-theme-grid]')?.addEventListener('click', async (event) => {
    const card = event.target.closest('[data-theme-id]');
    if (!card || card.classList.contains('is-active')) return;
    const id = card.dataset.themeId;
    const config = await ctx.save({ settings: { theme: id } });
    if (!config) return;
    for (const item of root.querySelectorAll('[data-theme-id]')) {
      const active = item.dataset.themeId === id;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-pressed', String(active));
    }
  });

  ui.bindToggle(root, 'translateDynamic', (checked) =>
    ctx.save({ settings: { translateDynamic: checked } }),
  );
  ui.bindToggle(root, 'skipSameLang', (checked) =>
    ctx.save({ settings: { skipSameLang: checked } }),
  );

  ui.bindNum(root, 'batchItems', async (value) => {
    const input = root.querySelector('[data-num="batchItems"]');
    const next = clampNumber(value, 1, 60, 10);
    input.value = next;
    await ctx.save({ settings: { batchItems: next } });
  });
  ui.bindNum(root, 'batchChars', async (value) => {
    const input = root.querySelector('[data-num="batchChars"]');
    const next = clampNumber(value, 600, 8000, 6400);
    input.value = next;
    await ctx.save({ settings: { batchChars: next } });
  });
  ui.bindNum(root, 'concurrency', async (value) => {
    const input = root.querySelector('[data-num="concurrency"]');
    const next = clampNumber(value, 1, 8, 5);
    input.value = next;
    await ctx.save({ settings: { concurrency: next } });
  });
  ui.bindNum(root, 'requestsPerSecond', async (value) => {
    const input = root.querySelector('[data-num="requestsPerSecond"]');
    const next = clampNumber(value, 0, 60, 0);
    input.value = next;
    await ctx.save({ settings: { requestsPerSecond: next } });
  });

  ui.bindSeg(root, 'uiTheme', (value) => ctx.save({ settings: { uiTheme: value } }));
  ui.bindToggle(root, 'motion', (checked) => ctx.save({ settings: { motion: checked } }));
  ui.bindToggle(root, 'widgetEnabled', (checked) =>
    ctx.save({ settings: { widget: { enabled: checked } } }),
  );

  root.addEventListener('click', (event) => {
    const addBtn = event.target.closest('[data-site-add]');
    if (addBtn) {
      const editor = addBtn.closest('[data-site-editor]');
      const input = editor?.querySelector('[data-site-input]');
      if (editor && input) addSite(editor, ctx, input.value);
      return;
    }
    const removeBtn = event.target.closest('[data-site-remove]');
    if (removeBtn) {
      const editor = removeBtn.closest('[data-site-editor]');
      if (editor) removeSite(editor, ctx, removeBtn.dataset.siteRemove);
    }
  });

  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const input = event.target.closest('[data-site-input]');
    if (!input) return;
    event.preventDefault();
    const editor = input.closest('[data-site-editor]');
    if (editor) addSite(editor, ctx, input.value);
  });

  const clearBtn = root.querySelector('[data-act="clear-cache"]');
  clearBtn?.addEventListener('click', async () => {
    clearBtn.disabled = true;
    clearBtn.classList.add('is-loading');
    try {
      await sendBg(MESSAGE.clearCache, {});
      ctx.toast('译文缓存已清除', { type: 'ok' });
    } catch (error) {
      ctx.toast(`清除失败：${error.message}`, { type: 'er' });
    } finally {
      clearBtn.disabled = false;
      clearBtn.classList.remove('is-loading');
    }
  });

  updateSwapState(root, settings);
}
