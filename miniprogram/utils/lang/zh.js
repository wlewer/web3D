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
