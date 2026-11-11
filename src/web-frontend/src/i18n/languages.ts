/**
 * 支持的语言清单 —— 单一真源
 *
 * 前端 Provider（useLanguage）、后台语言下拉、i18n 补全脚本（scripts/i18n）全部读这里。
 *
 * 新增一种语言：
 *   1) 在此登记（enabled 先填 false）；
 *   2) `npm run i18n:sync -- --langs=xx-XX` 生成语言包并补译；
 *   3) 覆盖率达标（scripts/i18n/gates.mjs 通过）后把 enabled 改为 true。
 *
 * 为什么有 enabled：译文不完整的语言**不暴露给用户**，避免"切到法语却看到中文/英文"的混乱。
 * 语言清单按「国际通用优先级」排序：联合国六种工作语言 + 东亚主要语种。
 *   UN 六语：中文 zh、英语 en、法语 fr、俄语 ru、西班牙语 es、阿拉伯语 ar（RTL）
 *   东亚主要：日语 ja、韩语 ko
 */
export const LANGUAGES = {
  'zh-CN': { name: '中文', nativeName: '简体中文', flag: '🇨🇳', dir: 'ltr', enabled: true, un: true },
  'en-US': { name: 'English', nativeName: 'English', flag: '🇺🇸', dir: 'ltr', enabled: true, un: true },
  'fr-FR': { name: 'Français', nativeName: 'Français', flag: '🇫🇷', dir: 'ltr', enabled: true, un: true },
  'ru-RU': { name: 'Русский', nativeName: 'Русский', flag: '🇷🇺', dir: 'ltr', enabled: true, un: true },
  'es-ES': { name: 'Español', nativeName: 'Español', flag: '🇪🇸', dir: 'ltr', enabled: true, un: true },
  'ar-SA': { name: 'العربية', nativeName: 'العربية', flag: '🇸🇦', dir: 'rtl', enabled: true, un: true },
  'ja-JP': { name: '日本語', nativeName: '日本語', flag: '🇯🇵', dir: 'ltr', enabled: true, un: false },
  'de-DE': { name: 'Deutsch', nativeName: 'Deutsch', flag: '🇩🇪', dir: 'ltr', enabled: true, un: false },
  'pt-BR': { name: 'Português', nativeName: 'Português', flag: '🇧🇷', dir: 'ltr', enabled: true, un: false },
  'ko-KR': { name: '한국어', nativeName: '한국어', flag: '🇰🇷', dir: 'ltr', enabled: true, un: false },
} as const;

export type Language = keyof typeof LANGUAGES;

/** 真源语言：所有翻译都以它为基准 */
export const SOURCE_LANGUAGE = 'zh-CN' as const;

/** 全部目标语言（含未启用的，脚本据此生成语言包） */
export const TARGET_LANGUAGES = ['en-US', 'fr-FR', 'ru-RU', 'es-ES', 'ar-SA', 'de-DE', 'pt-BR', 'ja-JP', 'ko-KR'] as const;

export type TargetLanguage = (typeof TARGET_LANGUAGES)[number];

/** 当前对用户可见（已翻译达标）的语言 */
export const ENABLED_LANGUAGES = (Object.keys(LANGUAGES) as Language[]).filter(
  (code) => (LANGUAGES[code] as { enabled?: boolean }).enabled !== false,
);

/** 语言方向（RTL 语言需要镜像布局） */
export const languageDir = (code: string): 'ltr' | 'rtl' =>
  ((LANGUAGES as Record<string, { dir?: string }>)[code]?.dir === 'rtl' ? 'rtl' : 'ltr');
