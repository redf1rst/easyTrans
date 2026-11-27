/**
 * 轻译 — 页面通用交互组件（Toast / 对话框 / 复制 / 小工具）
 * 依赖 tokens.css + ui-kit.css。
 */

import { iconHtml } from './icons.js';

/* ------------------------------- DOM 小工具 ------------------------------- */

export function h(tag, props = {}, children = []) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'html') el.innerHTML = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'attrs') {
      for (const [attr, attrValue] of Object.entries(value)) {
        if (attrValue != null) el.setAttribute(attr, attrValue);
      }
    } else el.setAttribute(key, value);
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function clear(el) {
  while (el?.firstChild) el.removeChild(el.firstChild);
}

/* --------------------------------- Toast --------------------------------- */

let toastHost = null;

function ensureToastHost() {
  if (!toastHost || !toastHost.isConnected) {
    toastHost = document.createElement('div');
    toastHost.className = 'qy-toast-host';
    toastHost.setAttribute('role', 'status');
    toastHost.setAttribute('aria-live', 'polite');
    document.body.append(toastHost);
  }
  return toastHost;
}

/**
 * @param {string} message
 * @param {{type?:'info'|'ok'|'er', duration?:number, icon?:string}} options
 */
export function toast(message, options = {}) {
  const { type = 'info', duration = 2400, icon } = options;
  const host = ensureToastHost();
  const node = document.createElement('div');
  node.className = `qy-toast${type === 'ok' ? ' qy-toast--ok' : type === 'er' ? ' qy-toast--er' : ''}`;
  const iconName = icon || (type === 'ok' ? 'check-circle' : type === 'er' ? 'alert-circle' : 'info');
  node.innerHTML = `<span class="qy-toast__icon">${iconHtml(iconName, 'qy-icon qy-icon--sm')}</span><span></span>`;
  node.lastElementChild.textContent = String(message);
  host.append(node);

  const remove = () => {
    node.classList.add('is-leaving');
    setTimeout(() => node.remove(), 220);
  };
  const timer = setTimeout(remove, duration);
  node.addEventListener('click', () => {
    clearTimeout(timer);
    remove();
  });
  return { close: remove };
}

/* -------------------------------- 对话框 -------------------------------- */

function createOverlay() {
  const overlay = document.createElement('div');
  overlay.className = 'qy-overlay';
  document.body.append(overlay);
  return overlay;
}

function focusFirst(container) {
  const target = container.querySelector(
    'input:not([type=hidden]), textarea, select, button.qy-btn--primary, button',
  );
  target?.focus?.();
}

/**
 * 通用模态框。
 * @returns {{root:HTMLElement, body:HTMLElement, footer:HTMLElement, close:Function, overlay:HTMLElement}}
 */
export function openDialog({
  title = '',
  description = '',
  content = null,
  footer = null,
  wide = false,
  closable = true,
  onClose = null,
  initialFocus = null,
} = {}) {
  const overlay = createOverlay();
  const modal = document.createElement('div');
  modal.className = `qy-modal${wide ? ' qy-modal--wide' : ''}`;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-label', title || '对话框');

  const head = document.createElement('div');
  head.className = 'qy-modal__head';
  head.innerHTML = `<div><div class="qy-modal__title"></div>${
    description ? '<div class="qy-modal__desc"></div>' : ''
  }</div>`;
  head.querySelector('.qy-modal__title').textContent = title;
  if (description) head.querySelector('.qy-modal__desc').textContent = description;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'qy-icon-btn';
  closeBtn.setAttribute('aria-label', '关闭');
  closeBtn.innerHTML = iconHtml('x');
  if (closable) head.append(closeBtn);

  const body = document.createElement('div');
  body.className = 'qy-modal__body qy-scroll';
  if (content) {
    if (content instanceof Node) body.append(content);
    else body.innerHTML = content;
  }

  const foot = document.createElement('div');
  foot.className = 'qy-modal__foot';
  if (footer) {
    if (footer instanceof Node) foot.append(footer);
    else foot.innerHTML = footer;
  }

  // 底栏始终挂载：调用方可能在 openDialog 返回后再往 footer 里追加按钮（confirmDialog 就是这样）。
  // 空底栏由 .qy-modal__foot:empty 隐藏。
  modal.append(head, body, foot);
  overlay.append(modal);

  let closed = false;
  const close = (result) => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown, true);
    overlay.style.animation = 'qy-fade 140ms var(--ease) reverse both';
    setTimeout(() => overlay.remove(), 140);
    onClose?.(result);
  };

  const onKeydown = (event) => {
    if (event.key === 'Escape' && closable) {
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKeydown, true);

  if (closable) {
    closeBtn.addEventListener('click', () => close());
    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) close();
    });
  }

  requestAnimationFrame(() => {
    if (initialFocus) {
      const target =
        typeof initialFocus === 'string' ? modal.querySelector(initialFocus) : initialFocus;
      target?.focus?.();
    } else {
      focusFirst(body);
    }
  });

  return { root: modal, body, footer: foot, close, overlay };
}

/** 确认框，返回 Promise<boolean> */
export function confirmDialog({
  title = '确认操作',
  message = '',
  confirmText = '确定',
  cancelText = '取消',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let result = false;
    const content = document.createElement('div');
    content.className = 'qy-hint';
    content.style.whiteSpace = 'pre-line';
    content.textContent = message;

    const dialog = openDialog({
      title,
      content,
      onClose: () => resolve(result),
    });

    const actions = document.createElement('div');
    actions.className = 'qy-row qy-gap-2';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'qy-btn';
    cancel.textContent = cancelText;
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = `qy-btn ${danger ? 'qy-btn--danger' : 'qy-btn--primary'}`;
    ok.textContent = confirmText;
    actions.append(cancel, ok);
    dialog.footer.append(actions);

    cancel.addEventListener('click', () => dialog.close());
    ok.addEventListener('click', () => {
      result = true;
      dialog.close();
    });
    ok.focus();
  });
}

/* -------------------------------- 复制 -------------------------------- */

export async function copyText(text) {
  const value = String(text ?? '');
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const area = document.createElement('textarea');
      area.value = value;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/* ------------------------------ 其他工具 ------------------------------ */

export function setButtonLoading(button, loading, loadingText) {
  if (!button) return;
  if (loading) {
    button.dataset.label = button.textContent;
    button.classList.add('is-loading');
    button.disabled = true;
    if (loadingText) button.textContent = loadingText;
  } else {
    button.classList.remove('is-loading');
    button.disabled = false;
    if (button.dataset.label) {
      button.textContent = button.dataset.label;
      delete button.dataset.label;
    }
  }
}

export function debounceInput(fn, wait = 200) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

/** 简易下拉：返回 {root, close, isOpen} */
export function attachMenu(anchor, items, { align = 'left', width } = {}) {
  const menu = document.createElement('div');
  menu.className = 'qy-menu qy-scroll';
  if (width) menu.style.width = `${width}px`;
  for (const item of items) {
    if (item.type === 'sep') {
      const sep = document.createElement('div');
      sep.className = 'qy-menu__sep';
      menu.append(sep);
      continue;
    }
    if (item.type === 'label') {
      const label = document.createElement('div');
      label.className = 'qy-menu__label';
      label.textContent = item.label;
      menu.append(label);
      continue;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `qy-menu__item${item.active ? ' is-active' : ''}`;
    button.innerHTML = `${item.icon ? iconHtml(item.icon, 'qy-icon qy-icon--sm') : ''}<span class="qy-grow qy-truncate"></span>`;
    button.lastElementChild.textContent = item.label;
    button.disabled = Boolean(item.disabled);
    button.addEventListener('click', () => {
      close();
      item.onSelect?.();
    });
    menu.append(button);
  }

  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  let left = align === 'right' ? rect.right - menuRect.width : rect.left;
  left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
  let top = rect.bottom + 6;
  if (top + menuRect.height > window.innerHeight - 8) {
    top = Math.max(8, rect.top - menuRect.height - 6);
  }
  menu.style.left = `${left + window.scrollX}px`;
  menu.style.top = `${top + window.scrollY}px`;

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    menu.remove();
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onKeydown, true);
  };
  const onDocDown = (event) => {
    if (!menu.contains(event.target) && !anchor.contains(event.target)) close();
  };
  const onKeydown = (event) => {
    if (event.key === 'Escape') close();
  };
  setTimeout(() => {
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKeydown, true);
  }, 0);

  return { root: menu, close };
}
