const config = require('../../utils/config');

Component({
  properties: {
    engines: {
      type: Array,
      value: config.AI_ENGINES
    },
    defaultEngine: {
      type: String,
      value: 'hunyuan3d'
    },
    defaultMode: {
      type: String,
      value: 'standard'
    }
  },

  data: {
    selectedEngine: '',
    selectedMode: ''
  },

  lifetimes: {
    attached() {
      this.setData({
        selectedEngine: this.properties.defaultEngine,
        selectedMode: this.properties.defaultMode
      });
    }
  },

  methods: {
    onSelectEngine(e) {
      const engine = e.currentTarget.dataset.engine;
      this.setData({ selectedEngine: engine, selectedMode: 'standard' });
      this._notify();
    },

    onSelectMode(e) {
      const mode = e.currentTarget.dataset.mode;
      this.setData({ selectedMode: mode });
      this._notify();
    },

    _notify() {
      this.triggerEvent('change', {
        engine: this.data.selectedEngine,
        mode: this.data.selectedMode
      });
    },

    /**
     * 获取当前选择
     */
    getSelection() {
      return {
        engine: this.data.selectedEngine,
        mode: this.data.selectedMode
      };
    }
  }
});
