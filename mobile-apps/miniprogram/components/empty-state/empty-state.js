Component({
  properties: {
    icon: {
      type: String,
      value: ''
    },
    title: {
      type: String,
      value: '暂无内容'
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
      value: '去创建'
    }
  },

  methods: {
    onAction() {
      this.triggerEvent('action');
    }
  }
});
