/**
 * 设置面板组件
 * 主题切换 + 语言切换 + 平滑过渡动画
 */
const i18n = require('../../utils/i18n');
const themeUtils = require('../../utils/theme');

const THEME_LABELS_ZH = {
  'dark-nebula': '🌙 暗夜星云',
  'cosmic-light': '☀️ 晨光白昼',
};

const THEME_LABELS_EN = {
  'dark-nebula': '🌙 Dark Nebula',
  'cosmic-light': '☀️ Cosmic Light',
};

Component({
  properties: {
    show: {
      type: Boolean,
      value: false,
      observer: '_onShowChange'
    }
  },

  data: {
    themes: [],
    currentTheme: 'dark-nebula',
    currentLang: 'zh',
    languages: [
      { code: 'zh', label: '简体中文', native: '中文' },
      { code: 'en', label: 'English', native: 'English' },
    ],
    curtainLeft: 0,
    curtainRight: 0,
  },

  methods: {
    _onShowChange(show) {
      if (show) {
        this.buildThemeList();
        this.loadCurrentSettings();
        // 幕布展开动画：全遮 → 滑开
        this.setData({ curtainLeft: '50%', curtainRight: '50%' });
        setTimeout(() => {
          this.setData({ curtainLeft: 0, curtainRight: 0 });
        }, 60);
      } else {
        // 关闭时重置幕布
        this.setData({ curtainLeft: 0, curtainRight: 0 });
      }
    },

    /**
     * 构建主题列表（预计算名称，避免 WXML 调用方法）
     */
    buildThemeList() {
      const lang = i18n.getLang();
      const labels = lang === 'zh' ? THEME_LABELS_ZH : THEME_LABELS_EN;
      const allThemes = themeUtils.getAllThemes();

      const themes = allThemes.map(t => ({
        ...t,
        label: labels[t.id] || t.id,
      }));

      this.setData({ themes });
    },

    loadCurrentSettings() {
      const app = getApp();
      const currentTheme = app?.globalData?.themeName || 'dark-nebula';
      const currentLang = i18n.getLang();
      this.setData({ currentTheme, currentLang });
    },

    onThemeSelect(e) {
      const themeId = e.currentTarget.dataset.theme;
      if (themeId === this.data.currentTheme) return;

      const app = getApp();
      app.setTheme(themeId);

      this.setData({ currentTheme: themeId });
      this.triggerEvent('themechange', { themeId });

      wx.vibrateShort({ type: 'light' }).catch(() => {});
    },

    onLangSelect(e) {
      const lang = e.currentTarget.dataset.lang;
      if (lang === this.data.currentLang) return;

      const app = getApp();
      const success = app.setLanguage(lang);
      if (success) {
        this.setData({ currentLang: lang });
        // 刷新主题名称（中英文切换）
        this.buildThemeList();
        this.triggerEvent('langchange', { lang });

        wx.vibrateShort({ type: 'light' }).catch(() => {});
      }
    },

    close() {
      // 关闭动画：幕布合拢 → 延迟触发关闭
      this.setData({ curtainLeft: '50%', curtainRight: '50%' });
      setTimeout(() => {
        this.triggerEvent('close');
        // 关闭后重置幕布
        setTimeout(() => {
          this.setData({ curtainLeft: 0, curtainRight: 0 });
        }, 100);
      }, 300);
    },

    noop() {},
  }
});
