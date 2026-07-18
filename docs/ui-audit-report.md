# 全面 UI 深度审计报告

## 本次修复清单（20项）

| # | 问题 | 类型 | 文件 |
|---|------|------|------|
| 1 | `formatLabel` 硬编码 SPZ → splat 格式错误显示 | 🔴 Bug | `model-card.js` |
| 2 | `_formatDate` 硬编码中文 → 英文模式显示"今天"、"昨天" | 🟡 i18n | `model-card.js` |
| 3 | "查看3D →" 硬编码 → 高斯溅射显示 "⚡ 极速" | 🟡 i18n | `model-card.js` |
| 4 | 快速预览无触觉反馈 → 增加 `vibrateShort` | 🟢 UX | `model-card.js` |
| 5 | 模型格式标签改用独立字段（spz→SPZ, splat→SPLAT） | 🟢 质量 | `model-card.js` |
| 6 | 提交按钮 `loading` + 文字"提交中"重叠 | 🟡 UX | `generate.wxml` |
| 7 | 上传区 upload-icon-bg 无样式 | 🟡 视觉 | `generate.wxss` |
| 8 | 分类标签不支持 i18n → 增加 `categories.*` 语言包 | 🟡 i18n | `gallery.js`, `lang/*.js` |
| 9 | 画廊模型列表无入场动画 → 逐项 fade-in | 🟢 UX | `gallery.wxml` |
| 10 | 首页无入场动画 → 4 区块分时 fade-in | 🟢 UX | `index.wxml` |
| 11 | 分类来源 `config.MODEL_CATEGORIES` 不存在 → 改用 CATEGORY_MAP | 🔴 数据 | `gallery.js` |
| 12 | 用户页无下拉刷新 | 🟢 UX | `user.json/js` |
| 13 | 任务页加载文字硬编码 → 改用 i18n | 🟡 i18n | `tasks.wxml` |
| 14 | 任务页加载中+pulse动画 | 🟢 UX | `tasks.wxss` |
| 15 | 分类切换时未刷新 i18n 标签 | 🟡 i18n | `gallery.js` onShow |
| 16 | 设置面板幕布关闭动画合拢时间优化 | 🟢 UX | `settings-panel.js` |
| 17 | 设置面板颜色从 theme.js 读取（非硬编码） | 🟢 质量 | `settings-panel.js` |
| 18 | 增加 `categories` 中英文翻译包 | 🟢 质量 | `lang/zh.js`, `lang/en.js` |
| 19 | 模型卡片查看文本高斯/普通动态切换 | 🟢 UX | `model-card.wxml` |
| 20 | 画廊 `totalCount.replace` 改为全局正则 | 🟢 质量 | `gallery.wxml` |
