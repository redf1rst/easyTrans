/**
 * 轻译 — 页面内轻提示（Toast）
 * 进度与状态全部由悬浮球承载；这里只保留短暂的操作反馈。
 * 位于 Shadow DOM，样式用 constructable stylesheet 注入，避免被站点 CSP 或样式影响。
 */

const STYLE = `
:host { all: initial; }
[hidden] { display: none !important; }

.qy-toasts {
  position: fixed; left: 50%; bottom: 22px; z-index: 2147483647;
  display: flex; flex-direction: column; align-items: center; gap: 8px;
  transform: translateX(-50%);
  pointer-events: none;
}
.qy-toast {
  display: flex; align-items: center; gap: 8px;
  max-width: min(560px, calc(100vw - 40px));
  padding: 9px 15px;
  border: 1px solid rgba(10,10,10,.14);
  border-radius: 999px;
  background: rgba(255,255,255,.97);
  box-shadow: 0 14px 40px -16px rgba(10,10,10,.4), inset 0 1px 0 rgba(255,255,255,.9);
  color: #0a0a0a;
  font: 500 12.5px/1.45 "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  animation: qy-toast-in .34s cubic-bezier(.22,1,.36,1) both;
  backdrop-filter: blur(10px);
  pointer-events: auto;
}
.qy-toast.is-error { border-color: rgba(180,39,28,.3); color: #b4271c; }
.qy-toast.is-ok { border-color: rgba(15,123,79,.28); color: #0f7b4f; }
.qy-toast svg { width: 15px; height: 15px; flex: none; }

@keyframes qy-toast-in {
  from { opacity: 0; transform: translateY(10px) scale(.97); }
  to { opacity: 1; transform: none; }
}

@media (prefers-color-scheme: dark) {
  .qy-toast {
    border-color: rgba(255,255,255,.14);
    background: rgba(23,23,26,.96);
    color: #f2f2ef;
    box-shadow: 0 12px 36px -12px rgba(0,0,0,.8), inset 0 1px 0 rgba(255,255,255,.08);
  }
  .qy-toast.is-error { color: #ff6b5e; }
  .qy-toast.is-ok { color: #3ecf8e; }
}
`;

const ICONS = {
  translate:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.2h8.2M8.1 3.2v2M10.6 5.2c-.5 3-2.3 5.6-5.4 7.3M5.4 8.4c1.2 2 3 3.6 5.2 4.6"/><path d="M12.6 20.4l3.7-8.8 3.7 8.8M13.9 17.5h4.8"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.6l4.7 4.7L19.5 7"/></svg>',
  alert:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.6"/><path d="M12 7.8v5"/><circle cx="12" cy="16.2" r="1" fill="currentColor" stroke="none"/></svg>',
};

function makeStyleSheet(css) {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    return sheet;
  } catch {
    return null;
  }
}

export function createPageUi() {
  const host = document.createElement('div');
  host.id = 'qy-ui';
  host.setAttribute('data-qy-ui', '');
  host.style.cssText =
    'position:fixed;inset:0;z-index:2147483646;pointer-events:none;contain:layout style;';

  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = makeStyleSheet(STYLE);
  if (sheet) {
    shadow.adoptedStyleSheets = [sheet];
  } else {
    const style = document.createElement('style');
    style.textContent = STYLE;
    shadow.append(style);
  }

  const toasts = document.createElement('div');
  toasts.className = 'qy-toasts';
  shadow.append(toasts);

  function toast(message, { type = 'info', duration = 3000, icon } = {}) {
    const text = String(message || '');
    // 同一句话不叠加；最多同时 3 条
    for (const existing of [...toasts.children]) {
      if (existing.querySelector('.qy-toast__text')?.textContent === text) existing.remove();
    }
    while (toasts.children.length >= 3) toasts.firstElementChild?.remove();

    const node = document.createElement('div');
    node.className = `qy-toast${type === 'error' ? ' is-error' : type === 'ok' ? ' is-ok' : ''}`;
    const iconMarkup =
      icon === 'check' ? ICONS.check : icon === 'alert' || type === 'error' ? ICONS.alert : ICONS.translate;
    node.innerHTML = `<span class="qy-toast__icon">${iconMarkup}</span><span class="qy-toast__text"></span>`;
    node.querySelector('.qy-toast__text').textContent = String(message || '');
    node.style.animationFillMode = 'both';
    toasts.append(node);
    const timer = setTimeout(() => {
      node.style.transition = 'opacity .2s ease, transform .2s ease';
      node.style.opacity = '0';
      node.style.transform = 'translateY(6px)';
      setTimeout(() => node.remove(), 220);
    }, duration);
    node.addEventListener('click', () => {
      clearTimeout(timer);
      node.remove();
    });
    return node;
  }

  function mount() {
    if (!host.isConnected) (document.body || document.documentElement).append(host);
  }

  function destroy() {
    host.remove();
  }

  mount();

  return { host, shadow, mount, toast, destroy };
}
