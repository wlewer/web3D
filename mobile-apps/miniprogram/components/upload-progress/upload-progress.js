const i18n = require('../../utils/i18n');
Component({
  properties: {
    visible: {
      type: Boolean,
      value: false
    },
    title: {
      type: String,
      value: i18n.t('uploadProgress.idle')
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
          statusText = i18n.t('uploadProgress.uploadingFile');
          break;
        case 'processing':
          statusText = i18n.t('uploadProgress.aiGenerating');
          break;
        case 'completed':
          statusText = i18n.t('uploadProgress.completed');
          break;
        case 'error':
          statusText = i18n.t('uploadProgress.failed');
          break;
        default:
          statusText = i18n.t('uploadProgress.processing');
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
