/**
 * 轻译 — 设置页 · 错误日志
 * 展示本地记录的翻译失败详情（错误码、HTTP 状态、供应商与模型、站点），可清空。
 * 日志只保存在 chrome.storage.local，不记录网页或字幕原文。
 */

import { MESSAGE } from '../../common/constants.js';
import { sendBg } from '../../common/messaging.js';
import { confirmDialog } from '../../common/dom-ui.js';
import { iconHtml } from '../../common/icons.js';
import { escapeHtml } from '../../common/utils.js';

const escape = escapeHtml;

const SCOPE_LABELS = {
  page: '网页',
  subtitle: '字幕',
  selection: '划词',
  translate: '翻译',
};

function formatTime(value) {
  const date = new Date(Number(value) || 0);
  if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return '时间未知';
  return date.toLocaleString('zh-CN', { hour12: false });
}

function codeLabel(entry) {
  return Number(entry?.status) ? `HTTP ${entry.status}` : String(entry?.code || 'error');
}

function itemMarkup(entry) {
  const scope = SCOPE_LABELS[entry?.scope] || String(entry?.scope || '翻译');
  const rows = [
    ['错误码', String(entry?.code || 'error')],
    ['HTTP 状态', Number(entry?.status) ? String(entry.status) : '—'],
    ['供应商', entry?.provider || '—'],
    ['模型', entry?.model || '—'],
    ['站点', entry?.host || '—'],
    ['错误详情', entry?.detail || '供应商未返回更具体的说明'],
  ]
    .map(
      ([key, value]) =>
        `<span class="log-row"><span class="log-key">${escape(key)}</span><span class="log-val">${escape(
          value,
        )}</span></span>`,
    )
    .join('');

  return `<article class="qy-card log-item">
    <header class="log-item__head">
      <span class="qy-badge">${escape(scope)}</span>
      <span class="log-code">${escape(codeLabel(entry))}</span>
      <span class="log-time">${escape(formatTime(entry?.at))}</span>
    </header>
    <p class="log-message">${escape(String(entry?.message || '未知错误'))}</p>
    <details class="log-details">
      <summary>详细信息</summary>
      <div class="log-rows">${rows}</div>
    </details>
  </article>`;
}

function paintList(holder, entries) {
  if (!entries.length) {
    holder.innerHTML = `<div class="qy-note">${iconHtml(
      'info',
      'qy-icon qy-note__icon',
    )}<div>暂无失败记录。翻译成功时不会写入日志，最多保留最近 120 条。</div></div>`;
    return;
  }
  holder.innerHTML = `<div class="log-list">${entries.map(itemMarkup).join('')}</div>`;
}

export function render(root, ctx) {
  const { ui } = ctx;

  root.innerHTML = `
    ${ui.pageHead({
      title: '错误日志',
      desc: '记录当前浏览器内翻译失败的详细信息，便于排查供应商、网络或密钥问题。',
      actions: `<button type="button" class="qy-btn" data-act="refresh">
          ${iconHtml('refresh', 'qy-icon qy-icon--sm')}刷新
        </button>
        <button type="button" class="qy-btn qy-btn--danger" data-act="clear">
          ${iconHtml('trash', 'qy-icon qy-icon--sm')}清空日志
        </button>`,
    })}

    <div data-log-count class="log-count">正在读取…</div>
    <div data-log-list></div>

    ${ui.note({
      icon: 'shield',
      html: '日志仅保存在本机浏览器中，只包含错误码、状态、供应商与站点等元信息，不包含网页或字幕原文。',
    })}
  `;

  const list = root.querySelector('[data-log-list]');
  const count = root.querySelector('[data-log-count]');

  const load = async () => {
    if (count) count.textContent = '正在读取…';
    let entries = [];
    try {
      const data = await sendBg(MESSAGE.getErrorLog, {});
      entries = Array.isArray(data?.entries) ? data.entries : [];
    } catch (error) {
      if (list) {
        list.innerHTML = ui.note({
          tone: 'er',
          icon: 'alert-circle',
          html: `读取日志失败：${escape(error?.message || '未知错误')}`,
        });
      }
      if (count) count.textContent = '';
      return;
    }
    if (count) {
      count.textContent = entries.length
        ? `共 ${entries.length} 条失败记录（最新在最前）`
        : '暂无失败记录';
    }
    if (list) paintList(list, entries);
  };

  root.querySelector('[data-act="refresh"]')?.addEventListener('click', () => {
    void load();
  });

  root.querySelector('[data-act="clear"]')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const confirmed = await confirmDialog({
      title: '清空错误日志',
      message: '将删除本机保存的全部翻译失败记录，操作不可撤销。确定继续吗？',
      confirmText: '清空',
      danger: true,
    });
    if (!confirmed) return;
    button.disabled = true;
    button.classList.add('is-loading');
    try {
      await sendBg(MESSAGE.clearErrorLog, {});
      ctx.toast('错误日志已清空', { type: 'ok' });
      await load();
    } catch (error) {
      ctx.toast(`清空失败：${error?.message || '未知错误'}`, { type: 'er' });
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  });

  void load();
}
