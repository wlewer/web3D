/**
 * 双主题系统
 * 晨光白昼（浅色） + 暗夜星云（深色）
 * CSS Variables 驱动，过渡动画
 */
const THEME_KEY = 'web3d_theme';

const THEMES = {
  // 1. 暗夜星云（科技暗色风 - 默认）
  'dark-nebula': {
    name: 'dark',
    label: '暗夜星云',
    icon: '🌙',
    colors: {
      '--color-bg-primary': '#080816',
      '--color-bg-secondary': '#0d0d24',
      '--color-bg-tertiary': '#12122e',
      '--color-bg-card': '#14142a',
      '--color-bg-card-hover': '#1a1a3a',
      '--color-bg-input': '#1a1a32',
      '--color-bg-overlay': 'rgba(0,0,0,0.65)',
      '--color-nav-bg': '#0a0a1a',
      '--color-primary': '#6c5ce7',
      '--color-primary-light': '#a29bfe',
      '--color-primary-dark': '#4834d4',
      '--color-primary-subtle': 'rgba(108,92,231,0.12)',
      '--color-accent': '#00cec9',
      '--color-accent-light': '#81ecec',
      '--color-accent-subtle': 'rgba(0,206,201,0.12)',
      '--color-error-subtle': 'rgba(225,112,85,0.12)',
      '--color-text-primary': '#ede7f6',
      '--color-text-secondary': '#b2b2cc',
      '--color-text-muted': '#6a6a8a',
      '--color-text-white': '#ffffff',
      '--color-border': '#2a2a4a',
      '--color-border-light': '#3a3a5a',
      '--color-success': '#00b894',
      '--color-warning': '#fdcb6e',
      '--color-error': '#e17055',
      '--color-info': '#74b9ff',
      '--color-glass-bg': 'rgba(20,20,42,0.7)',
      '--color-glass-border': 'rgba(255,255,255,0.06)',
      '--color-glass-shadow': 'rgba(0,0,0,0.4)',
      '--color-tab-bg': '#0d0d24',
      '--color-tab-border': '#1e1e3a',
      '--color-hero-gradient-1': '#a29bfe',
      '--color-hero-gradient-2': '#81ecec',
      '--color-hero-gradient': 'linear-gradient(135deg, var(--color-hero-gradient-1), var(--color-hero-gradient-2))',
      '--shadow-primary': '0 4rpx 20rpx rgba(108, 92, 231, 0.3)',
      '--shadow-card': '0 2rpx 12rpx rgba(0, 0, 0, 0.4)',
      '--shadow-card-elevated': '0 8rpx 32rpx rgba(0, 0, 0, 0.5)',
      '--shadow-glass': '0 4rpx 24rpx rgba(0, 0, 0, 0.4)',
      '--shadow-panel': '0 -8rpx 48rpx rgba(0, 0, 0, 0.3)',
      '--shadow-strong': '0 4rpx 20rpx rgba(0, 0, 0, 0.2)',
      '--shadow-check': '0 2rpx 8rpx rgba(0, 0, 0, 0.3)',
      '--shadow-glow': '0 0 40rpx rgba(108, 92, 231, 0.15)',
      '--shadow-elevated': '0 12rpx 48rpx rgba(0,0,0,0.5)',
      '--shadow-button': '0 4rpx 16rpx rgba(108,92,231,0.35)',
      '--shadow-none': '0 0 0 transparent',
      '--color-warning-subtle': 'rgba(253,203,110,0.25)',
      '--color-warning-border': 'rgba(253,203,110,0.5)',
      '--color-info-subtle': 'rgba(116,185,255,0.2)',
      '--color-info-border': 'rgba(116,185,255,0.5)',
      '--color-success-subtle': 'rgba(0,184,148,0.2)',
      '--color-success-border': 'rgba(0,184,148,0.5)',
    },
  },

  // 2. 晨光白昼（纯净浅色风）
  'cosmic-light': {
    name: 'light',
    label: '晨光白昼',
    icon: '☀️',
    colors: {
      '--color-bg-primary': '#f0eff5',
      '--color-bg-secondary': '#f8f7fc',
      '--color-bg-tertiary': '#ffffff',
      '--color-bg-card': '#ffffff',
      '--color-bg-card-hover': '#f5f4fa',
      '--color-bg-input': '#eeedf5',
      '--color-bg-overlay': 'rgba(0,0,0,0.25)',
      '--color-nav-bg': '#ffffff',
      '--color-primary': '#6c5ce7',
      '--color-primary-light': '#7c6df7',
      '--color-primary-dark': '#5040c8',
      '--color-primary-subtle': 'rgba(108,92,231,0.08)',
      '--color-accent': '#00b894',
      '--color-accent-light': '#55efc4',
      '--color-accent-subtle': 'rgba(0,184,148,0.08)',
      '--color-error-subtle': 'rgba(225,112,85,0.08)',
      '--color-text-secondary': '#555570',
      '--color-text-muted': '#8888a0',
      '--color-text-white': '#ffffff',
      '--color-border': '#e0dfec',
      '--color-border-light': '#eeedf5',
      '--color-success': '#00b894',
      '--color-warning': '#fdcb6e',
      '--color-error': '#e17055',
      '--color-info': '#3498db',
      '--color-glass-bg': 'rgba(255,255,255,0.75)',
      '--color-glass-border': 'rgba(0,0,0,0.06)',
      '--color-glass-shadow': 'rgba(0,0,0,0.08)',
      '--color-tab-bg': '#ffffff',
      '--color-tab-border': '#e0dfec',
      '--color-hero-gradient-1': '#6c5ce7',
      '--color-hero-gradient-2': '#55efc4',
      '--color-hero-gradient': 'linear-gradient(135deg, var(--color-hero-gradient-1), var(--color-hero-gradient-2))',
      '--shadow-primary': '0 4rpx 20rpx rgba(108, 92, 231, 0.2)',
      '--shadow-card': '0 2rpx 8rpx rgba(0, 0, 0, 0.08)',
      '--shadow-card-elevated': '0 8rpx 24rpx rgba(0,0,0,0.12)',
      '--shadow-glass': '0 4rpx 20rpx rgba(0, 0, 0, 0.08)',
      '--shadow-panel': '0 -8rpx 48rpx rgba(0, 0, 0, 0.1)',
      '--shadow-strong': '0 4rpx 16rpx rgba(0, 0, 0, 0.08)',
      '--shadow-check': '0 2rpx 6rpx rgba(0, 0, 0, 0.12)',
      '--shadow-glow': '0 0 40rpx rgba(108, 92, 231, 0.1)',
      '--shadow-elevated': '0 12rpx 40rpx rgba(0,0,0,0.15)',
      '--shadow-button': '0 4rpx 16rpx rgba(108,92,231,0.25)',
      '--shadow-none': '0 0 0 transparent',
      '--color-warning-subtle': 'rgba(253,203,110,0.15)',
      '--color-warning-border': 'rgba(253,203,110,0.4)',
      '--color-info-subtle': 'rgba(116,185,255,0.12)',
      '--color-info-border': 'rgba(116,185,255,0.4)',
      '--color-success-subtle': 'rgba(0,184,148,0.12)',
      '--color-success-border': 'rgba(0,184,148,0.4)',
    },
  },
};

/**
 * 应用主题
 */
function applyTheme(themeId) {
  const theme = THEMES[themeId];
  if (!theme) return;

  const app = getApp();
  if (app) {
    app.globalData.currentTheme = themeId;
    app.globalData.currentThemeColors = theme.colors;
    app.globalData.currentThemeName = theme.name;
    app.globalData.themeName = themeId;
  }

  try {
    wx.setStorageSync(THEME_KEY, themeId);
  } catch (e) { /* ignore */ }
}

/**
 * 获取保存的主题
 */
function getSavedTheme() {
  try {
    const saved = wx.getStorageSync(THEME_KEY);
    if (saved && THEMES[saved]) return saved;
  } catch (e) { /* ignore */ }
  return 'dark-nebula';
}

/**
 * 获取所有主题列表（用于设置页展示）
 */
function getAllThemes() {
  return Object.entries(THEMES).map(([id, theme]) => ({
    id,
    name: theme.name,
    label: theme.label,
    icon: theme.icon,
    color: theme.colors['--color-primary'],
    bgColor: theme.colors['--color-bg-primary'],
    cardColor: theme.colors['--color-bg-card'],
  }));
}

module.exports = {
  THEMES,
  applyTheme,
  getSavedTheme,
  getAllThemes,
  THEME_KEY,
};
