/**
 * 简体中文语言包
 * Web3D 小程序完整翻译
 */
module.exports = {
  // 应用名称
  appName: 'Web3D',
  appSlogan: '让每个创意都拥有3D灵魂',
  appSubtitle: '手机拍摄，AI生成，即刻体验专属3D模型',

  // 首页 - Hero
  hero: {
    title: '让每个创意\n都拥有3D灵魂',
    subtitle: '手机拍摄，AI生成，即刻体验专属3D模型',
    startCreate: '开始创作',
    exploreGallery: '探索画廊',
  },

  // 快捷功能
  quickActions: {
    capture: '拍摄生成',
    gallery: '模型画廊',
    tasks: '我的任务',
    profile: '个人中心',
  },

  // 首页 - 区块
  sections: {
    aiEngine: 'AI 生成引擎',
    all: '全部',
    featuredModels: '精选模型',
    viewAll: '查看全部',
  },

  // 引擎相关
  engine: {
    singleMode: '单模式',
    multiMode: '多模式',
  },

  // 画廊/列表
  gallery: {
    title: '3D 画廊',
    all: '全部',
    searchPlaceholder: '搜索模型...',
    totalCount: '共 {count} 个模型',
    sortLatest: '最新',
    sortHottest: '最热',
    sortMostDownload: '最多下载',
    loadMore: '上拉加载更多',
    loading: '加载中...',
    noModels: '暂无模型',
    noSearchResult: '没有找到相关模型，试试其他关键词',
    noPublicModels: '还没有公开的模型，快去创作吧',
    goCreate: '去创作',
  },

  // 模型卡片
  modelCard: {
    unknownModel: '未命名模型',
    fastRender: '极速渲染',
    view3D: '查看3D →',
  },

  // 详情页
  detail: {
    loading: '获取模型信息...',
    loading3D: '加载3D场景...',
    firstLoad: '首次加载需下载约 30-50MB 纹理',
    modelNotFound: '该模型没有可渲染的3D文件',
    missingId: '缺少模型ID',
    loadFailed: '加载失败',
    retry: '重试',
  },

  // 用户页
  user: {
    notLoggedIn: '未登录',
    login: '登录',
    logout: '退出登录',
    stats: {
      myModels: '我的模型',
      tasks: '生成任务',
      quota: '剩余额度',
      storage: '存储用量',
    },
    menu: {
      myModels: '我的模型',
      tasks: '生成任务',
      quotaDetail: '额度明细',
      shareFriend: '分享给朋友',
      feedback: '意见反馈',
      about: '关于 Web3D',
      connection: '连接设置',
      settings: '主题与语言',
    },
    version: 'Web3D 小程序 v1.0.0',
    logoutConfirm: '确定要退出登录吗？',
    cancel: '取消',
    confirm: '确定',
    loginFailed: '登录失败',
    loggedOut: '已退出',
    comingSoon: '功能开发中',
  },

  // 设置面板
  settings: {
    title: '主题与语言',
    theme: '主题切换',
    language: '语言设置',
    themeNames: {
      dark: '🌙 暗夜星云',
      light: '☀️ 晨光白昼',
    },
    langNames: {
      zh: '简体中文',
      en: 'English',
    },
    restartHint: '部分页面需重新进入生效',
  },

  // 生成页
  generate: {
    title: 'AI 生成',
    selectEngine: '选择生成引擎',
    captureFailed: '拍照失败',
    pickFailed: '选择失败',
    needImage: '请先选择图片',
    badFormat: '仅支持 JPG/PNG/WebP 格式',
    uploading: '上传中...',
    aiGenerating: 'AI 生成中...',
    completed: '生成完成！',
    failed: '生成失败，请重试',
    doneTitle: '生成完成',
    doneContent: '3D模型已经生成，是否立即查看？',
    viewNow: '查看',
    later: '稍后',
  },

  // 任务页
  tasks: {
    title: '生成任务',
    empty: '暂无生成任务',
    emptyDesc: '前往创作页面开始生成你的第一个3D模型吧',
    goCreate: '去创作',
    retryConfirm: '是否重新提交此生成任务？',
    tabs: {
      all: '全部',
      processing: '进行中',
      completed: '已完成',
      failed: '失败',
    },
  },

  // 3D 查看器
  viewer: {
    loadingScene: '打开3D场景...',
    copyLink: '链接已复制',
    copySuccess: '已复制3D查看器链接，请在手机浏览器中粘贴打开',
    notAvailable: '3D查看器不可用',
    devHint: '请在微信开发者工具中勾选"不校验域名"，并确保后端正在运行',
    openBrowser: '复制链接在浏览器中打开',
  },

  // 通用
  common: {
    loading: '加载中...',
    error: '出错了',
    retry: '重试',
    back: '返回',
    save: '保存',
    cancel: '取消',
    confirm: '确定',
    done: '完成',
    close: '关闭',
    copy: '复制',
    copied: '已复制',
    share: '分享',
    today: '今天',
    yesterday: '昨天',
    daysAgo: '{days}天前',
    networkError: '网络错误',
    unknownError: '未知错误',
  },

  // Tab bar 标签
  tabBar: {
    home: '首页',
    gallery: '画廊',
    create: '生成',
    tasks: '任务',
    profile: '我的',
  },

  // 消息提示
  toast: {
    loadFailed: '加载失败，下拉刷新重试',
    modelNotFound: '模型未找到',
    viewerError: '3D查看器加载失败',
    serverNotReachable: '后端不可达',
  },

  // 格式名称
  formats: {
    spz: '高斯溅射',
    splat: '点云数据',
    ply: '点云模型',
    glb: 'GLB 模型',
    gltf: 'GLTF 模型',
    stl: 'STL 模型',
    obj: 'OBJ 模型',
  },

  // 上传/生成进度浮层
  uploadProgress: {
    idle: '上传中...',
    uploadingFile: '正在上传文件...',
    aiGenerating: 'AI正在生成3D模型...',
    completed: '生成完成！',
    failed: '上传失败，请重试',
    processing: '处理中...',
  },

  // 兼容模式（原生点云 viewer-native）
  native: {
    init: '初始化中...',
    getCanvas: '获取画布...',
    initRenderer: '初始化渲染器...',
    fetchPoints: '获取降采样点云…',
    createModel: '创建模型...',
    loadInfo: '加载信息...',
    initFailed: '3D渲染初始化失败',
    maybeNoWebGL: '可能是此设备不支持 WebGL',
    canvasUnavailable: 'Canvas不可用',
    webglUnavailable: 'WebGL不可用',
    noPoints: '该模型没有可用的点云预览数据',
    noPreview: '该模型暂无点云预览数据',
    back: '返回',
  },

  // WebGL 自检页
  webglTest: {
    init: '初始化中...',
    canvasFailed: '❌ Canvas 节点获取失败',
    ctxFailed: '❌ WebGL 上下文不可用',
    ok: '✅ WebGL 可用',
  },

  // 服务器连接面板
  connection: {
    title: '服务器连接',
    envLabel: '运行环境',
    warnPlaceholder: '⚠️ 生产地址仍是占位符（REPLACE-ME），发布前必须在 utils/config.js 改成真实 https 域名',
    warnDomain: '⚠️ 非开发版：web-view 的域名必须已在小程序后台登记为「业务域名」，且必须是 https',
    apiLabel: 'API 地址',
    placeholder: '例如 http://192.168.1.10:8000',
    reset: '恢复默认',
    test: '测试连接',
    save: '保存',
    hintLan: '真机调试：填电脑局域网 IP（开发者工具「真机调试」面板可查看）',
    engineLabel: '渲染引擎',
    v26Name: 'Viewer26（推荐）',
    v26Desc: '四层微尘渐进 · m26 移动端画质治理',
    legacyName: '旧版引擎（逃生）',
    legacyDesc: '仅在 Viewer26 异常时临时回退',
    engineHint: '引擎切换对下次打开的查看器生效',
    emptyAddr: '地址不能为空',
    saved: '已保存',
    resetTitle: '恢复默认地址',
    resetContent: '将清除手动设置的服务器地址，恢复为当前环境的默认值。',
    resetDone: '已恢复默认',
    testing: '测试中…',
    okWithIp: '✅ 连通（{ms}ms）服务器 IP：{ip}',
    fail: '❌ 不通：{msg}',
    reqFailed: '请求失败',
    switchedLegacy: '已切到旧引擎',
    switchedV26: '已切到 Viewer26',
    envNames: { develop: '开发版', trial: '体验版', release: '正式版' },
  },

  // 空状态组件默认值
  emptyState: {
    noContent: '暂无内容',
    goCreate: '去创建',
  },

  // 3D 加载看门狗（viewer 页与详情页共用）
  watchdog: {
    slowTitle: '加载较慢',
    slowContent: '3D 引擎已加载 {sec} 秒仍未就绪。\n可能是网络较慢、或当前设备/域名环境不支持。',
    compatMode: '兼容模式',
    keepWaiting: '继续等待',
    failContent: '3D 引擎加载失败。可尝试兼容模式（原生点云渲染）或复制链接到浏览器打开。',
    detailFailContent: '可尝试兼容模式（原生点云渲染）查看该模型。',
    copyLink: '复制链接',
    retry: '重试',
  },

  // 分类翻译
  categories: {
    character: '角色',
    scene: '场景',
    prop: '道具',
    vehicle: '载具',
    box: '盒子',
    animation: '动画',
    nature: '自然',
    animal: '动物',
    architecture: '建筑',
    food: '食物',
    industry: '工业',
    art: '艺术',
    other: '其他',
  },
};
