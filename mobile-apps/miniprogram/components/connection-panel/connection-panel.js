/**
 * 服务器连接面板（2026-10-11）
 *
 * 【为什么要有这个组件】
 *   1. 真机调试的死结：小程序跑在手机上，"电脑的局域网 IP"是会变的，
 *      而代码里只能写一个默认值（原来是硬编码 10.18.16.32）。换个 Wi-Fi 就全挂，
 *      开发者除了改代码重新编译别无他法。
 *   2. 原来【我的 → 服务器连接】只是把地址复制到剪贴板——**看得见，改不了**。
 *   3. app.js 曾无条件 removeStorageSync('web3d_api_url')，就算填了也被抹掉（已修）。
 *
 *   本面板把「看 + 改 + 测 + 重置」闭环做全，并且顺带暴露渲染引擎逃生开关。
 *
 * 【微信的两个硬约束（面板里有提示，别让用户自己撞）】
 *   - web-view 的 src 必须是 https + 已在小程序后台登记为「业务域名」；
 *     开发阶段可在开发者工具勾选"不校验合法域名"绕过，真机预览必须开"开发调试"。
 *   - 正式版（release）若 PROD_API_BASE 仍是占位符，面板会红字告警。
 */
const config = require('../../utils/config');
const viewer = require('../../utils/viewer');
const http = require('../../utils/request');
const i18n = require('../../utils/i18n');

Component({
  properties: {
    show: {
      type: Boolean,
      value: false,
      observer: '_onShowChange',
    },
  },

  data: {
    apiInput: '',
    currentApi: '',
    envVersion: 'develop',
    envLabel: '',
    isPlaceholder: false,
    engine: 'v26',
    testing: false,
    testText: '',
    testOk: null, // null 未测 / true 通 / false 不通
    i18n: {},
  },

  lifetimes: {
    attached() {
      // 语言切换后本面板文案要跟着变（面板是常驻组件，不像页面有 onShow 兜底）
      this._offLang = i18n.onChange(() => { this.syncI18n(); this.refresh(); });
      this.syncI18n();
    },
    detached() {
      if (this._offLang) { this._offLang(); this._offLang = null; }
    },
  },

  methods: {
    _onShowChange(show) {
      if (show) this.refresh();
    },

    /** 面板文案（WXML 绑定用，避免界面硬编码中文） */
    syncI18n() {
      this.setData({
        i18n: {
          connection: {
            title: i18n.t('connection.title'),
            envLabel: i18n.t('connection.envLabel'),
            warnPlaceholder: i18n.t('connection.warnPlaceholder'),
            warnDomain: i18n.t('connection.warnDomain'),
            apiLabel: i18n.t('connection.apiLabel'),
            placeholder: i18n.t('connection.placeholder'),
            reset: i18n.t('connection.reset'),
            test: i18n.t('connection.test'),
            save: i18n.t('connection.save'),
            hintLan: i18n.t('connection.hintLan'),
            engineLabel: i18n.t('connection.engineLabel'),
            v26Name: i18n.t('connection.v26Name'),
            v26Desc: i18n.t('connection.v26Desc'),
            legacyName: i18n.t('connection.legacyName'),
            legacyDesc: i18n.t('connection.legacyDesc'),
            engineHint: i18n.t('connection.engineHint'),
          },
        },
      });
    },

    refresh() {
      const v = config.envVersion();
      const labels = i18n.t('connection.envNames') || {};
      this.setData({
        currentApi: config.API_BASE_URL,
        apiInput: config.API_BASE_URL,
        envVersion: v,
        envLabel: labels[v] || v,
        isPlaceholder: config.isProdPlaceholder(),
        engine: viewer.getEngine(),
        testing: false,
        testText: '',
        testOk: null,
      });
    },

    onInput(e) {
      this.setData({ apiInput: e.detail.value });
    },

    onSave() {
      const raw = (this.data.apiInput || '').trim();
      if (!raw) {
        wx.showToast({ title: i18n.t('connection.emptyAddr'), icon: 'none' });
        return;
      }
      const app = getApp();
      const applied = app && app.applyApiBase ? app.applyApiBase(raw) : config.API_BASE_URL;
      this.setData({ apiInput: applied, currentApi: applied });
      wx.showToast({ title: i18n.t('connection.saved'), icon: 'success' });
      this.triggerEvent('apichange', { apiBase: applied });
      // 保存后自动测一次，立刻告诉用户通不通
      this.onTest();
    },

    onReset() {
      const _this = this;
      wx.showModal({
        title: i18n.t('connection.resetTitle'),
        content: i18n.t('connection.resetContent'),
        success(r) {
          if (!r.confirm) return;
          config.resetApiBase();
          const app = getApp();
          if (app && app.applyApiBase) app.applyApiBase('');
          _this.refresh();
          wx.showToast({ title: i18n.t('connection.resetDone'), icon: 'none' });
          _this.triggerEvent('apichange', { apiBase: config.API_BASE_URL });
        },
      });
    },

    onTest() {
      if (this.data.testing) return;
      this.setData({ testing: true, testText: i18n.t('connection.testing'), testOk: null });
      const started = Date.now();
      http
        .get('/system/ping', {}, { needAuth: false, skipErrorToast: true })
        .then((res) => {
          const info = (res && res.data) || {};
          const ms = Date.now() - started;
          this.setData({
            testing: false,
            testOk: true,
            testText: i18n.t('connection.okWithIp', { ms, ip: info.ip || '-' }),
          });
          const app = getApp();
          if (app) {
            app.globalData.serverConnected = true;
            app.globalData.serverInfo = info;
          }
        })
        .catch((err) => {
          this.setData({
            testing: false,
            testOk: false,
            testText: i18n.t('connection.fail', { msg: (err && err.message) || i18n.t('connection.reqFailed') }),
          });
          const app = getApp();
          if (app) app.globalData.serverConnected = false;
        });
    },

    onEngineSelect(e) {
      const v = e.currentTarget.dataset.engine;
      if (!v || v === this.data.engine) return;
      viewer.setEngine(v);
      this.setData({ engine: v });
      wx.vibrateShort({ type: 'light' }).catch(() => {});
      wx.showToast({
        title: v === 'legacy' ? i18n.t('connection.switchedLegacy') : i18n.t('connection.switchedV26'),
        icon: 'none',
      });
    },

    close() {
      this.triggerEvent('close');
    },

    noop() {},
  },
});
