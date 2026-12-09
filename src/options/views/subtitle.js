/**
 * 轻译 — 设置页 · 字幕翻译
 * 总开关、双语、字号、不透明度、位置与站点开关。
 */

import { SUBTITLE_SITES } from '../../common/constants.js';
import { escapeHtml } from '../../common/utils.js';

const escape = escapeHtml;

const POSITIONS = [
  { id: 'bottom', name: '底部' },
  { id: 'top', name: '顶部' },
];

const RANGES = {
  fontSize: { min: 12, max: 40, step: 1, format: (value) => `${value} px` },
  opacity: { min: 30, max: 100, step: 1, format: (value) => `${value}%` },
};

function paintRange(input) {
  const config = RANGES[input.dataset.range];
  if (!config) return;
  const value = Number(input.value);
  const pct = ((value - config.min) / (config.max - config.min)) * 100;
  input.style.setProperty('--pct', `${Math.max(0, Math.min(100, pct))}%`);
  const readout = input.closest('.range-field')?.querySelector('[data-range-value]');
  if (readout) readout.textContent = config.format(value);
}

function rangeField({ name, label, value }) {
  const config = RANGES[name];
  return `<div class="range-field">
    <input type="range" data-range="${name}" min="${config.min}" max="${config.max}"
      step="${config.step}" value="${value}" aria-label="${escape(label)}" />
    <span class="range-value" data-range-value>${config.format(Number(value))}</span>
  </div>`;
}

export function render(root, ctx) {
  const { ui } = ctx;
  const settings = ctx.config.settings;
  const subtitle = settings.subtitle || {};
  const sites = subtitle.sites || {};
  const opacity = Math.round((Number(subtitle.opacity) || 0.92) * 100);

  root.innerHTML = `
    ${ui.pageHead({
      title: '字幕翻译',
      desc: '在视频网站为字幕追加译文，支持 YouTube、哔哩哔哩与原生 <track> 字幕。',
    })}

    ${ui.card({
      title: '字幕翻译',
      icon: 'subtitles',
      body: ui.rows(
        ui.toggle({
          name: 'subtitle-enabled',
          title: '启用字幕翻译',
          desc: '检测到字幕时自动追加译文，失败时静默降级',
          checked: subtitle.enabled !== false,
        }) +
          ui.toggle({
            name: 'subtitle-bilingual',
            title: '双语字幕',
            desc: '原文在上、译文在下；关闭后只显示译文',
            checked: subtitle.bilingual !== false,
          }) +
          ui.fieldRow({
            label: '字号',
            hint: '相对视频播放器的显示尺寸',
            control: rangeField({
              name: 'fontSize',
              label: '字幕字号',
              value: subtitle.fontSize ?? 25,
            }),
          }) +
          ui.fieldRow({
            label: '不透明度',
            hint: '字幕背景的不透明度',
            control: rangeField({ name: 'opacity', label: '字幕不透明度', value: opacity }),
          }) +
          ui.fieldRow({
            label: '位置',
            hint: '字幕显示在画面底部或顶部',
            control: ui.seg({
              name: 'subtitle-position',
              label: '字幕位置',
              value: subtitle.position === 'top' ? 'top' : 'bottom',
              items: POSITIONS,
            }),
          }) +
          ui.fieldRow({
            label: '字幕并发',
            hint: '独立于网页翻译并发（1–12 个），仍受全局每秒最大请求数约束',
            control: ui.numField({
              name: 'subtitle-concurrency',
              value: subtitle.concurrency ?? 6,
              min: 1,
              max: 12,
              unit: '个',
            }),
          }) +
          ui.fieldRow({
            label: '每批数量',
            hint: '单次字幕请求打包的条数（1–40 条，越大请求越少）',
            control: ui.numField({
              name: 'subtitle-batch-items',
              value: subtitle.batchItems ?? 8,
              min: 1,
              max: 40,
              unit: '条',
            }),
          }) +
          ui.toggle({
            name: 'subtitle-download-translation',
            title: '下载译文字幕',
            desc: '开启后下载字幕时包含译文；关闭后仅下载原文字幕',
            checked: subtitle.downloadTranslation !== false,
          }) +
          ui.toggle({
            name: 'subtitle-download-merged',
            title: '下载译文合并字幕',
            desc: '开启后将原文与译文对应合并在同一个文件；关闭后分别下载原文和译本两个独立文件',
            checked: subtitle.downloadMerged !== false,
            disabled: subtitle.downloadTranslation === false,
          }),
      ),
    })}

    ${ui.card({
      title: '支持站点',
      icon: 'globe',
      sub: `${SUBTITLE_SITES.length} 个内置站点`,
      body: `<div class="site-grid" data-sub-sites>
        ${SUBTITLE_SITES.map((site) => {
          const enabled = sites[site.host] === undefined ? true : Boolean(sites[site.host]);
          return `<label class="site-row">
            <span class="site-row__text">
              <span class="site-row__name">${escape(site.name)}</span>
              <span class="site-row__host">${escape(site.host)}</span>
            </span>
            <span class="qy-switch qy-switch--sm">
              <input type="checkbox" data-sub-site="${escape(site.host)}" ${
                enabled ? 'checked' : ''
              } aria-label="${escape(site.name)} 字幕翻译" />
              <span class="qy-switch__track"></span>
            </span>
          </label>`;
        }).join('')}
      </div>
      <div class="qy-hint" style="margin-top: 12px">
        站点开关优先于总开关：关闭总开关后，此处单独开启的站点仍会显示字幕翻译。
      </div>`,
    })}

    ${ui.note({
      icon: 'info',
      html: '字幕使用独立的本地缓存，同一句原文不会重复请求；切换视频或暂停时自动清理。',
    })}
  `;

  for (const input of root.querySelectorAll('[data-range]')) paintRange(input);

  ui.bindToggle(root, 'subtitle-enabled', (checked) =>
    ctx.save({ settings: { subtitle: { enabled: checked } } }),
  );

  ui.bindToggle(root, 'subtitle-bilingual', (checked) =>
    ctx.save({ settings: { subtitle: { bilingual: checked } } }),
  );

  ui.bindSeg(root, 'subtitle-position', (value) =>
    ctx.save({ settings: { subtitle: { position: value } } }),
  );

  ui.bindNum(root, 'subtitle-concurrency', async (value) => {
    const input = root.querySelector('[data-num="subtitle-concurrency"]');
    const num = Math.round(Number(value));
    const next = Number.isFinite(num) ? Math.min(12, Math.max(1, num)) : 6;
    if (input) input.value = next;
    await ctx.save({ settings: { subtitle: { concurrency: next } } });
  });

  ui.bindNum(root, 'subtitle-batch-items', async (value) => {
    const input = root.querySelector('[data-num="subtitle-batch-items"]');
    const num = Math.round(Number(value));
    const next = Number.isFinite(num) ? Math.min(40, Math.max(1, num)) : 8;
    if (input) input.value = next;
    await ctx.save({ settings: { subtitle: { batchItems: next } } });
  });

  const syncDownloadMergedState = (enabled) => {
    const mergedInput = root.querySelector('[data-toggle="subtitle-download-merged"]');
    if (!mergedInput) return;
    mergedInput.disabled = !enabled;
    mergedInput.closest('.qy-toggle-row')?.classList.toggle('is-disabled', !enabled);
  };

  ui.bindToggle(root, 'subtitle-download-translation', (checked) => {
    syncDownloadMergedState(checked);
    return ctx.save({ settings: { subtitle: { downloadTranslation: checked } } });
  });

  ui.bindToggle(root, 'subtitle-download-merged', (checked) =>
    ctx.save({ settings: { subtitle: { downloadMerged: checked } } }),
  );

  for (const input of root.querySelectorAll('[data-range]')) {
    input.addEventListener('input', () => paintRange(input));
    input.addEventListener('change', () => {
      const name = input.dataset.range;
      if (name === 'fontSize') {
        ctx.save({ settings: { subtitle: { fontSize: Number(input.value) } } });
      } else if (name === 'opacity') {
        ctx.save({ settings: { subtitle: { opacity: Number(input.value) / 100 } } });
      }
    });
  }

  root.querySelector('[data-sub-sites]')?.addEventListener('change', (event) => {
    const box = event.target.closest('[data-sub-site]');
    if (!box) return;
    const host = box.dataset.subSite;
    const nextSites = { ...(ctx.config.settings.subtitle.sites || {}), [host]: box.checked };
    ctx.save({ settings: { subtitle: { sites: nextSites } } });
  });
}
