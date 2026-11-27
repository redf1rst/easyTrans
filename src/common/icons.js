/**
 * 轻译 — 内联图标集
 * 统一 24×24 viewBox、1.6 描边、currentColor。用法：
 *   iconHtml('gear')  → '<svg …>'
 *   iconEl('gear')    → SVGSVGElement
 */

export const ICONS = {
  logo: `<rect x="2.8" y="3" width="13.2" height="11" rx="3" fill="currentColor" opacity=".2"/><path d="M5.4 5.8h7.2M5.4 8.4h4.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".55"/><rect x="7.4" y="7.6" width="13.8" height="13.4" rx="3.2" fill="currentColor" opacity=".12" stroke="currentColor" stroke-width="1.55"/><path d="M9.8 11.8h3.8M11.7 10.1v1.7M12.9 11.9 10 17.3M10.5 13.3l2.9 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M14.7 17.6 16.9 10.8l2.2 6.8M15.4 15.6h3" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  translate: `<path d="M4 5.2h8.2M8.1 3.2v2M10.6 5.2c-.5 3-2.3 5.6-5.4 7.3M5.4 8.4c1.2 2 3 3.6 5.2 4.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/><path d="M12.6 20.4l3.7-8.8 3.7 8.8M13.9 17.5h4.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  globe: `<circle cx="12" cy="12" r="8.6" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M3.4 12h17.2M12 3.4c2.4 2.3 3.7 5.3 3.7 8.6s-1.3 6.3-3.7 8.6c-2.4-2.3-3.7-5.3-3.7-8.6S9.6 5.7 12 3.4Z" stroke="currentColor" stroke-width="1.6" fill="none"/>`,
  bolt: `<path d="M13.2 2.8 5.4 13.4h5.2l-.8 7.8 7.9-10.7h-5.4l.9-7.7Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/>`,
  sparkles: `<path d="M12 3.2l1.7 4.6 4.6 1.7-4.6 1.7L12 15.8l-1.7-4.6L5.7 9.5l4.6-1.7L12 3.2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" fill="none"/><path d="M18.4 15.2l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z" fill="currentColor" stroke="none"/><path d="M5.6 15.4l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6.6-1.5Z" fill="currentColor" stroke="none"/>`,
  gear: `<circle cx="12" cy="12" r="3.1" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M19.5 14.9a1.6 1.6 0 0 0 .3 1.8l.1.1a1.9 1.9 0 1 1-2.7 2.7l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5v.2a1.9 1.9 0 1 1-3.8 0v-.1a1.6 1.6 0 0 0-1.1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a1.9 1.9 0 1 1-2.7-2.7l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a1.9 1.9 0 1 1 0-3.8h.2a1.6 1.6 0 0 0 1.5-1.1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a1.9 1.9 0 1 1 2.7-2.7l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a1.9 1.9 0 1 1 3.8 0v.2a1.6 1.6 0 0 0 1 1.4 1.6 1.6 0 0 0 1.8-.3l.1-.1a1.9 1.9 0 1 1 2.7 2.7l-.1.1a1.6 1.6 0 0 0-.3 1.8v.1a1.6 1.6 0 0 0 1.5 1h.2a1.9 1.9 0 1 1 0 3.8h-.2a1.6 1.6 0 0 0-1.5 1Z" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none"/>`,
  check: `<path d="M4.5 12.6l4.7 4.7L19.5 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  'check-circle': `<circle cx="12" cy="12" r="8.6" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M8.2 12.2l2.6 2.6 5-5.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  x: `<path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>`,
  plus: `<path d="M12 5.5v13M5.5 12h13" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>`,
  minus: `<path d="M5.5 12h13" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>`,
  'chevron-down': `<path d="M6.5 9.5 12 15l5.5-5.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  'chevron-right': `<path d="M9.5 6.5 15 12l-5.5 5.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  'chevron-left': `<path d="M14.5 6.5 9 12l5.5 5.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  'arrow-right': `<path d="M4.5 12h14M13 6.5l5.5 5.5L13 17.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  'arrow-up-right': `<path d="M7 17 17.5 6.5M9 6.5h8.5V15" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  search: `<circle cx="11" cy="11" r="6.2" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M15.7 15.7 20 20" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>`,
  trash: `<path d="M4.5 7h15M10 4.5h4M6.8 7l.8 12.1h8.8L17.2 7M10.2 10.6v5.6M13.8 10.6v5.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  refresh: `<path d="M19.6 11.2A7.8 7.8 0 1 0 19.9 15M19.9 5.4v5.8h-5.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  copy: `<rect x="9" y="9" width="11" height="11" rx="2.4" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M15 6.2V5.4a2 2 0 0 0-2-2H5.4a2 2 0 0 0-2 2V13a2 2 0 0 0 2 2h.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/>`,
  external: `<path d="M13.6 4.5h5.9v5.9M19.5 4.5l-8 8M17.8 14.2v4.4a1.4 1.4 0 0 1-1.4 1.4H5.4A1.4 1.4 0 0 1 4 18.6V7.6a1.4 1.4 0 0 1 1.4-1.4h4.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  key: `<circle cx="8.4" cy="15.2" r="3.7" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M11 12.6 19.4 4.2M17 4.2l2.8 2.8M14.4 6.8l2.8 2.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  layers: `<path d="M12 3.4 20.4 8 12 12.6 3.6 8 12 3.4Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/><path d="M4 12.4 12 16.7l8-4.3M4 16.4 12 20.7l8-4.3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  sliders: `<path d="M4 7.2h9.4M17.6 7.2H20M4 16.8h2.4M10.6 16.8H20" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="15.6" cy="7.2" r="2.1" stroke="currentColor" stroke-width="1.6" fill="none"/><circle cx="8.4" cy="16.8" r="2.1" stroke="currentColor" stroke-width="1.6" fill="none"/>`,
  subtitles: `<rect x="3.4" y="5.2" width="17.2" height="13.6" rx="2.6" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M6.8 12.2h3.9M6.8 15.2h7.2M13.6 12.2h3.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`,
  'mouse-pointer': `<path d="M5.2 3.6 18.6 11l-5.9 1.9-2.6 5.8L5.2 3.6Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/>`,
  book: `<path d="M4.4 5.6A2.6 2.6 0 0 1 7 3h12.6v14.2H7a2.6 2.6 0 0 0-2.6 2.6V5.6Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/><path d="M4.4 19.8a2.6 2.6 0 0 1 2.6-2.6h12.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/>`,
  info: `<circle cx="12" cy="12" r="8.6" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M12 11v5.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="12" cy="7.9" r="1" fill="currentColor" stroke="none"/>`,
  alert: `<path d="M12 3.6 21 19.4H3L12 3.6Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/><path d="M12 9.4v4.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="12" cy="16.6" r="1" fill="currentColor" stroke="none"/>`,
  'alert-circle': `<circle cx="12" cy="12" r="8.6" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M12 7.8v5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="12" cy="16.2" r="1" fill="currentColor" stroke="none"/>`,
  eye: `<path d="M2.8 12S6.4 5.8 12 5.8 21.2 12 21.2 12 17.6 18.2 12 18.2 2.8 12 2.8 12Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/><circle cx="12" cy="12" r="2.8" stroke="currentColor" stroke-width="1.6" fill="none"/>`,
  'eye-off': `<path d="M4 4l16 16M9.9 5.9A8.8 8.8 0 0 1 12 5.8c5.6 0 9.2 6.2 9.2 6.2a16 16 0 0 1-2.7 3.4M6.4 7.5A15.5 15.5 0 0 0 2.8 12S6.4 18.2 12 18.2a9 9 0 0 0 3.6-.7M10.1 10.2a2.8 2.8 0 0 0 3.9 3.9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  star: `<path d="M12 3.6l2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.8l5.9-.8L12 3.6Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" fill="none"/>`,
  'star-fill': `<path d="M12 3.6l2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.8l5.9-.8L12 3.6Z" fill="currentColor" stroke="none"/>`,
  play: `<path d="M8.2 5.4 18.6 12 8.2 18.6V5.4Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/>`,
  pause: `<path d="M8.6 5.4v13.2M15.4 5.4v13.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`,
  stop: `<rect x="6" y="6" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.6" fill="none"/>`,
  clock: `<circle cx="12" cy="12" r="8.6" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M12 7.4V12l3.2 2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  activity: `<path d="M3.4 12.4h3.8L9.6 6l4.4 12 2.4-5.6h4.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  code: `<path d="M8.6 7.4 3.8 12l4.8 4.6M15.4 7.4 20.2 12l-4.8 4.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  wand: `<path d="M5 19l9.4-9.4M13.2 5.2l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2ZM19 11.4l.5 1.4 1.4.5-1.4.5-.5 1.4-.5-1.4-1.4-.5 1.4-.5.5-1.4Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  download: `<path d="M12 4v10.4M7.6 10.6 12 15l4.4-4.4M5 19.4h14" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  upload: `<path d="M12 15.6V5.2M7.6 9.6 12 5.2l4.4 4.4M5 19.4h14" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  more: `<circle cx="6" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.3" fill="currentColor" stroke="none"/>`,
  'more-horizontal': `<circle cx="6" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.3" fill="currentColor" stroke="none"/>`,
  grip: `<circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none"/>`,
  shield: `<path d="M12 3.2 19 6v5.4c0 4.3-2.7 7.4-7 9.4-4.3-2-7-5.1-7-9.4V6l7-2.8Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/>`,
  lock: `<rect x="4.8" y="10.4" width="14.4" height="9.2" rx="2.2" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M8.4 10.4V8a3.6 3.6 0 0 1 7.2 0v2.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/>`,
  user: `<circle cx="12" cy="8.2" r="3.6" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M4.8 20.2a7.2 7.2 0 0 1 14.4 0" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/>`,
  save: `<path d="M5.4 4.4h10.2l3 3v12.2H5.4V4.4Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/><path d="M8.4 4.4v5.2h7V4.4M8.4 19.6v-5.4h7.2v5.4" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" fill="none"/>`,
  undo: `<path d="M4.4 11.2A7.8 7.8 0 1 1 4.1 15M4.1 5.4v5.8h5.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  terminal: `<rect x="3.2" y="4.6" width="17.6" height="14.8" rx="2.4" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M7.4 9.4 10 12l-2.6 2.6M12.4 15h4.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  cloud: `<path d="M7.4 18.4a4.4 4.4 0 0 1-.5-8.8 5.6 5.6 0 0 1 10.7 1.4 3.7 3.7 0 0 1-.6 7.4H7.4Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/>`,
  'wifi-off': `<path d="M3.4 3.8l16.8 16.8M8.6 15.4a5 5 0 0 1 6.8 0M5.4 12.2a10 10 0 0 1 4-2.3M18.6 12.2a10 10 0 0 0-3.4-2.1M2.4 8.4A15 15 0 0 1 7 5.6M21.6 8.4a15 15 0 0 0-9.6-3.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/><circle cx="12" cy="18.6" r="1.1" fill="currentColor" stroke="none"/>`,
  panel: `<rect x="3.2" y="4.4" width="17.6" height="15.2" rx="2.4" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M14.6 4.4v15.2" stroke="currentColor" stroke-width="1.6"/>`,
  list: `<path d="M9 6.4h11M9 12h11M9 17.6h11" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="4.8" cy="6.4" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.8" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.8" cy="17.6" r="1.1" fill="currentColor" stroke="none"/>`,
  filter: `<path d="M4 5.4h16L14 12.6v5.6l-4 2.2v-7.8L4 5.4Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/>`,
  'file-text': `<path d="M13.6 3.6H6.4a1.8 1.8 0 0 0-1.8 1.8v13.2a1.8 1.8 0 0 0 1.8 1.8h11.2a1.8 1.8 0 0 0 1.8-1.8V9.4l-5.8-5.8Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none"/><path d="M13.4 3.6v6h6M8.4 13h7.2M8.4 16.6h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
  link: `<path d="M10.2 13.8a3.8 3.8 0 0 0 5.4 0l2.6-2.6a3.8 3.8 0 0 0-5.4-5.4l-1.5 1.5M13.8 10.2a3.8 3.8 0 0 0-5.4 0l-2.6 2.6a3.8 3.8 0 0 0 5.4 5.4l1.5-1.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/>`,
  power: `<path d="M12 3.6v8.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M6.8 6.6a7.8 7.8 0 1 0 10.4 0" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/>`,
};

export function iconHtml(name, className = 'qy-icon', extra = '') {
  const body = ICONS[name] || ICONS.info;
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" aria-hidden="true" ${extra}>${body}</svg>`;
}

export function iconEl(name, className = 'qy-icon') {
  const template = document.createElement('template');
  template.innerHTML = iconHtml(name, className).trim();
  return template.content.firstElementChild;
}
