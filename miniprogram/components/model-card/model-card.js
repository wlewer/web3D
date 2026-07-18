const modelService = require('../../services/model');
const config = require('../../utils/config');
const i18n = require('../../utils/i18n');
const { COLORS } = require('../../utils/color-map');

const FORMAT_STYLE = {
  spz:   { icon: '✨', bg1: '#1a1035', bg2: '#2d1b69', color: COLORS.format.spz,   label: 'SPZ' },
  splat: { icon: '✨', bg1: '#1a1035', bg2: '#2d1b69', color: COLORS.format.splat, label: 'SPLAT' },
  ply:   { icon: '🔷', bg1: '#1a1a20', bg2: '#2d2d40', color: COLORS.format.ply,   label: 'PLY' },
  glb:   { icon: '🧊', bg1: '#0d2818', bg2: '#1a4a2e', color: COLORS.format.glb,   label: 'GLB' },
  gltf:  { icon: '🧊', bg1: '#0d2818', bg2: '#1a4a2e', color: COLORS.format.gltf,  label: 'GLTF' },
  stl:   { icon: '📐', bg1: '#2d1a10', bg2: '#4a2a1a', color: COLORS.format.stl,   label: 'STL' },
  obj:   { icon: '📦', bg1: '#1a2535', bg2: '#2a3d5a', color: COLORS.format.obj,   label: 'OBJ' },
  fbx:   { icon: '📦', bg1: '#1a2535', bg2: '#2a3d5a', color: COLORS.format.fbx,   label: 'FBX' }
};

const GAUSSIAN_FORMATS = ['ply', 'spz', 'splat'];
const MESH_FORMATS = ['glb', 'gltf', 'obj', 'stl', 'fbx'];

function fmtNum(n) {
  if (!n && n !== 0) return '0';
  if (n >= 10000) return (n / 10000).toFixed(1) + 'w';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

/**
 * 计算渲染模式
 * streaming = 有 meta.json + webp（快，高质量）
 * ply       = 3DGS PLY/SPZ/SPLAT 源文件
 * mesh      = GLB/GLTF/OBJ/STL/FBX 网格格式
 * none      = 不支持3D渲染（走详情页）
 */
function calcRenderMode(model) {
  const fmt = (model.format || '').toLowerCase();
  if (model.has_streaming) return 'streaming';
  if (GAUSSIAN_FORMATS.includes(fmt)) return 'ply';  // 3DGS 格式
  if (MESH_FORMATS.includes(fmt)) return 'mesh';     // 网格格式
  return 'none';
}

Component({
  properties: {
    model: {
      type: Object,
      value: {},
      observer: '_onModelChange'
    },
    /** 布局模式: 1=两列(默认) 2=单列大图 */
    layoutMode: {
      type: Number,
      value: 1
    }
  },

  data: {
    thumbnail: '', hasThumbnail: false,
    title: '', formatLabel: '', formatColor: '', formatIcon: '📦',
    bgColor1: '#1a1a35', bgColor2: '#2a2a4a',
    sizeText: '', category: '', createdAt: '',
    imageFailed: false, isGaussianSplat: false,
    viewText: '查看3D →',
    viewsCount: 0, likesCount: 0,
    viewsDisplay: '0', likesDisplay: '0', isLiked: false,
    renderMode: 'none',  // streaming | ply | mesh | none
    renderBadge: '',     // 🚀 | 🔷 | 🧊 | ''
  },

  methods: {
    _onModelChange(model) {
      if (!model || Object.keys(model).length === 0) return;

      const fmt = model.format?.toLowerCase() || 'obj';
      const style = FORMAT_STYLE[fmt] || FORMAT_STYLE['obj'];
      const categoryCn = config.CATEGORY_MAP[model.category] || model.category || '';

      let thumbnail = model.thumbnail_url || '';
      const hasThumbnail = !!thumbnail;
      if (thumbnail && !thumbnail.startsWith('http')) {
        thumbnail = config.API_BASE_URL.replace('/api/v1', '') + thumbnail;
      }

      const isGaussian = GAUSSIAN_FORMATS.includes(fmt);
      const views = model.views_count || 0;
      const likes = model.likes_count || 0;
      const rMode = calcRenderMode(model);

      this.setData({
        thumbnail, hasThumbnail, imageFailed: false,
        title: model.display_name || model.name || i18n.t('modelCard.unknownModel'),
        formatLabel: style.label, formatColor: style.color, formatIcon: style.icon,
        bgColor1: style.bg1, bgColor2: style.bg2,
        sizeText: modelService.formatFileSize(model.file_size),
        category: categoryCn,
        createdAt: this._formatDate(model.created_at),
        isGaussianSplat: isGaussian,
        viewText: rMode === 'streaming' ? '⚡ ' + i18n.t('modelCard.fastRender') : i18n.t('modelCard.view3D'),
        viewsCount: views, likesCount: likes,
        viewsDisplay: fmtNum(views), likesDisplay: fmtNum(likes),
        isLiked: !!model.is_liked,
        renderMode: rMode,
        renderBadge: rMode === 'streaming' ? '🚀' : (rMode === 'ply' ? '🔷' : (rMode === 'mesh' ? '🧊' : '')),
      });
    },

    _formatDate(dateStr) {
      if (!dateStr) return '';
      try {
        const d = new Date(dateStr);
        const now = new Date();
        const diff = now - d;
        const days = Math.floor(diff / (1000 * 60 * 60 * 24));
        if (days === 0) return i18n.t('common.today');
        if (days === 1) return i18n.t('common.yesterday');
        if (days < 7) return i18n.t('common.daysAgo', { days });
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      } catch { return dateStr; }
    },

    onTap() { this.triggerEvent('select', { model: this.properties.model }); },

    onQuickPreview() {
      const model = this.properties.model;
      if (!model || !model.id) return;
      wx.vibrateShort({ type: 'light' }).catch(() => {});

      const rMode = this.data.renderMode;

      // 根据主题选择 settings（白天/黑夜模式）
      const app = getApp();
      const isLight = app?.globalData?.themeName === 'cosmic-light';
      const settingsFile = isLight ? 'settings-day.json' : 'settings.json';

      // ★ 构建镜头参数和海报
      const cameraStr = this._buildCameraParams(model.camera_params);
      const poster = model.thumbnail_url ? `&poster=${encodeURIComponent(model.thumbnail_url)}` : '';

      if (rMode === 'streaming') {
        // 模式A: 有 supersplat 压缩纹理 → 直接拼接 viewer URL（零 API 调用）
        const modelUrl = model.model_url || '';
        const supMatch = modelUrl.match(/supersplat\/([a-f0-9]+)\//);
        if (supMatch) {
          const spId = supMatch[1];
          const cachedUrl = `/app/supersplat-viewer/index.html?content=/static-models/supersplat/${spId}/meta.json&settings=./${settingsFile}${cameraStr}${poster}`;
          wx.navigateTo({
            url: `/pages/viewer/viewer?id=${model.id}&cachedUrl=${encodeURIComponent(cachedUrl)}&name=${encodeURIComponent(this.data.title)}&renderMode=streaming`
          });
          return;
        }
      }

      if (rMode === 'ply') {
        // 模式B: 无压缩纹理但有 PLY 源文件 → 使用 supersplat-viewer 原生渲染（支持 3DGS PLY 格式）
        const modelUrl = model.model_url || '';
        if (!modelUrl) {
          wx.navigateTo({ url: `/pages/model-detail/model-detail?id=${model.id}` });
          return;
        }
        // supersplat-viewer 的 PlayCanvas 引擎原生支持直接加载 .ply 文件
        const cachedUrl = `/app/supersplat-viewer/index.html?content=${encodeURIComponent(modelUrl)}&settings=./${settingsFile}${cameraStr}${poster}`;
        wx.navigateTo({
          url: `/pages/viewer/viewer?id=${model.id}&cachedUrl=${encodeURIComponent(cachedUrl)}&name=${encodeURIComponent(this.data.title)}&renderMode=ply`
        });
        return;
      }

      if (rMode === 'mesh') {
        // 模式C: 网格格式（GLB/GLTF/OBJ/STL）→ 使用 Three.js 通用查看器 + 微粒子效果
        const modelUrl = model.model_url || '';
        if (!modelUrl) {
          wx.navigateTo({ url: `/pages/model-detail/model-detail?id=${model.id}` });
          return;
        }
        const cachedUrl = `/app/mesh-viewer/index.html?url=${encodeURIComponent(modelUrl)}&name=${encodeURIComponent(this.data.title)}&theme=${isLight ? 'light' : 'dark'}`;
        wx.navigateTo({
          url: `/pages/viewer/viewer?id=${model.id}&cachedUrl=${encodeURIComponent(cachedUrl)}&name=${encodeURIComponent(this.data.title)}&renderMode=mesh`
        });
        return;
      }

      // 模式D: 不支持3D渲染 → 走详情页
      wx.navigateTo({ url: `/pages/model-detail/model-detail?id=${model.id}` });
    },

    /**
     * 构建镜头参数 URL 片段
     * camera_params 格式: {"p":[x,y,z],"a":[pitch,yaw,roll],"d":dist,"f":fov}
     */
    _buildCameraParams(cameraParamsStr) {
      if (!cameraParamsStr) return '';
      try {
        const cp = typeof cameraParamsStr === 'string' ? JSON.parse(cameraParamsStr) : cameraParamsStr;
        if (!cp || !cp.p) return '';
        return '&camera=' + encodeURIComponent(JSON.stringify(cp));
      } catch(e) { return ''; }
    },

    onImageError() { this.setData({ imageFailed: true }); },

    onLikeTap() {
      const model = this.properties.model;
      if (!model || !model.id) return;
      const wasLiked = this.data.isLiked;
      const delta = wasLiked ? -1 : 1;
      this.setData({
        isLiked: !wasLiked,
        likesCount: this.data.likesCount + delta,
        likesDisplay: fmtNum(this.data.likesCount + delta),
      });
      wx.vibrateShort({ type: 'light' }).catch(() => {});
      modelService.toggleLike(model.id).catch(() => {
        this.setData({
          isLiked: wasLiked,
          likesCount: this.data.likesCount - delta,
          likesDisplay: fmtNum(this.data.likesCount - delta),
        });
      });
    },
  }
});
