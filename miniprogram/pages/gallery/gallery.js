const modelService = require('../../services/model');
const config = require('../../utils/config');
const i18n = require('../../utils/i18n');
const pageI18n = require('../../utils/page-i18n');

Page(pageI18n.decorate({
  data: {
    models: [],
    keyword: '',
    currentCategory: '',
    categories: Object.entries(config.CATEGORY_MAP || {}).map(([key, label]) => ({
      key,
      label: i18n.t('categories.' + key) || label,
    })),
    sortBy: 'created_at',
    totalCount: 0,
    hasMore: false,
    page: 1,
    pageSize: 20,
    loading: true,
    loadingMore: false,
    layoutMode: 1,  // 1=两列(默认) 2=单列大图
    i18n: {}
  },

  onLoad(options) {
    this.syncI18n();
    // 读取布局偏好 (0/1/2)
    let layoutMode = 1;
    try {
      const saved = wx.getStorageSync('gallery_layout');
      if (saved === 1 || saved === 2) layoutMode = saved;
    } catch(e) {}
    this.setData({ layoutMode });
    this.loadModels(true);
  },

  onShow() {
    this.syncI18n();
    // 刷新分类翻译（语言可能已切换）
    this.refreshCategories();
  },

  updateI18n() {
    this.syncI18n();
  },

  refreshCategories() {
    this.setData({
      categories: Object.entries(config.CATEGORY_MAP || {}).map(([key]) => ({
        key,
        label: i18n.t('categories.' + key),
      })),
    });
  },

  syncI18n() {
    const totalCount = this.data.totalCount || 0;
    this.setData({
      totalCountText: i18n.t('gallery.totalCount', { count: totalCount }),
      i18n: {
        gallery: {
          all: i18n.t('gallery.all'),
          searchPlaceholder: i18n.t('gallery.searchPlaceholder'),
          totalCount: i18n.t('gallery.totalCount'),
          noModels: i18n.t('gallery.noModels'),
          noSearchResult: i18n.t('gallery.noSearchResult'),
          noPublicModels: i18n.t('gallery.noPublicModels'),
          goCreate: i18n.t('gallery.goCreate'),
          sortLatest: i18n.t('gallery.sortLatest'),
          sortHottest: i18n.t('gallery.sortHottest'),
          sortMostDownload: i18n.t('gallery.sortMostDownload'),
          loadMore: i18n.t('gallery.loadMore'),
          loading: i18n.t('gallery.loading'),
        },
        common: {
          loading: i18n.t('common.loading'),
        }
      }
    });
  },

  async loadModels(reset = false) {
    if (reset) {
      this.setData({ loading: true, page: 1, models: [] });
    }

    const { page, pageSize, keyword, currentCategory, sortBy } = this.data;

    try {
      const params = { page, pageSize, sortBy };

      // 构建查询
      if (keyword) params.keyword = keyword;
      if (currentCategory) params.category = currentCategory;

      const res = await modelService.getPublicModels(params);
      const result = res.data;
      const data = result.data || [];

      this.setData({
        models: reset ? data : [...this.data.models, ...data],
        totalCount: result.total || data.length,
        hasMore: data.length >= pageSize,
        loading: false,
        loadingMore: false,
      }, () => {
        // 数据加载后更新计数文本（i18n 模板替换）
        this.setData({
          totalCountText: i18n.t('gallery.totalCount', { count: this.data.totalCount })
        });
      });
    } catch (err) {
      console.error('[画廊] 加载失败', err);
      wx.showToast({ title: i18n.t('toast.loadFailed'), icon: 'none' });
      this.setData({ loading: false, loadingMore: false });
    }
  },

  onSearchInput(e) {
    // 输入消毒：移除特殊字符，限制长度
    let value = e.detail.value || '';
    value = value.replace(/[<>"';&]/g, '').slice(0, 100);
    this.setData({ keyword: value });
  },

  onSearch() {
    this.loadModels(true);
  },

  onClearSearch() {
    this.setData({ keyword: '' });
    this.loadModels(true);
  },

  onCategoryChange(e) {
    const category = e.currentTarget.dataset.category;
    this.setData({ currentCategory: category });
    this.loadModels(true);
  },

  onSortChange(e) {
    const sortBy = e.currentTarget.dataset.sort;
    if (sortBy === this.data.sortBy) return;
    this.setData({ sortBy });
    this.loadModels(true);
  },

  /** 切换布局 1→2→1 循环 */
  onToggleLayout() {
    const next = this.data.layoutMode === 1 ? 2 : 1;
    this.setData({ layoutMode: next });
    try { wx.setStorageSync('gallery_layout', next); } catch(e) {}
    wx.vibrateShort({ type: 'light' }).catch(() => {});
  },

  onModelTap(e) {
    const { model } = e.detail;
    if (!model || !model.id) return;
    wx.navigateTo({
      url: `/pages/model-detail/model-detail?id=${model.id}`
    });
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loadingMore) {
      this.setData({
        page: this.data.page + 1,
        loadingMore: true
      });
      this.loadModels();
    }
  },

  goGenerate() {
    wx.switchTab({ url: '/pages/generate/generate' });
  }
}, 'gallery.title'));
