/**
 * skyeditor-agent 轻量国际化。
 * 编辑器通过 mount(container, bridge, {locale}) 传入当前语言；
 * 未传入时退回 <html lang> / 浏览器语言，最终回退简体中文（基准语言）。
 *
 * 两种 key：
 *  - 语义 key（如 nav.more）：用于早期抽取的少量文案；
 *  - 简体中文原文作 key：UI 文案量大，直接用中文原文查表，缺失时原样返回中文。
 * 支持 {name} 占位符：t('共 {n} 个附件', {n: 3})。
 */
import zhCN from './messages/zh-cn.js';
import en from './messages/en.js';
import zhTW from './messages/zh-tw.js';
import ja from './messages/ja.js';
import ko from './messages/ko.js';
import ru from './messages/ru.js';

import uiDicts from './ui/index.js';

// 少量语义 key 的人工译文（其余语言只有「中文原文作 key」的 UI 词典）
const CORE = {
  en,
  'zh-tw': zhTW,
  ja,
  ko,
  ru
};

const DICTS = {'zh-cn': zhCN};
for (const [locale, dict] of Object.entries(uiDicts)) {
  DICTS[locale] = {...(CORE[locale] || {}), ...dict};
}

const normalize = locale => {
  if (!locale || typeof locale !== 'string') return 'zh-cn';
  const lower = locale.toLowerCase();
  if (lower === 'zh' || lower === 'zh-hans' || lower === 'zh-cn' || lower.startsWith('zh-hans-')) return 'zh-cn';
  if (lower === 'zh-hant' || lower === 'zh-tw' || lower === 'zh-hk' || lower.startsWith('zh-hant-')) return 'zh-tw';
  if (lower === 'ja' || lower.startsWith('ja-')) return 'ja';
  if (lower === 'ko' || lower.startsWith('ko-')) return 'ko';
  if (lower === 'ru' || lower.startsWith('ru-')) return 'ru';
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  if (lower === 'es-419' || lower.startsWith('es-')) return 'es';
  if (lower === 'pt-br' || lower.startsWith('pt-')) return 'pt';
  return lower;
};

let currentLocale = 'zh-cn';

export const setLocale = locale => {
  currentLocale = normalize(locale);
};

export const getLocale = () => currentLocale;

const interpolate = (text, vars) => {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
};

export const t = (key, vars) => {
  let text;
  if (currentLocale === 'zh-cn') {
    text = DICTS['zh-cn'][key] || key;
  } else {
    // 尚未提供该语言的词典时退回英文，避免其他语言用户看到中文
    const dict = DICTS[currentLocale] || DICTS.en;
    text = dict[key] || DICTS['zh-cn'][key] || key;
  }
  return interpolate(text, vars);
};

export const detectLocale = () => {
  try {
    const fromDoc = typeof document !== 'undefined' ? document.documentElement.lang : '';
    if (fromDoc) return normalize(fromDoc);
    if (typeof navigator !== 'undefined' && navigator.language) return normalize(navigator.language);
  } catch (e) {
    // 忽略：取不到就回退基准语言
  }
  return 'zh-cn';
};
