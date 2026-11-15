const userService = require('../../services/user');
const generationService = require('../../services/generation');
const i18n = require('../../utils/i18n');
const pageI18n = require('../../utils/page-i18n');

Page(pageI18n.decorate({
  data: {
    tasks: [],
    activeTab: 'all',
    page: 1,
    pageSize: 20,
    hasMore: true,
    loading: true,
    loadingMore: false,
    i18n: {}
  },

  onShow() {
    this.syncI18n();
    this.resetAndLoad();
  },

  onPullDownRefresh() {
    this.resetAndLoad().finally(() => {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loadingMore) {
      this.loadMore();
    }
  },

  updateI18n() {
    this.syncI18n();
  },

  syncI18n() {
    this.setData({
      i18n: {
        tabs: {
          all: i18n.t('tasks.tabs.all') || '全部',
          processing: i18n.t('tasks.tabs.processing') || '进行中',
          completed: i18n.t('tasks.tabs.completed') || '已完成',
          failed: i18n.t('tasks.tabs.failed') || '失败',
        },
        empty: {
          title: i18n.t('tasks.empty'),
          noMatch: i18n.t('tasks.empty') || '无符合条件的任务',
          desc: i18n.t('tasks.emptyDesc'),
          goCreate: i18n.t('tasks.goCreate'),
        },
        actions: {
          view: i18n.t('common.back') === '返回' ? '查看' : 'View',
          share: i18n.t('common.share'),
          retry: i18n.t('common.retry'),
        },
        common: {
          loading: i18n.t('common.loading'),
          aiGen: 'AI生成',
          unnamed: '未命名任务',
        },
        // ★ 2026-10-15：WXML 底部"上拉加载更多/加载中"绑定的是 i18n.gallery.*，
        //   原本没赋值 ⇒ 英文模式下只会显示 WXML 里的中文兜底。补齐。
        gallery: {
          loadMore: i18n.t('gallery.loadMore'),
          loading: i18n.t('gallery.loading'),
        }
      }
    });
  },

  async loadTasks() {
    this.setData({ loading: this.data.page === 1 });

    try {
      const res = await userService.getGenerationHistory(
        this.data.page,
        this.data.pageSize
      );

      const items = (res.data?.data || []).map(item =>
        this.formatTask(item)
      );

      const filtered = this.filterTasks(items);

      if (this.data.page === 1) {
        this.setData({ tasks: filtered });
      } else {
        this.setData({
          tasks: [...this.data.tasks, ...filtered]
        });
      }

      this.setData({
        hasMore: items.length >= this.data.pageSize,
        loadingMore: false
      });
    } catch (err) {
      console.error('[任务] 加载失败', err);
      if (this.data.page === 1) {
        wx.showToast({ title: i18n.t('toast.loadFailed'), icon: 'none' });
      }
    } finally {
      this.setData({ loading: false, loadingMore: false });
    }
  },

  async loadMore() {
    if (this.data.loadingMore || !this.data.hasMore) return;
    this.setData({
      loadingMore: true,
      page: this.data.page + 1
    }, () => this.loadTasks());
  },

  resetAndLoad() {
    this.setData({ page: 1, tasks: [], hasMore: true });
    return this.loadTasks();
  },

  filterTasks(items) {
    const tab = this.data.activeTab;
    if (tab === 'all') return items;
    if (tab === 'processing') return items.filter(i =>
      ['pending', 'queued', 'processing'].includes(i.status)
    );
    if (tab === 'completed') return items.filter(i =>
      ['completed', 'done', 'success'].includes(i.status)
    );
    if (tab === 'failed') return items.filter(i =>
      ['failed', 'error'].includes(i.status)
    );
    return items;
  },

  formatTask(item) {
    const style = generationService.getStatusStyle(item.status);
    return {
      ...item,
      uid: item.uid || item.id,
      statusText: generationService.getStatusText(item.status),
      statusColor: style.color,
      engineName: item.engine || 'AI生成',
      createdAt: formatDate(item.created_at || item.createdAt),
      thumbnail: item.thumbnail_url || item.thumbnail || ''
    };
  },

  onTabChange(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab === this.data.activeTab) return;
    // 批量 setData：一次完成 tab 切换 + 重置状态
    this.setData({
      activeTab: tab,
      page: 1,
      tasks: [],
      hasMore: true
    }, () => this.loadTasks());
  },

  onViewTask(e) {
    const task = e.currentTarget.dataset.task;
    if (task.model_id) {
      wx.navigateTo({
        url: `/pages/model-detail/model-detail?id=${task.model_id}`
      });
    } else {
      wx.showToast({ title: i18n.t('toast.modelNotFound'), icon: 'none' });
    }
  },

  onShareTask(e) {
    wx.showToast({ title: i18n.t('common.share'), icon: 'none' });
  },

  onRetryTask(e) {
    wx.showModal({
      title: i18n.t('common.retry'),
      content: i18n.t('tasks.retryConfirm'),
      success: (res) => {
        if (res.confirm) {
          wx.switchTab({ url: '/pages/generate/generate' });
        }
      }
    });
  },

  goGenerate() {
    wx.switchTab({ url: '/pages/generate/generate' });
  },

  onShareAppMessage() {
    return {
      title: i18n.t('appName') + ' - ' + i18n.t('tasks.title'),
      path: '/pages/tasks/tasks'
    };
  }
}, 'tasks.title'));

function formatDate(dateStr) {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const diff = now - d;
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return '刚刚';
    if (mins < 60) return `${mins}分钟前`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}小时前`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}天前`;
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${m}-${day}`;
  } catch {
    return dateStr;
  }
}
