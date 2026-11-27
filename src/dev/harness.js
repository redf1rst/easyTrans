/**
 * 轻译 — 内容引擎演示脚本
 * 用法：http://127.0.0.1:8787/src/dev/harness.html（自动开始翻译）
 *      加 ?manual=1 则手动点「翻译」。
 */

import { sendBg } from '../common/messaging.js';
import { MESSAGE } from '../common/constants.js';

/** 演示用词条：按前缀匹配，避免与文章标点强耦合 */
const PHRASES = [
  ['FieldNotes', '田野笔记'],
  ['Essays Engineering Archive About', '文章 工程 归档 关于'],
  ['ENGINEERING · RETRIEVAL', '工程 · 检索'],
  ['Essays', '文章'],
  ['Engineering', '工程'],
  ['Archive', '归档'],
  ['About', '关于'],
  ['Subscribe', '订阅'],
  ['Engineering · Retrieval', '工程 · 检索'],
  ['The quiet craft of retrieval', '检索这门安静的手艺'],
  ['By Ada Mori', '作者：Ada Mori · 12 分钟阅读 · 2026 年 11 月更新'],
  ['Search feels effortless', '搜索看似毫不费力，前提是它确实好用。你输入几个词，按下回车，最合适的段落就出现在最上面。这种错觉如此完整，以至于大多数人从未留意到幕布之后还有成百上千个细微的决定需要一一对齐。'],
  ['Retrieval is not one problem', '检索不是单一问题，而是一连串问题。你需要决定什么算作一篇文档、如何拆分它、哪些词真正重要，以及如何在两个都算正确的答案之间排序。每一个选择在最终产品里都不可见，可它们中的每一个都会改变读者看到的东西。'],
  ['Start with the shape of the corpus', '从语料的形状开始'],
  ['The first design decision', '第一个设计决定永远是「意义单元」的粒度。整页太粗，无法命中具体的问题；单句又太脆弱，难以独立成立。多数团队会停在两者之间，然后用好几个月争论确切的边界在哪里。'],
  ['We settled on paragraphs', '我们选择了带充裕重叠的段落。这是一个能在凌乱标记中活下来的折中方案，也让评测集更容易推理。当某条结果看起来不对时，你通常能指着一个段落解释为什么。'],
  ['A retrieval system is a promise', '检索系统是一份关于注意力的承诺：它决定什么内容值得被最先读到。'],
  ['Ranking is a conversation', '排序是与读者的一场对话'],
  ['Ranking models are often described', '排序模型常被描述成数学，但在实践中它更像一场对话。查询说出读者希望找到什么，文档说出它愿意提供什么。好的排序器会同时倾听两者，并且不被自信的措辞所迷惑。'],
  ['Three habits kept', '三个习惯让我们的排序器保持诚实：'],
  ['Always read the failures', '始终按顺序人工阅读失败的案例。'],
  ['Prefer boring features', '偏爱那些能向同事解释清楚的、朴素的特征。'],
  ['Measure what the reader does', '衡量读者实际做了什么，而不是模型声称了什么。'],
  ['Small numbers, large consequences', '微小的数字，巨大的后果'],
  ['Latency budgets', '延迟预算是理论与现实交锋的地方。一百毫秒在图表里微不足道，在对话里却至关重要。一旦加入重排序，预算就变成质量与耐心之间的谈判。'],
  ['Stage', '阶段'],
  ['Median latency', '中位延迟'],
  ['Notes', '说明'],
  ['Candidate generation', '候选召回'],
  ['Hybrid lexical and vector recall', '词法检索与向量召回的混合'],
  ['Reranking', '重排序'],
  ['Cross-encoder over the top 40 results', '对前 40 条结果使用交叉编码器'],
  ['Answer synthesis', '答案合成'],
  ['Streaming tokens to the reader', '向读者流式输出 token'],
  ['A minimal request', '一个最小的请求看起来是这样，而且它应该保持朴素：'],
  ['What we would do differently', '如果重来一次，我们会做什么'],
  ['If we started again', '如果重新开始，我们会先搭建评测框架，再建索引。我们会写下最在意的十个问题，并且拒绝发布任何回答不了这些问题的东西。仅这一条纪律，就能为我们省下两个季度。'],
  ['The rest is patience', '剩下的就是耐心。检索会奖励那些在新奇感消退很久之后，仍然持续阅读自己输出的团队。'],
  ['Illustration by', '插图：Field Notes 工作室。代码示例仅作说明。'],
  ['This page is a demo fixture', '本页面是轻译内容引擎的演示样例。选中任意段落会触发划词翻译；在真实扩展中按 Alt+A 可切换整页翻译。'],
  ['This text is intentionally hidden', '（隐藏文本，不应被翻译）'],
];

function fakeTranslate(text) {
  const value = String(text || '');
  const hit = PHRASES.find(([prefix]) => value.startsWith(prefix));
  if (hit) return hit[1];
  if (/^[\d.,\s%ms]+$/.test(value)) return value;
  return `〔译〕${value.length > 90 ? `${value.slice(0, 90)}…` : value}`;
}

globalThis.__QY_MOCK_TRANSLATE__ = fakeTranslate;

const statusEl = document.getElementById('demo-status');
const btnTranslate = document.getElementById('btn-translate');
const btnRestore = document.getElementById('btn-restore');
const btnAppend = document.getElementById('btn-append');
const selMode = document.getElementById('sel-mode');
const selTheme = document.getElementById('sel-theme');

let api = null;
let appended = 0;

function setStatus(text) {
  statusEl.textContent = text;
}

async function waitForApi() {
  for (let i = 0; i < 120; i++) {
    if (globalThis.__QY__) return globalThis.__QY__;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

function bind() {
  btnTranslate?.addEventListener('click', () => api.start());
  btnRestore?.addEventListener('click', () => api.stop());

  selMode?.addEventListener('change', async () => {
    await sendBg(MESSAGE.saveConfig, {
      patch: { settings: { displayMode: selMode.value } },
    });
  });

  selTheme?.addEventListener('change', async () => {
    await sendBg(MESSAGE.saveConfig, {
      patch: { settings: { theme: selTheme.value } },
    });
  });

  btnAppend?.addEventListener('click', () => appendDynamicParagraph());
}

function appendDynamicParagraph() {
  appended++;
  const article = document.querySelector('article');
  const paragraph = document.createElement('p');
  paragraph.textContent =
    'A late addition to the corpus still deserves a careful look, because the index never stops changing underneath you.';
  paragraph.dataset.dynamic = String(appended);
  article.append(paragraph);
  const note = document.createElement('p');
  note.className = 'caption';
  note.textContent = `Dynamic paragraph #${appended} · inserted at ${new Date().toLocaleTimeString()}`;
  article.append(note);
  setStatus(`已插入动态段落 #${appended}，等待自动增量翻译…`);
}

async function main() {
  // 加载真实内容引擎（mock bridge 已就绪）
  await import('../content/content.js');
  api = await waitForApi();
  if (!api) {
    setStatus('内容引擎加载失败');
    return;
  }
  bind();

  const params = new URLSearchParams(location.search);
  if (params.get('theme')) {
    await sendBg(MESSAGE.saveConfig, { patch: { settings: { theme: params.get('theme') } } });
  }
  if (params.get('mode')) {
    await sendBg(MESSAGE.saveConfig, { patch: { settings: { displayMode: params.get('mode') } } });
  }
  selTheme.value = (await chrome.storage.local.get('qingyi')).qingyi?.settings?.theme || 'plain';
  selMode.value =
    (await chrome.storage.local.get('qingyi')).qingyi?.settings?.displayMode || 'bilingual';

  if (params.get('manual') !== '1') {
    setTimeout(() => api.start(), 350);
  }
  if (params.get('append') === '1') {
    setTimeout(() => appendDynamicParagraph(), 1600);
  }
  if (params.get('restore') === '1') {
    setTimeout(async () => {
      await api.stop();
      setTimeout(() => {
        const units = document.querySelectorAll('[data-qy-unit]').length;
        const nodes = document.querySelectorAll('.qy-tr').length;
        document.title = `QY_RESTORED units=${units} tr=${nodes}`;
      }, 300);
    }, 5000);
  }

  setInterval(() => {
    const status = api.status();
    const { done, total } = status.progress || {};
    setStatus(
      `${status.translated ? '已翻译' : '未翻译'} · ${done || 0}/${total || 0} 段 · ${
        status.translated ? '动态监听中' : '待开始'
      }`,
    );
  }, 900);

  globalThis.__HARNESS_READY__ = true;
}

main().catch((error) => {
  console.error('[harness] 初始化失败', error);
  setStatus(`初始化失败：${error.message}`);
});
