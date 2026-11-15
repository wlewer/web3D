const i18n = require('../../utils/i18n');
Component({
  properties: {
    icon: {
      type: String,
      value: ''
    },
    title: {
      type: String,
      value: i18n.t('emptyState.noContent')
    },
    description: {
      type: String,
      value: ''
    },
    showAction: {
      type: Boolean,
      value: false
    },
    actionText: {
      type: String,
      value: i18n.t('emptyState.goCreate')
    }
  },

  methods: {
    onAction() {
      this.triggerEvent('action');
    }
  }
});
