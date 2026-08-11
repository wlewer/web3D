/**
 * English language pack
 * Web3D Mini Program full translation
 */
module.exports = {
  // App
  appName: 'Web3D',
  appSlogan: 'Give every idea\na 3D soul',
  appSubtitle: 'Snap, AI-generate, and own your exclusive 3D model instantly',

  // Homepage - Hero
  hero: {
    title: 'Give every idea\na 3D soul',
    subtitle: 'Snap, AI-generate, and own your exclusive 3D model instantly',
    startCreate: 'Start Creating',
    exploreGallery: 'Explore Gallery',
  },

  // Quick actions
  quickActions: {
    capture: 'Capture',
    gallery: 'Gallery',
    tasks: 'Tasks',
    profile: 'Profile',
  },

  // Sections
  sections: {
    aiEngine: 'AI Engine',
    all: 'All',
    featuredModels: 'Featured Models',
    viewAll: 'View All',
  },

  // Engine
  engine: {
    singleMode: 'Single',
    multiMode: 'Multi',
  },

  // Gallery
  gallery: {
    title: '3D Gallery',
    all: 'All',
    searchPlaceholder: 'Search models...',
    totalCount: '{count} models',
    sortLatest: 'Latest',
    sortHottest: 'Hottest',
    sortMostDownload: 'Most Downloads',
    loadMore: 'Load more',
    loading: 'Loading...',
    noModels: 'No models',
    noSearchResult: 'No matching models found',
    noPublicModels: 'No public models yet. Start creating one!',
    goCreate: 'Create Now',
  },

  // Model card
  modelCard: {
    unknownModel: 'Untitled Model',
    fastRender: 'Instant Render',
    view3D: 'View 3D →',
  },

  // Detail page
  detail: {
    loading: 'Fetching model info...',
    loading3D: 'Loading 3D scene...',
    firstLoad: 'First load requires ~30-50MB texture download',
    modelNotFound: 'This model has no renderable 3D file',
    missingId: 'Missing model ID',
    loadFailed: 'Load failed',
    retry: 'Retry',
  },

  // User page
  user: {
    notLoggedIn: 'Not logged in',
    login: 'Login',
    logout: 'Logout',
    stats: {
      myModels: 'My Models',
      tasks: 'Tasks',
      quota: 'Quota',
      storage: 'Storage',
    },
    menu: {
      myModels: 'My Models',
      tasks: 'Tasks',
      quotaDetail: 'Quota Detail',
      shareFriend: 'Share with Friends',
      feedback: 'Feedback',
      about: 'About Web3D',
      connection: 'Connection',
      settings: 'Theme & Language',
    },
    version: 'Web3D Mini App v1.0.0',
    logoutConfirm: 'Are you sure you want to logout?',
    cancel: 'Cancel',
    confirm: 'Confirm',
  },

  // Settings panel
  settings: {
    title: 'Theme & Language',
    theme: 'Theme',
    language: 'Language',
    themeNames: {
      dark: '🌙 Dark Nebula',
      light: '☀️ Cosmic Light',
    },
    langNames: {
      zh: '简体中文',
      en: 'English',
    },
    restartHint: 'Some pages may need relaunching',
  },

  // Generate page
  generate: {
    title: 'AI Generate',
    selectEngine: 'Select Engine',
  },

  // Tasks page
  tasks: {
    title: 'Tasks',
    empty: 'No tasks yet',
    emptyDesc: 'Go to the create page and start generating your first 3D model',
    goCreate: 'Create Now',
    retryConfirm: 'Resubmit this generation task?',
    tabs: {
      all: 'All',
      processing: 'Processing',
      completed: 'Completed',
      failed: 'Failed',
    },
  },

  // 3D Viewer
  viewer: {
    loadingScene: 'Opening 3D scene...',
    copyLink: 'Link copied',
    copySuccess: '3D viewer link copied. Open in phone browser.',
    notAvailable: '3D Viewer unavailable',
    devHint: 'Please enable "Skip domain verification" in WeChat DevTools and ensure backend is running',
    openBrowser: 'Copy link & open in browser',
  },

  // Common
  common: {
    loading: 'Loading...',
    error: 'Error',
    retry: 'Retry',
    back: 'Back',
    save: 'Save',
    cancel: 'Cancel',
    confirm: 'Confirm',
    done: 'Done',
    close: 'Close',
    copy: 'Copy',
    copied: 'Copied',
    share: 'Share',
    today: 'Today',
    yesterday: 'Yesterday',
    daysAgo: '{days}d ago',
    networkError: 'Network error',
    unknownError: 'Unknown error',
  },

  // Tab bar labels
  tabBar: {
    home: 'Home',
    gallery: 'Gallery',
    create: 'Create',
    tasks: 'Tasks',
    profile: 'Profile',
  },

  // Toast messages
  toast: {
    loadFailed: 'Load failed, pull down to retry',
    modelNotFound: 'Model not found',
    viewerError: '3D Viewer failed to load',
    serverNotReachable: 'Backend unreachable',
  },

  // Format names
  formats: {
    spz: 'Gaussian Splat',
    splat: 'Point Cloud',
    ply: 'Point Cloud',
    glb: 'GLB Model',
    gltf: 'GLTF Model',
    stl: 'STL Model',
    obj: 'OBJ Model',
  },

  // Category translations
  categories: {
    character: 'Character',
    scene: 'Scene',
    prop: 'Prop',
    vehicle: 'Vehicle',
    box: 'Box',
    animation: 'Animation',
    nature: 'Nature',
    animal: 'Animal',
    architecture: 'Architecture',
    food: 'Food',
    industry: 'Industry',
    art: 'Art',
    other: 'Other',
  },
};
