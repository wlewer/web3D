/**
 * Web3D Admin - 国际化提供者（Refine 内置文案）
 *
 * 语言包由 scripts/i18n 统一生成，新增语言在此挂一行即可。
 */

import { type I18nProvider } from '@refinedev/core';
import zhCN from './locales/zh-CN';
import enUS from './locales/en-US';
import jaJP from './locales/ja-JP';
import koKR from './locales/ko-KR';
import frFR from './locales/fr-FR';
import ruRU from './locales/ru-RU';
import esES from './locales/es-ES';
import arSA from './locales/ar-SA';
import deDE from './locales/de-DE';
import ptBR from './locales/pt-BR';

const translations = {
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

// 当前语言
let currentLocale = 'zh-CN';

/**
 * 国际化提供者
 */
export const i18nProvider: I18nProvider = {
  translate: (key: string, params?: Record<string, any>) => {
    const keys = key.split('.');
    let value: any = translations[currentLocale as keyof typeof translations];

    for (const k of keys) {
      if (value && typeof value === 'object') {
        value = value[k];
      } else {
        return key;
      }
    }

    if (typeof value === 'string' && params) {
      // 替换参数
      return value.replace(/\{(\w+)\}/g, (_, param) => {
        return params[param] || `{${param}}`;
      });
    }

    return value || key;
  },

  changeLocale: (locale: string) => {
    currentLocale = locale;
    // 与公网前台共享同一语言偏好键，确保前后台切换互通
    localStorage.setItem('language', locale);
    localStorage.setItem('locale', locale);
    window.location.reload();
  },

  getLocale: () => {
    return currentLocale;
  },
};

// 初始化语言：优先读共享键 'language'，兼容旧的 'locale'
const savedLocale = localStorage.getItem('language') || localStorage.getItem('locale');
if (savedLocale && translations[savedLocale as keyof typeof translations]) {
  currentLocale = savedLocale;
}

export default i18nProvider;
