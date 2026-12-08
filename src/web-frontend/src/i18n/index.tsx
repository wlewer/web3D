// 国际化上下文和 Provider
import { createContext, useContext, useState, useCallback, useMemo, useEffect, type ReactNode } from 'react';
import { zhCN, type Translations } from './zh-CN';
import { enUS } from './en-US';
import { jaJP } from './ja-JP';
import { koKR } from './ko-KR';
import { frFR } from './fr-FR';
import { ruRU } from './ru-RU';
import { esES } from './es-ES';
import { arSA } from './ar-SA';
import { deDE } from './de-DE';
import { ptBR } from './pt-BR';
import { LANGUAGES, SOURCE_LANGUAGE, TARGET_LANGUAGES, ENABLED_LANGUAGES, languageDir, type Language } from './languages';
import { applyLocale } from './datetime';

// 语言清单的单一真源在 ./languages.ts（脚本 scripts/i18n 也读它）；这里 re-export 保持旧引用可用
export { LANGUAGES, SOURCE_LANGUAGE, TARGET_LANGUAGES, ENABLED_LANGUAGES, languageDir };
export type { Language };

// 语言包映射（新增语言：languages.ts 登记 + `npm run i18n:sync` 生成，再在此挂一行）
const translationsMap: Record<Language, Translations> = {
  'zh-CN': zhCN,
  'en-US': enUS,
  'ja-JP': jaJP,
  'ko-KR': koKR,
  'fr-FR': frFR,
  'ru-RU': ruRU,
  'es-ES': esES,
  'ar-SA': arSA,
  'de-DE': deDE,
  'pt-BR': ptBR,
};

// 上下文类型
interface I18nContextType {
  language: Language;
  t: Translations;
  setLanguage: (lang: Language) => void;
  toggleLanguage: () => void;
}

// 创建上下文
const I18nContext = createContext<I18nContextType | null>(null);

// Provider Props
interface I18nProviderProps {
  children: ReactNode;
  defaultLanguage?: Language;
}

// Provider 组件
export function I18nProvider({ children, defaultLanguage: _defaultLanguage = 'zh-CN' }: I18nProviderProps) {
  const [language, setLanguageState] = useState<Language>(() => {
    // 强制默认中文，除非用户明确选择了其他语言
    // 如果保存的语言是无效的或者从未设置过，使用默认中文
    const saved = localStorage.getItem('language');
    const isEnabled = (code: string) => (LANGUAGES as Record<string, { enabled?: boolean }>)[code]?.enabled !== false;

    // 1) 用户显式选择过 → 用它（只接受已启用语言，避免手改/历史值指向半成品）
    if (saved && saved in LANGUAGES && isEnabled(saved)) return saved as Language;

    // 2) 首次访问：按浏览器语言自动匹配"已启用"的语言（zh→中、en→英、ja→日、ko→韩）
    //    只在当前没有可用历史值时生效，不会覆盖用户的选择。
    if (!saved && typeof navigator !== 'undefined') {
      const tags = (navigator.languages?.length ? navigator.languages : [navigator.language || ''])
        .map((t) => String(t || '').toLowerCase());
      for (const tag of tags) {
        const prefix = tag.split('-')[0];
        const hit = (Object.keys(LANGUAGES) as Language[]).find(
          (code) => isEnabled(code) && code.toLowerCase().split('-')[0] === prefix,
        );
        if (hit) { localStorage.setItem('language', hit); return hit; }
      }
    }

    // 3) 兜底：中文
    if (saved) localStorage.setItem('language', 'zh-CN');
    // 强制设置为中文
    localStorage.setItem('language', 'zh-CN');
    return 'zh-CN';
  });

  // 设置语言
  const setLanguage = useCallback((lang: Language) => {
    setLanguageState(lang);
    localStorage.setItem('language', lang);
    // 可以在这里添加语言切换的统计或日志
  }, []);

  // 切换语言（在多语言清单里循环，不再固定中↔英二元切换）
  const toggleLanguage = useCallback(() => {
    const codes = Object.keys(LANGUAGES) as Language[];
    const i = codes.indexOf(language);
    setLanguage(codes[(i + 1) % codes.length]);
  }, [language, setLanguage]);

  // 获取翻译
  const t = useMemo(() => translationsMap[language], [language]);

  // 同步 <html lang/dir>：可访问性（屏幕阅读器）与 SEO 必需，切换语言时实时更新
  // 同时把 dayjs 的 locale 切过去（相对时间/月份名），并让数字格式化跟随应用语言
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = language;
      // RTL 语言（阿拉伯语）需要整页镜像方向
      document.documentElement.dir = languageDir(language);
    }
    applyLocale(language);
  }, [language]);

  const value = useMemo(
    () => ({
      language,
      t,
      setLanguage,
      toggleLanguage,
    }),
    [language, t, setLanguage, toggleLanguage]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

// Hook: 使用翻译
/** 双实例警告只打一次（用户实测"提示老是刷屏"，warn 也别反复出） */
let warnedCtxMiss = false;

export function useTranslation() {
  const context = useContext(I18nContext);
  // ★ 2026-11-22 双实例兜底：Vite HMR 更新本模块会分裂出两个模块实例
  //   （URL ?t= 时间戳不同 ⇒ 两份 createContext），跨实例读 context 为 null。
  //   旧行为直接 throw ⇒ 整个后台渲染崩溃白屏（用户实测"老黑屏崩溃"的直接原因）。
  //   降级到 localStorage 全局语言态（getLanguage，天然免疫双实例）：
  //   生产构建单实例永远命中 context，兜底分支不触发、行为零变化。
  if (!context) {
    if (!warnedCtxMiss) {
      console.warn('[i18n] useTranslation 脱离 Provider（HMR 双实例），已降级到全局语言态；硬刷新（Ctrl+F5）可恢复完整切换');
      warnedCtxMiss = true;
    }
    const language = getLanguage();
    return {
      language,
      t: translationsMap[language],
      setLanguage: (lang: Language) => { localStorage.setItem('language', lang); },
      toggleLanguage: () => {
        const codes = Object.keys(LANGUAGES) as Language[];
        const next = codes[(codes.indexOf(getLanguage()) + 1) % codes.length];
        localStorage.setItem('language', next);
        window.location.reload();   // 脱离 React 状态，切换靠刷新生效
      },
    } satisfies I18nContextType;
  }
  return context;
}

// Hook: 获取当前语言
/** 当前语言下可选的"已启用"语言子集（未翻译达标的语言不暴露，避免半成品） */
export function enabledLanguages(): Partial<typeof LANGUAGES> {
  const out: Record<string, unknown> = {};
  ENABLED_LANGUAGES.forEach((code) => { out[code] = LANGUAGES[code]; });
  return out as Partial<typeof LANGUAGES>;
}

export function useLanguage() {
  const { language, setLanguage, toggleLanguage } = useTranslation();
  // languages 只含已启用语言：语言下拉/切换器不用再各自过滤
  return { language, setLanguage, toggleLanguage, languages: enabledLanguages(), dir: languageDir(language) };
}

// 非 Hook 上下文读取：供 class 组件（如 ErrorBoundary）或模块级代码获取当前语言/翻译
export function getLanguage(): Language {
  const saved = localStorage.getItem('language');
  return (saved && saved in LANGUAGES) ? (saved as Language) : 'zh-CN';
}

export function getT(): Translations {
  return translationsMap[getLanguage()];
}

// 辅助函数：格式化翻译字符串
export function formatMessage(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(params[key] ?? `{{${key}}}`));
}
