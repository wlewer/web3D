/**
 * 日期/数字的区域化（跟随界面语言）
 *
 * 问题背景：此前 dayjs 全局 locale 从未设置，中文界面里相对时间是英文
 * （"15 hours ago"），属于典型的"切换没做全"。这里统一：
 *   - dayjs.locale（相对时间 / 月份名 / 星期名）
 *   - 数字千分位用 Intl（跟随应用语言，而不是浏览器语言）
 *
 * 语言映射遵循 languages.ts 的单一真源；新增语言只需在此补一行 locale 名。
 */
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import 'dayjs/locale/ja';
import 'dayjs/locale/ko';
import 'dayjs/locale/fr';
import 'dayjs/locale/ru';
import 'dayjs/locale/es';
import 'dayjs/locale/ar';
import 'dayjs/locale/de';
import 'dayjs/locale/pt-br';
import relativeTime from 'dayjs/plugin/relativeTime';

// 幂等注册（其它模块也各自 extend 过，重复调用无副作用）
dayjs.extend(relativeTime);

/** 项目语言 → dayjs locale 名 */
const DAYJS_LOCALE: Record<string, string> = {
  'zh-CN': 'zh-cn',
  'en-US': 'en',
  'ja-JP': 'ja',
  'ko-KR': 'ko',
  'fr-FR': 'fr',
  'ru-RU': 'ru',
  'es-ES': 'es',
  'ar-SA': 'ar',
  'de-DE': 'de',
  'pt-BR': 'pt-br',
};

/** 项目语言 → BCP-47 标签（Intl 用） */
const INTL_TAG: Record<string, string> = {
  'zh-CN': 'zh-CN',
  'en-US': 'en-US',
  'ja-JP': 'ja-JP',
  'ko-KR': 'ko-KR',
  'fr-FR': 'fr-FR',
  'ru-RU': 'ru-RU',
  'es-ES': 'es-ES',
  'ar-SA': 'ar-SA',
  'de-DE': 'de-DE',
  'pt-BR': 'pt-BR',
};

/** 应用语言（供 dayjs/Intl 用） */
export function applyLocale(language: string): void {
  const dj = DAYJS_LOCALE[language] || 'en';
  try { dayjs.locale(dj); } catch { /* locale 缺失时保持原样，不影响功能 */ }
}

/** 当前应使用的 BCP-47 标签（数字/日期格式化） */
export function intlTag(language: string): string {
  return INTL_TAG[language] || 'en-US';
}

/** 数字格式化（千分位按应用语言；非法值回落原样） */
export function formatNumber(value: number | null | undefined, language: string): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  try {
    return new Intl.NumberFormat(intlTag(language)).format(Number(value));
  } catch {
    return String(value);
  }
}
