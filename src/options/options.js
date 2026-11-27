/**
 * 轻译 — 设置页入口
 *
 * 职责：外观初始化、hash 路由、侧栏导航、共享 UI 构件、配置读写与保存状态。
 * 视图（views/*.js）从 render(root, ctx) 拿到上下文自行渲染，避免模块循环依赖。
 */

import { initAppearance } from '../common/theme.js';
import { getConfig, onConfigChange } from '../common/storage.js';
import { sendBg } from '../common/messaging.js';
import { MESSAGE, BRAND } from '../common/constants.js';
import { iconHtml } from '../common/icons.js';
import { toast } from '../common/dom-ui.js';
import { escapeHtml } from '../common/utils.js';

import * as generalView from './views/general.js';
import * as providersView from './views/providers.js';
import * as promptView from './views/prompt.js';
import * as selectionView from './views/selection.js';
import * as subtitleView from './views/subtitle.js';
import * as backupView from './views/backup.js';
import * as logsView from './views/logs.js';
import * as aboutView from './views/about.js';

const ROUTES = [
  { id: 'general', label: '通用', icon: 'sliders', view: generalView },
  { id: 'providers', label: '供应商', icon: 'cloud', view: providersView },
  { id: 'prompt', label: '提示词', icon: 'file-text', view: promptView },
  { id: 'selection', label: '划词', icon: 'mouse-pointer', view: selectionView },
  { id: 'subtitle', label: '字幕', icon: 'subtitles', view: subtitleView },
  { id: 'backup', label: '备份', icon: 'save', view: backupView },
  { id: 'logs', label: '错误日志', icon: 'alert-circle', view: logsView },
  { id: 'about', label: '关于', icon: 'info', view: aboutView },
];

const escape = escapeHtml;

/** 当前配置（QY_GET_CONFIG / QY_SAVE_CONFIG 的返回值） */
let state = null;
/** 进行中的保存数，用于在侧栏显示保存状态 */
let pendingSaves = 0;
/** 当前视图的清理函数 */
let activeCleanup = null;

/* ============================== 共享 UI 构件 ============================== */

export const ui = {
  icon: iconHtml,
  esc: escape,

  /** 视图页头：标题 / 说明 / 右侧操作 */
  pageHead({ title, desc = '', actions = '' }) {
    return `<header class="qy-page-head">
      <div class="page-head__text">
        <h1 class="qy-page-title">${escape(title)}</h1>
        ${desc ? `<p class="qy-page-desc">${escape(desc)}</p>` : ''}
      </div>
      ${actions ? `<div class="page-head__actions">${actions}</div>` : ''}
    </header>`;
  },

  /** 卡片：可选标题头、底部操作区 */
  card({ title = '', sub = '', icon = '', headActions = '', body = '', foot = '', className = '' }) {
    const head = title
      ? `<header class="qy-card__head">
          <h2 class="qy-card__title">${icon ? iconHtml(icon, 'qy-icon qy-icon--sm') : ''}<span>${escape(
            title,
          )}</span>${sub ? `<span class="qy-card__sub">${escape(sub)}</span>` : ''}</h2>
          ${headActions ? `<div class="card-head__actions">${headActions}</div>` : ''}
        </header>`
      : '';
    return `<section class="qy-card${className ? ` ${className}` : ''}">
      ${head}
      <div class="qy-card__body">${body}</div>
      ${foot ? `<div class="qy-card__foot">${foot}</div>` : ''}
    </section>`;
  },

  /** 设置行容器（行间发丝分割线） */
  rows(inner) {
    return `<div class="rows">${inner}</div>`;
  },

  /** 左侧文案 + 右侧控件的设置行 */
  fieldRow({ label, hint = '', control }) {
    return `<div class="field-row">
      <div class="field-row__text">
        <div class="field-row__label">${escape(label)}</div>
        ${hint ? `<div class="field-row__hint">${escape(hint)}</div>` : ''}
      </div>
      <div class="field-row__control">${control}</div>
    </div>`;
  },

  /** 整行可点击的开关行 */
  toggle({ name, title, desc = '', checked = false, disabled = false }) {
    return `<label class="qy-toggle-row${disabled ? ' is-disabled' : ''}">
      <span class="qy-toggle-row__text">
        <span class="qy-toggle-row__title">${escape(title)}</span>
        ${desc ? `<span class="qy-toggle-row__desc">${escape(desc)}</span>` : ''}
      </span>
      <span class="qy-switch">
        <input type="checkbox" data-toggle="${escape(name)}"${checked ? ' checked' : ''}${
          disabled ? ' disabled' : ''
        } />
        <span class="qy-switch__track"></span>
      </span>
    </label>`;
  },

  /** 分段控件（role=group，可键盘操作） */
  seg({ name, items, value, label = '', block = false }) {
    const buttons = items
      .map(
        (item) => `<button type="button" class="qy-seg__item${
          item.id === value ? ' is-active' : ''
        }" data-value="${escape(item.id)}" aria-pressed="${item.id === value}">
          ${item.icon ? iconHtml(item.icon, 'qy-icon qy-icon--sm') : ''}<span>${escape(item.name)}</span>
        </button>`,
      )
      .join('');
    return `<div class="qy-seg${block ? ' qy-seg--block' : ''}" role="group" aria-label="${escape(
      label || name,
    )}" data-seg="${escape(name)}">${buttons}</div>`;
  },

  /** 原生下拉（选项来自 constants 的语言表 / 供应商等） */
  select({ name, options, value, label = '' }) {
    const opts = options
      .map(
        (option) =>
          `<option value="${escape(option.value)}"${
            String(option.value) === String(value) ? ' selected' : ''
          }>${escape(option.label)}</option>`,
      )
      .join('');
    return `<select class="qy-select" data-field="${escape(name)}" aria-label="${escape(
      label || name,
    )}">${opts}</select>`;
  },

  /** 带单位后缀的数字输入 */
  numField({ name, value, min, max, step = 1, unit = '', label = '' }) {
    return `<div class="qy-input-group num-field">
      <input class="qy-input" type="number" inputmode="numeric" data-num="${escape(name)}"
        value="${escape(String(value))}" min="${min}" max="${max}" step="${step}" aria-label="${escape(
          label || name,
        )}" />
      ${unit ? `<span class="qy-input-group__addon">${escape(unit)}</span>` : ''}
    </div>`;
  },

  /** 提示条 */
  note({ html, tone = '', icon = 'info' }) {
    return `<div class="qy-note${tone ? ` qy-note--${tone}` : ''}">
      ${iconHtml(icon, 'qy-icon qy-note__icon')}<div>${html}</div>
    </div>`;
  },

  /** 空态 */
  empty({ icon = 'layers', title, desc = '', action = '' }) {
    return `<div class="qy-empty">
      <span class="qy-empty__art">${iconHtml(icon, 'qy-icon qy-icon--lg')}</span>
      <div class="qy-empty__title">${escape(title)}</div>
      ${desc ? `<div class="qy-empty__desc">${escape(desc)}</div>` : ''}
      ${action}
    </div>`;
  },

  /** 表单字段（标签在上）；hintHtml 用于需要行内标记的说明 */
  field({ label, hint = '', hintHtml = '', control }) {
    const hintMarkup = hintHtml
      ? `<div class="qy-hint">${hintHtml}</div>`
      : hint
        ? `<div class="qy-hint">${escape(hint)}</div>`
        : '';
    return `<div class="qy-field">
      <label class="qy-label">${escape(label)}</label>
      ${control}
      ${hintMarkup}
    </div>`;
  },

  /* --------------------------- 事件绑定小工具 --------------------------- */

  bindSeg(scope, name, handler) {
    const group = scope.querySelector(`[data-seg="${name}"]`);
    if (!group) return null;
    group.addEventListener('click', (event) => {
      const button = event.target.closest('.qy-seg__item');
      if (!button || button.classList.contains('is-active')) return;
      for (const item of group.querySelectorAll('.qy-seg__item')) {
        const active = item === button;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-pressed', String(active));
      }
      handler(button.dataset.value);
    });
    return group;
  },

  bindSelect(scope, name, handler) {
    const el = scope.querySelector(`[data-field="${name}"]`);
    el?.addEventListener('change', () => handler(el.value));
    return el;
  },

  bindToggle(scope, name, handler) {
    const el = scope.querySelector(`[data-toggle="${name}"]`);
    el?.addEventListener('change', () => handler(el.checked));
    return el;
  },

  bindNum(scope, name, handler) {
    const el = scope.querySelector(`[data-num="${name}"]`);
    el?.addEventListener('change', () => handler(el.value));
    return el;
  },
};

/* ============================== 保存状态 ============================== */

function setSaveStatus(kind, text) {
  const dot = document.getElementById('save-dot');
  const label = document.getElementById('save-text');
  if (!dot || !label) return;
  dot.className = `qy-dot${
    kind === 'ok' ? ' qy-dot--ok' : kind === 'er' ? ' qy-dot--er' : ' qy-dot--live'
  }`;
  label.textContent = text;
}

/**
 * 统一写入入口：所有设置改动都走 QY_SAVE_CONFIG。
 * 成功后用返回的规范化配置刷新本地状态；失败弹出 Toast 并返回 null。
 */
async function save(patch) {
  pendingSaves += 1;
  setSaveStatus('busy', '保存中…');
  try {
    const data = await sendBg(MESSAGE.saveConfig, { patch });
    if (data?.config) state = data.config;
    pendingSaves -= 1;
    const done = pendingSaves <= 0;
    setSaveStatus(done ? 'ok' : 'busy', done ? '已自动保存' : '保存中…');
    return state;
  } catch (error) {
    pendingSaves -= 1;
    setSaveStatus('er', '保存失败');
    toast(`保存失败：${error.message}`, { type: 'er' });
    return null;
  }
}

/* ============================== 视图上下文 ============================== */

const ctx = {
  get config() {
    return state;
  },
  save,
  toast,
  ui,
  navigate(routeId) {
    if (location.hash === `#${routeId}`) return;
    location.hash = `#${routeId}`;
  },
};

/* ============================== 路由 ============================== */

function isRoute(id) {
  return ROUTES.some((route) => route.id === id);
}

function currentRouteId() {
  const raw = location.hash.replace(/^#\/?/, '').trim();
  return isRoute(raw) ? raw : ROUTES[0].id;
}

function buildNav() {
  const nav = document.getElementById('nav');
  if (!nav) return;
  nav.innerHTML = `<span class="nav__indicator" id="nav-indicator" aria-hidden="true"></span>${ROUTES.map(
    (route) =>
      `<a class="nav__item" href="#${route.id}" data-route="${route.id}" aria-label="${escape(
        route.label,
      )}">
        ${iconHtml(route.icon)}
        <span class="nav__label">${escape(route.label)}</span>
      </a>`,
  ).join('')}`;
}

function syncNav(activeId) {
  const nav = document.getElementById('nav');
  const indicator = document.getElementById('nav-indicator');
  if (!nav || !indicator) return;
  let target = null;
  for (const item of nav.querySelectorAll('.nav__item')) {
    const active = item.dataset.route === activeId;
    item.classList.toggle('is-active', active);
    if (active) {
      item.setAttribute('aria-current', 'page');
      target = item;
    } else {
      item.removeAttribute('aria-current');
    }
  }
  if (!target) return;
  indicator.style.height = `${target.offsetHeight}px`;
  indicator.style.transform = `translateY(${target.offsetTop}px)`;
  indicator.classList.add('is-ready');
}

async function renderRoute(routeId) {
  const route = ROUTES.find((item) => item.id === routeId) || ROUTES[0];
  const root = document.getElementById('view-root');
  if (!root) return;

  if (activeCleanup) {
    try {
      activeCleanup();
    } catch (error) {
      console.warn('[轻译] 视图清理失败', error);
    }
    activeCleanup = null;
  }

  syncNav(route.id);
  document.title = `${route.label} · 轻译设置`;
  root.innerHTML = '';

  const view = document.createElement('div');
  view.className = 'view';
  root.append(view);

  try {
    const cleanup = await route.view.render(view, ctx);
    activeCleanup =
      typeof cleanup === 'function'
        ? cleanup
        : typeof route.view.destroy === 'function'
          ? () => route.view.destroy()
          : null;
  } catch (error) {
    console.error('[轻译] 设置视图渲染失败', error);
    view.innerHTML = ui.note({
      tone: 'er',
      icon: 'alert-circle',
      html: `页面渲染失败：${escape(error.message || '未知错误')}。请尝试刷新设置页。`,
    });
  }

  document.getElementById('main')?.scrollTo({ top: 0, behavior: 'auto' });
  // 字体/布局稳定后重新定位侧栏指示器
  requestAnimationFrame(() => syncNav(route.id));
}

/* ============================== 启动 ============================== */

function readVersion() {
  try {
    return chrome.runtime.getManifest?.().version || BRAND.version;
  } catch {
    return BRAND.version;
  }
}

async function boot() {
  document.getElementById('brand-mark').innerHTML = `<img class="brand__logo" src="../../icons/logo.svg" alt="" aria-hidden="true" />`;
  document.getElementById('app-version').textContent = readVersion();
  buildNav();

  try {
    await initAppearance();
  } catch (error) {
    console.warn('[轻译] 外观初始化失败', error);
  }

  try {
    state = await getConfig();
  } catch (error) {
    console.error('[轻译] 读取配置失败', error);
    document.getElementById('view-root').innerHTML = ui.note({
      tone: 'er',
      icon: 'alert-circle',
      html: `读取配置失败：${escape(error.message || '未知错误')}`,
    });
    return;
  }

  onConfigChange((next) => {
    state = next;
  });

  const initial = currentRouteId();
  if (location.hash !== `#${initial}`) {
    history.replaceState(null, '', `#${initial}`);
  }
  window.addEventListener('hashchange', () => renderRoute(currentRouteId()));
  window.addEventListener('resize', () => syncNav(currentRouteId()));
  await renderRoute(initial);
}

boot();
