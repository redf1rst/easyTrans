/**
 * 轻译 — 设置页 · 供应商
 * 列表 / 预设新增 / 编辑表单 / 获取模型列表 / 连通测试 / 删除。
 * 列表中的「设为当前」「删除」即时保存；编辑表单显式保存，展示未保存状态。
 */

import { MESSAGE, PROVIDER_KINDS, PROVIDER_PRESETS, DEFAULT_MAX_TOKENS, BRAND } from '../../common/constants.js';
import { normalizeProvider, providerFromPreset } from '../../common/storage.js';
import { sendBg } from '../../common/messaging.js';
import { openDialog, confirmDialog } from '../../common/dom-ui.js';
import { iconHtml } from '../../common/icons.js';
import { escapeHtml, uid } from '../../common/utils.js';

const escape = escapeHtml;

/** 视图内状态（仅当前路由生命周期有效） */
let local = { mode: 'list', draft: null, isNew: false, dirty: false, autoSelectedModel: false };

export function destroy() {
  local = { mode: 'list', draft: null, isNew: false, dirty: false, autoSelectedModel: false };
}

/* ============================== 渲染入口 ============================== */

export function render(root, ctx) {
  root.innerHTML = '<div class="prov-page"></div>';
  const page = root.querySelector('.prov-page');
  page.addEventListener('click', (event) => onPageClick(page, event, ctx));
  page.addEventListener('input', (event) => onPageInput(page, event));
  page.addEventListener('change', (event) => onPageChange(page, event));
  page.addEventListener('keydown', (event) => onPageKeydown(page, event, ctx));
  paint(page, ctx);
}

function paint(page, ctx) {
  if (local.mode === 'edit' && local.draft) paintEditor(page, ctx);
  else paintList(page, ctx);
}

/* ============================== 列表 ============================== */

function providerCard(provider, activeId) {
  const active = provider.id === activeId;
  const kind = PROVIDER_KINDS.find((item) => item.id === provider.kind) || PROVIDER_KINDS[0];
  const models = Array.isArray(provider.models) ? provider.models : [];
  const initial = String(provider.name || '?').trim().slice(0, 1).toUpperCase();
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(provider.baseUrl || '');
  const noKey = !provider.apiKey && !isLocal;

  return `<article class="qy-card prov-card${active ? ' is-active' : ''}" data-prov-id="${escape(
    provider.id,
  )}">
    <div class="prov-card__main">
      <span class="prov-avatar" aria-hidden="true">${escape(initial)}</span>
      <div class="prov-card__info">
        <div class="prov-card__name">
          <span>${escape(provider.name)}</span>
          ${active ? '<span class="qy-badge qy-badge--pri">当前使用</span>' : ''}
          ${noKey ? '<span class="qy-badge qy-badge--wa">未填 Key</span>' : ''}
          ${provider.enabled === false ? '<span class="qy-badge">已停用</span>' : ''}
        </div>
        <div class="prov-card__meta">
          <span class="qy-badge">${escape(kind.name)}</span>
          <span>${models.length} 个模型</span>
          <span class="qy-mono">${escape(provider.defaultModel || models[0]?.id || '未设置模型')}</span>
        </div>
      </div>
    </div>
    <div class="prov-card__actions">
      ${
        active
          ? ''
          : '<button type="button" class="qy-btn qy-btn--sm" data-act="activate">设为当前</button>'
      }
      <button type="button" class="qy-btn qy-btn--sm" data-act="edit">编辑</button>
      <button type="button" class="qy-icon-btn" data-act="delete" aria-label="删除 ${escape(
        provider.name,
      )}">${iconHtml('trash', 'qy-icon qy-icon--sm')}</button>
    </div>
  </article>`;
}

function paintList(page, ctx) {
  const { ui } = ctx;
  const providers = ctx.config.providers || [];
  const activeId = ctx.config.settings.providerId;

  page.innerHTML = `
    ${ui.pageHead({
      title: '供应商',
      desc: '接入任意 OpenAI 兼容、Anthropic 或 Gemini 接口，密钥只保存在本机。',
      actions: `<button type="button" class="qy-btn" data-act="import">
          ${iconHtml('upload', 'qy-icon qy-icon--sm')}导入
        </button>
        <button type="button" class="qy-btn" data-act="export">
          ${iconHtml('download', 'qy-icon qy-icon--sm')}导出
        </button>
        <button type="button" class="qy-btn qy-btn--primary" data-act="add">
        ${iconHtml('plus', 'qy-icon qy-icon--sm')}添加供应商
      </button>`,
    })}
    ${
      providers.length
        ? `<div class="prov-grid">${providers
            .map((provider) => providerCard(provider, activeId))
            .join('')}</div>`
        : ui.empty({
            icon: 'cloud',
            title: '还没有供应商',
            desc: '添加一个供应商后即可开始翻译。内置 OpenAI、DeepSeek、通义千问等十余种预设。',
            action: `<button type="button" class="qy-btn qy-btn--primary" data-act="add">添加供应商</button>`,
          })
    }
  `;
}

/* ============================== 编辑器 ============================== */

function modelsMarkup(draft) {
  if (!draft.models.length) {
    return '<div class="model-empty">还没有模型。点击「获取模型列表」，或手动添加模型 ID。</div>';
  }
  return draft.models
    .map((model) => {
      const isDefault = model.id === draft.defaultModel;
      const off = model.enabled === false;
      return `<div class="model-row${off ? ' is-off' : ''}" data-model-id="${escape(model.id)}">
        <button type="button" class="qy-icon-btn model-row__star${
          isDefault ? ' is-default' : ''
        }" data-act="set-default" aria-pressed="${isDefault}" aria-label="${
          isDefault ? '当前默认模型' : '设为默认模型'
        }" title="${isDefault ? '当前默认模型' : '设为默认模型'}">
          ${iconHtml(isDefault ? 'star-fill' : 'star', 'qy-icon qy-icon--sm')}
        </button>
        <span class="model-row__id qy-mono">${escape(model.id)}</span>
        ${
          model.name && model.name !== model.id
            ? `<span class="model-row__name">${escape(model.name)}</span>`
            : ''
        }
        ${isDefault ? '<span class="qy-badge qy-badge--gold model-row__default">默认</span>' : ''}
        <label class="qy-switch qy-switch--sm" title="启用该模型">
          <input type="checkbox" data-model-toggle ${
            off ? '' : 'checked'
          } aria-label="启用 ${escape(model.id)}" />
          <span class="qy-switch__track"></span>
        </label>
        <button type="button" class="qy-icon-btn" data-act="remove-model" aria-label="删除模型 ${escape(
          model.id,
        )}">${iconHtml('trash', 'qy-icon qy-icon--sm')}</button>
      </div>`;
    })
    .join('');
}

function headersMarkup(draft) {
  if (!draft.headers.length) return '<div class="header-empty">暂无自定义请求头</div>';
  return draft.headers
    .map(
      (header, index) => `<div class="header-row">
        <input class="qy-input qy-mono" data-header-index="${index}" data-header-key="name"
          value="${escape(header.name)}" placeholder="Header 名称" aria-label="请求头名称"
          autocomplete="off" spellcheck="false" />
        <input class="qy-input qy-mono" data-header-index="${index}" data-header-key="value"
          value="${escape(header.value)}" placeholder="Header 值" aria-label="请求头值"
          autocomplete="off" spellcheck="false" />
        <button type="button" class="qy-icon-btn" data-act="remove-header" data-header-index="${index}"
          aria-label="删除请求头">${iconHtml('trash', 'qy-icon qy-icon--sm')}</button>
      </div>`,
    )
    .join('');
}

function paintEditor(page, ctx) {
  const { ui } = ctx;
  const draft = local.draft;
  const kind = PROVIDER_KINDS.find((item) => item.id === draft.kind) || PROVIDER_KINDS[0];

  page.innerHTML = `
    ${ui.pageHead({
      title: local.isNew ? '添加供应商' : '编辑供应商',
      desc: local.isNew ? '从预设创建，保存前可修改接口与密钥' : `正在编辑「${draft.name}」`,
      actions: `<button type="button" class="qy-btn qy-btn--ghost" data-act="cancel">返回列表</button>`,
    })}

    <form class="prov-form" novalidate autocomplete="off">
      ${ui.card({
        title: '基本信息',
        icon: 'cloud',
        body: `
          <div class="form-grid">
            ${ui.field({
              label: '名称',
              control: `<input class="qy-input" data-draft="name" value="${escape(
                draft.name,
              )}" placeholder="例如 OpenAI" aria-label="供应商名称" />`,
            })}
            ${ui.field({
              label: '协议类型',
              hint: '',
              control: ui.seg({
                name: 'kind',
                label: '协议类型',
                value: draft.kind,
                items: PROVIDER_KINDS.map((item) => ({ id: item.id, name: item.name })),
              }),
            })}
          </div>
          <div class="form-stack" style="margin-top: 14px">
            ${ui.field({
              label: 'Base URL',
              hintHtml: `<span data-kind-hint>${escape(kind.desc)}</span>`,
              control: `<input class="qy-input qy-mono" data-draft="baseUrl" value="${escape(
                draft.baseUrl,
              )}" placeholder="${escape(kind.defaultBaseUrl)}" aria-label="接口地址" spellcheck="false" />`,
            })}
            ${ui.field({
              label: 'API Key',
              hint: '仅保存在本地，可留空用于免密钥的本地服务',
              control: `<div class="qy-input-group key-field">
                <input class="qy-input qy-mono" type="password" data-draft="apiKey" value="${escape(
                  draft.apiKey,
                )}" placeholder="${escape(kind.keyHint)}" aria-label="API Key" autocomplete="off" spellcheck="false" />
                <button type="button" class="qy-icon-btn key-toggle" data-act="toggle-key"
                  aria-label="显示 API Key" aria-pressed="false">${iconHtml(
                    'eye',
                    'qy-icon qy-icon--sm',
                  )}</button>
              </div>`,
            })}
          </div>
          ${ui.rows(
            ui.toggle({
              name: 'enabled',
              title: '启用该供应商',
              desc: '停用后不会出现在日常切换中',
              checked: draft.enabled !== false,
            }),
          )}
          <div class="adv" data-adv data-open="false">
            <button type="button" class="adv__toggle" data-act="toggle-adv" aria-expanded="false">
              ${iconHtml('chevron-right', 'qy-icon qy-icon--sm')}高级设置
              <span class="qy-badge" data-header-badge ${
                draft.headers.length ? '' : 'hidden'
              }>${draft.headers.length} 个 Header</span>
            </button>
            <div class="adv__body">
              <div class="adv-grid">
                <div class="qy-field">
                  <label class="qy-label">Temperature</label>
                  <div class="qy-input-group num-field">
                    <input class="qy-input" type="number" data-draft="temperature" value="${escape(
                      String(draft.temperature),
                    )}" min="0" max="2" step="0.1" aria-label="Temperature" />
                    <span class="qy-input-group__addon">0–2</span>
                  </div>
                  <div class="qy-hint">越低越稳定，翻译建议 0.2 左右</div>
                </div>
                <div class="qy-field">
                  <label class="qy-label">Max tokens</label>
                  <div class="qy-input-group num-field">
                    <input class="qy-input" type="number" data-draft="maxTokens" value="${escape(
                      String(draft.maxTokens),
                    )}" min="0" max="${DEFAULT_MAX_TOKENS}" step="256" aria-label="单次响应上限" />
                    <span class="qy-input-group__addon">tokens</span>
                  </div>
                  <div class="qy-hint">单次响应的最大长度；设为 0 则不设置并从请求体中省略</div>
                </div>
              </div>
              <div class="sub-label">自定义请求头 <span class="qy-faint">可留空</span></div>
              <div class="header-rows" data-headers>${headersMarkup(draft)}</div>
              <button type="button" class="qy-btn qy-btn--sm" data-act="add-header">
                ${iconHtml('plus', 'qy-icon qy-icon--sm')}添加 Header
              </button>
            </div>
          </div>`,
      })}

      ${ui.card({
        title: '模型',
        icon: 'list',
        sub: '',
        headActions: `<button type="button" class="qy-btn qy-btn--sm" data-act="fetch-models">
          ${iconHtml('download', 'qy-icon qy-icon--sm')}获取模型列表
        </button>`,
        body: `
          <div class="models-toolbar">
            <div class="qy-input-group">
              <input class="qy-input qy-mono" data-model-input placeholder="手动添加模型 ID，回车确认"
                aria-label="手动添加模型 ID" autocomplete="off" spellcheck="false" />
              <button type="button" class="qy-btn site-add" data-act="add-model">
                ${iconHtml('plus', 'qy-icon qy-icon--sm')}添加
              </button>
            </div>
            <span class="qy-hint" data-model-count>${draft.models.length} 个</span>
          </div>
          <div class="model-list" data-models>${modelsMarkup(draft)}</div>
          <div class="test-result" data-test-result aria-live="polite"></div>`,
        foot: `
          <button type="button" class="qy-btn" data-act="test">
            ${iconHtml('activity', 'qy-icon qy-icon--sm')}测试连接
          </button>
          <span class="form-actions__spacer"></span>
          <span class="qy-hint${local.dirty ? ' is-dirty' : ''}" data-draft-status>${
            local.dirty ? '有未保存的修改' : ''
          }</span>
          <button type="button" class="qy-btn" data-act="cancel">取消</button>
          <button type="button" class="qy-btn qy-btn--primary" data-act="save">
            ${iconHtml('save', 'qy-icon qy-icon--sm')}保存
          </button>`,
      })}
    </form>
  `;
}

/* ============================== 交互：列表 ============================== */

async function openPresetPicker(page, ctx) {
  const content = `<div class="preset-grid">${PROVIDER_PRESETS.map((preset) => {
    const kind = PROVIDER_KINDS.find((item) => item.id === preset.kind) || PROVIDER_KINDS[0];
    let host = '';
    try {
      host = preset.baseUrl ? new URL(preset.baseUrl).host : '';
    } catch {
      host = preset.baseUrl || '';
    }
    return `<button type="button" class="preset-card" data-preset="${escape(preset.id)}">
      <span class="preset-card__head">
        <span class="preset-card__name">${escape(preset.name)}</span>
        <span class="qy-badge${preset.local ? ' qy-badge--ok' : ''}">${
          preset.local ? '本地' : '云端'
        }</span>
      </span>
      <span class="preset-card__desc">${escape(kind.name)}${
        host ? ` · ${escape(host)}` : ' · 自定义接口地址'
      }</span>
    </button>`;
  }).join('')}</div>`;

  const dialog = openDialog({
    title: '添加供应商',
    description: '选择预设快速创建，保存前可修改名称、接口地址与密钥',
    wide: true,
    content,
  });

  dialog.body.addEventListener('click', (event) => {
    const card = event.target.closest('[data-preset]');
    if (!card) return;
    const preset = PROVIDER_PRESETS.find((item) => item.id === card.dataset.preset);
    if (!preset) return;
    dialog.close();
    local.mode = 'edit';
    local.isNew = true;
    local.dirty = false;
    local.autoSelectedModel = false;
    local.draft = providerFromPreset(preset.id);
    paintEditor(page, ctx);
    page.querySelector('[data-draft="apiKey"]')?.focus();
  });
}

/* ============================== 导入 / 导出 ============================== */

const EXPORT_FORMAT = 'qingyi.providers';
const EXPORT_FORMAT_VERSION = 1;

function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** 生成导出用的 JSON 结构（纯函数，便于测试） */
export function buildProvidersExport(config, includeKeys = false) {
  const providers = config?.providers || [];
  const settings = config?.settings || {};
  return {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    app: '轻译',
    version: BRAND.version,
    exportedAt: new Date().toISOString(),
    includesApiKeys: Boolean(includeKeys),
    active: { providerId: settings.providerId || '', modelId: settings.modelId || '' },
    providers: providers.map((provider) => ({
      name: provider.name,
      kind: provider.kind,
      baseUrl: provider.baseUrl,
      headers: provider.headers || [],
      models: provider.models || [],
      defaultModel: provider.defaultModel || '',
      temperature: provider.temperature,
      maxTokens: provider.maxTokens,
      enabled: provider.enabled !== false,
      presetId: provider.presetId || '',
      ...(includeKeys ? { apiKey: provider.apiKey || '' } : {}),
    })),
  };
}

/**
 * 合并导入的供应商（纯函数）：
 * - 同名 + 同接口地址视为同一供应商，覆盖配置；导入文件没带 Key 时保留本地 Key
 * - 其余追加；id 冲突时重新生成
 * - 缺少接口地址的条目跳过
 */
export function mergeProviders(current = [], incoming = []) {
  const next = current.slice();
  const usedIds = new Set(next.map((provider) => provider.id));
  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const raw of Array.isArray(incoming) ? incoming : []) {
    if (!raw || typeof raw !== 'object') {
      skipped += 1;
      continue;
    }
    const provider = normalizeProvider(raw);
    if (!provider.baseUrl) {
      skipped += 1;
      continue;
    }
    const sameIndex = next.findIndex(
      (item) => item.name === provider.name && item.baseUrl === provider.baseUrl,
    );
    if (sameIndex >= 0) {
      next[sameIndex] = {
        ...provider,
        id: next[sameIndex].id,
        apiKey: provider.apiKey || next[sameIndex].apiKey,
        createdAt: next[sameIndex].createdAt || provider.createdAt,
        updatedAt: Date.now(),
      };
      updated += 1;
      continue;
    }
    if (!provider.id || usedIds.has(provider.id)) provider.id = uid('p');
    usedIds.add(provider.id);
    next.push(provider);
    added += 1;
  }

  return { providers: next, added, updated, skipped };
}

function openExportDialog(ctx) {
  const content = document.createElement('div');
  content.className = 'export-box';
  content.innerHTML = `
    <p class="qy-hint">导出全部供应商（接口地址、模型列表、请求头与参数），可在另一台设备上导入。</p>
    <label class="qy-toggle-row qy-toggle-row--compact">
      <span class="qy-toggle-row__label">包含 API Key（明文）</span>
      <span class="qy-switch qy-switch--sm">
        <input type="checkbox" data-export-keys />
        <span class="qy-switch__track"></span>
      </span>
    </label>
    <p class="qy-hint qy-hint--warn">勾选后导出的 JSON 里就是可直接使用的密钥，请勿上传到公共仓库或聊天工具。</p>
  `;
  const footer = document.createElement('div');
  footer.className = 'qy-modal__actions';
  footer.innerHTML = `
    <button type="button" class="qy-btn" data-role="cancel">取消</button>
    <button type="button" class="qy-btn qy-btn--primary" data-role="confirm">导出 JSON</button>
  `;

  const dialog = openDialog({ title: '导出供应商配置', content, footer });
  footer.querySelector('[data-role="cancel"]').addEventListener('click', () => dialog.close());
  footer.querySelector('[data-role="confirm"]').addEventListener('click', () => {
    const includeKeys = Boolean(content.querySelector('[data-export-keys]')?.checked);
    const payload = buildProvidersExport(ctx.config, includeKeys);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`qingyi-providers-${stamp}.json`, JSON.stringify(payload, null, 2));
    dialog.close();
    ctx.toast(includeKeys ? '已导出（含 API Key）' : '已导出（不含 API Key）', { type: 'ok' });
  });
}

async function importProviders(page, ctx) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.hidden = true;
  document.body.append(input);

  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    let payload;
    try {
      const text = await file.text();
      payload = JSON.parse(text);
    } catch {
      ctx.toast('导入失败：文件不是有效的 JSON', { type: 'er' });
      return;
    }

    const incoming = Array.isArray(payload) ? payload : payload?.providers;
    if (!Array.isArray(incoming) || !incoming.length) {
      ctx.toast('导入失败：文件里没有供应商配置', { type: 'er' });
      return;
    }

    const { providers: next, added, updated, skipped } = mergeProviders(
      ctx.config.providers || [],
      incoming,
    );

    if (!added && !updated) {
      ctx.toast(
        skipped ? '没有可导入的供应商（缺少接口地址）' : '文件里的供应商已全部存在',
        { type: 'er' },
      );
      return;
    }

    const config = await ctx.save({ providers: next });
    if (!config) return;

    // 当前供应商还没填 Key 时，自动切到刚导入的可用供应商
    const active = config.providers.find((item) => item.id === config.settings.providerId);
    if (active && !active.apiKey) {
      const usable = config.providers.find(
        (item) => item.apiKey && (item.models || []).some((model) => model.enabled !== false),
      );
      if (usable) {
        await ctx.save({
          settings: {
            providerId: usable.id,
            modelId: usable.defaultModel || usable.models.find((model) => model.enabled !== false)?.id,
          },
        });
      }
    }

    paintList(page, ctx);
    const withoutKeys = next.filter((item) => !item.apiKey).length;
    ctx.toast(
      `已导入 ${added} 个、更新 ${updated} 个供应商${withoutKeys ? `（${withoutKeys} 个仍缺少 API Key）` : ''}`,
      { type: 'ok' },
    );
  });

  input.click();
}

/* ============================== 交互：列表 ============================== */

async function activateProvider(page, ctx, id) {
  const provider = ctx.config.providers.find((item) => item.id === id);
  if (!provider) return;
  const models = provider.models || [];
  const modelId =
    provider.defaultModel ||
    models.find((model) => model.enabled !== false)?.id ||
    models[0]?.id ||
    '';
  const config = await ctx.save({ settings: { providerId: id, modelId } });
  if (!config) return;
  paintList(page, ctx);
  ctx.toast(`已切换到「${provider.name}」`, { type: 'ok' });
}

async function deleteProvider(page, ctx, id) {
  const provider = ctx.config.providers.find((item) => item.id === id);
  if (!provider) return;
  if ((ctx.config.providers || []).length <= 1) {
    ctx.toast('至少需要保留一个供应商', { type: 'er' });
    return;
  }
  const confirmed = await confirmDialog({
    title: '删除供应商',
    message: `确定删除「${provider.name}」吗？\n该供应商的模型与密钥会一并移除，已翻译内容不受影响。`,
    confirmText: '删除',
    danger: true,
  });
  if (!confirmed) return;
  const config = await ctx.save({
    providers: ctx.config.providers.filter((item) => item.id !== id),
  });
  if (!config) return;
  paintList(page, ctx);
  ctx.toast('已删除供应商', { type: 'ok' });
}

/* ============================== 交互：编辑器 ============================== */

function markDirty(page) {
  if (local.dirty) return;
  local.dirty = true;
  const status = page.querySelector('[data-draft-status]');
  if (status) {
    status.textContent = '有未保存的修改';
    status.classList.add('is-dirty');
  }
}

function paintModels(page) {
  const holder = page.querySelector('[data-models]');
  const count = page.querySelector('[data-model-count]');
  if (holder) holder.innerHTML = modelsMarkup(local.draft);
  if (count) count.textContent = `${local.draft.models.length} 个`;
}

function paintHeaders(page) {
  const holder = page.querySelector('[data-headers]');
  if (holder) holder.innerHTML = headersMarkup(local.draft);
  const badge = page.querySelector('[data-header-badge]');
  if (badge) {
    const count = local.draft.headers.length;
    badge.textContent = `${count} 个 Header`;
    badge.hidden = count === 0;
  }
}

function addModel(page, ctx) {
  const input = page.querySelector('[data-model-input]');
  const id = String(input?.value || '').trim();
  if (!id) return;
  if (local.draft.models.some((model) => model.id === id)) {
    ctx.toast('该模型已在列表中');
    input.select();
    return;
  }
  local.draft.models.push({ id, name: id, enabled: true });
  if (!local.autoSelectedModel) {
    local.draft.defaultModel = id;
    local.autoSelectedModel = true;
  }
  if (input) input.value = '';
  markDirty(page);
  paintModels(page);
}

function changeKind(page, value) {
  const previous = PROVIDER_KINDS.find((item) => item.id === local.draft.kind);
  const next = PROVIDER_KINDS.find((item) => item.id === value);
  if (!next) return;
  local.draft.kind = value;
  const baseInput = page.querySelector('[data-draft="baseUrl"]');
  if (!local.draft.baseUrl || local.draft.baseUrl === previous?.defaultBaseUrl) {
    local.draft.baseUrl = next.defaultBaseUrl;
    if (baseInput) baseInput.value = next.defaultBaseUrl;
  }
  const hint = page.querySelector('[data-kind-hint]');
  if (hint) hint.textContent = next.desc;
  const keyInput = page.querySelector('[data-draft="apiKey"]');
  if (keyInput) keyInput.placeholder = next.keyHint;
  markDirty(page);
}

async function runTest(page, ctx) {
  const result = page.querySelector('[data-test-result]');
  const button = page.querySelector('[data-act="test"]');
  if (!result || !button) return;
  if (!String(local.draft.baseUrl || '').trim()) {
    ctx.toast('请先填写接口地址（Base URL）', { type: 'er' });
    return;
  }
  button.disabled = true;
  button.classList.add('is-loading');
  result.innerHTML = `<div class="qy-note">${iconHtml(
    'refresh',
    'qy-icon qy-note__icon',
  )}<div>正在发送测试请求…</div></div>`;
  try {
    const data = await sendBg(MESSAGE.testProvider, {
      provider: normalizeProvider({ ...local.draft }),
      model: local.draft.defaultModel || local.draft.models[0]?.id || '',
    });
    result.innerHTML = `<div class="qy-note qy-note--pri">${iconHtml(
      'check-circle',
      'qy-icon qy-note__icon',
    )}<div><strong>连接正常</strong> · 延迟 ${escape(String(data?.ms ?? '—'))} ms · 模型 ${escape(
      local.draft.defaultModel || '默认',
    )}<div class="test-result__sample">${escape(data?.sample || '（无返回内容）')}</div></div></div>`;
    ctx.toast('连接测试通过', { type: 'ok' });
  } catch (error) {
    result.innerHTML = `<div class="qy-note qy-note--er">${iconHtml(
      'alert-circle',
      'qy-icon qy-note__icon',
    )}<div><strong>连接失败</strong><div class="test-result__sample">${escape(
      error.message,
    )}</div></div></div>`;
    ctx.toast(`连接失败：${error.message}`, { type: 'er' });
  } finally {
    button.disabled = false;
    button.classList.remove('is-loading');
  }
}

async function cancelEdit(page, ctx) {
  if (local.dirty) {
    const confirmed = await confirmDialog({
      title: '放弃修改',
      message: '当前供应商的改动尚未保存，确定返回列表吗？',
      confirmText: '放弃修改',
      danger: true,
    });
    if (!confirmed) return;
  }
  local.mode = 'list';
  local.draft = null;
  local.isNew = false;
  local.dirty = false;
  local.autoSelectedModel = false;
  paintList(page, ctx);
}

async function saveDraft(page, ctx) {
  const name = String(local.draft.name || '').trim();
  const baseUrl = String(local.draft.baseUrl || '').trim();
  if (!name) {
    ctx.toast('请填写供应商名称', { type: 'er' });
    page.querySelector('[data-draft="name"]')?.focus();
    return;
  }
  if (!/^https?:\/\//i.test(baseUrl)) {
    ctx.toast('接口地址需要以 http:// 或 https:// 开头', { type: 'er' });
    page.querySelector('[data-draft="baseUrl"]')?.focus();
    return;
  }
  if (!local.draft.models.length) {
    ctx.toast('请至少添加一个模型', { type: 'er' });
    page.querySelector('[data-model-input]')?.focus();
    return;
  }

  const parsedMaxTokens = Number(local.draft.maxTokens);
  const resolvedMaxTokens = Number.isFinite(parsedMaxTokens) && parsedMaxTokens === 0
    ? 0
    : Math.min(DEFAULT_MAX_TOKENS, Math.max(256, Math.round(parsedMaxTokens || DEFAULT_MAX_TOKENS)));
  const provider = normalizeProvider({
    ...local.draft,
    name,
    baseUrl,
    temperature: Math.min(2, Math.max(0, Number(local.draft.temperature) || 0.2)),
    maxTokens: resolvedMaxTokens,
    updatedAt: Date.now(),
  });

  const list = (ctx.config.providers || []).slice();
  const index = list.findIndex((item) => item.id === provider.id);
  if (index >= 0) list[index] = provider;
  else list.push(provider);

  const patch = { providers: list };
  const previousDefault = index >= 0 ? ctx.config.providers[index]?.defaultModel : '';
  const defaultChanged = index >= 0 && provider.defaultModel && provider.defaultModel !== previousDefault;
  // 尚未配置当前供应商，或正在编辑当前激活供应商且默认模型发生变更时，同步切换当前使用模型
  if (!ctx.config.settings.providerId) {
    patch.settings = {
      providerId: provider.id,
      modelId: provider.defaultModel || provider.models[0]?.id || '',
    };
  } else if (ctx.config.settings.providerId === provider.id && defaultChanged) {
    patch.settings = {
      modelId: provider.defaultModel,
    };
  }

  const button = page.querySelector('[data-act="save"]');
  if (button) {
    button.classList.add('is-loading');
    button.disabled = true;
  }
  const config = await ctx.save(patch);
  if (button) {
    button.classList.remove('is-loading');
    button.disabled = false;
  }
  if (!config) return;

  local.mode = 'list';
  local.draft = null;
  local.isNew = false;
  local.dirty = false;
  local.autoSelectedModel = false;
  paintList(page, ctx);
  ctx.toast('供应商已保存', { type: 'ok' });
}

/* ============================== 模型选择弹窗 ============================== */

function openModelsPicker(page, ctx) {
  const dialog = openDialog({
    title: '获取模型列表',
    description: '从供应商接口读取可用模型，勾选后合并到当前草稿',
    wide: true,
    content: `<div class="model-picker">
      <div class="model-picker__bar">
        <div class="qy-search">
          ${iconHtml('search', 'qy-icon qy-search__icon')}
          <input class="qy-input" type="search" data-pick-search placeholder="搜索模型 ID 或名称"
            aria-label="搜索模型" autocomplete="off" />
        </div>
        <label class="qy-row qy-gap-1 qy-hint">
          <input type="checkbox" data-pick-all aria-label="全选当前搜索结果" />全选
        </label>
        <span class="model-picker__count" data-pick-count>0 个</span>
      </div>
      <div class="model-picker__list" data-pick-list aria-live="polite"></div>
    </div>`,
  });

  const list = dialog.body.querySelector('[data-pick-list]');
  const search = dialog.body.querySelector('[data-pick-search]');
  const selectAll = dialog.body.querySelector('[data-pick-all]');
  const countEl = dialog.body.querySelector('[data-pick-count]');
  const existing = new Set(local.draft.models.map((model) => model.id));
  const selected = new Set();
  let models = [];

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'qy-btn';
  cancelBtn.textContent = '取消';
  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'qy-btn qy-btn--primary';
  confirmBtn.textContent = '添加所选';
  confirmBtn.disabled = true;
  dialog.footer.append(cancelBtn, confirmBtn);
  cancelBtn.addEventListener('click', () => dialog.close());

  const updateCount = () => {
    const total = models.filter((model) => !existing.has(model.id)).length;
    countEl.textContent = `${selected.size} 已选 / ${total} 个`;
    confirmBtn.disabled = selected.size === 0;
    confirmBtn.textContent = selected.size ? `添加所选（${selected.size}）` : '添加所选';
  };

  /** 当前搜索结果里还能被勾选的模型 */
  const pickableModels = () => {
    const term = String(search.value || '').trim().toLowerCase();
    return models.filter(
      (model) =>
        !existing.has(model.id) &&
        (!term ||
          model.id.toLowerCase().includes(term) ||
          String(model.name || '').toLowerCase().includes(term)),
    );
  };

  /** 全选框反映当前搜索结果：全选=勾上、部分=半选、全不选=不勾 */
  const syncSelectAll = () => {
    const pickable = pickableModels();
    const chosen = pickable.filter((model) => selected.has(model.id)).length;
    selectAll.disabled = pickable.length === 0;
    selectAll.checked = pickable.length > 0 && chosen === pickable.length;
    selectAll.indeterminate = chosen > 0 && chosen < pickable.length;
  };

  const paintRows = () => {
    const term = String(search.value || '').trim().toLowerCase();
    const visible = models.filter(
      (model) =>
        !term ||
        model.id.toLowerCase().includes(term) ||
        String(model.name || '').toLowerCase().includes(term),
    );
    if (!visible.length) {
      list.innerHTML = '<div class="model-empty">没有匹配的模型</div>';
      updateCount();
      syncSelectAll();
      return;
    }
    list.innerHTML = visible
      .map((model) => {
        const added = existing.has(model.id);
        const checked = added || selected.has(model.id);
        return `<label class="model-pick${added ? ' is-added' : ''}">
          <input type="checkbox" data-pick-id="${escape(model.id)}" ${
            checked ? 'checked' : ''
          } ${added ? 'disabled' : ''} />
          <span class="model-pick__id">${escape(model.id)}</span>
          ${
            added
              ? '<span class="qy-badge">已添加</span>'
              : `<span class="model-pick__name">${escape(
                  model.name && model.name !== model.id ? model.name : '',
                )}</span>`
          }
        </label>`;
      })
      .join('');
    updateCount();
    syncSelectAll();
  };

  const load = async () => {
    list.innerHTML = `<div class="model-picker__loading">${'<div class="qy-skeleton" style="height:34px"></div>'.repeat(
      5,
    )}</div>`;
    try {
      const data = await sendBg(MESSAGE.listModels, {
        provider: normalizeProvider({ ...local.draft }),
      });
      models = Array.isArray(data?.models) ? data.models : [];
      if (!models.length) throw new Error('接口没有返回模型');
      paintRows();
    } catch (error) {
      list.innerHTML = `<div class="qy-note qy-note--er">${iconHtml(
        'alert-circle',
        'qy-icon qy-note__icon',
      )}<div>获取失败：${escape(error.message)}</div></div>
      <div style="margin-top: 10px"><button type="button" class="qy-btn qy-btn--sm" data-pick-retry>重试</button></div>`;
    }
  };

  list.addEventListener('change', (event) => {
    const box = event.target.closest('[data-pick-id]');
    if (!box) return;
    if (box.checked) selected.add(box.dataset.pickId);
    else selected.delete(box.dataset.pickId);
    updateCount();
    syncSelectAll();
  });

  list.addEventListener('click', (event) => {
    if (event.target.closest('[data-pick-retry]')) load();
  });

  search.addEventListener('input', paintRows);

  selectAll.addEventListener('change', () => {
    // 点击半选状态的框时浏览器会置为 checked，用它作为本次的目标状态
    const target = selectAll.checked;
    for (const model of pickableModels()) {
      if (target) selected.add(model.id);
      else selected.delete(model.id);
    }
    paintRows();
  });

  confirmBtn.addEventListener('click', () => {
    let added = 0;
    let firstAddedId = '';
    for (const id of selected) {
      if (local.draft.models.some((model) => model.id === id)) continue;
      const found = models.find((model) => model.id === id);
      local.draft.models.push({ id, name: found?.name || id, enabled: true });
      if (!firstAddedId) firstAddedId = id;
      added += 1;
    }
    if (firstAddedId) {
      local.draft.defaultModel = firstAddedId;
      local.autoSelectedModel = true;
    } else if (!local.draft.defaultModel) {
      local.draft.defaultModel = local.draft.models[0]?.id || '';
    }
    markDirty(page);
    paintModels(page);
    dialog.close();
    ctx.toast(added ? `已添加 ${added} 个模型` : '没有新增模型', {
      type: added ? 'ok' : 'info',
    });
  });

  load();
}

/* ============================== 事件分发 ============================== */

function onPageClick(page, event, ctx) {
  const actionEl = event.target.closest('[data-act]');
  const action = actionEl?.dataset.act;

  if (local.mode === 'list') {
    if (action === 'add') {
      openPresetPicker(page, ctx);
      return;
    }
    if (action === 'export') {
      openExportDialog(ctx);
      return;
    }
    if (action === 'import') {
      importProviders(page, ctx);
      return;
    }
    const card = event.target.closest('[data-prov-id]');
    if (!card) return;
    const id = card.dataset.provId;
    if (action === 'edit') {
      const provider = ctx.config.providers.find((item) => item.id === id);
      if (!provider) return;
      local.mode = 'edit';
      local.isNew = false;
      local.dirty = false;
      local.autoSelectedModel = false;
      local.draft = normalizeProvider(structuredCloneSafe(provider));
      paintEditor(page, ctx);
    } else if (action === 'delete') {
      deleteProvider(page, ctx, id);
    } else if (action === 'activate') {
      activateProvider(page, ctx, id);
    }
    return;
  }

  // 编辑模式
  const kindButton = event.target.closest('[data-seg="kind"] .qy-seg__item');
  if (kindButton) {
    if (kindButton.classList.contains('is-active')) return;
    for (const item of page.querySelectorAll('[data-seg="kind"] .qy-seg__item')) {
      const active = item === kindButton;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-pressed', String(active));
    }
    changeKind(page, kindButton.dataset.value);
    return;
  }

  if (action === 'toggle-key') {
    const input = page.querySelector('[data-draft="apiKey"]');
    if (!input) return;
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    actionEl.innerHTML = iconHtml(reveal ? 'eye-off' : 'eye', 'qy-icon qy-icon--sm');
    actionEl.setAttribute('aria-pressed', String(reveal));
    actionEl.setAttribute('aria-label', reveal ? '隐藏 API Key' : '显示 API Key');
    return;
  }

  if (action === 'toggle-adv') {
    const adv = actionEl.closest('[data-adv]');
    const open = adv.dataset.open !== 'true';
    adv.dataset.open = String(open);
    actionEl.setAttribute('aria-expanded', String(open));
    return;
  }

  if (action === 'add-header') {
    local.draft.headers.push({ name: '', value: '' });
    markDirty(page);
    paintHeaders(page);
    return;
  }

  if (action === 'remove-header') {
    local.draft.headers.splice(Number(actionEl.dataset.headerIndex), 1);
    markDirty(page);
    paintHeaders(page);
    return;
  }

  if (action === 'set-default') {
    const row = actionEl.closest('[data-model-id]');
    if (!row) return;
    local.draft.defaultModel = row.dataset.modelId;
    local.autoSelectedModel = true;
    markDirty(page);
    paintModels(page);
    return;
  }

  if (action === 'remove-model') {
    const row = actionEl.closest('[data-model-id]');
    if (!row) return;
    const id = row.dataset.modelId;
    local.draft.models = local.draft.models.filter((model) => model.id !== id);
    if (local.draft.defaultModel === id) {
      local.draft.defaultModel = local.draft.models[0]?.id || '';
      local.autoSelectedModel = false;
    }
    markDirty(page);
    paintModels(page);
    return;
  }

  if (action === 'add-model') {
    addModel(page, ctx);
    return;
  }

  if (action === 'fetch-models') {
    openModelsPicker(page, ctx);
    return;
  }

  if (action === 'test') {
    runTest(page, ctx);
    return;
  }

  if (action === 'cancel') {
    cancelEdit(page, ctx);
    return;
  }

  if (action === 'save') {
    saveDraft(page, ctx);
  }
}

function onPageInput(page, event) {
  if (local.mode !== 'edit' || !local.draft) return;
  const el = event.target;

  if (el.matches('[data-draft]')) {
    const key = el.dataset.draft;
    if (key === 'temperature' || key === 'maxTokens') local.draft[key] = Number(el.value);
    else local.draft[key] = el.value;
    markDirty(page);
    return;
  }

  if (el.matches('[data-header-key]')) {
    const header = local.draft.headers[Number(el.dataset.headerIndex)];
    if (!header) return;
    header[el.dataset.headerKey] = el.value;
    markDirty(page);
  }
}

function onPageChange(page, event) {
  if (local.mode !== 'edit' || !local.draft) return;
  const el = event.target;

  if (el.matches('[data-toggle="enabled"]')) {
    local.draft.enabled = el.checked;
    markDirty(page);
    return;
  }

  if (el.matches('[data-model-toggle]')) {
    const row = el.closest('[data-model-id]');
    const model = local.draft.models.find((item) => item.id === row?.dataset.modelId);
    if (!model) return;
    model.enabled = el.checked;
    row.classList.toggle('is-off', !el.checked);
    markDirty(page);
  }
}

function onPageKeydown(page, event, ctx) {
  if (local.mode !== 'edit') return;
  if (event.key !== 'Enter') return;
  const input = event.target.closest('[data-model-input]');
  if (!input) return;
  event.preventDefault();
  addModel(page, ctx);
}

/** structuredClone 不可用时回退到 JSON 深拷贝 */
function structuredCloneSafe(value) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* fall through */
    }
  }
  return JSON.parse(JSON.stringify(value));
}
