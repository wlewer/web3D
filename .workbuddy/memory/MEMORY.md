## 主题系统关键约定
- 每个页面的根 view 必须加 `wrap-theme-{{themeClass}}`
- 每个页面的根 CSS 规则必须设 `background: var(--color-bg-primary)` 
- `page` 元素默认背景为暗色，wrapper 不设背景会透出
- wx:if/wx:elif/wx:else 分支如果各自是顶层 view，每个都要加 themeClass，或用一个外层 view 包裹
- 所有颜色引用自 `theme.js`（CSS）和 `color-map.js`（JS）

## 手机端 3D 渲染架构
- 小程序端主要渲染方式：web-view 嵌入后端 supersplat-viewer / mesh-viewer
- 格式路由：SPZ/PLY/SPLAT → PlayCanvas/Spark；GLB/GLTF/OBJ/STL → Three.js
- 设备三级分级：high (Spark+LOD) / medium (PlayCanvas) / low (iframe 兜底)
- viewer-native 页面为实验性原生 WebGL，尚未加载真实模型
- 界面设计建议：暗色沉浸背景 + 全屏画布 + FPS/引擎标签展示 + 卡片实时 3D 预览
- 文档位置：docs/手机端3D渲染方案与界面设计建议.md
