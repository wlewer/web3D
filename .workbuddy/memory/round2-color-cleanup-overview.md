# 第二轮硬编码颜色全面清理报告

## 本轮完成内容

### 1. WXSS 残余硬编码颜色修复（16处 → 0）

| 文件 | 修复项 | 方案 |
|------|--------|------|
| `components/model-card.wxss` | 8 处格式徽章颜色 | 新增 `--color-warning-subtle` / `--color-info-subtle` / `--color-success-subtle` 等 6 个 CSS 变量，dark/light 各一套 |
| `pages/user/user.wxss` | logout-btn active 背景色 | `rgba(225,112,85,0.1)` → `var(--color-error-subtle)` |

### 2. JS 硬编码颜色统一（26处→统一引用）

**创建 `utils/color-map.js`** — 单一颜色数据中心，所有 JS 文件引用此模块：
- `config.js` MODEL_FORMATS 6 个颜色
- `generation.js` 10 个状态颜色 + 回退色
- `model.js` 回退色
- `model-card.js` FORMAT_STYLE 8 个颜色字段

### 3. app.js 原生 UI 颜色从主题派生

`syncThemeNative()` 改为从 `THEMES` 对象读取值，移除硬编码的 `themeMap`。保持唯一数据源。

### 4. app.json 初始颜色对齐

导航栏/tabBar 初始颜色精确匹配 dark-nebula 的值，减少启动时闪烁。

### 架构图

```
theme.js（CSS变量定义，唯一数据源）
  ├── app.wxss（CSS变量 → CSS自定义属性）
  │     └── 各页面 .wxss（通过 var(--color-*) 引用）
  │
  ├── app.js syncThemeNative（派生原生UI颜色）
  │
  └── color-map.js（JS端颜色常量）
        ├── config.js MODEL_FORMATS
        ├── generation.js 状态颜色
        ├── model.js 回退色
        └── model-card.js FORMAT_STYLE
```
