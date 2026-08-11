const generationService = require('../../services/generation');
const config = require('../../utils/config');
const i18n = require('../../utils/i18n');
const pageI18n = require('../../utils/page-i18n');

Page(pageI18n.decorate({
  data: {
    selectedImage: '',
    currentEngine: 'hunyuan3d',
    currentMode: 'standard',
    currentEngineName: '腾讯混元3D',
    currentModeName: '标准版',
    submitting: false,
    uploadVisible: false,
    uploadTitle: '上传中...',
    uploadProgress: 0,
    uploadStatus: 'uploading',
    uploadTask: null,
    i18n: {}
  },

  onLoad(options) {
    this.syncI18n();
  },

  onShow() {
    this.syncI18n();
  },

  updateI18n() {
    this.syncI18n();
  },

  syncI18n() {
    const app = getApp();
    const lang = i18n.getLang();
    this.setData({
      i18n: {
        generate: {
          title: i18n.t('generate.title'),
          selectEngine: i18n.t('generate.selectEngine'),
        },
        common: {
          loading: i18n.t('common.loading'),
        }
      },
      isZH: lang === 'zh',
    });
  },

  takePhoto() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['camera'],
      sizeType: ['compressed'],
      success: (res) => {
        this.setData({ selectedImage: res.tempFiles[0].tempFilePath });
      },
      fail: (err) => {
        if (err.errMsg.includes('cancel')) return;
        wx.showToast({ title: '拍照失败', icon: 'none' });
      }
    });
  },

  chooseImage() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album'],
      sizeType: ['compressed'],
      success: (res) => {
        this.setData({ selectedImage: res.tempFiles[0].tempFilePath });
      },
      fail: (err) => {
        if (err.errMsg.includes('cancel')) return;
        wx.showToast({ title: '选择失败', icon: 'none' });
      }
    });
  },

  clearImage() {
    this.setData({ selectedImage: '' });
  },

  onEngineChange(e) {
    const { engine, mode } = e.detail;
    const engineConfig = config.AI_ENGINES.find(item => item.id === engine) || {};

    this.setData({
      currentEngine: engine,
      currentMode: mode,
      currentEngineName: engineConfig.name || engine,
      currentModeName: (engineConfig.modesLabel || {})[mode] || mode
    });
  },

  async submitGeneration() {
    if (!this.data.selectedImage) {
      wx.showToast({ title: '请先选择图片', icon: 'none' });
      return;
    }

    // 客户端文件校验
    const allowedExts = ['.jpg','.jpeg','.png','.webp'];
    const imagePath = this.data.selectedImage.toLowerCase();
    const isValidExt = allowedExts.some(ext => imagePath.endsWith(ext));
    if (!isValidExt) {
      wx.showToast({ title: '仅支持 JPG/PNG/WebP 格式', icon: 'none' });
      return;
    }

    if (this.data.submitting) return;
    this.setData({ submitting: true });

    this.setData({
      uploadVisible: true,
      uploadTitle: '上传中...',
      uploadProgress: 0,
      uploadStatus: 'uploading'
    });

    try {
      const res = await generationService.submitGeneration(
        this.data.selectedImage,
        this.data.currentEngine,
        this.data.currentMode,
        (progress) => {
          // 节流：每 5% 或关键节点（0/100）才更新
          const last = this.data.uploadProgress;
          if (Math.abs(progress - last) >= 5 || progress === 0 || progress === 100) {
            this.setData({ uploadProgress: progress });
          }
        }
      );

      const uid = res.data?.uid || res.data?.task_id;
      this.setData({
        uploadStatus: 'processing',
        uploadTitle: 'AI 生成中...',
        uploadProgress: 100
      });

      const result = await generationService.pollTaskStatus(uid, {
        interval: 3000,
        timeout: 600000,
        onProgress: ({ status, progress }) => {
          this.setData({
            uploadStatus: status,
            uploadTitle: generationService.getStatusText(status),
            uploadProgress: progress || this.data.uploadProgress
          });
        }
      });

      this.setData({
        uploadStatus: 'completed',
        uploadTitle: '生成完成！',
        uploading: false,
        submitting: false,
        selectedImage: ''
      });

      this._successTimer = setTimeout(() => {
        this.setData({ uploadVisible: false });

        wx.showModal({
          title: '生成完成',
          content: '3D模型已经生成，是否立即查看？',
          confirmText: '查看',
          cancelText: '稍后',
          success: (modalRes) => {
            if (modalRes.confirm) {
              wx.switchTab({ url: '/pages/tasks/tasks' });
            }
          }
        });
      }, 1500);

    } catch (err) {
      console.error('[生成] 失败', err);

      this.setData({
        uploadStatus: 'error',
        uploadTitle: '生成失败',
        submitting: false
      });

      wx.showToast({
        title: err.message || '生成失败，请重试',
        icon: 'none',
        duration: 3000
      });

      this._errorTimer = setTimeout(() => {
        this.setData({ uploadVisible: false });
      }, 2000);
      this._pollAbort = { aborted: true }; // 中断后台轮询
    }
  },

  /** 页面隐藏/销毁时清除所有定时器，防止对销毁页面 setData */
  onHide() {
    if (this._successTimer) clearTimeout(this._successTimer);
    if (this._errorTimer) clearTimeout(this._errorTimer);
    if (this._pollAbort) this._pollAbort.aborted = true;
  },

  onCancelUpload() {
    if (this.data.uploadTask) {
      this.data.uploadTask.abort();
    }
    this.setData({
      uploadVisible: false,
      submitting: false
    });
  },

  goTasks() {
    wx.switchTab({ url: '/pages/tasks/tasks' });
  }
}, 'generate.title'));
