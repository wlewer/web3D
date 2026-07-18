# 主题覆盖与语言切换修复概述

## 问题 1：主题未完全覆盖 UI 元素

### 根源
**`app.js` 从未调用 `applyTheme()`**。在 `onLaunch` 中只执行了 `getSavedTheme()` 获取保存的主题 ID，然后设置 `themeName` 到 globalData，但从未调用 `applyTheme()`。而 `page-i18n.js` 中获取 `themeClass` 的代码为 `app?.globalData?.currentThemeName || 'dark'`，由于 `currentThemeName` 仅在 `applyTheme()` 中设置，所以始终为 `undefined`，导致所有页面的 `themeClass` 都回退到 `'dark'`。

### 修复
- `app.js`: 导入 `applyTheme`，在 `onLaunch` 中 `getSavedTheme()` 后调用 `applyTheme(savedTheme)`
- 确保 `globalData.currentThemeName` 在启动时正确初始化

### 还有约 53 处硬编码颜色
扫描发现全部页面和组件中共有约 53 处硬编码颜色值，批量替换为 CSS 变量：
- `color: #fff` × 16 处 → `var(--color-text-white)`
- `rgba(108,92,231,...)` 阴影 × 9 处 → `var(--shadow-primary)`/`var(--shadow-glow)`
- `rgba(0,0,0,..)` 阴影 × 6 处 → 主题阴影变量
- `#333`（tasks页暗色下不可见） → `var(--color-text-primary)`
- `#00ff88`（webgl页） → `var(--color-accent)`
- 新增 7 个阴影 CSS 变量，dark/light 分别配置

## 问题 2：语言切换后无法再次点击

### 分析
多种潜在因素综合导致：
1. **`syncI18n()` 未同步 `lang` field** → 页面 `lang` 数据与组件 `currentLang` 状态不一致
2. **`settings-panel.js` 重复调用 `currentPage.updateI18n()`** → `page-i18n.js` listener 已处理，造成冗余触发
3. **`page-i18n.js` `onShow` 仅检测 `themeName` 变更** → 遗漏 `themeClass` 变更检测
4. **`i18n.onChange` listener 未同步 theme 状态** → 语言切换时 themeClass 可能过时

### 修复
- `user.js` `syncI18n()` 增加 `lang`、`themeName`、`themeClass` 同步
- `settings-panel.js` 移除重复的 `currentPage.updateI18n()` 调用
- `page-i18n.js` `onShow` 增加 `themeClass` 变更检测
- `page-i18n.js` `i18n.onChange` listener 同步 `themeName` + `themeClass`

## 修改的文件

| 文件 | 变更 |
|------|------|
| `miniprogram/app.js` | ✅ 导入+调用 `applyTheme()` 修复初始化 |
| `miniprogram/utils/theme.js` | ✅ 新增 7 个阴影 CSS 变量（dark/light） |
| `miniprogram/utils/page-i18n.js` | ✅ 增强 themeClass 同步逻辑 |
| `miniprogram/pages/user/user.js` | ✅ `syncI18n()` 增加 lang/theme 同步 |
| `miniprogram/components/settings-panel/settings-panel.js` | ✅ 移除重复 updateI18n 调用 |
| `miniprogram/**/*.wxss`（13 个文件） | ✅ 硬编码颜色 → CSS 变量 |
