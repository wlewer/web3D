/**
 * i18n 页面混入工具
 * 为 Page 提供 t() 翻译函数 + updateI18n() 刷新
 *
 * 用法：
 * const pageI18n = require('../../utils/page-i18n');
 * Page(pageI18n.decorate({
 *   data: { ... },
 *   onLoad() { ... },
 *   updateI18n() { ... }
 * }));
 */
const i18n = require('./i18n');
const { THEMES } = require('./theme');

/**
 * 从当前主题同步原生导航栏颜色
 * wx.setNavigationBarColor 仅对当前页面生效，因此在每个页面 onShow 时调用
 */
function syncNavBarColor() {
  try {
    const app = getApp();
    const themeName = app?.globalData?.themeName || 'dark-nebula';
    const theme = THEMES[themeName];
    if (!theme) return;
    const isLight = theme.name === 'light';
    wx.setNavigationBarColor({
      frontColor: isLight ? '#000000' : '#ffffff',
      backgroundColor: theme.colors['--color-nav-bg'],
    });
  } catch (e) { /* 忽略预加载阶段的错误 */ }
}

module.exports = {
  /**
   * 装饰页面对象，注入 i18n 能力
   */
  decorate(pageObj, titleKey, titleParams) {
    // 保存原始钩子
    const originalOnLoad = pageObj.onLoad;
    const originalOnShow = pageObj.onShow;
    const originalUpdateI18n = pageObj.updateI18n;

    // 注入翻译函数
    pageObj.t = function(key, params) {
      return i18n.t(key, params);
    };

    // 重写 onLoad
    pageObj.onLoad = function(options) {
      // 同步当前页面的导航栏颜色（wx.setNavigationBarColor仅当前页面生效）
      syncNavBarColor();

      // 注入 themeName 和 themeClass（CSS 类名用短名称）
      const app = getApp();
      const themeName = app?.globalData?.themeName || 'dark-nebula';
      const themeClass = app?.globalData?.currentThemeName || 'dark';
      const lang = i18n.getLang();

      const extraData = {
        themeName,
        themeClass,
        lang,
      };

      // 如果有标题 key，设置页面标题
      if (titleKey) {
        extraData.pageTitle = i18n.t(titleKey, titleParams);
      }

      this.setData(extraData);

      // 监听语言变化
      this._i18nUnsubscribe = i18n.onChange((newLang) => {
        const app = getApp();
        const themeName = app?.globalData?.themeName || 'dark-nebula';
        const themeClass = app?.globalData?.currentThemeName || 'dark';
        this.setData({ lang: newLang, themeName, themeClass });
        // 语言切换时也同步导航栏颜色
        syncNavBarColor();
        if (titleKey) {
          wx.setNavigationBarTitle({ title: i18n.t(titleKey, titleParams) });
        }
        if (this.updateI18n) {
          this.updateI18n();
        }
      });

      // 原 onLoad
      if (originalOnLoad) {
        originalOnLoad.call(this, options);
      }
    };

    // 重写 onShow
    pageObj.onShow = function() {
      // 每次显示时同步导航栏颜色（解决 tab 切换时导航栏颜色不更新的问题）
      syncNavBarColor();

      // 确保 tabBar 文字正确（补偿 app.js 启动时可能失败的场景）
      const app = getApp();
      if (app && app.updateTabBarText) {
        app.updateTabBarText();
      }

      // 每次显示时同步主题
      const themeName = app?.globalData?.themeName || 'dark-nebula';
      const themeClass = app?.globalData?.currentThemeName || 'dark';
      if (this.data.themeName !== themeName || this.data.themeClass !== themeClass) {
        this.setData({ themeName, themeClass });
      }

      // 同步语言
      const lang = i18n.getLang();
      if (this.data.lang !== lang) {
        this.setData({ lang });
        if (titleKey) {
          wx.setNavigationBarTitle({ title: i18n.t(titleKey, titleParams) });
        }
        if (this.updateI18n) {
          this.updateI18n();
        }
      }

      if (originalOnShow) {
        originalOnShow.call(this);
      }
    };

    // 重写 updateI18n
    pageObj.updateI18n = function() {
      if (titleKey) {
        wx.setNavigationBarTitle({ title: i18n.t(titleKey, titleParams) });
      }
      if (originalUpdateI18n) {
        originalUpdateI18n.call(this);
      }
    };

    // 自动释放监听
    const originalOnUnload = pageObj.onUnload;
    pageObj.onUnload = function() {
      if (this._i18nUnsubscribe) {
        this._i18nUnsubscribe();
        this._i18nUnsubscribe = null;
      }
      if (originalOnUnload) {
        originalOnUnload.call(this);
      }
    };

    return pageObj;
  }
};
