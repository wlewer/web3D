const i18n = require('../../utils/i18n');
const pageI18n = require('../../utils/page-i18n');
const app = getApp();

Page(pageI18n.decorate({
  data: {
    userInfo: {},
    isLoggedIn: false,
    serverConnected: null,
    stats: {},
    showSettings: false,
    showConnection: false,
    i18n: {}
  },

  onLoad() {
    this.syncI18n();
  },

  onShow() {
    this.syncI18n();
    this.loadUserState();
  },

  onPullDownRefresh() {
    this.loadUserState();
    wx.stopPullDownRefresh();
  },

  updateI18n() {
    this.syncI18n();
  },

  syncI18n() {
    const currentLang = i18n.getLang();
    const appData = getApp().globalData || {};
    this.setData({
      lang: currentLang,
      themeName: appData.themeName || 'dark-nebula',
      themeClass: appData.currentThemeName || 'dark',
      i18n: {
        user: {
          notLoggedIn: i18n.t('user.notLoggedIn'),
          login: i18n.t('user.login'),
          logout: i18n.t('user.logout'),
          version: i18n.t('user.version'),
          logoutConfirm: i18n.t('user.logoutConfirm'),
          cancel: i18n.t('user.cancel'),
          confirm: i18n.t('user.confirm'),
          stats: {
            myModels: i18n.t('user.stats.myModels'),
            tasks: i18n.t('user.stats.tasks'),
            quota: i18n.t('user.stats.quota'),
            storage: i18n.t('user.stats.storage'),
          },
          menu: {
            myModels: i18n.t('user.menu.myModels'),
            tasks: i18n.t('user.menu.tasks'),
            quotaDetail: i18n.t('user.menu.quotaDetail'),
            shareFriend: i18n.t('user.menu.shareFriend'),
            feedback: i18n.t('user.menu.feedback'),
            about: i18n.t('user.menu.about'),
            connection: i18n.t('user.menu.connection'),
            settings: i18n.t('user.menu.settings'),
          },
        }
      },
      isLoggedIn: appData.isLoggedIn || false,
      userInfo: appData.userInfo || {},
      serverConnected: appData.serverConnected,
    });
  },

  loadUserState() {
    const appData = getApp().globalData || {};
    this.setData({
      isLoggedIn: appData.isLoggedIn || false,
      userInfo: appData.userInfo || {},
      serverConnected: appData.serverConnected,
    });
  },

  // ===== 设置面板 =====
  openSettings() {
    this.setData({ showSettings: true });
  },

  onSettingsClose() {
    this.setData({ showSettings: false });
  },

  onThemeChange(e) {
    const { themeId } = e.detail;
    console.log('[User] 主题切换:', themeId);
    // 直接从主题定义中推导 themeClass，不依赖 globalData 的时序
    const themeUtils = require('../../utils/theme');
    const themes = themeUtils.getAllThemes();
    const matched = themes.find(t => t.id === themeId);
    const themeClass = matched ? matched.name : 'dark';
    this.setData({ themeName: themeId, themeClass });
    // 同步导航栏颜色（当前页面立即生效）
    const app = getApp();
    if (app && app.syncThemeNative) {
      app.syncThemeNative(themeId);
    }
  },

  onLangChange(e) {
    const { lang } = e.detail;
    console.log('[User] 语言切换:', lang);
    // 刷新当前页面的 i18n
    this.syncI18n();
  },

  // ===== 功能菜单 =====
  handleLogin() {
    const auth = require('../../utils/auth');
    auth.login().then(userInfo => {
      const appData = getApp();
      appData.globalData.isLoggedIn = true;
      appData.globalData.userInfo = userInfo;
      this.loadUserState();
    }).catch(err => {
      wx.showToast({ title: i18n.t('user.loginFailed'), icon: 'none' });
    });
  },

  handleLogout() {
    const _this = this;
    wx.showModal({
      title: i18n.t('user.logoutConfirm'),
      content: '',
      cancelText: i18n.t('user.cancel'),
      confirmText: i18n.t('user.confirm'),
      success(res) {
        if (res.confirm) {
          const auth = require('../../utils/auth');
          auth.logout();
          const appData = getApp();
          appData.globalData.isLoggedIn = false;
          appData.globalData.userInfo = {};
          _this.loadUserState();
          wx.showToast({ title: i18n.t('user.loggedOut'), icon: 'success' });
        }
      }
    });
  },

  goModelList() {
    wx.switchTab({ url: '/pages/gallery/gallery' });
  },

  goTasks() {
    wx.switchTab({ url: '/pages/tasks/tasks' });
  },

  goQuota() {
    wx.showToast({ title: i18n.t('user.comingSoon'), icon: 'none' });
  },

  onShare() {
    wx.shareAppMessage({
      title: i18n.t('appName') + ' - ' + i18n.t('appSlogan'),
      path: '/pages/index/index'
    });
  },

  onFeedback() {
    wx.showToast({ title: i18n.t('user.comingSoon'), icon: 'none' });
  },

  onAbout() {
    wx.showModal({
      title: 'Web3D',
      content: `v1.0.0\n\n${i18n.t('appSlogan')}\n\nPowered by SuperSplat`,
      showCancel: false,
    });
  },

  /**
   * 2026-10-11：原来只把地址复制到剪贴板 —— 真机上 IP 变了没法改，等于"看得见改不了"。
   * 改为打开连接面板（可编辑 + 测试 + 重置 + 引擎逃生开关）。
   */
  onConnection() {
    this.setData({ showConnection: true });
  },

  onConnectionClose() {
    this.setData({ showConnection: false });
    this.loadUserState();
  },

  onApiChange(e) {
    const appData = getApp().globalData || {};
    appData.apiBaseUrl = (e.detail && e.detail.apiBase) || appData.apiBaseUrl;
    this.setData({ serverConnected: appData.serverConnected });
  },
}, 'tabBar.profile'));
