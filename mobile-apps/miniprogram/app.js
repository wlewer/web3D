/**
 * Web3D 小程序 - App 入口
 * 多主题 + 中英文国际化支持
 */
const { login, getToken, isTokenValid } = require('./utils/auth');
const config = require('./utils/config');
const request = require('./utils/request');
const i18n = require('./utils/i18n');
const { getSavedTheme, applyTheme, THEMES } = require('./utils/theme');

App({
  onLaunch(options) {
    // 清除"真机上连通不了"的 loopback 地址（历史遗留：曾把 localhost 存进 storage）。
    // ⚠ 2026-10-11 修正：原来是无条件 removeStorageSync —— 用户在【我的 → 服务器连接】里
    //   精心填好的局域网 IP 每次冷启动都被抹掉，等于"设置永远不生效"。
    //   正确口径：只清 loopback，且 devtools 下 loopback 是唯一正确值，不能清。
    try {
      const saved = wx.getStorageSync('web3d_api_url');
      const isLoopback = saved && (saved.indexOf('localhost') >= 0 || saved.indexOf('127.0.0.1') >= 0);
      if (isLoopback && !config.isDevtools()) wx.removeStorageSync('web3d_api_url');
    } catch(e) { console.warn('[App] onLaunch cleanStorage', e.message); }

    // 初始化国际化
    const currentLang = i18n.init();
    console.log('[App] 语言:', currentLang);

    // 加载保存的主题
    const savedTheme = getSavedTheme();
    console.log('[App] 主题:', savedTheme);

    // ★ 关键修复：初始化时调用 applyTheme 以正确设置 currentThemeName
    applyTheme(savedTheme);

    const apiUrl = config.API_BASE_URL;
    console.log('═══════════════════════════════════');
    console.log('  Web3D 小程序启动');
    console.log('  场景:', options.scene);
    console.log('  API:', apiUrl);
    console.log('  Language:', currentLang);
    console.log('  Theme:', savedTheme);
    console.log('═══════════════════════════════════');

    // 初始化全局数据
    this.globalData = {
      ...this.globalData,
      themeName: savedTheme,
      language: currentLang,
      isLoggedIn: false,
      userInfo: null,
      serverConnected: false,
      serverInfo: null,
      apiBaseUrl: config.API_BASE_URL
    };

    // 真机环境：在首页显示 API 地址提示
    this.showApiHint(apiUrl);

    // 后台测试连通性
    this.testConnection(apiUrl);

    // 同步主题到原生 UI
    this.syncThemeNative(savedTheme);

    this.checkLogin();

    // 更新 tabBar 文字（语言初始化后）
    this.updateTabBarText();
  },

  /**
   * 切换主题 - 全局
   * 同步更新 tabBar 和导航栏颜色
   */
  setTheme(themeId) {
    this.globalData.themeName = themeId;
    const theme = require('./utils/theme');
    theme.applyTheme(themeId);

    // 同步更新小程序原生UI颜色
    this.syncThemeNative(themeId);

    return themeId;
  },

  /**
   * 同步原生 UI 颜色（导航栏、tabBar） + tab 图标颜色
   * 颜色值从 theme.js 变量派生，保持唯一数据源
   */
  syncThemeNative(themeId) {
    const theme = THEMES[themeId] || THEMES['dark-nebula'];
    const c = theme.colors;

    // 从 CSS 变量值推导原生 UI 颜色
    const isLight = theme.name === 'light';
    const navBg = c['--color-nav-bg'];
    const tabBg = c['--color-bg-secondary'];      // #0d0d24 / #f8f7fc (暗色)
                      // 浅色直接用 --color-bg-tertiary
    const tabBgFinal = isLight ? c['--color-bg-tertiary'] : tabBg;
    const tabBorder = isLight ? 'white' : 'black';
    const tabColor = c['--color-text-muted'];
    const tabSelected = c['--color-primary'];
    const navText = isLight ? 'black' : 'white';

    try {
      wx.setNavigationBarColor({
        frontColor: navText === 'white' ? '#ffffff' : '#000000',
        backgroundColor: navBg,
      });
    } catch(e) { console.warn('[App] syncThemeNative', e.message || e); }

    try {
      wx.setTabBarStyle({
        backgroundColor: tabBgFinal,
        borderStyle: tabBorder,
        color: tabColor,
        selectedColor: tabSelected,
      });
    } catch(e) { console.warn('[App] syncThemeNative', e.message || e); }

    try {
      wx.setBackgroundColor({
        backgroundColor: navBg,
      });
    } catch(e) { console.warn('[App] syncThemeNative', e.message || e); }

    // 同步 tab 图标颜色
    this.updateTabBarIcons('');
  },

  /**
   * 根据主题更新 tab 图标（选中态）
   * @param {string} suffix - 图标文件名后缀: '' / 'aurora' / 'sunset' / 'ocean'
   */
  updateTabBarIcons(suffix) {
    const icons = ['home', 'gallery', 'create', 'tasks', 'user'];
    const actSuffix = suffix ? `-active-${suffix}` : '-active';
    icons.forEach((name, index) => {
      try {
        wx.setTabBarItem({
          index,
          iconPath: `images/tab-${name}.png`,
          selectedIconPath: `images/tab-${name}${actSuffix}.png`,
        });
      } catch(e) { /* tabBar not ready */ }
    });
  },

  showApiHint(apiUrl) {
    console.log('[App] API地址:', apiUrl);
  },

  /**
   * 更新 tabBar 标签文字（语言切换时调用）
   * 在页面加载完成后自动重试直到成功
   */
  updateTabBarText() {
    const tabs = [
      { index: 0, key: 'tabBar.home' },
      { index: 1, key: 'tabBar.gallery' },
      { index: 2, key: 'tabBar.create' },
      { index: 3, key: 'tabBar.tasks' },
      { index: 4, key: 'tabBar.profile' },
    ];
    let retries = 0;
    const maxRetries = 5;

    const tryUpdate = () => {
      let allSuccess = true;
      tabs.forEach(({ index, key }) => {
        try {
          wx.setTabBarItem({
            index,
            text: i18n.t(key),
          });
        } catch(e) {
          allSuccess = false;
        }
      });
      if (!allSuccess && retries < maxRetries) {
        retries++;
        setTimeout(tryUpdate, 500);
      }
    };

    setTimeout(tryUpdate, 100);
  },

  /**
   * 切换语言 - 全局
   */
  setLanguage(lang) {
    if (i18n.setLang(lang)) {
      this.globalData.language = lang;
      this.updateTabBarText();
      return true;
    }
    return false;
  },

  /**
   * 获取翻译函数（便捷方式）
   */
  t(key, params) {
    return i18n.t(key, params);
  },

  async testConnection(apiUrl) {
    try {
      const res = await request.get('/system/ping', {}, { needAuth: false, skipErrorToast: true });
      const info = res.data;
      console.log('[连接] ✅ 后端连通:', info.ip || info.status);
      console.log('[连接]   服务器:', info.server);
      console.log('[连接]   平台:', info.platform);
      this.globalData.serverConnected = true;
      this.globalData.serverInfo = info;
    } catch (err) {
      console.warn('[连接] ❌ 后端不可达:', apiUrl);
      console.warn('[连接]   原因:', err.message || err);
      this.globalData.serverConnected = false;
    }
  },

  /**
   * 运行时切换 API 基地址（【我的 → 服务器连接】面板调用）
   * 写入 storage 后立刻重测连通性，并把结果广播回面板。
   * @param {string} rawUrl 用户输入的地址（host 或 host/api/v1 均可）
   * @returns {string} 规范化后的地址
   */
  applyApiBase(rawUrl) {
    const url = config.normalizeApiBase(rawUrl);
    if (url) config.setApiBase(url); else config.resetApiBase();

    const effective = config.API_BASE_URL;
    this.globalData.apiBaseUrl = effective;

    // 立即重测（testConnection 自行 catch，不会抛出）
    this.testConnection(effective);
    return effective;
  },

  checkLogin() {
    const token = getToken();
    if (token && isTokenValid()) {
      console.log('[App] 已有有效Token，跳过登录');
      this.globalData.isLoggedIn = true;
      return;
    }

    try {
      login().then(userInfo => {
        this.globalData.isLoggedIn = true;
        this.globalData.userInfo = userInfo;
        console.log('[App] 登录成功');
      }).catch(err => {
        console.warn('[App] 静默登录失败，用户可稍后手动登录', err);
        this.globalData.isLoggedIn = false;
      });
    } catch (err) {
      console.warn('[App] 静默登录失败', err);
      this.globalData.isLoggedIn = false;
    }
  },

  globalData: {
    isLoggedIn: false,
    userInfo: null,
    serverConnected: false,
    serverInfo: null,
    apiBaseUrl: config.API_BASE_URL,
    themeName: 'dark-nebula',
    language: 'zh'
  }
});
