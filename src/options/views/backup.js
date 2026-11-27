/**
 * 轻译 — 设置页 · 备份（WebDAV）
 *
 * 把全部设置与供应商备份到用户自己的 WebDAV 服务器，支持新建 / 列出 / 恢复 / 删除。
 * 服务器凭据单独存放在 qingyi.webdav 键里，不随配置导出。
 */

import { MESSAGE } from '../../common/constants.js';
import { sendBg } from '../../common/messaging.js';
import { confirmDialog } from '../../common/dom-ui.js';
import { iconHtml } from '../../common/icons.js';
import { escapeHtml } from '../../common/utils.js';
import {
  DEFAULT_WEBDAV,
  isWebdavConfigured,
  readWebdavSettings,
  writeWebdavSettings,
} from '../../common/webdav-store.js';

const escape = escapeHtml;

let local = {
  settings: { ...DEFAULT_WEBDAV },
  backups: [],
  loading: false,
  error: '',
  busy: '',
  notice: '',
};

export function destroy() {
  local = {
    settings: { ...DEFAULT_WEBDAV },
    backups: [],
    loading: false,
    error: '',
    busy: '',
    notice: '',
  };
}

/* ============================== 格式化 ============================== */

function formatTime(value) {
  const time = Date.parse(value || '');
  if (!time) return '—';
  const date = new Date(time);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function formatSize(bytes) {
  const size = Number(bytes) || 0;
  if (!size) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/* ============================== 渲染 ============================== */

export function render(root, ctx) {
  const page = document.createElement('div');
  page.className = 'backup-page';
  root.append(page);
  paintStructure(page, ctx);
  page.addEventListener('click', (event) => onPageClick(page, event, ctx));
  page.addEventListener('input', (event) => onPageInput(page, event));
  page.addEventListener('change', (event) => onPageChange(page, event));
  paintSettings(page);
  paintList(page);
  paintNotes(page);

  readWebdavSettings().then((settings) => {
    local.settings = settings;
    paintSettings(page);
    if (isWebdavConfigured(settings)) loadBackups(page, ctx, { silent: true });
  });

  return () => destroy();
}

function paintSettings(page) {
  const { settings, busy } = local;
  const configured = isWebdavConfigured(settings);
  const section = page.querySelector('[data-section="server"]');
  if (!section) return;
  section.innerHTML = `
    <div class="backup-form">
      <label class="backup-field">
        <span class="backup-field__label">服务器地址</span>
        <input class="qy-input qy-mono" data-webdav="baseUrl" type="url" spellcheck="false"
          autocomplete="off" placeholder="https://dav.example.com/dav"
          value="${escape(settings.baseUrl)}" />
        <span class="backup-field__hint">支持 Nextcloud、坚果云、群晖、Alist 等标准 WebDAV 服务。</span>
      </label>
      <div class="backup-form__row">
        <label class="backup-field">
          <span class="backup-field__label">用户名</span>
          <input class="qy-input" data-webdav="username" type="text" spellcheck="false"
            autocomplete="username" placeholder="可选" value="${escape(settings.username)}" />
        </label>
        <label class="backup-field">
          <span class="backup-field__label">密码</span>
          <span class="backup-field__password">
            <input class="qy-input" data-webdav="password" type="password" spellcheck="false"
              autocomplete="current-password" placeholder="可选" value="${escape(settings.password)}" />
            <button type="button" class="qy-icon-btn" data-act="toggle-password"
              aria-label="显示密码" aria-pressed="false">${iconHtml('eye', 'qy-icon qy-icon--sm')}</button>
          </span>
        </label>
      </div>
      <div class="backup-form__row">
        <label class="backup-field">
          <span class="backup-field__label">远端目录</span>
          <input class="qy-input qy-mono" data-webdav="dir" type="text" spellcheck="false"
            autocomplete="off" placeholder="qingyi" value="${escape(settings.dir)}" />
          <span class="backup-field__hint">备份保存在该目录下，文件名以 ${'qingyi-backup-'} 开头。</span>
        </label>
      </div>
      <label class="qy-toggle-row backup-toggle">
        <span class="qy-toggle-row__text">
          <span class="qy-toggle-row__title">备份时包含 API Key</span>
          <span class="qy-toggle-row__desc">关闭后只备份接口地址与模型列表，恢复时需要重新填 Key。</span>
        </span>
        <span class="qy-switch">
          <input type="checkbox" data-webdav-toggle="includeKeys" ${settings.includeKeys ? 'checked' : ''} />
          <span class="qy-switch__track"></span>
        </span>
      </label>
      <div class="backup-actions">
        <button type="button" class="qy-btn" data-act="test" ${busy === 'test' ? 'disabled' : ''}>
          ${iconHtml('activity', 'qy-icon qy-icon--sm')}${busy === 'test' ? '测试中…' : '测试连接'}
        </button>
        <button type="button" class="qy-btn" data-act="save" ${busy === 'save' ? 'disabled' : ''}>
          ${iconHtml('save', 'qy-icon qy-icon--sm')}${busy === 'save' ? '保存中…' : '保存配置'}
        </button>
      </div>
      ${local.notice ? `<div class="backup-notice">${iconHtml('check-circle', 'qy-icon qy-icon--sm')}<span>${escape(local.notice)}</span></div>` : ''}
      ${!configured ? '<div class="backup-notice backup-notice--muted">填写服务器地址后即可测试连接与备份。</div>' : ''}
    </div>
  `;
}

function paintList(page) {
  const section = page.querySelector('[data-section="backups"]');
  if (!section) return;
  const { backups, loading, error, busy } = local;

  let body = '';
  if (loading) {
    body = `<div class="backup-list__state">${'<div class="qy-skeleton" style="height:38px;margin-bottom:8px"></div>'.repeat(3)}</div>`;
  } else if (error) {
    body = `<div class="qy-note qy-note--er">${iconHtml('alert-circle', 'qy-icon qy-note__icon')}<div>${escape(error)}</div></div>`;
  } else if (!backups.length) {
    body = `<div class="backup-list__state">还没有备份。点击「新建备份」把当前设置与供应商上传到服务器。</div>`;
  } else {
    body = `<div class="backup-table">
      <div class="backup-table__head">
        <span>时间</span><span>大小</span><span>版本</span><span>操作</span>
      </div>
      ${backups
        .map(
          (item) => `<div class="backup-row" data-backup="${escape(item.name)}" title="${escape(
            item.name,
          )}">
            <span class="backup-row__time qy-mono">${escape(
              formatTime(item.modified || item.createdAt),
            )}</span>
            <span class="backup-row__size">${escape(formatSize(item.size))}</span>
            <span class="backup-row__version">${escape(item.version || '—')}</span>
            <span class="backup-row__actions">
              <button type="button" class="qy-btn qy-btn--sm" data-act="restore" ${
                busy === `restore:${item.name}` ? 'disabled' : ''
              }>${busy === `restore:${item.name}` ? '恢复中…' : '恢复'}</button>
              <button type="button" class="qy-btn qy-btn--sm backup-btn--danger" data-act="delete" ${
                busy === `delete:${item.name}` ? 'disabled' : ''
              }>${busy === `delete:${item.name}` ? '删除中…' : '删除'}</button>
            </span>
          </div>`,
        )
        .join('')}
    </div>`;
  }

  section.innerHTML = body;
}

function paintNotes(page) {
  const section = page.querySelector('[data-section="notes"]');
  if (!section) return;
  section.innerHTML = `
    <ul class="backup-notes">
      <li>备份内容：全部设置（语言、显示模式、划词、字幕、提示词、术语表）与所有供应商配置。</li>
      <li>备份文件是明文 JSON，存放在你自己的 WebDAV 服务器上；包含 API Key 时请确保服务器使用 HTTPS 且访问受控。</li>
      <li>恢复会覆盖当前的设置与供应商列表，建议先新建一份备份再恢复。</li>
      <li>服务器密码只保存在本机浏览器存储里，不会写进备份文件。</li>
    </ul>
  `;
}

/* ============================== 交互 ============================== */

function onPageInput(page, event) {
  const field = event.target.closest('[data-webdav]');
  if (!field) return;
  const key = field.dataset.webdav;
  local.settings = { ...local.settings, [key]: field.value };
}

function onPageChange(page, event) {
  const toggle = event.target.closest('[data-webdav-toggle]');
  if (!toggle) return;
  local.settings = { ...local.settings, [toggle.dataset.webdavToggle]: toggle.checked };
}

async function onPageClick(page, event, ctx) {
  const button = event.target.closest('[data-act]');
  if (!button) return;
  const action = button.dataset.act;
  const row = event.target.closest('[data-backup]');

  if (action === 'toggle-password') {
    const input = page.querySelector('[data-webdav="password"]');
    if (!input) return;
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    button.innerHTML = iconHtml(reveal ? 'eye-off' : 'eye', 'qy-icon qy-icon--sm');
    button.setAttribute('aria-pressed', String(reveal));
    button.setAttribute('aria-label', reveal ? '隐藏密码' : '显示密码');
    return;
  }

  if (action === 'save') {
    await saveSettings(page, ctx);
    return;
  }

  if (action === 'test') {
    await testConnection(page, ctx);
    return;
  }

  if (action === 'refresh') {
    await saveIfNeeded(page, ctx, { silent: true });
    await loadBackups(page, ctx);
    return;
  }

  if (action === 'create') {
    await saveIfNeeded(page, ctx, { silent: true });
    await createBackup(page, ctx);
    return;
  }

  if (action === 'restore' && row) {
    await restoreBackup(page, ctx, row.dataset.backup);
    return;
  }

  if (action === 'delete' && row) {
    await removeBackup(page, ctx, row.dataset.backup);
  }
}

async function saveSettings(page, ctx) {
  local.busy = 'save';
  local.notice = '';
  paintSettings(page);
  try {
    const next = await writeWebdavSettings(local.settings);
    local.settings = next;
    if (!isWebdavConfigured(next)) {
      throw new Error('请先填写 WebDAV 服务器地址');
    }
    local.notice = '配置已保存到本机';
    ctx.toast('WebDAV 配置已保存', { type: 'ok' });
  } catch (error) {
    ctx.toast(`保存失败：${error.message}`, { type: 'er' });
  } finally {
    local.busy = '';
    paintSettings(page);
  }
}

/** 备份/刷新前先把当前输入的地址保存下来，避免用户以为填了就生效 */
async function saveIfNeeded(page, ctx, { silent = false } = {}) {
  if (!isWebdavConfigured(local.settings)) {
    if (!silent) ctx.toast('请先填写 WebDAV 服务器地址', { type: 'er' });
    return false;
  }
  const saved = await readWebdavSettings();
  const changed =
    saved.baseUrl !== local.settings.baseUrl ||
    saved.username !== local.settings.username ||
    saved.password !== local.settings.password ||
    saved.dir !== local.settings.dir ||
    saved.includeKeys !== local.settings.includeKeys;
  if (changed) {
    local.settings = await writeWebdavSettings(local.settings);
  }
  return true;
}

async function testConnection(page, ctx) {
  local.busy = 'test';
  local.notice = '';
  paintSettings(page);
  try {
    if (!(await saveIfNeeded(page, ctx))) return;
    const data = await sendBg(MESSAGE.webdavTest);
    local.notice = `连接成功：${data?.url || local.settings.baseUrl}`;
    ctx.toast('连接成功', { type: 'ok' });
    await loadBackups(page, ctx, { silent: true });
  } catch (error) {
    local.notice = '';
    ctx.toast(`连接失败：${error.message}`, { type: 'er' });
  } finally {
    local.busy = '';
    paintSettings(page);
  }
}

async function loadBackups(page, ctx, { silent = false } = {}) {
  if (!isWebdavConfigured(local.settings)) return;
  local.loading = true;
  local.error = '';
  paintList(page);
  try {
    const data = await sendBg(MESSAGE.webdavList);
    local.backups = Array.isArray(data?.backups) ? data.backups : [];
    local.error = '';
  } catch (error) {
    local.backups = [];
    local.error = `读取备份列表失败：${error.message}`;
    if (!silent) ctx.toast(local.error, { type: 'er' });
  } finally {
    local.loading = false;
    paintList(page);
  }
}

async function createBackup(page, ctx) {
  local.busy = 'create';
  paintList(page);
  try {
    const data = await sendBg(MESSAGE.webdavCreate);
    ctx.toast(`已备份到 ${data?.name || '服务器'}`, { type: 'ok' });
    await loadBackups(page, ctx, { silent: true });
  } catch (error) {
    ctx.toast(`备份失败：${error.message}`, { type: 'er' });
  } finally {
    local.busy = '';
    paintList(page);
  }
}

async function restoreBackup(page, ctx, name) {
  const confirmed = await confirmDialog({
    title: '恢复备份',
    message: `将用「${name}」覆盖当前的设置与供应商列表。\n当前配置不会自动另存，建议先新建一份备份。`,
    confirmText: '恢复',
    danger: true,
  });
  if (!confirmed) return;

  local.busy = `restore:${name}`;
  paintList(page);
  try {
    const data = await sendBg(MESSAGE.webdavRestore, { name });
    ctx.toast(
      `已恢复 ${data?.restored?.providers ?? 0} 个供应商与全部设置`,
      { type: 'ok' },
    );
  } catch (error) {
    ctx.toast(`恢复失败：${error.message}`, { type: 'er' });
  } finally {
    local.busy = '';
    paintList(page);
  }
}

async function removeBackup(page, ctx, name) {
  const confirmed = await confirmDialog({
    title: '删除备份',
    message: `确定删除服务器上的「${name}」吗？删除后无法找回。`,
    confirmText: '删除',
    danger: true,
  });
  if (!confirmed) return;

  local.busy = `delete:${name}`;
  paintList(page);
  try {
    await sendBg(MESSAGE.webdavDelete, { name });
    local.backups = local.backups.filter((item) => item.name !== name);
    ctx.toast('备份已删除', { type: 'ok' });
  } catch (error) {
    ctx.toast(`删除失败：${error.message}`, { type: 'er' });
  } finally {
    local.busy = '';
    paintList(page);
  }
}

/* ============================== 骨架 ============================== */

function paintStructure(page, ctx) {
  const { ui } = ctx;
  page.innerHTML = `
    ${ui.pageHead({
      title: '备份',
      desc: '把所有设置与供应商备份到你自己的 WebDAV 服务器，换设备时可一键恢复。',
    })}
    ${ui.card({
      title: 'WebDAV 服务器',
      icon: 'cloud',
      body: '<div data-section="server"></div>',
    })}
    ${ui.card({
      title: '备份文件',
      icon: 'save',
      headActions: `<button type="button" class="qy-btn qy-btn--sm" data-act="refresh">${iconHtml(
        'refresh',
        'qy-icon qy-icon--sm',
      )}刷新</button>
      <button type="button" class="qy-btn qy-btn--sm qy-btn--primary" data-act="create">${iconHtml(
        'upload',
        'qy-icon qy-icon--sm',
      )}新建备份</button>`,
      body: '<div data-section="backups"></div>',
    })}
    ${ui.card({
      title: '说明',
      icon: 'info',
      body: '<div data-section="notes"></div>',
    })}
  `;
}
