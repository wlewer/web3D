/**
 * i18n 国际化引擎
 * 支持中英文切换、持久化、模板字符串
 */
const zh = require('./lang/zh');
const en = require('./lang/en');

const LANG_KEY = 'web3d_language';

// 语言包映射
const LOCALES = { zh, en };

/**
 * 深层取值：'hero.title' → locale['hero']['title']
 */
function dig(obj, path) {
  return path.split('.').reduce((acc, key) => (acc && acc[key] !== undefined ? acc[key] : undefined), obj);
}

/**
 * 模板替换：'共 {count} 个模型' + { count: 42 } → '共 42 个模型'
 */
function template(str, params) {
  if (!str || !params) return str || '';
  return str.replace(/\{(\w+)\}/g, (_, key) => {
    const val = params[key];
    return val !== undefined && val !== null ? val : `{${key}}`;
  });
}

const I18n = {
  _currentLang: 'zh',
  _listeners: [],

  /**
   * 初始化：读取持久化语言 / 检测系统语言
   */
  init() {
    let lang;
    try {
      lang = wx.getStorageSync(LANG_KEY);
    } catch (e) { /* ignore */ }

    if (lang && LOCALES[lang]) {
      this._currentLang = lang;
    } else {
      // 根据微信系统语言自动判断
      const sysInfo = wx.getSystemInfoSync();
      const sysLang = (sysInfo.language || '').toLowerCase();
      if (sysLang.startsWith('en')) {
        this._currentLang = 'en';
      } else {
        this._currentLang = 'zh';
      }
    }

    return this._currentLang;
  },

  /**
   * 获取当前语言代码
   */
  getLang() {
    return this._currentLang;
  },

  /**
   * 切换语言
   */
  setLang(lang) {
    if (!LOCALES[lang]) return false;
    this._currentLang = lang;
    try {
      wx.setStorageSync(LANG_KEY, lang);
    } catch (e) { /* ignore */ }

    // 通知所有监听器
    this._listeners.forEach(fn => fn(lang));
    return true;
  },

  /**
   * 主翻译函数
   * @param {string} key - 点号分隔路径，如 'hero.title'
   * @param {object} [params] - 模板替换参数
   * @returns {string}
   */
  t(key, params) {
    // 先找当前语言
    let locale = LOCALES[this._currentLang];
    let val = dig(locale, key);

    // 找不到回退到 zh
    if (val === undefined && this._currentLang !== 'zh') {
      val = dig(LOCALES['zh'], key);
    }

    if (val === undefined) {
      console.warn(`[i18n] Missing key: "${key}"`);
      return key;
    }

    return params ? template(val, params) : val;
  },

  /**
   * 监听语言变化
   */
  onChange(fn) {
    this._listeners.push(fn);
    return () => {
      this._listeners = this._listeners.filter(f => f !== fn);
    };
  },

  /**
   * 获取支持的语言列表
   */
  getAvailableLangs() {
    return Object.keys(LOCALES);
  },

  /**
   * 设置页面标题（小程序原生导航栏）
   */
  setPageTitle(page, titleKey, params) {
    const title = this.t(titleKey, params);
    if (page && page.setData) {
      // 使用 data 中的 pageTitle，让 WXML 可以绑定
      page.setData({ pageTitle: title });
    }
    // 设置原生导航栏标题
    wx.setNavigationBarTitle({ title });
  },
};

module.exports = I18n;
