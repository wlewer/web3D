/**
 * 3D 模型查看器 - web-view 嵌入
 * 主题 + i18n 支持
 *
 * ★ 2026-10-11 重构（对应任务 #20/#22）：
 *   1. URL 统一由 utils/viewer 构造 —— 后端 lightweight-viewer 至今仍返回**旧引擎**
 *      `/app/supersplat-viewer/index.html?content=…&webgl`（preview.py:95/114），
 *      没有 wb=1 ⇒ 四层不生效。这里拿到后端 URL 后**只取 content 再重建**，
 *      保证「引擎版本 + 四层总开关」永远以小程序为准，后端滞后也不会带偏观感。
 *   2. 加载看门狗：web-view 的 bindload 在跨域/被拦截时**可能永远不触发**，
 *      原来就是一直转圈。30s 未就绪 ⇒ 主动提示「兼容模式 / 重试 / 复制链接」。
 *   3. 降级链路：web-view 失败 → 原生 canvas WebGL1 点云（pages/viewer-native?mode=points）。
 *      原来 viewer-native 在 app.json 注册了却**没有任何入口**，等于摆设。
 */
const i18n = require('../../utils/i18n');
const pageI18n = require('../../utils/page-i18n');
const viewer = require('../../utils/viewer');

// 看门狗阈值（秒）：30s 内 web-view 还没 bindload 就认为主链路不可用
const LOAD_TIMEOUT_SEC = 30;

/** 从小程序的环境里取 query 值（不依赖 URLSearchParams，兼容低版本基础库） */
function getQuery(url, key) {
  const s = String(url || '');
  const i = s.indexOf('?');
  if (i < 0) return '';
  const arr = s.slice(i + 1).split('#')[0].split('&');
  let hit = '';
  arr.forEach((kv) => {
    const p = kv.indexOf('=');
    if (p < 0) return;
    if (kv.slice(0, p) === key) hit = kv.slice(p + 1);
  });
  try { return decodeURIComponent(hit); } catch (e) { return hit; }
}

Page(pageI18n.decorate({
  data: {
    viewerUrl: '',
    modelId: '',
    modelName: '',
    loading: true,
    fallbackUrl: '',
    loadSeconds: 0,
    i18n: {},
  },

  onLoad(options) {
    this.syncI18n();
    this._loaded = false;
    this._wd = null;
    this._t0 = Date.now();

    const { id, cachedUrl, name, renderMode } = options;
    if (!id) {
      wx.showToast({ title: i18n.t('detail.missingId'), icon: 'none' });
      setTimeout(() => wx.navigateBack(), 1500);
      return;
    }

    this.setData({ modelId: id, modelName: name || '', renderMode: renderMode || 'streaming' });

    // 记录观看
    const modelService = require('../../services/model');
    modelService.addView(id).catch(() => {});

    if (cachedUrl) {
      // 详情页已经算好的完整 URL：这里只补 host + token，不再二次拼引擎
      this.applyUrl(viewer.absolute(cachedUrl));
      return;
    }

    // Storage 缓存：★ 必须校验引擎一致性，否则用户切了引擎还一直用旧缓存
    const cacheKey = 'viewer_cache_' + id;
    try {
      const cached = wx.getStorageSync(cacheKey);
      if (cached && cached.indexOf(viewer.enginePath()) >= 0) {
        // ★ 缓存可能跨过一次 token 刷新 ⇒ 复用前先把 token 换成当前的
        const fresh = viewer.refreshToken(cached);
        console.log('[Viewer] 使用Storage缓存:', fresh);
        this.applyUrl(fresh);
        return;
      }
    } catch (e) { /* storage 可能不可用 */ }

    this.fallbackDirectLoad(id);
  },

  onShow() {
    this.syncI18n();
  },

  onHide() {
    this.stopWatchdog();
  },

  onUnload() {
    this.stopWatchdog();
  },

  updateI18n() {
    this.syncI18n();
  },

  syncI18n() {
    this.setData({
      i18n: {
        viewer: {
          loadingScene: i18n.t('viewer.loadingScene'),
          copyLink: i18n.t('viewer.copyLink'),
          copySuccess: i18n.t('viewer.copySuccess'),
          notAvailable: i18n.t('viewer.notAvailable'),
          devHint: i18n.t('viewer.devHint'),
          openBrowser: i18n.t('viewer.openBrowser'),
        },
        common: {
          loading: i18n.t('common.loading'),
          retry: i18n.t('common.retry'),
        },
        // ★ 2026-10-15：WXML 绑定了 i18n.detail.firstLoad，但这里原本没赋值 ⇒
        //   英文模式下会漏出 WXML 里的中文兜底文案（"首次加载需下载纹理"）。补齐。
        detail: {
          firstLoad: i18n.t('detail.firstLoad'),
        }
      }
    });
  },

  applyUrl(fullUrl) {
    const app = getApp();
    const isLight = app?.globalData?.themeName === 'cosmic-light';
    void isLight; // 主题由引擎 settings 决定，这里保留以备扩展
    this.setData({ viewerUrl: fullUrl, fallbackUrl: fullUrl });
    try { wx.setStorageSync('viewer_cache_' + this.data.modelId, fullUrl); } catch (e) { /* ignore */ }
    this.startWatchdog();
  },

  /**
   * 后端 lightweight-viewer 兜底：只取 content/poster/camera，URL 由本地重建。
   * 这样即使后端还停在旧引擎，小程序也一定是「当前引擎 + wb=1 + webgl」。
   */
  fallbackDirectLoad(modelId) {
    const modelService = require('../../services/model');

    modelService.getLightweightViewerUrl(modelId).then((res) => {
      const raw = res.data?.url;
      if (raw) {
        const content = getQuery(raw, 'content');
        if (!content) {
          // 拿不到 content 就不猜了，原样补 host + token（至少不比现状差）
          this.applyUrl(viewer.absolute(raw));
          return;
        }
        const cam = getQuery(raw, 'camera');
        const poster = getQuery(raw, 'poster');
        const app = getApp();
        const isLight = app?.globalData?.themeName === 'cosmic-light';
        const fullUrl = viewer.buildGsplatUrl({
          content,
          camera: cam ? 'camera=' + encodeURIComponent(cam) : '',
          poster: poster ? 'poster=' + encodeURIComponent(poster) : '',
          isLight,
        });
        console.log('[Viewer] 重建观看地址:', fullUrl);
        this.applyUrl(fullUrl);
        return;
      }
      this.setData({
        viewerUrl: '',
        loading: false,
        errorMsg: res.data?.message || i18n.t('viewer.notAvailable')
      });
    }).catch(() => {
      console.warn('[Viewer] 所有后备方案均失败');
      this.setData({ loading: false });
      wx.showModal({
        title: i18n.t('common.loading'),
        content: i18n.t('viewer.devHint'),
        confirmText: i18n.t('common.retry'),
        cancelText: i18n.t('common.back'),
        success: (r) => {
          if (r.confirm) this.fallbackDirectLoad(modelId);
          else wx.navigateBack();
        }
      });
    });
  },

  // ===== 加载看门狗 =====
  startWatchdog() {
    this.stopWatchdog();
    this._t0 = Date.now();
    this._wd = setInterval(() => {
      if (this._loaded) { this.stopWatchdog(); return; }
      const sec = Math.round((Date.now() - this._t0) / 1000);
      this.setData({ loadSeconds: sec });
      if (sec >= LOAD_TIMEOUT_SEC) {
        this.stopWatchdog();
        this.onLoadTimeout();
      }
    }, 1000);
  },

  stopWatchdog() {
    if (this._wd) { clearInterval(this._wd); this._wd = null; }
  },

  onLoadTimeout() {
    const _this = this;
    wx.showModal({
      title: i18n.t('watchdog.slowTitle'),
      content: i18n.t('watchdog.slowContent', { sec: LOAD_TIMEOUT_SEC }),
      confirmText: i18n.t('watchdog.compatMode'),
      cancelText: i18n.t('watchdog.keepWaiting'),
      success(r) {
        if (r.confirm) _this.openNativeFallback();
        else _this.startWatchdog();   // 用户选择继续等：再看一轮
      }
    });
  },

  /** 降级：小程序原生 canvas WebGL1 点云（后端 /models/{id}/preview 降采样数据） */
  openNativeFallback() {
    wx.redirectTo({
      url: `/pages/viewer-native/viewer-native?id=${encodeURIComponent(this.data.modelId)}&mode=points&name=${encodeURIComponent(this.data.modelName || '')}`,
    });
  },

  openInBrowser() {
    if (this.data.fallbackUrl) {
      wx.setClipboardData({
        data: this.data.fallbackUrl,
        success: () => {
          wx.showModal({
            title: i18n.t('viewer.copyLink'),
            content: i18n.t('viewer.copySuccess'),
            showCancel: false
          });
        }
      });
    }
  },

  onMessage(e) {
    // 引擎侧目前未主动 postMessage；保留通道，便于后续 m24 面板回传进度
    const msg = e.detail && e.detail.data && e.detail.data[0];
    if (msg && msg.type === 'wb:phase') {
      console.log('[Viewer] 四层相位:', msg.phase, msg.revealK);
    }
  },

  onWebViewLoad() {
    console.log('[Viewer] 加载完成');
    this._loaded = true;
    this.stopWatchdog();
    this.setData({ loading: false });
  },

  onError(e) {
    console.error('[Viewer] 加载失败:', e.detail);
    this.stopWatchdog();
    if (!this.data.loading) return;
    const _this = this;
    wx.showModal({
      title: i18n.t('viewer.notAvailable'),
      content: i18n.t('watchdog.failContent'),
      confirmText: i18n.t('watchdog.compatMode'),
      cancelText: i18n.t('watchdog.copyLink'),
      success(r) {
        if (r.confirm) _this.openNativeFallback();
        else { _this.setData({ loading: false }); _this.openInBrowser(); }
      }
    });
  }
}, 'viewer.loadingScene'));
