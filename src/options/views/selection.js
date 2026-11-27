/**
 * 轻译 — 设置页 · 划词翻译
 */

import { LANGUAGES } from '../../common/constants.js';

const TRIGGERS = [
  { id: 'button', name: '先显示按钮' },
  { id: 'auto', name: '选中即翻译' },
];

function clampNumber(value, min, max, fallback) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function render(root, ctx) {
  const { ui } = ctx;
  const settings = ctx.config.settings;
  const selection = settings.selection || {};
  const globalLang = LANGUAGES.find((lang) => lang.code === settings.targetLang);

  const targetOptions = [
    { value: '', label: `跟随全局（${globalLang?.name || '简体中文'}）` },
    ...LANGUAGES.map((lang) => ({ value: lang.code, label: `${lang.name}（${lang.code}）` })),
  ];

  root.innerHTML = `
    ${ui.pageHead({
      title: '划词翻译',
      desc: '选中网页文字后即时翻译，面板内可复制与重试。',
    })}

    ${ui.card({
      title: '划词翻译',
      icon: 'mouse-pointer',
      body: ui.rows(
        ui.toggle({
          name: 'selection-enabled',
          title: '启用划词翻译',
          desc: '在任意网页选中文本后出现翻译入口',
          checked: selection.enabled !== false,
        }) +
          ui.fieldRow({
            label: '触发方式',
            hint: '「先显示按钮」更克制，可避免误触',
            control: ui.seg({
              name: 'selection-trigger',
              label: '划词触发方式',
              value: selection.trigger || 'button',
              items: TRIGGERS,
            }),
          }) +
          ui.fieldRow({
            label: '目标语言',
            hint: '默认跟随通用的目标语言',
            control: ui.select({
              name: 'selection-lang',
              label: '划词目标语言',
              value: selection.targetLang || '',
              options: targetOptions,
            }),
          }) +
          ui.toggle({
            name: 'selection-show-original',
            title: '显示原文',
            desc: '在译文上方同时展示被选中的原文',
            checked: selection.showOriginal !== false,
          }) +
          ui.fieldRow({
            label: '最大字符数',
            hint: '超过该长度的选区会被忽略',
            control: ui.numField({
              name: 'selection-max',
              value: selection.maxChars ?? 5000,
              min: 100,
              max: 20000,
              step: 100,
              unit: '字符',
            }),
          }),
      ),
    })}

    ${ui.note({
      icon: 'info',
      html: `选中文本后按 <span class="qy-kbd">Esc</span> 或点击面板外部即可关闭；输入框、代码块与扩展自身的界面不会被识别。`,
    })}
  `;

  ui.bindToggle(root, 'selection-enabled', (checked) =>
    ctx.save({ settings: { selection: { enabled: checked } } }),
  );

  ui.bindSeg(root, 'selection-trigger', (value) =>
    ctx.save({ settings: { selection: { trigger: value } } }),
  );

  ui.bindSelect(root, 'selection-lang', (value) =>
    ctx.save({ settings: { selection: { targetLang: value } } }),
  );

  ui.bindToggle(root, 'selection-show-original', (checked) =>
    ctx.save({ settings: { selection: { showOriginal: checked } } }),
  );

  ui.bindNum(root, 'selection-max', async (value) => {
    const input = root.querySelector('[data-num="selection-max"]');
    const next = clampNumber(value, 100, 20000, 5000);
    input.value = next;
    await ctx.save({ settings: { selection: { maxChars: next } } });
  });
}
