Component({
  properties: {
    visible: {
      type: Boolean,
      value: false
    },
    title: {
      type: String,
      value: '上传中...'
    },
    progress: {
      type: Number,
      value: 0
    },
    status: {
      type: String,
      value: 'uploading' // uploading | processing | completed | error
    },
    showCancel: {
      type: Boolean,
      value: true
    },
    showOverlay: {
      type: Boolean,
      value: false
    }
  },

  data: {
    statusText: ''
  },

  observers: {
    'status, progress'(status, progress) {
      let statusText = '';
      switch (status) {
        case 'uploading':
          statusText = '正在上传文件...';
          break;
        case 'processing':
          statusText = 'AI正在生成3D模型...';
          break;
        case 'completed':
          statusText = '生成完成！';
          break;
        case 'error':
          statusText = '上传失败，请重试';
          break;
        default:
          statusText = '处理中...';
      }
      this.setData({ statusText });
    }
  },

  methods: {
    onCancel() {
      this.triggerEvent('cancel');
    }
  }
});
