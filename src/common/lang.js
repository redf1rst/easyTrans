/**
 * 轻译 — 语言工具
 * 只做轻量启发式判断：跳过已经是目标语言的内容、判断是否值得翻译。
 */

import { LANGUAGES, SOURCE_LANGUAGES } from './constants.js';

const EN_BY_CODE = new Map(LANGUAGES.map((l) => [l.code, l.en]));
const NAME_BY_CODE = new Map(LANGUAGES.map((l) => [l.code, l.name]));

export function languageName(code) {
  if (!code || code === 'auto') return 'the source language';
  return EN_BY_CODE.get(code) || code;
}

export function languageNativeName(code) {
  if (!code || code === 'auto') return '自动检测';
  return NAME_BY_CODE.get(code) || code;
}

export function languageLabel(code) {
  if (!code || code === 'auto') return '自动检测';
  const name = NAME_BY_CODE.get(code);
  return name ? `${name} · ${code}` : code;
}

export function languageOptions({ includeAuto = false } = {}) {
  const list = includeAuto ? SOURCE_LANGUAGES : LANGUAGES;
  return list.map((l) => ({ value: l.code, label: l.name, hint: l.code }));
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
const KANA_RE = /[\u3040-\u30ff\u31f0-\u31ff]/g;
const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff]/g;
const LATIN_RE = /[A-Za-z\u00c0-\u024f]/g;
const CYRILLIC_RE = /[\u0400-\u04ff]/g;
const ARABIC_RE = /[\u0600-\u06ff\u0750-\u077f]/g;
const THAI_RE = /[\u0e00-\u0e7f]/g;
const HEBREW_RE = /[\u0590-\u05ff]/g;
const LETTER_RE = /[\p{L}]/gu;

export function countMatches(text, re) {
  const matches = String(text || '').match(re);
  return matches ? matches.length : 0;
}

export function charStats(text) {
  const s = String(text || '');
  return {
    length: s.length,
    letters: countMatches(s, LETTER_RE),
    cjk: countMatches(s, CJK_RE),
    kana: countMatches(s, KANA_RE),
    hangul: countMatches(s, HANGUL_RE),
    latin: countMatches(s, LATIN_RE),
    cyrillic: countMatches(s, CYRILLIC_RE),
    arabic: countMatches(s, ARABIC_RE),
    thai: countMatches(s, THAI_RE),
    hebrew: countMatches(s, HEBREW_RE),
  };
}

/** 粗略脚本判断，返回 dominant script */
export function detectScript(text) {
  const s = charStats(text);
  const candidates = [
    ['han', s.cjk],
    ['kana', s.kana],
    ['hangul', s.hangul],
    ['latin', s.latin],
    ['cyrillic', s.cyrillic],
    ['arabic', s.arabic],
    ['thai', s.thai],
    ['hebrew', s.hebrew],
  ].sort((a, b) => b[1] - a[1]);
  if (!candidates[0][1]) return 'unknown';
  return candidates[0][0];
}

/** 判断一段文本是否本身已经是 targetLang */
export function looksLikeLang(text, targetLang) {
  const s = String(text || '').trim();
  if (!s || !targetLang) return false;
  const stats = charStats(s);
  const letters = stats.letters;
  if (!letters) return false;
  const ratio = (n) => n / letters;

  switch (targetLang) {
    case 'zh-CN':
    case 'zh-TW': {
      if (stats.kana > 0) return false; // 日文
      // 中文页面常混着英文术语（PDF / EPUB / API…），CJK 占比 20% 以上就视为中文
      return ratio(stats.cjk) >= 0.2;
    }
    case 'ja':
      return stats.kana > 0 || ratio(stats.cjk) >= 0.85;
    case 'ko':
      return ratio(stats.hangul) >= 0.5;
    case 'ru':
    case 'uk':
      return ratio(stats.cyrillic) >= 0.6;
    case 'ar':
    case 'fa':
    case 'ur':
      return ratio(stats.arabic) >= 0.6;
    case 'th':
      return ratio(stats.thai) >= 0.6;
    case 'he':
      return ratio(stats.hebrew) >= 0.6;
    case 'en':
    case 'fr':
    case 'de':
    case 'es':
    case 'pt':
    case 'it':
    case 'nl':
    case 'sv':
    case 'da':
    case 'nb':
    case 'fi':
    case 'pl':
    case 'cs':
    case 'ro':
    case 'hu':
    case 'tr':
    case 'id':
    case 'ms':
    case 'vi':
    case 'fil':
    case 'ca':
      return ratio(stats.latin) >= 0.85 && stats.cjk === 0 && stats.hangul === 0;
    default:
      return false;
  }
}

const URL_RE = /^(?:https?:\/\/|www\.)\S+$/i;
const EMAIL_RE = /^[\w.+-]+@[\w-]+\.[\w.-]+$/;
const NUMBER_ONLY_RE = /^[\s\d.,:;/%+\-–—()（）[\]{}#*·•|&@$¥€£°'"“”‘’!?！？。，、；：…]+$/;
const EMOJI_ONLY_RE = /^[\p{Extended_Pictographic}\p{Emoji_Component}\s]+$/u;

/** 这段文本是否值得送去翻译 */
export function hasTranslatableText(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (URL_RE.test(s) || EMAIL_RE.test(s)) return false;
  if (NUMBER_ONLY_RE.test(s)) return false;
  if (EMOJI_ONLY_RE.test(s)) return false;
  const stats = charStats(s);
  if (stats.cjk >= 1 || stats.kana >= 1 || stats.hangul >= 1) return true;
  // 至少两个字母，避免图标字体、单字母标签、编号
  return stats.letters >= 2;
}

/**
 * 是否需要跳过（已经是目标语言 / 源语言等于目标语言）
 */
export function shouldSkipText(text, { targetLang, sourceLang = 'auto', skipSameLang = true }) {
  if (!hasTranslatableText(text)) return true;
  if (sourceLang && sourceLang !== 'auto' && sourceLang === targetLang) return true;
  if (skipSameLang && looksLikeLang(text, targetLang)) return true;
  return false;
}

/** 粗略判断页面语言（html lang 属性缺失时兜底） */
export function guessPageLanguage(sampleText) {
  const s = String(sampleText || '').slice(0, 4000);
  const stats = charStats(s);
  if (!stats.letters) return '';
  if (stats.kana > 0 && stats.kana / stats.letters > 0.02) return 'ja';
  if (stats.hangul > 0 && stats.hangul / stats.letters > 0.1) return 'ko';
  if (stats.cjk / stats.letters > 0.3) return 'zh-CN';
  if (stats.cyrillic / stats.letters > 0.4) return 'ru';
  if (stats.arabic / stats.letters > 0.4) return 'ar';
  if (stats.thai / stats.letters > 0.4) return 'th';
  if (stats.latin / stats.letters > 0.8) return 'en';
  return '';
}
