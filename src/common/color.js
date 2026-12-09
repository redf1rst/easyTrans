/**
 * 轻译 — 颜色与对比度工具
 * 用于保证译文在站点自带配色（例如 Hacker News 的 #828282 灰字）上仍然清晰可读。
 */

export const MIN_READABLE_CONTRAST = 4.5;

function channel(value) {
  const srgb = Math.min(255, Math.max(0, Number(value) || 0)) / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/** 解析 #rgb / #rgba / #rrggbb / #rrggbbaa / rgb() / rgba()，失败返回 null */
export function parseColor(input) {
  if (!input) return null;
  const value = String(input).trim().toLowerCase();
  if (value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

  let match = value.match(/^rgba?\(([^)]+)\)$/);
  if (match) {
    const parts = match[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const [r, g, b] = parts.slice(0, 3).map(Number);
    const a = parts[3] === undefined || parts[3] === '' ? 1 : Number(parts[3]);
    if ([r, g, b].some((n) => !Number.isFinite(n))) return null;
    return {
      r: Math.min(255, Math.max(0, r)),
      g: Math.min(255, Math.max(0, g)),
      b: Math.min(255, Math.max(0, b)),
      a: Number.isFinite(a) ? Math.min(1, Math.max(0, a)) : 1,
    };
  }

  match = value.match(/^#([0-9a-f]{3,8})$/);
  if (match) {
    const hex = match[1];
    const expand = (chunk) => parseInt(chunk.length === 1 ? chunk + chunk : chunk, 16);
    if (hex.length === 3 || hex.length === 4) {
      return {
        r: expand(hex[0]),
        g: expand(hex[1]),
        b: expand(hex[2]),
        a: hex.length === 4 ? expand(hex[3]) / 255 : 1,
      };
    }
    if (hex.length === 6 || hex.length === 8) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
      };
    }
  }
  return null;
}

/** WCAG 相对亮度 */
export function relativeLuminance(color) {
  const { r, g, b } = color;
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a, b) {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/** 半透明前景叠加到背景上 */
export function blendOver(fg, bg) {
  const a = Math.min(1, Math.max(0, fg.a ?? 1));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

/** 根据背景选择墨色：在浅色、深色、彩色底上都取对比度更高的一侧 */
export function pickReadableInk(background) {
  if (!background) return '#141413';
  const light = { r: 242, g: 242, b: 238, a: 1 };
  const dark = { r: 20, g: 20, b: 19, a: 1 };
  return contrastRatio(light, background) >= contrastRatio(dark, background)
    ? '#f2f2ee'
    : '#141413';
}

/**
 * 按原色相微调亮度以达到可读对比度：
 * - 若原色与背景对比度极低（例如浅底上的纯白字 < 1.5），或透明度极低，直接回退到高对比墨色；
 * - 否则在原色与目标墨色之间做最小幅度插值，刚好达到 min 对比度，
 *   保留站点的灰阶层次（如辅助说明灰字）与品牌色相（如橙/红强调字），避免一刀切全变纯黑/纯白。
 */
export function adjustReadableColor(foreground, background, min = MIN_READABLE_CONTRAST) {
  if (!foreground || !background) return null;
  if (foreground.a < 0.4) return pickReadableInk(background);
  const effectiveFg = foreground.a < 1 ? blendOver(foreground, background) : foreground;
  const current = contrastRatio(effectiveFg, background);
  if (current >= min) return null;
  const inkHex = pickReadableInk(background);
  if (current < 1.5) return inkHex;
  const target = parseColor(inkHex);
  if (!target || contrastRatio(target, background) < min) return inkHex;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i += 1) {
    const mid = (lo + hi) / 2;
    const candidate = {
      r: Math.round(effectiveFg.r + (target.r - effectiveFg.r) * mid),
      g: Math.round(effectiveFg.g + (target.g - effectiveFg.g) * mid),
      b: Math.round(effectiveFg.b + (target.b - effectiveFg.b) * mid),
      a: 1,
    };
    if (contrastRatio(candidate, background) >= min) hi = mid;
    else lo = mid;
  }
  const r = Math.round(effectiveFg.r + (target.r - effectiveFg.r) * hi);
  const g = Math.round(effectiveFg.g + (target.g - effectiveFg.g) * hi);
  const b = Math.round(effectiveFg.b + (target.b - effectiveFg.b) * hi);
  return `rgb(${r}, ${g}, ${b})`;
}

/** 前景在背景上不够清晰时返回替代墨色，否则返回 null */
export function readableInkFor(foreground, background, min = MIN_READABLE_CONTRAST) {
  if (!foreground || !background) return null;
  if (foreground.a < 0.4) return pickReadableInk(background);
  if (contrastRatio(foreground, background) >= min) return null;
  return pickReadableInk(background);
}
