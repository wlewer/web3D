<template>
  <view class="page-detail">
    <!-- 顶部导航 -->
    <view class="detail-nav">
      <view class="nav-back" @click="goBack">←</view>
      <text class="nav-title">{{ $t('gallery.detail') }}</text>
      <view class="nav-placeholder"></view>
    </view>

    <!-- 加载中 -->
    <view class="loading-wrap" v-if="loading">
      <text class="loading-text">{{ $t('model.loading') }}</text>
    </view>

    <!-- 错误 -->
    <view class="error-wrap" v-else-if="error">
      <text class="error-text">{{ error }}</text>
      <view class="retry-btn" @click="fetchData">
        <text>{{ $t('home.retry') }}</text>
      </view>
    </view>

    <!-- 内容 -->
    <scroll-view class="detail-scroll" scroll-y v-else-if="model">
      <!-- 3D 预览区域（占位） -->
      <view class="preview-area" :style="{ background: model.color_hex || '#667eea' }">
        <text class="preview-icon">{{ getFormatIcon(model.format) }}</text>
        <text class="preview-tip">{{ isZh ? '点击预览 3D 模型' : 'Tap to preview 3D model' }}</text>
      </view>

      <!-- 信息区 -->
      <view class="info-section">
        <view class="info-header">
          <text class="model-name">{{ getDisplayName(model) }}</text>
          <view class="format-tag">{{ getFormatLabel(model.format) }}</view>
        </view>

        <text class="model-desc" v-if="model.description">
          {{ model.description }}
        </text>

        <!-- 分类标签 -->
        <view class="category-tags" v-if="model.category">
          <view class="cat-tag">{{ getCategoryLabel(model.category) }}</view>
        </view>

        <!-- 标签 -->
        <view class="tag-list" v-if="model.tags && model.tags.length > 0">
          <view v-for="(tag, idx) in model.tags" :key="idx" class="tag-item">
            {{ tag }}
          </view>
        </view>

        <!-- 文件信息 -->
        <view class="file-info" v-if="model.file_size">
          <text class="file-label">{{ isZh ? '文件大小：' : 'File size: ' }}</text>
          <text class="file-value">{{ formatFileSize(model.file_size) }}</text>
        </view>
      </view>
    </scroll-view>
  </view>
</template>

<script>
import { getModelDetail } from '../../api/model.js';

export default {
  data() {
    return {
      model: null,
      loading: true,
      error: null,
    };
  },
  computed: {
    isZh() {
      return this.$i18n.locale === 'zh-Hans';
    },
  },
  onLoad(options) {
    if (options.id) {
      this.fetchData(options.id);
    }
  },
  methods: {
    async fetchData(id) {
      this.loading = true;
      this.error = null;
      try {
        const data = await getModelDetail(id || this.$route?.query?.id);
        this.model = data;
      } catch (err) {
        console.error('加载模型详情失败', err);
        this.error = err.message || this.$t('error.unknown');
      } finally {
        this.loading = false;
      }
    },
    getDisplayName(item) {
      if (this.isZh && item.display_name) return item.display_name;
      if (this.isZh && item.name_zh) return item.name_zh;
      return item.name || item.display_name || '';
    },
    getFormatLabel(format) {
      const labels = {
        mp4: this.$t('gallery.format.video'),
        glb: 'GLB',
        ply: 'PLY',
        spz: 'SPZ',
        splat: this.$t('gallery.format.splat'),
        obj: 'OBJ',
        stl: 'STL',
      };
      return labels[format] || format || '';
    },
    getFormatIcon(format) {
      const icons = {
        mp4: '🎬',
        glb: '📦',
        ply: '💎',
        spz: '☁️',
        splat: '💫',
        obj: '📐',
        stl: '🔷',
      };
      return icons[format] || '📦';
    },
    getCategoryLabel(catKey) {
      const labels = {
        character: this.isZh ? '角色' : 'Character',
        scene: this.isZh ? '场景' : 'Scene',
        prop: this.isZh ? '道具' : 'Prop',
        vehicle: this.isZh ? '载具' : 'Vehicle',
        animal: this.isZh ? '动物' : 'Animal',
        nature: this.isZh ? '自然' : 'Nature',
        architecture: this.isZh ? '建筑' : 'Architecture',
      };
      return labels[catKey] || catKey || '';
    },
    formatFileSize(bytes) {
      if (!bytes) return '';
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
      return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    },
    goBack() {
      uni.navigateBack();
    },
  },
};
</script>

<style>
.page-detail {
  background: #f5f7fa;
  min-height: 100vh;
}

/* 导航栏 */
.detail-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 60rpx 32rpx 20rpx;
  background: #fff;
  position: sticky;
  top: 0;
  z-index: 100;
}

.nav-back {
  font-size: 36rpx;
  color: #007aff;
  width: 60rpx;
}

.nav-title {
  font-size: 32rpx;
  font-weight: 600;
  color: #1a1a2e;
  flex: 1;
  text-align: center;
}

.nav-placeholder {
  width: 60rpx;
}

/* 预览区域 */
.preview-area {
  width: 100%;
  height: 500rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.preview-icon {
  font-size: 120rpx;
  margin-bottom: 20rpx;
}

.preview-tip {
  font-size: 24rpx;
  color: rgba(255, 255, 255, 0.8);
}

/* 信息区 */
.detail-scroll {
  height: calc(100vh - 100rpx);
}

.info-section {
  padding: 32rpx;
}

.info-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20rpx;
}

.model-name {
  font-size: 36rpx;
  font-weight: bold;
  color: #1a1a2e;
  flex: 1;
}

.format-tag {
  background: #007aff;
  color: #fff;
  font-size: 20rpx;
  padding: 6rpx 16rpx;
  border-radius: 8rpx;
  flex-shrink: 0;
  margin-left: 16rpx;
}

.model-desc {
  font-size: 26rpx;
  color: #666;
  line-height: 1.6;
  display: block;
  margin-bottom: 24rpx;
}

/* 分类标签 */
.category-tags {
  margin-bottom: 20rpx;
}

.cat-tag {
  display: inline-block;
  background: #f0f5ff;
  color: #007aff;
  font-size: 22rpx;
  padding: 8rpx 20rpx;
  border-radius: 8rpx;
}

/* 标签列表 */
.tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 12rpx;
  margin-bottom: 24rpx;
}

.tag-item {
  background: #f5f7fa;
  color: #666;
  font-size: 22rpx;
  padding: 8rpx 16rpx;
  border-radius: 8rpx;
}

/* 文件信息 */
.file-info {
  display: flex;
  align-items: center;
  padding: 20rpx 0;
  border-top: 1rpx solid #f0f0f0;
}

.file-label {
  font-size: 24rpx;
  color: #999;
}

.file-value {
  font-size: 24rpx;
  color: #333;
  margin-left: 8rpx;
}

/* 加载/错误 */
.loading-wrap,
.error-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 200rpx 0;
}

.loading-text {
  font-size: 28rpx;
  color: #999;
}

.error-text {
  font-size: 28rpx;
  color: #e74c3c;
  margin-bottom: 24rpx;
}

.retry-btn {
  background: #007aff;
  color: #fff;
  font-size: 26rpx;
  padding: 12rpx 40rpx;
  border-radius: 32rpx;
}
</style>
