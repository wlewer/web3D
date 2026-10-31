/**
 * 3D 模型详情页 - 全屏 supersplat-viewer 直接渲染
 * 主题 + i18n 支持
 */
const modelService = require('../../services/model');
const config = require('../../utils/config');
const auth = require('../../utils/auth');
const i18n = require('../../utils/i18n');
const pageI18n = require('../../utils/page-i18n');
// 2026-10-11：查看器 URL 统一由 utils/viewer 构造（指向 supersplat-viewer26）
const viewer = require('../../utils/viewer');

Page(pageI18n.decorate({
  data: {
    viewerUrl: '',
    modelId: '',
    loading: true,
    loadingText: '',
    errorMsg: '',
    loadSeconds: 0,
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

      // 浅色主题（旧引擎才有 settings-day.json；viewer26 仅 settings.json，差异由
      // utils/viewer 按引擎处理，此处不再自行拼 settings 文件名）
      const app = getApp();
      const isLight = app?.globalData?.themeName === 'cosmic-light';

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
        // ★ LOD 模型的清单是 lod-meta.json（如 70d702d0 等 9 个模型）；
        //   旧写法无条件拼 meta.json ⇒ 该路径 404 ⇒ web-view 开了却一片空白（"点开没效果"）。
        //   若 model_url 本身已指向清单（meta.json / lod-meta.json），直接用；
        //   否则按 spId 回退到 meta.json（兼容目录型 model_url）。
        if (/lod-meta\.json$|meta\.json$/.test(modelUrl)) {
          metaUrl = modelUrl;
        } else {
          metaUrl = `/static-models/supersplat/${spId}/meta.json`;
        }
        console.log('[Detail] supersplat 流式渲染, spId:', spId, 'metaUrl:', metaUrl);
      }

      // 模式B: 有 stream_url 字段（后端标记的流式路径）
      if (!metaUrl && model.stream_url) {
        metaUrl = model.stream_url;
        console.log('[Detail] stream_url 渲染:', metaUrl);
      }

      if (metaUrl) {
        // 2026-10-11：改走 utils/viewer 构造器 ⇒ 指向 supersplat-viewer26（四层+m26 治理），
        // 旧引擎由 storage 'web3d_viewer_engine'='legacy' 逃生。
        this.applyViewerUrl(viewer.buildGsplatUrl({
          content: metaUrl, camera: cameraStr, poster, isLight
        }));
        return;
      }

      // 模式C: 3DGS 格式（PLY/SPZ/SPLAT）→ 用 supersplat-viewer 原生渲染
      const rawModelUrl = model.model_url || '';
      const fmtLC = (model.format || '').toLowerCase();
      const GS_FORMATS = ['ply', 'spz', 'splat'];
      if (rawModelUrl && (GS_FORMATS.includes(fmtLC) || rawModelUrl.endsWith('.ply'))) {
        this.applyViewerUrl(viewer.buildGsplatUrl({
          content: rawModelUrl, camera: cameraStr, poster, isLight
        }));
        return;
      }

      // 模式D: 网格格式（GLB/GLTF/OBJ/STL）→ 用 Three.js 通用查看器 + 微粒子效果
      const MESH_FORMATS = ['glb', 'gltf', 'obj', 'stl', 'fbx'];
      if (rawModelUrl && MESH_FORMATS.includes(fmtLC)) {
        this.applyViewerUrl(viewer.buildMeshUrl({
          url: rawModelUrl, name: modelName, isLight, camera: cameraStr, poster
        }));
        return;
      }

      // 模式E: 调 lightweight-viewer API
      //   后端 preview.py:95/114 至今仍返回**旧引擎**路径且不带 wb=1 ⇒
      //   这里只取 content/poster/camera，URL 由 utils/viewer 重建（当前引擎 + 四层开关）。
      try {
        console.log('[Detail] 尝试 lightweight-viewer API');
        const lwRes = await modelService.getLightweightViewerUrl(id);
        const viewUrl = lwRes.data?.url;
        if (viewUrl) {
          const content = this.getQuery(viewUrl, 'content');
          if (content) {
            const cam = this.getQuery(viewUrl, 'camera');
            const pw = this.getQuery(viewUrl, 'poster');
            this.applyViewerUrl(viewer.buildGsplatUrl({
              content,
              camera: cam ? 'camera=' + encodeURIComponent(cam) : '',
              poster: pw ? 'poster=' + encodeURIComponent(pw) : '',
              isLight,
            }));
            return;
          }
          // 拿不到 content 就原样补 host + token（行为不劣于现状）
          this.applyViewerUrl(viewer.absolute(viewUrl));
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

  /** 取 URL 上的 query 值（不依赖 URLSearchParams，兼容低版本基础库） */
  getQuery(url, key) {
    const s = String(url || '');
    const i = s.indexOf('?');
    if (i < 0) return '';
    let hit = '';
    s.slice(i + 1).split('#')[0].split('&').forEach((kv) => {
      const p = kv.indexOf('=');
      if (p < 0) return;
      if (kv.slice(0, p) === key) hit = kv.slice(p + 1);
    });
    try { return decodeURIComponent(hit); } catch (e) { return hit; }
  },

  /** 落库 viewerUrl 并起加载看门狗（web-view 的 bindload 可能永远不来 ⇒ 不能只靠它） */
  applyViewerUrl(fullUrl) {
    this.setData({ viewerUrl: fullUrl, loading: false });
    this.startWatchdog();
  },

  startWatchdog() {
    this.stopWatchdog();
    this._t0 = Date.now();
    this._loaded = false;
    this._wd = setInterval(() => {
      if (this._loaded) { this.stopWatchdog(); return; }
      const sec = Math.round((Date.now() - this._t0) / 1000);
      this.setData({ loadSeconds: sec });
      if (sec >= 30) {
        this.stopWatchdog();
        wx.showModal({
          title: i18n.t('watchdog.slowTitle'),
          content: i18n.t('watchdog.slowContent', { sec: 30 }),
          confirmText: i18n.t('watchdog.compatMode'),
          cancelText: i18n.t('watchdog.keepWaiting'),
          success: (r) => { if (r.confirm) this.openNativeFallback(); else this.startWatchdog(); }
        });
      }
    }, 1000);
  },

  stopWatchdog() {
    if (this._wd) { clearInterval(this._wd); this._wd = null; }
  },

  /** 降级：原生 canvas WebGL1 点云 */
  openNativeFallback() {
    this.stopWatchdog();
    wx.redirectTo({
      url: `/pages/viewer-native/viewer-native?id=${encodeURIComponent(this.data.modelId)}&mode=points&name=${encodeURIComponent('')}`,
    });
  },

  onViewerLoad() {
    console.log('[Detail] viewer 加载完成');
    this._loaded = true;
    this.stopWatchdog();
  },

  onViewerError(e) {
    console.error('[Detail] viewer 加载失败:', e.detail);
    this.stopWatchdog();
    const _this = this;
    wx.showModal({
      title: i18n.t('toast.viewerError'),
      content: i18n.t('watchdog.detailFailContent'),
      confirmText: i18n.t('watchdog.compatMode'),
      cancelText: i18n.t('watchdog.retry'),
      success(r) {
        if (r.confirm) _this.openNativeFallback();
        else _this.loadModel();
      }
    });
  },

  onMessage(e) {
    console.log('[Detail] viewer 消息:', e.detail);
  },

  onUnload() {
    this.stopWatchdog();
    console.log('[Detail] 页面卸载');
  }
}, 'detail.loading3D'));
