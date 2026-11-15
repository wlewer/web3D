/**
 * AI 生成服务 - 对接 FastAPI /api/v1/generation
 */
const http = require('../utils/request');
const { COLORS } = require('../utils/color-map');

const generationService = {

  /**
   * 提交 AI 3D 生成任务（通用接口）
   * @param {string} filePath - 本地文件路径
   * @param {string} engine - 引擎名称: hunyuan3d/triposr/sf3d/instantmesh
   * @param {string} mode - 模式: standard/fast
   * @param {Function} onProgress - 上传进度回调
   * @returns {Promise<Object>} { uid, status, ... }
   */
  submitGeneration(filePath, engine = 'hunyuan3d', mode = 'standard', onProgress = null) {
    let url;
    switch (engine) {
      case 'triposr':
        url = '/generation/triposr/upload';
        break;
      case 'sf3d':
        url = '/generation/sf3d/upload';
        break;
      case 'instantmesh':
        url = '/generation/instantmesh/upload';
        break;
      case 'hunyuan3d':
      default:
        url = '/generation/upload';
        break;
    }

    return http.upload(url, filePath, {
      engine: engine,
      mode: mode
    }, 'image', onProgress);
  },

  /**
   * 查询生成任务状态
   * @param {string} uid - 任务唯一ID
   * @returns {Promise<Object>} { status, progress, result_url, ... }
   */
  getTaskStatus(uid) {
    return http.get(`/generation/status/${uid}`);
  },

  /**
   * 获取生成结果下载地址
   * @param {string} uid
   * @returns {Promise<Object>} { download_url, format, file_size, ... }
   */
  getDownloadUrl(uid) {
    return http.get(`/generation/download/${uid}`);
  },

  /**
   * 轮询任务状态直到完成
   * @param {string} uid - 任务ID
   * @param {Object} options
   * @param {number} options.interval - 轮询间隔（毫秒，默认3000）
   * @param {number} options.timeout - 超时时间（毫秒，默认600000=10分钟）
   * @param {Function} options.onProgress - 进度回调 ({ status, progress })
   * @returns {Promise<Object>} 最终结果
   */
  pollTaskStatus(uid, options = {}) {
    const {
      interval = 3000,
      timeout = 600000,
      onProgress = null
    } = options;

    const startTime = Date.now();

    return new Promise((resolve, reject) => {
      const poll = async () => {
        try {
          const res = await this.getTaskStatus(uid);
          const task = res.data;

          if (onProgress) {
            onProgress({
              status: task.status,
              progress: task.progress || 0
            });
          }

          switch (task.status) {
            case 'completed':
            case 'done':
            case 'success':
              resolve(task);
              break;

            case 'failed':
            case 'error':
              reject(new Error(task.error || task.message || '生成失败'));
              break;

            case 'processing':
            case 'pending':
            case 'queued':
              if (Date.now() - startTime > timeout) {
                reject(new Error('任务超时，请稍后查看'));
              } else {
                setTimeout(poll, interval);
              }
              break;

            default:
              setTimeout(poll, interval);
          }
        } catch (err) {
          reject(err);
        }
      };

      poll();
    });
  },

  /**
   * 状态文本映射
   * @param {string} status
   * @returns {string}
   */
  getStatusText(status) {
    const map = {
      pending: '排队中',
      queued: '排队中',
      processing: '生成中',
      completed: '已完成',
      done: '已完成',
      success: '已完成',
      failed: '失败',
      error: '失败',
      partial: '部分完成'
    };
    return map[status] || status || '未知';
  },

  /**
   * 状态对应的图标/颜色
   * @param {string} status
   * @returns {{icon: string, color: string}}
   */
  getStatusStyle(status) {
    const map = {
      pending: { icon: 'time', color: COLORS.status.pending },
      queued: { icon: 'time', color: COLORS.status.queued },
      processing: { icon: 'loading', color: COLORS.status.processing },
      completed: { icon: 'check-circle', color: COLORS.status.completed },
      done: { icon: 'check-circle', color: COLORS.status.done },
      success: { icon: 'check-circle', color: COLORS.status.success },
      failed: { icon: 'close-circle', color: COLORS.status.failed },
      error: { icon: 'close-circle', color: COLORS.status.error },
      partial: { icon: 'info-circle', color: COLORS.status.partial }
    };
    return map[status] || { icon: 'info-circle', color: COLORS.fallback };
  }
};

module.exports = generationService;
