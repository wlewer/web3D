<template>
  <view class="page-home">
    <!-- 顶部导航栏 -->
    <view class="nav-bar">
      <text class="nav-title">{{ $t('app.name') }}</text>
      <text class="nav-slogan">{{ $t('app.slogan') }}</text>
    </view>

    <!-- 轮播区域 -->
    <view class="section">
      <swiper
        class="hero-swiper"
        :autoplay="true"
        :interval="4000"
        :circular="true"
        indicator-dots
        indicator-color="rgba(255,255,255,0.5)"
        indicator-active-color="#ffffff"
      >
        <swiper-item v-for="(item, idx) in homepageModels" :key="item.id || idx">
          <view class="hero-card" :style="{ background: item.colorHex || '#4A90D9' }">
            <view class="hero-content">
              <text class="hero-icon">{{ item.icon || '🎮' }}</text>
              <text class="hero-name">{{ getDisplayName(item) }}</text>
              <text class="hero-desc">{{ item.description || '' }}</text>
              <view class="hero-btn" @click="goDetail(item)">
                <text class="hero-btn-text">{{ $t('home.viewDetail') }}</text>
              </view>
            </view>
          </view>
        </swiper-item>
      </swiper>
    </view>

    <!-- 模型格式分类快捷入口 -->
    <view class="section">
      <view class="section-header">
        <text class="section-title">{{ $t('home.viewGallery') }}</text>
      </view>
      <view class="format-grid">
        <view
          v-for="fmt in formatList"
          :key="fmt.key"
          class="format-item"
          @click="goGallery(fmt.key)"
        >
          <text class="format-icon">{{ fmt.icon }}</text>
          <text class="format-label">{{ fmt.label }}</text>
        </view>
      </view>
    </view>

    <!-- 底部 TabBar 占位 -->
    <view class="bottom-placeholder"></view>
  </view>
</template>

<script>
import { getHomepageModels, getHomepageSettings } from '../../api/model.js';

export default {
  data() {
    return {
      homepageModels: [],
      loading: true,
      error: null,
      formatList: [
        { key: 'all', icon: '🎮', label: '全部' },
        { key: 'glb', icon: '📦', label: 'GLB' },
        { key: 'spz', icon: '☁️', label: 'SPZ' },
        { key: 'ply', icon: '💎', label: 'PLY' },
        { key: 'mp4', icon: '🎬', icon: '视频' },
      ],
    };
  },
  computed: {
    isZh() {
      return this.$i18n.locale === 'zh-Hans';
    },
  },
  onShow() {
    this.fetchData();
  },
  onPullDownRefresh() {
    this.fetchData().then(() => {
      uni.stopPullDownRefresh();
    });
  },
  methods: {
    async fetchData() {
      this.loading = true;
      this.error = null;
      try {
        const res = await getHomepageModels();
        if (res && res.data) {
          this.homepageModels = res.data;
        } else if (Array.isArray(res)) {
          this.homepageModels = res;
        }
      } catch (err) {
        console.error('首页数据加载失败', err);
        this.error = err.message || '加载失败';
      } finally {
        this.loading = false;
      }
    },
    getDisplayName(item) {
      if (this.isZh && item.display_name) return item.display_name;
      if (item.name_zh) return item.name_zh;
      return item.name || item.display_name || '';
    },
    goDetail(item) {
      uni.navigateTo({
        url: `/pages/gallery/detail?id=${item.id}`,
      });
    },
    goGallery(category) {
      uni.switchTab({
        url: '/pages/gallery/gallery',
      });
    },
  },
};
</script>

<style>
.page-home {
  background: #f5f7fa;
  min-height: 100vh;
}

.nav-bar {
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  padding: 60rpx 32rpx 40rpx;
  color: #fff;
}

.nav-title {
  font-size: 40rpx;
  font-weight: bold;
  display: block;
}

.nav-slogan {
  font-size: 24rpx;
  opacity: 0.85;
  margin-top: 8rpx;
  display: block;
}

.section {
  padding: 24rpx 32rpx;
}

.section-header {
  margin-bottom: 20rpx;
}

.section-title {
  font-size: 32rpx;
  font-weight: 600;
  color: #1a1a2e;
}

/* 轮播 */
.hero-swiper {
  height: 400rpx;
  border-radius: 24rpx;
  overflow: hidden;
}

.hero-card {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 24rpx;
}

.hero-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40rpx;
}

.hero-icon {
  font-size: 80rpx;
  margin-bottom: 20rpx;
}

.hero-name {
  font-size: 36rpx;
  font-weight: bold;
  color: #fff;
  margin-bottom: 12rpx;
}

.hero-desc {
  font-size: 24rpx;
  color: rgba(255, 255, 255, 0.85);
  text-align: center;
  margin-bottom: 24rpx;
  max-width: 500rpx;
}

.hero-btn {
  background: rgba(255, 255, 255, 0.25);
  border: 2rpx solid rgba(255, 255, 255, 0.5);
  border-radius: 40rpx;
  padding: 12rpx 40rpx;
}

.hero-btn-text {
  color: #fff;
  font-size: 26rpx;
}

/* 格式分类网格 */
.format-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 20rpx;
}

.format-item {
  background: #fff;
  border-radius: 20rpx;
  padding: 28rpx 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.06);
}

.format-icon {
  font-size: 48rpx;
  margin-bottom: 8rpx;
}

.format-label {
  font-size: 22rpx;
  color: #666;
}

.bottom-placeholder {
  height: 120rpx;
}
</style>
