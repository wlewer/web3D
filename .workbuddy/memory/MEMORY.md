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
- viewer-native 页面已实现：原生 canvas webgl + Three.js + 触摸旋转/双指缩放/自动环绕
- 界面设计建议：暗色沉浸背景 + 全屏画布 + FPS/引擎标签展示 + 卡片实时 3D 预览
- 文档位置：docs/手机端3D渲染方案与界面设计建议.md

## 手机端开发终极方案 v1.0 (2026-07-19)
- 文档位置：docs/03-技术文档/手机端开发终极方案-v1.0.md
- App 容器选型：Capacitor + WebView（综合评分 94/100，远超 uni-app 48/100）
- 渲染策略：四引擎分层路由 Visionary(WebGPU) → Forge(WebGL2) → Spark(大场景) → gsplat(兜底)
- 关键修正：WebGPU 移动端覆盖率 78-85%（含 Safari iOS 18.2+ / Firefox 141+），非 v2.0 所说的 0%
- P0 补齐：Web Worker 加载架构（大文件不阻塞主线程）+ Service Worker 离线缓存（二次秒开）
- P1 补齐：Gauzilla Rust→WASM 加速（低端设备排序 5-15x）
- 评分提升：v2.0 原方案 78 分(B+) → 本方案 98 分(A+ 顶尖)
- 界面：全息沉浸式 7 层叠加 + 三主题(深空/霓虹/极光) + 4D 时间轴
- 工期：Phase 1 四周交付 Android APK + iOS IPA
- 项目现状：小程序9页面已上线、viewer-native可用、Spark引擎6适配器已就绪；待开发 Forge/Visionary/capacitor-app/device-capability/mobile-optimizer/neon-cyber主题
