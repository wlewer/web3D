const modelService = require('../../services/model');
const config = require('../../utils/config');
const i18n = require('../../utils/i18n');
const pageI18n = require('../../utils/page-i18n');

Page(pageI18n.decorate({
  data: {
    featuredModels: [],
    engines: config.AI_ENGINES,
    loading: true,
    i18n: {}
  },

  onLoad(options) {
    // 初始化 i18n 数据（供 WXML 绑定）
    this.syncI18n();
    this.loadModels();
  },

  onShow() {
    // 每次显示刷新 i18n（语言可能被用户页改过）
    this.syncI18n();
  },

  /**
   * 同步 i18n 文本到 data，供 WXML 直接绑定
   * 这样比在每个页面调用 t() 方法更方便
   */
  syncI18n() {
    this.setData({
      i18n: {
        hero: {
          title: i18n.t('hero.title'),
          subtitle: i18n.t('hero.subtitle'),
          startCreate: i18n.t('hero.startCreate'),
          exploreGallery: i18n.t('hero.exploreGallery'),
        },
        quickActions: {
          capture: i18n.t('quickActions.capture'),
          gallery: i18n.t('quickActions.gallery'),
          tasks: i18n.t('quickActions.tasks'),
          profile: i18n.t('quickActions.profile'),
        },
        sections: {
          aiEngine: i18n.t('sections.aiEngine'),
          all: i18n.t('sections.all'),
          featuredModels: i18n.t('sections.featuredModels'),
          viewAll: i18n.t('sections.viewAll'),
        },
        engine: {
          singleMode: i18n.t('engine.singleMode'),
          multiMode: i18n.t('engine.multiMode'),
        },
        gallery: {
          noModels: i18n.t('gallery.noModels'),
          noPublicModels: i18n.t('gallery.noPublicModels'),
          goCreate: i18n.t('gallery.goCreate'),
        },
      }
    });
  },

  /**
   * 外部调用的 i18n 刷新入口（由 page-i18n pageI18n.decorate 在语言切换时触发）
   */
  updateI18n() {
    this.syncI18n();
  },

  onPullDownRefresh() {
    this.loadModels().finally(() => {
      wx.stopPullDownRefresh();
    });
  },

  async loadModels() {
    this.setData({ loading: true });
    try {
      const res = await modelService.getHomepageModels();
      let models = res.data?.data || [];

      if (!models.length) {
        const publicRes = await modelService.getPublicModels({
          page: 1,
          pageSize: 6,
          sortBy: 'created_at'
        });
        models = publicRes.data?.data || [];
      }

      this.setData({ featuredModels: models.slice(0, 6) });
    } catch (err) {
      console.error('[首页] 加载模型失败', err);
      wx.showToast({
        title: i18n.t('toast.loadFailed'),
        icon: 'none'
      });
    } finally {
      this.setData({ loading: false });
    }
  },

  onModelTap(e) {
    const { model } = e.detail;
    if (!model || !model.id) return;
    wx.navigateTo({
      url: `/pages/model-detail/model-detail?id=${model.id}`
    });
  },

  goGenerate() {
    wx.switchTab({ url: '/pages/generate/generate' });
  },

  goGallery() {
    wx.switchTab({ url: '/pages/gallery/gallery' });
  },

  goTasks() {
    wx.switchTab({ url: '/pages/tasks/tasks' });
  },

  goUser() {
    wx.switchTab({ url: '/pages/user/user' });
  }
}, 'appName')); // 导航栏标题使用 appName key
