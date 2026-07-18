/**
 * 3D 模型查看器 - web-view 嵌入
 * 主题 + i18n 支持
 */
const config = require('../../utils/config');
const auth = require('../../utils/auth');
const i18n = require('../../utils/i18n');
const pageI18n = require('../../utils/page-i18n');

Page(pageI18n.decorate({
  data: {
    viewerUrl: '',
    modelId: '',
    modelName: '',
    loading: true,
    fallbackUrl: '',
    i18n: {}
  },

  onLoad(options) {
    this.syncI18n();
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
      const apiHost = config.API_BASE_URL.replace('/api/v1', '');
      let authToken = ''; try { authToken = auth.getToken() || ''; } catch(e) {}
      const sep = cachedUrl.includes('?') ? '&' : '?';
      const fullUrl = apiHost + cachedUrl + (authToken ? sep + 'token=' + encodeURIComponent(authToken) : '');
      console.log('[Viewer] 使用缓存URL:', fullUrl);
      this.setData({ viewerUrl: fullUrl, fallbackUrl: fullUrl, loading: false });
      return;
    }

    const cacheKey = 'viewer_cache_' + id;
    try {
      const cached = wx.getStorageSync(cacheKey);
      if (cached) {
        console.log('[Viewer] 使用Storage缓存:', cached);
        this.setData({
          viewerUrl: cached,
          fallbackUrl: cached,
          loading: false
        });
        return;
      }
    } catch (e) { /* storage 可能不可用 */ }

    this.fallbackDirectLoad(id);
  },

  onShow() {
    this.syncI18n();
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
        }
      }
    });
  },

  fallbackDirectLoad(modelId) {
    const modelService = require('../../services/model');
    const apiHost = config.API_BASE_URL.replace('/api/v1', '');

    modelService.getLightweightViewerUrl(modelId).then(res => {
      const viewUrl = res.data?.url;
      if (viewUrl) {
        let authToken = ''; try { authToken = auth.getToken() || ''; } catch(e) {}
        const sep = viewUrl.includes('?') ? '&' : '?';
        const fullUrl = apiHost + viewUrl + (authToken ? sep + 'token=' + encodeURIComponent(authToken) : '');
        console.log('[Viewer] 后备通过API获取:', fullUrl);
        this.setData({ viewerUrl: fullUrl, fallbackUrl: fullUrl, loading: false });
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
    console.log('[Viewer] 消息:', e.detail);
  },

  onWebViewLoad() {
    console.log('[Viewer] 加载完成');
  },

  onError(e) {
    console.error('[Viewer] 加载失败:', e.detail);
    if (!this.data.loading) return;
    this.fallbackDirectLoad(this.data.modelId);
  }
}, 'viewer.loadingScene'));
