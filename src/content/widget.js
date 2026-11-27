/**
 * 轻译 — 页面悬浮球
 *
 * 一颗球：固定圆形轮廓内，水面波纹由中心向边缘扩散，曲面法线驱动明暗；
 * 进度改为球体下方的细长胶囊条，不再显示分数或百分比；完成后整体转绿。
 * 更多操作放在左上角，悬停只做轻微抬升与状态色描边，不再整颗反色。
 */

import { iconHtml } from '../common/icons.js';

const POSITION_KEY = 'qingyi.widget.pos.v2';
const ORB_SIZE = 54;
const EDGE = 12;
/** 拖拽结束时与左右边缘的距离小于该值就吸附 */
const SNAP_DISTANCE = 64;
/** 吸附后与屏幕边缘的留白（水滴贴面，几乎贴合） */
const DOCK_INSET = 1;

const THEMES = [
  { id: 'underline', name: '下划线' },
  { id: 'dashed', name: '虚线' },
  { id: 'highlight', name: '高亮' },
  { id: 'blur', name: '模糊' },
  { id: 'blockquote', name: '引用' },
  { id: 'plain', name: '朴素' },
];

const GLYPH_STROKES = [
  'M4 5.2h8.2M8.1 3.2v2M10.6 5.2c-.5 3-2.3 5.6-5.4 7.3M5.4 8.4c1.2 2 3 3.6 5.2 4.6',
  'M12.6 20.4l3.7-8.8 3.7 8.8M13.9 17.5h4.8',
];
const GLYPH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${GLYPH_STROKES.map((d) => `<path d="${d}"/>`).join('')}</svg>`;

const STYLE = `
:host {
  all: initial;
  display: block;
  position: fixed;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  z-index: 2147483645;
  pointer-events: none;
  font: 500 13px/1.4 "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  -webkit-font-smoothing: antialiased;
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }

/* ------------------------------ 球体 ------------------------------ */

.qy-orb {
  --qy-accent: #0054ff;
  --qy-accent-soft: rgba(0, 84, 255, .12);
  position: absolute;
  left: 0;
  top: 0;
  width: ${ORB_SIZE}px;
  height: ${ORB_SIZE}px;
  border-radius: 50%;
  pointer-events: auto;
  cursor: pointer;
  user-select: none;
  touch-action: none;
  outline: none;
  animation: qy-orb-in .42s cubic-bezier(.22,1,.36,1) both;
  -webkit-tap-highlight-color: transparent;
}
.qy-orb:active, .qy-orb.is-dragging { transform: scale(.95); }
.qy-orb[data-state="translated"] {
  --qy-accent: #0f9d63;
  --qy-accent-soft: rgba(15, 157, 99, .13);
}
.qy-orb[data-state="error"] {
  --qy-accent: #d0453a;
  --qy-accent-soft: rgba(208, 69, 58, .12);
}

.qy-orb__face {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 50%;
  border: 1.5px solid color-mix(in srgb, var(--qy-accent) 42%, transparent);
  background: linear-gradient(165deg, #ffffff 0%, #f3f6fd 100%);
  color: var(--qy-accent);
  box-shadow:
    0 8px 20px -10px rgba(10, 10, 12, .42),
    inset 0 1px 0 rgba(255, 255, 255, .92);
  transition: transform .2s cubic-bezier(.22,1,.36,1), box-shadow .24s ease, background .26s ease, color .26s ease, border-color .26s ease;
}

/* 悬停：只抬升 + 状态色细描边，保持本色，避免「完成变绿、气泡悬停变蓝」的割裂 */
.qy-orb__face:hover {
  transform: translateY(-1.5px);
  box-shadow:
    0 14px 28px -14px rgba(10, 10, 12, .5),
    0 0 0 2px color-mix(in srgb, var(--qy-accent) 34%, transparent),
    inset 0 1px 0 rgba(255, 255, 255, .95);
}
.qy-orb__face:focus-visible {
  outline: none;
  box-shadow:
    0 0 0 2px color-mix(in srgb, var(--qy-accent) 46%, transparent),
    0 12px 26px -14px rgba(10, 10, 12, .5);
}

.qy-orb__glyph {
  position: relative;
  z-index: 2;
  display: inline-flex;
  width: 19px;
  height: 19px;
  pointer-events: none;
  filter: drop-shadow(0 1px 1.5px rgba(4, 24, 70, .22));
}
.qy-orb__glyph svg { width: 19px; height: 19px; }

/* 保留旧 class 供状态检测使用；画布只改变固定圆形轮廓内的水面明暗。 */
.qy-orb__cloth {
  position: absolute;
  left: 50%;
  top: 50%;
  width: ${ORB_SIZE + 10}px;
  height: ${ORB_SIZE + 10}px;
  transform: translate(-50%, -50%);
  display: none;
  pointer-events: none;
}
.qy-orb__face.is-waving {
  overflow: hidden;
  background: transparent !important;
}
.qy-orb__face.is-waving .qy-orb__cloth { display: block; }

/* 翻译中保留原色调；无法绘制或减少动态效果时自然使用静态球面。 */
.qy-orb[data-state="running"] .qy-orb__face {
  box-shadow:
    0 9px 22px -11px rgba(0, 84, 255, .5),
    inset 0 1px 0 rgba(255, 255, 255, .92);
}

/* 完成：绿色、静止 */
.qy-orb[data-state="translated"] .qy-orb__face {
  background: linear-gradient(160deg, #ffffff 0%, #ecfaf3 100%);
  color: var(--qy-accent);
  border-color: color-mix(in srgb, var(--qy-accent) 48%, transparent);
  animation: none;
}
.qy-orb[data-state="translated"] .qy-orb__face:hover {
  background: linear-gradient(160deg, #ffffff 0%, #e7f8f1 100%);
}
.qy-orb[data-state="error"] .qy-orb__face {
  background: linear-gradient(160deg, #ffffff 0%, #fff2f0 100%);
  color: var(--qy-accent);
  border-color: color-mix(in srgb, var(--qy-accent) 44%, transparent);
}

/* 进度条已移除：翻译进度改由波纹与状态色表达，球体下方不再有横向细条。 */

/* ------------------------------ 吸附：水滴拟态 ------------------------------
 * 贴边一侧被「压平」（近似直角），另一侧鼓起成水滴；整颗球略微收窄、拉长，
 * 重心偏向自由侧，再叠一层贴着墙面的高光膜与内部掠射光，读作「水滴吸在玻璃上」。
 * 悬停时脱离墙面：形状弹回正圆、向内滑一点、投影变大。
 * 用 scale / translate 独立属性而非 transform：入场动画用 transform + fill both，
 * 动画最终帧会覆盖同元素上的 transform。 */
.qy-orb__face {
  transition:
    transform .2s cubic-bezier(.22, 1, .36, 1),
    box-shadow .24s ease,
    background .26s ease,
    color .26s ease,
    border-color .26s ease,
    border-radius .34s cubic-bezier(.22, 1, .36, 1),
    scale .34s cubic-bezier(.22, 1, .36, 1),
    translate .34s cubic-bezier(.22, 1, .36, 1);
}

/* 水滴内部：贴墙侧的高光膜 + 自由侧上方的镜面高光 */
.qy-orb__film,
.qy-orb__gloss {
  display: none;
  position: absolute;
  pointer-events: none;
  opacity: 0;
  transition: opacity .28s ease;
}

:host([data-dock]) .qy-orb__film {
  display: block;
  top: 16%;
  width: 3px;
  height: 68%;
  border-radius: 3px;
  background: linear-gradient(
    180deg,
    rgba(255, 255, 255, .95) 0%,
    color-mix(in srgb, var(--qy-accent) 30%, rgba(255, 255, 255, .55)) 48%,
    rgba(255, 255, 255, .9) 100%
  );
  box-shadow: 0 0 7px rgba(255, 255, 255, .8);
  opacity: .85;
}

:host([data-dock]) .qy-orb__gloss {
  display: block;
  top: 13%;
  width: 36%;
  height: 24%;
  border-radius: 50%;
  background: radial-gradient(closest-side, rgba(255, 255, 255, .98), rgba(255, 255, 255, 0));
  filter: blur(1.5px);
  opacity: .92;
}

:host([data-dock="right"]) .qy-orb__face {
  /* 右侧（贴墙）压平，左侧鼓起；垂直略拉长，重心下沉 */
  border-radius: 52% 6% 6% 52% / 46% 50% 50% 54%;
  transform-origin: 100% 50%;
  scale: .93 1.1;
  border-right-color: transparent;
  border-color: color-mix(in srgb, var(--qy-accent) 42%, transparent);
  border-right-color: transparent;
  box-shadow:
    -2px 7px 14px -10px rgba(10, 10, 12, .5),
    inset 8px 0 14px -12px color-mix(in srgb, var(--qy-accent) 30%, transparent),
    inset 0 -7px 12px -10px rgba(10, 10, 12, .18),
    inset 1px 0 0 rgba(255, 255, 255, .95);
}
:host([data-dock="left"]) .qy-orb__face {
  border-radius: 6% 52% 52% 6% / 50% 46% 54% 50%;
  transform-origin: 0% 50%;
  scale: .93 1.1;
  border-color: color-mix(in srgb, var(--qy-accent) 42%, transparent);
  border-left-color: transparent;
  box-shadow:
    2px 7px 14px -10px rgba(10, 10, 12, .5),
    inset -8px 0 14px -12px color-mix(in srgb, var(--qy-accent) 30%, transparent),
    inset 0 -7px 12px -10px rgba(10, 10, 12, .18),
    inset -1px 0 0 rgba(255, 255, 255, .95);
}

/* 吸附时字形与「更多」小圆点跟着水体重心走，避免贴在压平的墙面上 */
.qy-orb__glyph { transition: translate .32s cubic-bezier(.22, 1, .36, 1); }
.qy-orb__more { transition: left .32s ease, right .32s ease, top .32s ease, width .32s ease, height .32s ease, background .16s ease, color .16s ease, border-color .16s ease; }
:host([data-dock="right"]) .qy-orb__glyph { translate: -6px 1px; }
:host([data-dock="left"]) .qy-orb__glyph { translate: 6px 1px; }
:host([data-dock="right"]) .qy-orb__more { left: 9px; top: 1px; width: 17px; height: 17px; }
:host([data-dock="left"]) .qy-orb__more { left: auto; right: 9px; top: 1px; width: 17px; height: 17px; }
:host([data-dock]) .qy-orb__more svg { width: 10px; height: 10px; }
/* 悬停脱离后恢复正圆的排版 */
:host([data-dock]) .qy-orb:hover .qy-orb__glyph { translate: 0 0; }
:host([data-dock="right"]) .qy-orb:hover .qy-orb__more { left: -1px; top: -1px; width: 19px; height: 19px; }
:host([data-dock="left"]) .qy-orb:hover .qy-orb__more { right: -1px; top: -1px; width: 19px; height: 19px; }
:host([data-dock]) .qy-orb:hover .qy-orb__more svg { width: 11px; height: 11px; }

:host([data-dock="right"]) .qy-orb__film { right: 4px; }
:host([data-dock="left"]) .qy-orb__film { left: 4px; }
:host([data-dock="right"]) .qy-orb__gloss { left: 16%; }
:host([data-dock="left"]) .qy-orb__gloss { right: 16%; }

/* 悬停：脱离墙面 —— 回到正圆、向内滑出一点，投影变大 */
:host([data-dock="right"]) .qy-orb:hover .qy-orb__face {
  border-radius: 50%;
  scale: 1 1;
  translate: -7px 0;
}
:host([data-dock="left"]) .qy-orb:hover .qy-orb__face {
  border-radius: 50%;
  scale: 1 1;
  translate: 7px 0;
}
:host([data-dock]) .qy-orb:hover .qy-orb__film,
:host([data-dock]) .qy-orb:hover .qy-orb__gloss {
  opacity: 0;
}

/* 吸附态翻译中：波纹中心跟着水滴重心偏移，膜与高光轻微呼吸 */
:host([data-dock="right"]) .qy-orb__cloth { margin-left: -7px; }
:host([data-dock="left"]) .qy-orb__cloth { margin-left: 7px; }

@keyframes qy-film-breathe {
  0%, 100% { transform: scaleY(1); opacity: .8; }
  50% { transform: scaleY(1.1); opacity: 1; }
}
@keyframes qy-gloss-drift {
  0%, 100% { transform: translate(0, 0); opacity: .9; }
  50% { transform: translate(1px, 2px); opacity: .72; }
}
@media (prefers-reduced-motion: no-preference) {
  :host([data-dock]) .qy-orb[data-state="running"] .qy-orb__film {
    animation: qy-film-breathe 1.9s ease-in-out infinite;
  }
  :host([data-dock]) .qy-orb[data-state="running"] .qy-orb__gloss {
    animation: qy-gloss-drift 2.6s ease-in-out infinite;
  }
}

/* 更多操作：左上角小圆点，颜色跟随状态 */
.qy-orb__more {
  position: absolute;
  left: -1px;
  top: -1px;
  width: 19px;
  height: 19px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--qy-accent) 42%, transparent);
  border-radius: 50%;
  background: #fff;
  color: var(--qy-accent);
  box-shadow: 0 3px 8px -3px rgba(10, 10, 12, .35);
  cursor: pointer;
  transition: background .16s ease, color .16s ease, border-color .16s ease;
}
.qy-orb__more svg { width: 11px; height: 11px; }
.qy-orb__more:hover,
.qy-orb__more:focus-visible {
  background: var(--qy-accent);
  color: #fff;
  border-color: transparent;
  outline: none;
}

/* ------------------------------ 菜单 ------------------------------ */

.qy-menu {
  position: absolute;
  right: -52px;
  bottom: calc(100% + 12px);
  width: min(256px, calc(100vw - 20px));
  padding: 8px;
  border: 1px solid rgba(10, 10, 12, .14);
  border-radius: 18px;
  background: #fff;
  box-shadow:
    0 26px 60px -22px rgba(10, 10, 12, .52),
    0 6px 16px rgba(10, 10, 12, .07),
    inset 0 1px 0 #fff;
  transform-origin: bottom right;
  animation: qy-menu-in .24s cubic-bezier(.22,1,.36,1) both;
  pointer-events: auto;
  color: #0a0a0c;
}
:host([data-menu="below"]) .qy-menu {
  bottom: auto;
  top: 66px;
  transform-origin: top right;
}
.qy-menu__head { display: flex; align-items: center; justify-content: space-between; padding: 3px 4px 7px 8px; }
.qy-menu__brand { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 600; letter-spacing: .02em; }
.qy-menu__brand::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--qy-accent, #0054ff); box-shadow: 0 0 0 3px var(--qy-accent-soft, rgba(0,84,255,.12)); }
.qy-menu__close {
  width: 24px; height: 24px; display: flex; align-items: center; justify-content: center;
  border: 0; border-radius: 8px; background: transparent; color: #8a8a92; cursor: pointer;
}
.qy-menu__close:hover { background: rgba(10, 10, 12, .06); color: #0a0a0c; }
.qy-menu__close svg { width: 13px; height: 13px; }

.qy-menu__main {
  display: flex; align-items: center; gap: 10px; width: 100%;
  padding: 10px; margin-bottom: 2px;
  border: 0; border-radius: 12px;
  background: rgba(0, 84, 255, .08);
  color: #0a0a0c; text-align: left; cursor: pointer;
  transition: background .16s ease, transform .12s ease;
}
.qy-menu__main:hover { background: rgba(0, 84, 255, .13); }
.qy-menu__main:active { transform: scale(.985); }
.qy-menu__main-ico { display: inline-flex; width: 18px; height: 18px; color: #0054ff; flex: none; }
.qy-menu__main-ico svg { width: 18px; height: 18px; }
.qy-menu__main-text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.qy-menu__main-label { font-size: 13px; font-weight: 600; }
.qy-menu__main-hint { font-size: 11px; color: #6f6f79; letter-spacing: .01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.qy-menu__label { padding: 7px 10px 4px; font-size: 11px; font-weight: 600; color: #8a8a92; letter-spacing: .04em; }
.qy-themes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; padding: 0 6px 8px; }
.qy-theme {
  display: flex; align-items: center; justify-content: center; gap: 5px;
  padding: 6px 4px; border: 1px solid rgba(10, 10, 12, .1); border-radius: 9px;
  background: #f7f7f9; color: #46464e; font: inherit; font-size: 11.5px; font-weight: 500;
  cursor: pointer; transition: background .14s ease, border-color .14s ease, color .14s ease, transform .12s ease;
}
.qy-theme:hover { background: #eeeff2; border-color: rgba(10, 10, 12, .18); }
.qy-theme:active { transform: scale(.97); }
.qy-theme.is-active { background: rgba(0, 84, 255, .1); border-color: rgba(0, 84, 255, .4); color: #0043cc; font-weight: 600; }
.qy-theme__dot { width: 7px; height: 7px; border-radius: 50%; background: #c9c9d0; flex: none; }
.qy-theme.is-active .qy-theme__dot { background: #0054ff; box-shadow: 0 0 0 2px rgba(0, 84, 255, .16); }

.qy-menu__sep { height: 1px; background: rgba(10, 10, 12, .08); margin: 4px 8px 6px; }

.qy-menu__row {
  display: flex; align-items: center; gap: 9px; width: 100%;
  padding: 8px 10px; border: 0; border-radius: 10px;
  background: transparent; color: #26262c; text-align: left; cursor: pointer;
  font: inherit; font-size: 12.5px; font-weight: 500;
  transition: background .14s ease;
}
.qy-menu__row:hover { background: rgba(10, 10, 12, .055); }
.qy-menu__row-ico { display: inline-flex; width: 17px; height: 17px; color: #6f6f79; flex: none; }
.qy-menu__row-ico svg { width: 17px; height: 17px; }
.qy-menu__row-label { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.qy-menu__row--muted { color: #75757f; font-size: 12px; }
.qy-menu__row--muted:hover { color: #c0392b; background: rgba(192, 57, 43, .07); }
.qy-menu__chev { color: #b3b3ba; font-size: 15px; line-height: 1; flex: none; }

.qy-switch {
  position: relative; width: 30px; height: 18px; flex: none;
  border-radius: 999px; background: rgba(10, 10, 12, .18);
  transition: background .2s ease;
}
.qy-switch::after {
  content: ""; position: absolute; left: 2px; top: 2px; width: 14px; height: 14px;
  border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(10, 10, 12, .28);
  transition: transform .22s cubic-bezier(.22,1,.36,1);
}
.qy-menu__row input { position: absolute; opacity: 0; pointer-events: none; }
.qy-menu__row input:checked + .qy-switch { background: #0054ff; }
.qy-menu__row input:checked + .qy-switch::after { transform: translateX(12px); }
.qy-menu__row input:focus-visible + .qy-switch { box-shadow: 0 0 0 2px rgba(0, 84, 255, .35); }

@keyframes qy-orb-in {
  from { opacity: 0; transform: translateY(12px) scale(.6); }
  to { opacity: 1; transform: none; }
}
@keyframes qy-menu-in {
  from { opacity: 0; transform: translateY(8px) scale(.94); }
  to { opacity: 1; transform: none; }
}

@media (prefers-color-scheme: dark) {
  .qy-orb__face {
    background: linear-gradient(165deg, #23232a 0%, #1a1a20 100%);
    border-color: color-mix(in srgb, var(--qy-accent) 58%, transparent);
    color: color-mix(in srgb, var(--qy-accent) 72%, #ffffff);
    box-shadow: 0 8px 22px -10px rgba(0, 0, 0, .9), inset 0 1px 0 rgba(255, 255, 255, .07);
  }
  .qy-orb[data-state="translated"] .qy-orb__face {
    background: linear-gradient(160deg, #1e2a25 0%, #17211d 100%);
    color: #45d597;
    border-color: rgba(69, 213, 151, .42);
  }
  .qy-orb[data-state="error"] .qy-orb__face { background: linear-gradient(160deg, #2a1d1d 0%, #211617 100%); color: #ff8a7d; }
  .qy-orb[data-state="translated"] .qy-orb__face:hover { background: linear-gradient(160deg, #213129 0%, #19241f 100%); }
  .qy-orb__more { background: #23232a; border-color: color-mix(in srgb, var(--qy-accent) 52%, transparent); color: color-mix(in srgb, var(--qy-accent) 78%, #fff); }
  .qy-orb__more:hover { background: var(--qy-accent); color: #fff; border-color: transparent; }
  .qy-menu { background: #1d1d22; border-color: rgba(255, 255, 255, .14); color: #f2f2ef; box-shadow: 0 26px 60px -22px rgba(0, 0, 0, .95), inset 0 1px 0 rgba(255, 255, 255, .07); }
  .qy-menu__main { background: rgba(70, 120, 255, .18); color: #f2f2ef; }
  .qy-menu__main:hover { background: rgba(70, 120, 255, .26); }
  .qy-menu__main-ico { color: #8db4ff; }
  .qy-menu__main-hint { color: #a2a2aa; }
  .qy-menu__label { color: #90909a; }
  .qy-theme { background: #26262d; border-color: rgba(255, 255, 255, .12); color: #d6d6dc; }
  .qy-theme:hover { background: #2e2e36; border-color: rgba(255, 255, 255, .2); }
  .qy-theme.is-active { background: rgba(70, 120, 255, .22); border-color: rgba(107, 155, 255, .6); color: #b9ceff; }
  .qy-menu__sep { background: rgba(255, 255, 255, .1); }
  .qy-menu__row { color: #e6e6e3; }
  .qy-menu__row:hover { background: rgba(255, 255, 255, .07); }
  .qy-menu__row-ico { color: #9a9aa2; }
  .qy-menu__row--muted { color: #8a8a92; }
  .qy-menu__row--muted:hover { color: #ff6b5e; background: rgba(255, 107, 94, .1); }
  .qy-switch { background: rgba(255, 255, 255, .22); }
  .qy-menu__close { color: #8a8a92; }
  .qy-menu__close:hover { background: rgba(255, 255, 255, .08); color: #fff; }
}

@media (prefers-reduced-motion: reduce) {
  .qy-orb, .qy-orb__face, .qy-menu { animation: none !important; transition: none !important; }
}
`;

function makeStyleSheet(css) {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    return sheet;
  } catch {
    return null;
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function readChromeStorage(key) {
  try {
    if (!globalThis.chrome?.storage?.local) return Promise.resolve(null);
    return chrome.storage.local.get(key).then((result) => result?.[key] ?? null);
  } catch {
    return Promise.resolve(null);
  }
}

function writeChromeStorage(key, value) {
  try {
    return chrome.storage.local.set({ [key]: value });
  } catch {
    return Promise.resolve();
  }
}

/* 固定圆形轮廓内的径向水波，30fps、最高 2× 像素密度。
 * 缓存每个像素的径向相位和包络导数，每帧只算一次 sin/cos；曲面法线决定
 * 迎光面、背光面与高光。波幅和斜率在固定轮廓处平滑归零。 */
function createRippleSurface(face, canvas) {
  const context = canvas.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const padding = 5;
  const radius = ORB_SIZE / 2;
  const waveRadius = radius - 3.5;
  const rangeGain = 1.25;
  const dynamicRadius = waveRadius * rangeGain;
  const edgeFadeWidth = .5;
  const frequency = Math.PI * 2 * 1.9;
  // Physical wave height; the extended field fades smoothly at the fixed orb edge.
  const waveHeight = 1.15 * 1.3 * 1.2 * 1.2;
  let requested = false;
  let frame = 0;
  let lastTime = 0;
  let startTime = 0;
  let density = 0;
  let pixels = null;
  let samples = [];

  function prepare() {
    const nextDensity = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    if (density === nextDensity) return;
    density = nextDensity;
    canvas.width = canvas.height = Math.ceil((ORB_SIZE + padding * 2) * density);
    pixels = context.createImageData(canvas.width, canvas.height);
    samples = [];
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const dx = (x + .5) / density - padding - radius;
        const dy = (y + .5) / density - padding - radius;
        const distance = Math.hypot(dx, dy);
        const alpha = clamp((radius - distance) * density + .5, 0, 1);
        if (!alpha) continue;
        const index = (y * canvas.width + x) * 4;
        pixels.data[index + 3] = Math.round(alpha * 255);
        const r = Math.min(1, distance / dynamicRadius);
        const envelope = 1 - r * r;
        const decay = Math.exp(-.8 * r * r);
        const core = envelope ** 3 * decay;
        const edgeT = clamp((radius - distance) / edgeFadeWidth, 0, 1);
        const edgeFade = edgeT * edgeT * (3 - 2 * edgeT);
        const amplitude = waveHeight * core * edgeFade;
        const coreDerivative = waveHeight / dynamicRadius * decay *
          (-6 * r * envelope ** 2 - 1.6 * r * envelope ** 3);
        const edgeDerivative = -3 * edgeT * (1 - edgeT) / edgeFadeWidth;
        const derivative = coreDerivative * edgeFade + waveHeight * core * edgeDerivative;
        // 正则化径向相位，中心斜率为零，不产生尖点；相位随时间减小，波峰向外移动。
        const smoothRadius = Math.sqrt(r * r + .035 ** 2);
        const phase = frequency * smoothRadius;
        const cos = Math.cos(phase);
        const sin = Math.sin(phase);
        const phaseSlope = frequency / dynamicRadius * r / smoothRadius;
        const baseX = .2 * dx / radius;
        const baseY = .2 * dy / radius;
        const baseLength = Math.sqrt(1 + baseX * baseX + baseY * baseY);
        samples.push({ index, x: dx / radius, y: dy / radius,
          radialX: distance ? dx / distance : 0, radialY: distance ? dy / distance : 0,
          baseX, baseY, baseLight: (-.45 * baseX - .55 * baseY + .7) / baseLength,
          slopeCos: derivative * cos - amplitude * phaseSlope * sin,
          slopeSin: derivative * sin + amplitude * phaseSlope * cos });
      }
    }
  }

  function draw(seconds) {
    prepare();
    const cos = Math.cos(seconds * 4.6);
    const sin = Math.sin(seconds * 4.6);
    const isDark = dark.matches;
    const data = pixels.data;
    for (const point of samples) {
      const slope = point.slopeCos * cos + point.slopeSin * sin;
      const nx = point.baseX - slope * point.radialX;
      const ny = point.baseY - slope * point.radialY;
      const length = Math.sqrt(1 + nx * nx + ny * ny);
      const light = (-.45 * nx - .55 * ny + .7) / length;
      const shade = (light - point.baseLight) * (isDark ? 100 : 140);
      // 高光与曲面一起传播；不是描画扩大圆环，而是连续高度场的镜面反射。
      let highlight = Math.max(0, (-.24 * nx - .3 * ny + .923) / length);
      highlight *= highlight;
      highlight *= highlight;
      highlight *= highlight;
      highlight *= highlight;
      highlight *= highlight;
      highlight *= isDark ? 37 : 19;
      const gradient = point.x * 1.4 + point.y * 3;
      const i = point.index;
      data[i] = (isDark ? 28 : 243) - gradient + shade * .9 + highlight;
      data[i + 1] = (isDark ? 34 : 248) - gradient + shade * .77 + highlight;
      data[i + 2] = (isDark ? 46 : 254) - gradient + shade * .55 + highlight;
    }
    context.putImageData(pixels, 0, 0);
  }

  function tick(now) {
    const elapsed = now - lastTime;
    if (elapsed >= 1000 / 30) {
      draw((now - startTime) / 1000);
      lastTime = now - elapsed % (1000 / 30);
    }
    frame = requestAnimationFrame(tick);
  }

  function sync() {
    const active = Boolean(context && requested && canvas.isConnected && !document.hidden && !reduced.matches);
    // 沿用 is-waving / motion 接口；仅内部水面波动，轮廓、描边及 DOM 图标始终固定。
    face.classList.toggle('is-waving', active);
    canvas.dataset.motion = active ? 'running' : 'static';
    if (active && !frame) {
      startTime = performance.now();
      lastTime = startTime;
      draw(0);
      frame = requestAnimationFrame(tick);
    } else if (!active && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
      context.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  reduced.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  return {
    setRunning(value) { requested = Boolean(value); sync(); },
    destroy() {
      requested = false;
      sync();
      reduced.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    },
  };
}

export function createWidget({
  onToggle = () => {},
  onSelectionToggle = () => {},
  onSubtitleToggle = () => {},
  onThemeSelect = () => {},
  onOpenSettings = () => {},
  onHide = () => {},
} = {}) {
  const host = document.createElement('div');
  host.id = 'qy-ui-widget';
  host.setAttribute('data-qy-ui', '');

  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = makeStyleSheet(STYLE);
  if (sheet) {
    shadow.adoptedStyleSheets = [sheet];
  } else {
    const style = document.createElement('style');
    style.textContent = STYLE;
    shadow.append(style);
  }

  shadow.innerHTML = `
    <div class="qy-orb" role="button" tabindex="0" aria-haspopup="menu" aria-expanded="false" aria-label="轻译：翻译此页面" data-state="idle">
      <span class="qy-orb__face">
        <canvas class="qy-orb__cloth" aria-hidden="true"></canvas>
        <span class="qy-orb__gloss" aria-hidden="true"></span>
        <span class="qy-orb__film" aria-hidden="true"></span>
        <span class="qy-orb__glyph">${GLYPH}</span>
      </span>
      <button class="qy-orb__more" type="button" tabindex="0" aria-label="更多操作" title="更多操作">${iconHtml(
        'more',
      )}</button>
    </div>
    <div class="qy-menu" role="menu" hidden>
      <div class="qy-menu__head">
        <span class="qy-menu__brand">轻译</span>
        <button class="qy-menu__close" type="button" aria-label="关闭菜单">${iconHtml('x')}</button>
      </div>
      <button class="qy-menu__main" type="button" role="menuitem" data-act="toggle">
        <span class="qy-menu__main-ico">${iconHtml('translate')}</span>
        <span class="qy-menu__main-text">
          <span class="qy-menu__main-label">翻译此页面</span>
          <span class="qy-menu__main-hint">Alt+A · 双语对照</span>
        </span>
      </button>
      <div class="qy-menu__label">译文主题</div>
      <div class="qy-themes" role="group" aria-label="译文主题">
        ${THEMES.map(
          (theme) => `<button class="qy-theme" type="button" data-theme="${theme.id}">
            <span class="qy-theme__dot" aria-hidden="true"></span>${theme.name}
          </button>`,
        ).join('')}
      </div>
      <div class="qy-menu__sep" aria-hidden="true"></div>
      <label class="qy-menu__row">
        <span class="qy-menu__row-ico">${iconHtml('globe')}</span>
        <span class="qy-menu__row-label">划词翻译</span>
        <input type="checkbox" data-flag="selection" />
        <span class="qy-switch" aria-hidden="true"></span>
      </label>
      <label class="qy-menu__row">
        <span class="qy-menu__row-ico">${iconHtml('subtitles')}</span>
        <span class="qy-menu__row-label">字幕翻译</span>
        <input type="checkbox" data-flag="subtitle" />
        <span class="qy-switch" aria-hidden="true"></span>
      </label>
      <button class="qy-menu__row" type="button" role="menuitem" data-act="settings">
        <span class="qy-menu__row-ico">${iconHtml('gear')}</span>
        <span class="qy-menu__row-label">全部设置</span>
        <span class="qy-menu__chev" aria-hidden="true">›</span>
      </button>
      <button class="qy-menu__row qy-menu__row--muted" type="button" role="menuitem" data-act="hide">
        <span class="qy-menu__row-ico">${iconHtml('eye')}</span>
        <span class="qy-menu__row-label">隐藏悬浮球</span>
      </button>
    </div>
  `;

  const orb = shadow.querySelector('.qy-orb');
  const glyph = shadow.querySelector('.qy-orb__glyph');
  const rippleSurface = createRippleSurface(shadow.querySelector('.qy-orb__face'), shadow.querySelector('.qy-orb__cloth'));
  const moreBtn = shadow.querySelector('.qy-orb__more');
  const menu = shadow.querySelector('.qy-menu');
  const mainBtn = shadow.querySelector('[data-act="toggle"]');
  const mainLabel = shadow.querySelector('.qy-menu__main-label');
  const mainHint = shadow.querySelector('.qy-menu__main-hint');
  const mainIco = shadow.querySelector('.qy-menu__main-ico');
  const selectionInput = shadow.querySelector('[data-flag="selection"]');
  const subtitleInput = shadow.querySelector('[data-flag="subtitle"]');
  const themeChips = [...shadow.querySelectorAll('[data-theme]')];

  let enabled = true;
  let mounted = false;
  let menuOpen = false;
  let dragging = false;
  let suppressClick = false;
  let pos = null;
  let dock = '';
  const flags = {
    running: false,
    translated: false,
    error: false,
    count: 0,
    theme: 'plain',
  };

  /* ------------------------------ 位置 ------------------------------ */

  function defaultPosition() {
    return {
      x: clamp(window.innerWidth - ORB_SIZE - 22, EDGE, Math.max(EDGE, window.innerWidth - ORB_SIZE - EDGE)),
      y: clamp(Math.round((window.innerHeight - ORB_SIZE) / 2), EDGE, Math.max(EDGE, window.innerHeight - ORB_SIZE - EDGE)),
    };
  }

  function clampPosition(next) {
    return {
      x: clamp(Number(next?.x) || 0, EDGE, Math.max(EDGE, window.innerWidth - ORB_SIZE - EDGE)),
      y: clamp(Number(next?.y) || 0, EDGE, Math.max(EDGE, window.innerHeight - ORB_SIZE - EDGE)),
    };
  }

  function applyPosition() {
    if (!pos) pos = defaultPosition();
    pos = clampPosition(pos);
    if (dock === 'left') {
      pos.x = DOCK_INSET;
    } else if (dock === 'right') {
      pos.x = Math.max(DOCK_INSET, window.innerWidth - ORB_SIZE - DOCK_INSET);
    }
    host.style.transform = `translate3d(${Math.round(pos.x)}px, ${Math.round(pos.y)}px, 0)`;
    host.dataset.menu = pos.y < window.innerHeight * 0.42 ? 'below' : 'above';
    setDock(dock);
  }

  function setDock(next) {
    const normalized = next === 'left' || next === 'right' ? next : '';
    dock = normalized;
    if (normalized) host.dataset.dock = normalized;
    else delete host.dataset.dock;
  }

  /** 拖拽松手后按距离吸附到最近的一侧 */
  function snapToEdge() {
    if (!pos) return;
    const leftGap = pos.x;
    const rightGap = window.innerWidth - (pos.x + ORB_SIZE);
    if (leftGap <= rightGap && leftGap <= SNAP_DISTANCE) setDock('left');
    else if (rightGap < leftGap && rightGap <= SNAP_DISTANCE) setDock('right');
    else setDock('');
  }

  function savePosition() {
    if (pos) writeChromeStorage(POSITION_KEY, { x: Math.round(pos.x), y: Math.round(pos.y), dock });
  }

  readChromeStorage(POSITION_KEY).then((saved) => {
    if (saved && Number.isFinite(Number(saved.x)) && !dragging) {
      pos = clampPosition(saved);
      setDock(saved.dock === 'left' || saved.dock === 'right' ? saved.dock : '');
      applyPosition();
    }
  });

  /* ------------------------------ 菜单 ------------------------------ */

  function placeMenu() {
    if (menu.hidden) return;
    menu.style.left = 'auto';
    menu.style.right = '-52px';
    const rect = menu.getBoundingClientRect();
    if (rect.left < 8) {
      menu.style.right = 'auto';
      menu.style.left = '0';
    } else if (rect.right > window.innerWidth - 8) {
      menu.style.right = '-52px';
      menu.style.left = 'auto';
    }
  }

  function setMenu(open) {
    menuOpen = Boolean(open);
    orb.setAttribute('aria-expanded', String(menuOpen));
    if (menuOpen) {
      menu.hidden = false;
      menu.style.animation = 'none';
      void menu.offsetHeight;
      menu.style.animation = '';
      placeMenu();
      mainBtn.focus({ preventScroll: true });
    } else {
      menu.hidden = true;
    }
  }

  function toggleMenu() {
    setMenu(!menuOpen);
  }

  function onOutside(event) {
    if (!menuOpen) return;
    const path = event.composedPath ? event.composedPath() : [];
    if (!path.includes(host)) setMenu(false);
  }

  /* ------------------------------ 交互 ------------------------------ */

  let pointerStart = null;

  orb.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if (event.target === moreBtn || moreBtn.contains(event.target)) return;
    pointerStart = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      ox: pos?.x ?? 0,
      oy: pos?.y ?? 0,
      moved: false,
    };
    dragging = true;
    orb.classList.add('is-dragging');
    try {
      orb.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
  });

  orb.addEventListener('pointermove', (event) => {
    if (!pointerStart || event.pointerId !== pointerStart.id) return;
    const dx = event.clientX - pointerStart.x;
    const dy = event.clientY - pointerStart.y;
    if (!pointerStart.moved && Math.hypot(dx, dy) < 4) return;
    if (!pointerStart.moved && dock) {
      // 开始拖动时先解除吸附（水滴态没有额外位移，锚点保持不变即可）
      setDock('');
      applyPosition();
    }
    pointerStart.moved = true;
    pos = clampPosition({ x: pointerStart.ox + dx, y: pointerStart.oy + dy });
    applyPosition();
  });

  function endPointer(event) {
    if (!pointerStart || event.pointerId !== pointerStart.id) return;
    const wasDrag = pointerStart.moved;
    pointerStart = null;
    dragging = false;
    orb.classList.remove('is-dragging');
    try {
      orb.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    if (wasDrag) {
      suppressClick = true;
      snapToEdge();
      applyPosition();
      savePosition();
      setTimeout(() => {
        suppressClick = false;
      }, 0);
    }
  }

  orb.addEventListener('pointerup', endPointer);
  orb.addEventListener('pointercancel', () => {
    pointerStart = null;
    dragging = false;
    orb.classList.remove('is-dragging');
  });

  orb.addEventListener('click', (event) => {
    if (event.target === moreBtn || moreBtn.contains(event.target)) return;
    if (suppressClick) {
      event.preventDefault();
      return;
    }
    triggerToggle();
  });

  function triggerToggle() {
    setMenu(false);
    onToggle();
  }

  orb.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      triggerToggle();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setMenu(true);
    } else if (event.key === 'Escape') {
      setMenu(false);
    }
  });

  moreBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleMenu();
  });

  shadow.querySelector('.qy-menu__close').addEventListener('click', () => setMenu(false));
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setMenu(false);
      orb.focus({ preventScroll: true });
    }
  });

  mainBtn.addEventListener('click', () => {
    setMenu(false);
    onToggle();
  });

  for (const chip of themeChips) {
    chip.addEventListener('click', () => {
      const theme = chip.dataset.theme;
      update({ theme });
      onThemeSelect(theme);
    });
  }

  shadow.querySelector('[data-act="settings"]').addEventListener('click', () => {
    setMenu(false);
    onOpenSettings();
  });

  shadow.querySelector('[data-act="hide"]').addEventListener('click', () => {
    setMenu(false);
    setEnabled(false);
    onHide();
  });

  selectionInput.addEventListener('change', () => onSelectionToggle(selectionInput.checked));
  subtitleInput.addEventListener('change', () => onSubtitleToggle(subtitleInput.checked));

  document.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('resize', applyPosition);

  /* ------------------------------ 状态 ------------------------------ */

  function setEnabled(next) {
    enabled = Boolean(next);
    host.hidden = !enabled;
    rippleSurface.setRunning(enabled && mounted && flags.running && !flags.error);
    if (!enabled) setMenu(false);
  }

  function paint() {
    if (!enabled) return;
    const { running, translated, error, theme } = flags;
    const stateName = error ? 'error' : running ? 'running' : translated ? 'translated' : 'idle';
    orb.dataset.state = stateName;
    rippleSurface.setRunning(mounted && stateName === 'running');

    glyph.innerHTML = GLYPH;

    const label = running ? '停止翻译' : translated ? '还原原文' : error ? '重试' : '翻译此页面';
    orb.setAttribute('aria-label', `轻译：${label}`);
    orb.setAttribute('title', `${label}（可拖动）`);
    mainLabel.textContent = label;
    mainIco.innerHTML = iconHtml(translated && !running ? 'undo' : 'translate');

    if (running) {
      mainHint.textContent = '正在翻译 · 点击停止';
    } else if (translated) {
      mainHint.textContent = '已翻译 · 点击还原';
    } else if (error) {
      mainHint.textContent = '上次翻译失败 · 点击重试';
    } else {
      mainHint.textContent = 'Alt+A · 双语对照';
    }

    for (const chip of themeChips) {
      const active = chip.dataset.theme === theme;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
  }

  function update(next = {}) {
    if (typeof next.enabled === 'boolean') setEnabled(next.enabled);
    for (const key of ['running', 'translated', 'error', 'count', 'theme']) {
      if (next[key] !== undefined) flags[key] = next[key];
    }
    if (typeof next.selection === 'boolean') selectionInput.checked = next.selection;
    if (typeof next.subtitle === 'boolean') subtitleInput.checked = next.subtitle;
    paint();
  }

  /** 进度条已移除，保留空实现以兼容调用方（进度由波纹与状态色表达） */
  function setProgress() {}

  function mount() {
    if (mounted) return;
    mounted = true;
    applyPosition();
    (document.body || document.documentElement).append(host);
    rippleSurface.setRunning(enabled && flags.running && !flags.error);
  }

  function destroy() {
    rippleSurface.destroy();
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', applyPosition);
    host.remove();
    mounted = false;
  }

  mount();

  return {
    host,
    mount,
    destroy,
    update,
    setEnabled,
    setProgress,
    focus: () => orb.focus({ preventScroll: true }),
    get visible() {
      return enabled && mounted;
    },
  };
}
