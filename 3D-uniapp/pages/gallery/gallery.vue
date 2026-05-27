<template>
  <view class="page-gallery">
    <!-- 顶部搜索栏 -->
    <view class="search-bar">
      <view class="search-input-wrap">
        <text class="search-icon">🔍</text>
        <input
          class="search-input"
          :value="keyword"
          @input="onSearchInput"
          :placeholder="isZh ? '搜索模型...' : 'Search models...'"
          confirm-type="search"
          @confirm="onSearch"
        />
      </view>
    </view>

    <!-- 分类筛选 -->
    <scroll-view class="category-scroll" scroll-x>
      <view class="category-list">
        <view
          v-for="cat in categories"
          :key="cat.key"
          class="category-item"
          :class="{ active: selectedCategory === cat.key }"
          @click="onCategoryChange(cat.key)"
        >
          <text class="cat-icon">{{ cat.icon }}</text>
          <text class="cat-label">{{ isZh ? cat.nameZh : cat.name }}</text>
        </view>
      </view>
    </scroll-view>

    <!-- 模型列表 -->
    <view class="model-grid" v-if="!loading">
      <view
        v-for="item in displayModels"
        :key="item.id"
        class="model-card"
        @click="goDetail(item)"
      >
        <view class="card-thumb">
          <image
            v-if="item.thumbnail"
            :src="item.thumbnail"
            class="thumb-img"
            mode="aspectFill"
          />
          <view v-else class="thumb-placeholder">
            <text class="thumb-icon">{{ getFormatIcon(item.format) }}</text>
          </view>
          <view class="card-format-tag">{{ getFormatLabel(item.format) }}</view>
        </view>
        <view class="card-body">
          <text class="card-name">{{ getDisplayName(item) }}</text>
          <text class="card-category">{{ getCategoryLabel(item.category) }}</text>
        </view>
      </view>
    </view>

    <!-- 加载中 -->
    <view class="loading-wrap" v-if="loading">
      <text class="loading-text">{{ $t('gallery.loading') }}</text>
    </view>

    <!-- 无数据 -->
    <view class="empty-wrap" v-if="!loading && displayModels.length === 0">
      <text class="empty-icon">📂</text>
      <text class="empty-text">{{ $t('gallery.noData') }}</text>
      <view class="retry-btn" @click="fetchData">
        <text>{{ $t('gallery.retry') }}</text>
      </view>
    </view>

    <!-- 底部占位 -->
    <view class="bottom-placeholder"></view>
  </view>
</template>

<script>
import { getModelList } from '../../api/model.js';

const CATEGORY_LIST = [
  { key: 'all', name: 'All', nameZh: '全部', icon: '🎮' },
  { key: 'character', name: 'Character', nameZh: '角色', icon: '🧑' },
  { key: 'scene', name: 'Scene', nameZh: '场景', icon: '🏔️' },
  { key: 'prop', name: 'Prop', nameZh: '道具', icon: '🛠️' },
  { key: 'vehicle', name: 'Vehicle', nameZh: '载具', icon: '🚗' },
  { key: 'animal', name: 'Animal', nameZh: '动物', icon: '🐾' },
  { key: 'nature', name: 'Nature', nameZh: '自然', icon: '🌿' },
  { key: 'architecture', name: 'Architecture', nameZh: '建筑', icon: '🏛️' },
];

const FORMAT_LABELS = {
  mp4: 'VIDEO',
  glb: 'GLB',
  ply: 'PLY',
  spz: 'SPZ',
  splat: 'SPLAT',
  obj: 'OBJ',
  stl: 'STL',
};

const FORMAT_ICONS = {
  mp4: '🎬',
  glb: '📦',
  ply: '💎',
  spz: '☁️',
  splat: '💫',
  obj: '📐',
  stl: '🔷',
};

export default {
  data() {
    return {
      models: [],
      loading: true,
      error: null,
      keyword: '',
      selectedCategory: 'all',
      page: 1,
      pageSize: 20,
      totalCount: 0,
      categories: CATEGORY_LIST,
    };
  },
  computed: {
    isZh() {
      return this.$i18n.locale === 'zh-Hans';
    },
    displayModels() {
      let list = [...this.models];
      if (this.selectedCategory !== 'all') {
        list = list.filter(m => m.category === this.selectedCategory);
      }
      if (this.keyword) {
        const kw = this.keyword.toLowerCase();
        list = list.filter(m =>
          (m.name && m.name.toLowerCase().includes(kw)) ||
          (m.name_zh && m.name_zh.toLowerCase().includes(kw))
        );
      }
      return list;
    },
  },
  onShow() {
    this.fetchData();
  },
  onPullDownRefresh() {
    this.page = 1;
    this.fetchData().then(() => {
      uni.stopPullDownRefresh();
    });
  },
  onReachBottom() {
    if (this.models.length >= this.totalCount) return;
    this.page += 1;
    this.loadMore();
  },
  methods: {
    async fetchData() {
      this.loading = true;
      this.error = null;
      this.page = 1;
      try {
        const res = await getModelList({ page: 1, pageSize: this.pageSize });
        this.models = (res.data || res) || [];
        this.totalCount = res.total || this.models.length;
      } catch (err) {
        console.error('加载模型失败', err);
        this.error = err.message || '加载失败';
      } finally {
        this.loading = false;
      }
    },
    async loadMore() {
      try {
        const res = await getModelList({ page: this.page, pageSize: this.pageSize });
        const newData = (res.data || res) || [];
        this.models = [...this.models, ...newData];
      } catch (err) {
        console.error('加载更多失败', err);
      }
    },
    onSearchInput(e) {
      this.keyword = e.detail.value || e.target.value || '';
    },
    onSearch() {
      // 前端搜索，无需重新请求
    },
    onCategoryChange(key) {
      this.selectedCategory = key;
    },
    goDetail(item) {
      uni.navigateTo({
        url: `/pages/gallery/detail?id=${item.id}`,
      });
    },
    getDisplayName(item) {
      if (this.isZh && item.name_zh) return item.name_zh;
      return item.name || item.display_name || '';
    },
    getCategoryLabel(catKey) {
      const cat = this.categories.find(c => c.key === catKey);
      if (!cat) return catKey || '';
      return this.isZh ? cat.nameZh : cat.name;
    },
    getFormatLabel(format) {
      return FORMAT_LABELS[format] || format || '';
    },
    getFormatIcon(format) {
      return FORMAT_ICONS[format] || '📦';
    },
  },
};
</script>

<style>
.page-gallery {
  background: #f5f7fa;
  min-height: 100vh;
  padding-bottom: 120rpx;
}

/* 搜索栏 */
.search-bar {
  padding: 20rpx 24rpx;
  background: #fff;
  position: sticky;
  top: 0;
  z-index: 100;
}

.search-input-wrap {
  display: flex;
  align-items: center;
  background: #f5f7fa;
  border-radius: 40rpx;
  padding: 12rpx 24rpx;
}

.search-icon {
  font-size: 28rpx;
  margin-right: 12rpx;
}

.search-input {
  flex: 1;
  font-size: 26rpx;
  height: 44rpx;
}

/* 分类 */
.category-scroll {
  background: #fff;
  border-bottom: 1rpx solid #f0f0f0;
  white-space: nowrap;
}

.category-list {
  display: flex;
  padding: 16rpx 16rpx;
  gap: 12rpx;
}

.category-item {
  display: flex;
  align-items: center;
  padding: 10rpx 24rpx;
  border-radius: 32rpx;
  background: #f5f7fa;
  font-size: 24rpx;
  white-space: nowrap;
  flex-shrink: 0;
}

.category-item.active {
  background: #007aff;
  color: #fff;
}

.cat-icon {
  font-size: 24rpx;
  margin-right: 6rpx;
}

.cat-label {
  font-size: 24rpx;
}

/* 模型网格 */
.model-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 20rpx;
  padding: 24rpx;
}

.model-card {
  background: #fff;
  border-radius: 20rpx;
  overflow: hidden;
  box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.06);
}

.card-thumb {
  width: 100%;
  height: 320rpx;
  background: #f0f2f5;
  position: relative;
  overflow: hidden;
}

.thumb-img {
  width: 100%;
  height: 100%;
}

.thumb-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
}

.thumb-icon {
  font-size: 80rpx;
}

.card-format-tag {
  position: absolute;
  top: 12rpx;
  right: 12rpx;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 20rpx;
  padding: 4rpx 14rpx;
  border-radius: 8rpx;
}

.card-body {
  padding: 16rpx 20rpx 20rpx;
}

.card-name {
  font-size: 26rpx;
  font-weight: 600;
  color: #1a1a2e;
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.card-category {
  font-size: 22rpx;
  color: #999;
  margin-top: 6rpx;
  display: block;
}

/* 加载/空状态 */
.loading-wrap,
.empty-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 120rpx 0;
}

.loading-text {
  font-size: 28rpx;
  color: #999;
}

.empty-icon {
  font-size: 80rpx;
  margin-bottom: 20rpx;
}

.empty-text {
  font-size: 28rpx;
  color: #999;
  margin-bottom: 24rpx;
}

.retry-btn {
  background: #007aff;
  color: #fff;
  font-size: 26rpx;
  padding: 12rpx 40rpx;
  border-radius: 32rpx;
}

.bottom-placeholder {
  height: 120rpx;
}
</style>
