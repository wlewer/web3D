/**
 * 3D 模型详情页 - 全屏 supersplat-viewer 直接渲染
 * 主题 + i18n 支持
 */
const modelService = require('../../services/model');
const config = require('../../utils/config');
const auth = require('../../utils/auth');
const i18n = require('../../utils/i18n');
const pageI18n = require('../../utils/page-i18n');

Page(pageI18n.decorate({
  data: {
    viewerUrl: '',
    modelId: '',
    loading: true,
    loadingText: '',
    errorMsg: '',
    i18n: {}
  },

  onLoad(options) {
    this.syncI18n();
    const { id } = options;
    if (!id) {
      this.setData({
        loading: false,
        errorMsg: i18n.t('detail.missingId')
      });
      return;
    }
    this.setData({ modelId: id });
    this.loadModel(id);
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
        detail: {
          loading: i18n.t('detail.loading'),
          loading3D: i18n.t('detail.loading3D'),
          firstLoad: i18n.t('detail.firstLoad'),
          modelNotFound: i18n.t('detail.modelNotFound'),
          missingId: i18n.t('detail.missingId'),
          loadFailed: i18n.t('detail.loadFailed'),
          retry: i18n.t('detail.retry'),
        },
        viewer: {
          loadingScene: i18n.t('viewer.loadingScene'),
        }
      }
    });
  },

  async loadModel() {
    const id = this.data.modelId;
    if (!id) return;

    this.setData({ loading: true, loadingText: this.data.i18n.detail.loading });

    try {
      let model = null;
      try {
        const res1 = await modelService.getPublicModels({ page: 1, pageSize: 100 });
        let items = res1.data?.data || [];
        model = items.find(m => m.id === id);
        if (!model && items.length >= 100) {
          const res2 = await modelService.getPublicModels({ page: 2, pageSize: 100 });
          items = res2.data?.data || [];
          model = items.find(m => m.id === id);
        }
      } catch (e) { /* 降级 */ }

      if (!model) {
        try {
          const res = await modelService.getModelDetail(id, { skipErrorToast: true });
          model = res.data;
        } catch (e) { /* 降级 */ }
      }

      if (!model) {
        throw new Error(i18n.t('detail.modelNotFound'));
      }

      const modelName = model.display_name || model.name || '未命名';
      const fmt = (model.format || '').toLowerCase();

      // 记录观看
      modelService.addView(id).catch(() => {});

      const apiHost = config.API_BASE_URL.replace('/api/v1', '');

      // ★ 获取认证令牌，附加到 viewer URL 中用于静态文件访问
      let authToken = '';
      try { authToken = auth.getToken() || ''; } catch(e) {}

      // 根据主题选择 settings（白天/黑夜模式）
      const app = getApp();
      const isLight = app?.globalData?.themeName === 'cosmic-light';
      const settingsFile = isLight ? 'settings-day.json' : 'settings.json';

      // ★ 构建镜头参数和海报
      const cameraParams = model.camera_params;
      let cameraStr = '';
      if (cameraParams) {
        try {
          const cp = typeof cameraParams === 'string' ? JSON.parse(cameraParams) : cameraParams;
          if (cp && cp.p) cameraStr = '&camera=' + encodeURIComponent(JSON.stringify(cp));
        } catch(e) {}
      }
      const poster = model.thumbnail_url ? `&poster=${encodeURIComponent(model.thumbnail_url)}` : '';

      let metaUrl = '';
      const modelUrl = model.model_url || '';

      // 模式A: 从 model_url 推断 supersplat 目录
      const supMatch = modelUrl.match(/supersplat\/([a-f0-9]+)\//);
      if (supMatch) {
        const spId = supMatch[1];
        metaUrl = `/static-models/supersplat/${spId}/meta.json`;
        console.log('[Detail] supersplat 流式渲染, spId:', spId);
      }

      // 模式B: 有 stream_url 字段（后端标记的流式路径）
      if (!metaUrl && model.stream_url) {
        metaUrl = model.stream_url;
        console.log('[Detail] stream_url 渲染:', metaUrl);
      }

      if (metaUrl) {
        const viewerUrl = apiHost +
          `/app/supersplat-viewer/index.html` +
          `?content=${metaUrl}` +
          `&settings=./${settingsFile}` +
          (authToken ? `&token=${encodeURIComponent(authToken)}` : '') +
          cameraStr + poster;
        this.setData({ viewerUrl, loading: false });
        return;
      }

      // 模式C: 3DGS 格式（PLY/SPZ/SPLAT）→ 用 supersplat-viewer 原生渲染
      const rawModelUrl = model.model_url || '';
      const fmtLC = (model.format || '').toLowerCase();
      const GS_FORMATS = ['ply', 'spz', 'splat'];
      if (rawModelUrl && (GS_FORMATS.includes(fmtLC) || rawModelUrl.endsWith('.ply'))) {
        const viewerUrl = apiHost +
          `/app/supersplat-viewer/index.html` +
          `?content=${encodeURIComponent(rawModelUrl)}` +
          `&settings=./${settingsFile}` +
          (authToken ? `&token=${encodeURIComponent(authToken)}` : '') +
          cameraStr + poster;
        this.setData({ viewerUrl, loading: false });
        return;
      }

      // 模式D: 网格格式（GLB/GLTF/OBJ/STL）→ 用 Three.js 通用查看器 + 微粒子效果
      const MESH_FORMATS = ['glb', 'gltf', 'obj', 'stl', 'fbx'];
      if (rawModelUrl && MESH_FORMATS.includes(fmtLC)) {
        const viewerUrl = apiHost +
          `/app/mesh-viewer/index.html` +
          `?url=${encodeURIComponent(rawModelUrl)}` +
          `&name=${encodeURIComponent(modelName)}` +
          `&theme=${isLight ? 'light' : 'dark'}` +
          (authToken ? `&token=${encodeURIComponent(authToken)}` : '') +
          cameraStr + poster;
        this.setData({ viewerUrl, loading: false });
        return;
      }

      // 模式E: 调 lightweight-viewer API
      try {
        console.log('[Detail] 尝试 lightweight-viewer API');
        const lwRes = await modelService.getLightweightViewerUrl(id);
        const viewUrl = lwRes.data?.url;
        if (viewUrl) {
          const fullUrl = apiHost + viewUrl + (viewUrl.includes('?') ? '&' : '?') + (authToken ? `token=${encodeURIComponent(authToken)}` : '');
          this.setData({ viewerUrl: fullUrl, loading: false });
          return;
        }
      } catch (e2) {
        console.warn('[Detail] lightweight-viewer 失败:', e2.message);
        throw e2;
      }

      throw new Error(i18n.t('detail.modelNotFound'));

    } catch (err) {
      console.error('[Detail] 加载失败:', err);
      this.setData({
        loading: false,
        errorMsg: err.message || i18n.t('detail.loadFailed')
      });
    }
  },

  onViewerLoad() {
    console.log('[Detail] viewer 加载完成');
  },

  onViewerError(e) {
    console.error('[Detail] viewer 加载失败:', e.detail);
    this.setData({ errorMsg: i18n.t('toast.viewerError') });
  },

  onMessage(e) {
    console.log('[Detail] viewer 消息:', e.detail);
  },

  onUnload() {
    console.log('[Detail] 页面卸载');
  }
}, 'detail.loading3D'));
