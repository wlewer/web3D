<script>
  export default {
    onLaunch: function() {
      console.log('App Launch')
      // 获取系统信息
      const systemInfo = uni.getSystemInfoSync();
      console.log('系统语言:', systemInfo.language);
    },
    onShow: function() {
      console.log('App Show')
    },
    onHide: function() {
      console.log('App Hide')
    }
  }
</script>

<style>
  /* 全局样式 */
  page {
    background-color: #f5f7fa;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }

  .container {
    padding: 24rpx;
  }

  /* 安全区域适配 */
  /* #ifdef APP-PLUS */
  .safe-area-top {
    padding-top: var(--status-bar-height);
  }
  /* #endif */
</style>
