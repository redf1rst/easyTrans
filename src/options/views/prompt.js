/**
 * 轻译 — 设置页 · 提示词
 * 模板编辑（变量插入）、翻译风格、供应商级覆盖、合成预览、恢复默认。
 * 模板与覆盖使用显式保存，并展示未保存状态。
 */

import { DEFAULT_PROMPT, STYLE_GUIDES } from '../../common/constants.js';
import { previewPrompt } from '../../common/prompt.js';
import { openDialog, confirmDialog, copyText } from '../../common/dom-ui.js';
import { iconHtml } from '../../common/icons.js';
import { escapeHtml } from '../../common/utils.js';

const escape = escapeHtml;

const VARIABLES = [
  { key: '{{from}}', desc: '源语言名称，例如「英语」' },
  { key: '{{to}}', desc: '目标语言名称，例如「简体中文」' },
  { key: '{{title_prompt}}', desc: '页面标题上下文小节（无标题时为空）' },
  { key: '{{summary_prompt}}', desc: '页面描述摘要小节（无摘要时为空）' },
  { key: '{{terms_prompt}}', desc: '命中当前批次文本的术语表，最多 24 条' },
  { key: '{{imt_style_guide}}', desc: '所选翻译风格追加的指南文本' },
];

const ALL_VARIABLES = [
  ...VARIABLES,
  { key: '{{lang_from}}', desc: '同 {{from}}，兼容写法' },
  { key: '{{lang_to}}', desc: '同 {{to}}，兼容写法' },
  { key: '{{title}}', desc: '页面标题原文' },
  { key: '{{summary}}', desc: '页面描述原文（截断至 600 字）' },
  { key: '{{url}}', desc: '当前页面地址' },
];

/** 视图状态：草稿在会话内保留，切换路由不丢失未保存编辑 */
const local = {
  base: '',
  savedBase: null,
  styleId: '',
  overrideId: '',
  overrideDrafts: {},
  savedOverrides: {},
};

export function destroy() {
  /* 有意保留草稿：切换分区后回来仍能继续编辑 */
}

function baseDirty() {
  return local.base !== local.savedBase;
}

function overrideDirty(id) {
  return (local.overrideDrafts[id] ?? '') !== (local.savedOverrides[id] ?? '');
}

function syncState(config) {
  const prompt = config.prompt || {};
  if (local.savedBase === null) {
    local.base = prompt.base || DEFAULT_PROMPT;
    local.savedBase = local.base;
  } else if (!baseDirty() && prompt.base !== local.savedBase) {
    // 其他入口修改了模板（如恢复默认），未编辑时同步
    local.base = prompt.base || DEFAULT_PROMPT;
    local.savedBase = local.base;
  }
  local.styleId = prompt.styleId || 'default';

  const providers = config.providers || [];
  for (const provider of providers) {
    const saved = (prompt.overrides || {})[provider.id] || '';
    if (local.overrideDrafts[provider.id] === undefined) {
      local.overrideDrafts[provider.id] = saved;
      local.savedOverrides[provider.id] = saved;
    } else if (!overrideDirty(provider.id)) {
      local.overrideDrafts[provider.id] = saved;
      local.savedOverrides[provider.id] = saved;
    }
  }
  const validIds = new Set(providers.map((provider) => provider.id));
  if (!validIds.has(local.overrideId)) {
    local.overrideId = config.settings.providerId || providers[0]?.id || '';
  }
}

/* ============================== 渲染 ============================== */

export function render(root, ctx) {
  const config = ctx.config;
  syncState(config);

  root.innerHTML = `
    ${ctx.ui.pageHead({
      title: '提示词',
      desc: '自定义翻译指令与风格。系统会自动追加固定的输出格式契约。',
      actions: `<button type="button" class="qy-btn" data-act="preview">
        ${iconHtml('eye', 'qy-icon qy-icon--sm')}预览合成结果
      </button>`,
    })}

    ${ctx.ui.card({
      title: '翻译模板',
      icon: 'file-text',
      sub: '支持变量，留空使用默认模板',
      headActions: `<button type="button" class="qy-btn qy-btn--ghost qy-btn--sm" data-act="restore">
        ${iconHtml('undo', 'qy-icon qy-icon--sm')}恢复默认
      </button>`,
      body: `
        <div class="var-chips" data-var-chips>
          ${VARIABLES.map(
            (variable) =>
              `<button type="button" class="qy-chip var-chip" data-var="${escape(
                variable.key,
              )}" title="${escape(variable.desc)}">${escape(variable.key)}</button>`,
          ).join('')}
        </div>
        <textarea class="qy-textarea prompt-editor" data-prompt-base spellcheck="false"
          aria-label="翻译提示词模板">${escape(local.base)}</textarea>
        <div class="qy-hint" style="margin-top: 8px">
          点击上方变量可插入到光标处；<span data-base-chars>${local.base.length}</span> 字符。
          未知变量会原样保留，不会被吞掉。
        </div>`,
      foot: `<span class="save-bar__status" data-base-status></span>
        <span class="form-actions__spacer"></span>
        <button type="button" class="qy-btn qy-btn--ghost" data-act="undo">撤销更改</button>
        <button type="button" class="qy-btn qy-btn--primary" data-act="save-base">
          ${iconHtml('save', 'qy-icon qy-icon--sm')}保存提示词
        </button>`,
    })}

    ${ctx.ui.card({
      title: '翻译风格',
      icon: 'wand',
      sub: '展开为 {{imt_style_guide}}',
      body: `<div class="style-grid" data-style-grid>
        ${STYLE_GUIDES.map(
          (style) => `<button type="button" class="style-card${
            style.id === local.styleId ? ' is-active' : ''
          }" data-style-id="${escape(style.id)}" aria-pressed="${style.id === local.styleId}">
            <span class="style-card__name">${escape(style.name)}
              <span class="style-card__check">${iconHtml('check', 'qy-icon qy-icon--sm')}</span>
            </span>
            <span class="style-card__desc">${escape(style.desc)}</span>
          </button>`,
        ).join('')}
      </div>`,
    })}

    ${ctx.ui.card({
      title: '供应商级覆盖',
      icon: 'layers',
      sub: '只对所选供应商生效，优先于全局模板',
      body: `
        <div class="override-grid">
          ${ctx.ui.field({
            label: '供应商',
            control: ctx.ui.select({
              name: 'prompt-override-provider',
              label: '覆盖的供应商',
              value: local.overrideId,
              options: (config.providers || []).map((provider) => ({
                value: provider.id,
                label: provider.name,
              })),
            }),
          })}
          <div class="qy-field">
            <label class="qy-label">专用提示词</label>
            <textarea class="qy-textarea qy-textarea--code" data-override-text rows="7"
              placeholder="留空表示使用全局模板" aria-label="供应商专用提示词">${escape(
                local.overrideDrafts[local.overrideId] || '',
              )}</textarea>
          </div>
        </div>
        <div class="override-actions">
          <span class="override-status" data-override-status></span>
          <span class="qy-row qy-gap-2">
            <button type="button" class="qy-btn qy-btn--sm" data-act="clear-override">清除覆盖</button>
            <button type="button" class="qy-btn qy-btn--primary qy-btn--sm" data-act="save-override">
              ${iconHtml('save', 'qy-icon qy-icon--sm')}保存覆盖
            </button>
          </span>
        </div>`,
    })}

    ${ctx.ui.card({
      title: '变量说明',
      icon: 'code',
      body: `<div class="var-table">
        ${ALL_VARIABLES.map(
          (variable) => `<div class="var-row">
            <code class="qy-code">${escape(variable.key)}</code>
            <span class="var-row__desc">${escape(variable.desc)}</span>
          </div>`,
        ).join('')}
      </div>`,
    })}
  `;

  wire(root, ctx);
  updateBaseStatus(root);
  updateOverrideStatus(root);
}

/* ============================== 状态更新 ============================== */

function updateBaseStatus(root) {
  const status = root.querySelector('[data-base-status]');
  const dirty = baseDirty();
  if (status) {
    status.classList.toggle('is-dirty', dirty);
    status.innerHTML = dirty
      ? `${iconHtml('info', 'qy-icon qy-icon--sm')}有未保存的修改`
      : `${iconHtml('check-circle', 'qy-icon qy-icon--sm')}修改已保存`;
  }
}

function updateOverrideStatus(root) {
  const status = root.querySelector('[data-override-status]');
  const clearBtn = root.querySelector('[data-act="clear-override"]');
  if (!status) return;
  const id = local.overrideId;
  const saved = local.savedOverrides[id] || '';
  const draft = local.overrideDrafts[id] || '';
  const dirty = draft !== saved;
  status.classList.toggle('is-dirty', dirty);
  if (dirty) status.textContent = '有未保存的修改';
  else if (saved) status.textContent = '已设置专用提示词';
  else status.textContent = '未设置，使用全局模板';
  if (clearBtn) clearBtn.disabled = !saved && !draft;
}

function updateCharCount(root) {
  const el = root.querySelector('[data-base-chars]');
  if (el) el.textContent = local.base.length;
}

/* ============================== 交互 ============================== */

function insertAtCursor(textarea, text) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  const value = textarea.value;
  textarea.value = `${value.slice(0, start)}${text}${value.slice(end)}`;
  const caret = start + text.length;
  textarea.selectionStart = caret;
  textarea.selectionEnd = caret;
  textarea.focus();
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

function selectOverrideProvider(root, ctx, id) {
  local.overrideId = id;
  const textarea = root.querySelector('[data-override-text]');
  if (textarea) textarea.value = local.overrideDrafts[id] || '';
  updateOverrideStatus(root);
}

async function saveBase(root, ctx) {
  if (!String(local.base).trim()) {
    ctx.toast('提示词不能为空，可点击「恢复默认」', { type: 'er' });
    return;
  }
  const button = root.querySelector('[data-act="save-base"]');
  button?.classList.add('is-loading');
  const config = await ctx.save({ prompt: { base: local.base } });
  button?.classList.remove('is-loading');
  if (!config) return;
  local.base = config.prompt.base;
  local.savedBase = config.prompt.base;
  const textarea = root.querySelector('[data-prompt-base]');
  if (textarea) textarea.value = local.base;
  updateBaseStatus(root);
  updateCharCount(root);
  ctx.toast('提示词已保存', { type: 'ok' });
}

async function saveOverride(root, ctx) {
  if (!local.overrideId) {
    ctx.toast('请先添加供应商', { type: 'er' });
    return;
  }
  const text = local.overrideDrafts[local.overrideId] || '';
  const overrides = { ...(ctx.config.prompt.overrides || {}) };
  if (text.trim()) overrides[local.overrideId] = text;
  else delete overrides[local.overrideId];

  const button = root.querySelector('[data-act="save-override"]');
  button?.classList.add('is-loading');
  const config = await ctx.save({ prompt: { overrides } });
  button?.classList.remove('is-loading');
  if (!config) return;
  const saved = (config.prompt.overrides || {})[local.overrideId] || '';
  local.savedOverrides[local.overrideId] = saved;
  local.overrideDrafts[local.overrideId] = saved;
  const textarea = root.querySelector('[data-override-text]');
  if (textarea) textarea.value = saved;
  updateOverrideStatus(root);
  ctx.toast(saved ? '供应商级提示词已保存' : '已清除供应商级覆盖', { type: 'ok' });
}

async function chooseStyle(root, ctx, id) {
  const config = await ctx.save({ prompt: { styleId: id } });
  if (!config) return;
  local.styleId = config.prompt.styleId;
  for (const card of root.querySelectorAll('[data-style-id]')) {
    const active = card.dataset.styleId === id;
    card.classList.toggle('is-active', active);
    card.setAttribute('aria-pressed', String(active));
  }
  ctx.toast('翻译风格已更新', { type: 'ok' });
}

function openPreview(ctx) {
  const config = ctx.config;
  const overrides = { ...(config.prompt.overrides || {}) };
  for (const [id, text] of Object.entries(local.overrideDrafts)) {
    if (text === undefined) continue;
    if (text.trim()) overrides[id] = text;
    else delete overrides[id];
  }

  let messages;
  try {
    ({ messages } = previewPrompt({
      prompt: {
        base: local.base,
        styleId: local.styleId,
        overrides,
        userSuffix: config.prompt.userSuffix || '',
      },
      targetLang: config.settings.targetLang,
      sourceLang: config.settings.sourceLang === 'auto' ? 'en' : config.settings.sourceLang,
      providerId: config.settings.providerId,
    }));
  } catch (error) {
    ctx.toast(`预览失败：${error.message}`, { type: 'er' });
    return;
  }

  const content = `<div class="prompt-preview">
    <div class="prompt-preview__block">
      <div class="prompt-preview__label">
        <span>System 提示</span><span>${messages.system.length} 字符</span>
      </div>
      <pre class="prompt-preview__pre">${escape(messages.system)}</pre>
    </div>
    <div class="prompt-preview__block">
      <div class="prompt-preview__label"><span>User 消息</span><span>示例条目</span></div>
      <pre class="prompt-preview__pre">${escape(messages.user)}</pre>
    </div>
  </div>`;

  const dialog = openDialog({
    title: '合成预览',
    description: '使用当前编辑中的模板、风格与示例上下文合成，含固定的输出格式契约',
    wide: true,
    content,
  });

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'qy-btn';
  copyBtn.innerHTML = `${iconHtml('copy', 'qy-icon qy-icon--sm')}复制系统提示`;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'qy-btn qy-btn--primary';
  closeBtn.textContent = '关闭';
  dialog.footer.append(copyBtn, closeBtn);
  copyBtn.addEventListener('click', async () => {
    const ok = await copyText(messages.system);
    ctx.toast(ok ? '已复制到剪贴板' : '复制失败', { type: ok ? 'ok' : 'er' });
  });
  closeBtn.addEventListener('click', () => dialog.close());
}

async function restoreDefault(root, ctx) {
  const confirmed = await confirmDialog({
    title: '恢复默认模板',
    message: '将模板恢复为内置默认内容，当前编辑会被替换（仍需点击保存才会生效）。',
    confirmText: '恢复默认',
  });
  if (!confirmed) return;
  local.base = DEFAULT_PROMPT;
  const textarea = root.querySelector('[data-prompt-base]');
  if (textarea) textarea.value = DEFAULT_PROMPT;
  updateBaseStatus(root);
  updateCharCount(root);
  ctx.toast('已恢复默认模板，记得保存', { type: 'ok' });
}

function wire(root, ctx) {
  const textarea = root.querySelector('[data-prompt-base]');
  textarea?.addEventListener('input', () => {
    local.base = textarea.value;
    updateBaseStatus(root);
    updateCharCount(root);
  });

  root.addEventListener('click', (event) => {
    const varChip = event.target.closest('[data-var]');
    if (varChip && textarea) {
      insertAtCursor(textarea, varChip.dataset.var);
      return;
    }

    const styleCard = event.target.closest('[data-style-id]');
    if (styleCard) {
      if (styleCard.classList.contains('is-active')) return;
      chooseStyle(root, ctx, styleCard.dataset.styleId);
      return;
    }

    const actionEl = event.target.closest('[data-act]');
    if (!actionEl) return;
    switch (actionEl.dataset.act) {
      case 'save-base':
        saveBase(root, ctx);
        break;
      case 'undo':
        local.base = local.savedBase;
        if (textarea) {
          textarea.value = local.savedBase;
          textarea.focus();
        }
        updateBaseStatus(root);
        updateCharCount(root);
        break;
      case 'restore':
        restoreDefault(root, ctx);
        break;
      case 'preview':
        openPreview(ctx);
        break;
      case 'save-override':
        saveOverride(root, ctx);
        break;
      case 'clear-override': {
        const providerId = local.overrideId;
        if (!providerId) return;
        local.overrideDrafts[providerId] = '';
        const field = root.querySelector('[data-override-text]');
        if (field) field.value = '';
        updateOverrideStatus(root);
        break;
      }
      default:
        break;
    }
  });

  const overrideText = root.querySelector('[data-override-text]');
  overrideText?.addEventListener('input', () => {
    local.overrideDrafts[local.overrideId] = overrideText.value;
    updateOverrideStatus(root);
  });

  ctx.ui.bindSelect(root, 'prompt-override-provider', (value) => {
    selectOverrideProvider(root, ctx, value);
  });
}
