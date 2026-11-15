/**
 * i18n-mobile.js — 手机端中英双语包
 * -------------------------------
 * 与官网 i18n 架构对应但独立：手机端 UI 文案集中于此，避免和公共前端 zh-CN/en-US 混用。
 * 使用方式：
 *   var t = window.MobileI18n.get('home.searchPlaceholder'); // 自动按当前语言返回
 *   window.MobileI18n.setLanguage('en-US');
 *
 * 约定：
 *   · 所有新增文案必须同时提供 zh-CN / en-US 两个 key，否则 TS 类型检查（如迁移到 TS 时）会报错。
 *   · 文案按页面/模块分区，key 用 camelCase，避免层级过深。
 */
(function (global) {
  'use strict';

  var LS_KEY = 'web3d_mobile_language';
  var DEFAULT_LANG = 'zh-CN';
  var SUPPORTED = ['zh-CN', 'en-US'];

  var zhCN = {
    app: { name: 'web3D 渲染画廊', tagline: '高斯泼溅 · 流式 · 渐进渲染' },
    home: {
      title: 'web3D 渲染画廊',
      subtitle: '高斯泼溅 · 流式 · 渐进渲染',
      searchPlaceholder: '搜索模型…',
      all: '全部',
      streaming: '流式加载',
      pointCloud: '3DGS点云',
      mesh: '网格模型',
      countSuffix: '个模型',
      noModels: '该分类暂无模型',
      gpuDetecting: '检测中…',
      gpuReady: '设备已就绪'
    },
    nav: { home: '首页', create: '制作', me: '我的' },
    create: {
      title: '制作工坊',
      subtitle: '本地预览 · AI 生成 · 格式转换',
      localModel: '本地模型预览',
      localModelDesc: '支持 PLY / GLB / GLTF / OBJ / STL / SPLAT / SPZ，不联网即可渲染。',
      pickLocalFile: '选择本地模型文件',
      convert: '格式转换 · 流式渲染',
      convertDesc: '选择高斯泼溅模型（PLY / SPZ / SOG / SPLAT），由后台转换工具生成流式格式（meta.json + .webp）。',
      pickConvertFile: '选择高斯泼溅模型',
      pickFromLibrary: '从模型库选择',
      videoFrames: '视频抽帧',
      videoFramesDesc: '选择手机中的视频，由后台 OpenCV 按时间或旋转角度抽帧，输出 JPG/PNG/WebP 图片序列。',
      pickVideo: '选择视频',
      modeTime: '按时间',
      modeAngle: '按角度',
      fps: '每秒帧数',
      maxFrames: '最大帧数',
      outputFormat: '输出格式',
      preview: '预览',
      downloadZip: '下载 ZIP',
      shareWechat: '分享到微信',
      theme: '主题',
      cloud: '云端能力',
      aiGeneration: 'AI 生成模型',
      uploadCloud: '上传到云端',
      showcase: '精选展示'
    },
    me: {
      title: '我的',
      subtitle: '海报墙 · 镜头预设 · 偏好',
      posters: '已拍海报',
      cameras: '镜头预设',
      galleryModels: '画廊模型',
      myPosterWall: '我的海报墙',
      emptyHint: '还没有海报。去首页打开任意模型，点右上角「拍照」即可保存海报与镜头。',
      clearSnapshots: '清除拍照海报与镜头',
      clearSnapshotsSub: '仅清除本地保存，不影响模型文件',
      clear: '清除',
      about: '关于',
      aboutSub: 'Capacitor · SuperSplat · Spark · Three.js'
    },
    viewer: {
      back: '模型库',
      photo: '拍照',
      photoSaved: '海报与镜头已保存',
      photoFailed: '保存失败',
      loading: '加载中',
      progress: '进度'
    },
    common: {
      save: '保存',
      cancel: '取消',
      confirm: '确认',
      delete: '删除',
      open: '打开',
      download: '下载',
      offline: '离线',
      online: '联网',
      loading: '加载中…',
      error: '出错了',
      retry: '重试'
    }
  };

  var enUS = {
    app: { name: 'web3D Render Gallery', tagline: 'Gaussian Splatting · Streaming · Progressive' },
    home: {
      title: 'web3D Render Gallery',
      subtitle: 'Gaussian Splatting · Streaming · Progressive',
      searchPlaceholder: 'Search models…',
      all: 'All',
      streaming: 'Streaming',
      pointCloud: '3DGS Point Cloud',
      mesh: 'Mesh',
      countSuffix: ' models',
      noModels: 'No models in this category',
      gpuDetecting: 'Detecting…',
      gpuReady: 'Device ready'
    },
    nav: { home: 'Home', create: 'Create', me: 'Me' },
    create: {
      title: 'Workshop',
      subtitle: 'Local Preview · AI Generation · Format Conversion',
      localModel: 'Local Model Preview',
      localModelDesc: 'Supports PLY / GLB / GLTF / OBJ / STL / SPLAT / SPZ. Works offline.',
      pickLocalFile: 'Choose Local Model',
      convert: 'Convert · Streaming Render',
      convertDesc: 'Pick a Gaussian Splatting model (PLY / SPZ / SOG / SPLAT) and convert to streaming format (meta.json + .webp).',
      pickConvertFile: 'Choose Gaussian Model',
      pickFromLibrary: 'From Library',
      videoFrames: 'Video Frames',
      videoFramesDesc: 'Pick a video from your phone. Backend OpenCV extracts frames by time or rotation angle.',
      pickVideo: 'Choose Video',
      modeTime: 'By Time',
      modeAngle: 'By Angle',
      fps: 'FPS',
      maxFrames: 'Max Frames',
      outputFormat: 'Output Format',
      preview: 'Preview',
      downloadZip: 'Download ZIP',
      shareWechat: 'Share to WeChat',
      theme: 'Theme',
      cloud: 'Cloud',
      aiGeneration: 'AI Generation',
      uploadCloud: 'Upload to Cloud',
      showcase: 'Showcase'
    },
    me: {
      title: 'Me',
      subtitle: 'Poster Wall · Camera Presets · Preferences',
      posters: 'Posters',
      cameras: 'Cameras',
      galleryModels: 'Gallery Models',
      myPosterWall: 'My Poster Wall',
      emptyHint: 'No posters yet. Open any model on Home and tap the camera button to save a poster.',
      clearSnapshots: 'Clear Saved Posters & Cameras',
      clearSnapshotsSub: 'Only clears local saves; model files are not affected.',
      clear: 'Clear',
      about: 'About',
      aboutSub: 'Capacitor · SuperSplat · Spark · Three.js'
    },
    viewer: {
      back: 'Gallery',
      photo: 'Photo',
      photoSaved: 'Poster & camera saved',
      photoFailed: 'Save failed',
      loading: 'Loading',
      progress: 'Progress'
    },
    common: {
      save: 'Save',
      cancel: 'Cancel',
      confirm: 'Confirm',
      delete: 'Delete',
      open: 'Open',
      download: 'Download',
      offline: 'Offline',
      online: 'Online',
      loading: 'Loading…',
      error: 'Error',
      retry: 'Retry'
    }
  };

  var resources = { 'zh-CN': zhCN, 'en-US': enUS };

  function getStoredLang() {
    try { return localStorage.getItem(LS_KEY) || DEFAULT_LANG; }
    catch (e) { return DEFAULT_LANG; }
  }
  function setStoredLang(lang) {
    try { localStorage.setItem(LS_KEY, lang); } catch (e) {}
  }

  var current = SUPPORTED.indexOf(getStoredLang()) >= 0 ? getStoredLang() : DEFAULT_LANG;

  function setLanguage(lang) {
    if (SUPPORTED.indexOf(lang) < 0) return false;
    current = lang;
    setStoredLang(lang);
    document.documentElement.setAttribute('lang', lang === 'en-US' ? 'en' : 'zh-CN');
    return true;
  }

  function get(path, fallback) {
    var obj = resources[current];
    if (!obj) return fallback !== undefined ? fallback : path;
    var parts = String(path).split('.');
    for (var i = 0; i < parts.length; i++) {
      if (!obj || typeof obj !== 'object') return fallback !== undefined ? fallback : path;
      obj = obj[parts[i]];
    }
    if (typeof obj === 'string') return obj;
    return fallback !== undefined ? fallback : path;
  }

  function getLanguage() { return current; }
  function getSupported() { return SUPPORTED.slice(); }
  function getResources() { return resources; }

  global.MobileI18n = {
    get: get,
    setLanguage: setLanguage,
    getLanguage: getLanguage,
    getSupported: getSupported,
    getResources: getResources
  };

  // 初始化 html lang
  try { document.documentElement.setAttribute('lang', current === 'en-US' ? 'en' : 'zh-CN'); } catch (e) {}
})(typeof window !== 'undefined' ? window : globalThis);
