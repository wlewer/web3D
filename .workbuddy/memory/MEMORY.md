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

## 后台(Admin)真实结构 — 重要
- 真实后台是 **React + TypeScript + Ant Design 应用**，不是纯 HTML。源码在 `src/web-frontend/src/admin/`（`App.tsx`/`index.tsx` 入口，`.tsx` 组件）。
- 切勿把 `backend/static/admin/dashboard.html`、`src/web-frontend/public/admin/dashboard.html` 当真实后台——它们只是**入口壳/占位**，本地 backend 版除仪表盘外全是"功能开发中"占位。
- 真实菜单树（AdminLayout.tsx）：仪表盘 / 用户管理(用户列表) / 模型管理(模型列表+模型审核[3]) / 模板管理(导航菜单+模板列表+官网模板) / 租户管理(租户列表) / AI生成实验(3D生成+3D官方模型+Threepipe+SuperSplat) / 系统设置(7项: API密钥/服务端点/Gallery布局/SuperSplat抓取/模型转换工具/流式加载测试/数据库字典)。
- 关键组件：UserList / ModelList(5统计卡+5筛选+13列含拖拽排序/列自定义) / TenantList / 模板三页 / ModelConvertPage(格式转换工具) / GenerationPage(7模式+react-three-fiber预览) / DashboardPage(4统计+轮播配置+活动表)。
- 本地 dev 服务器在 5173(Vite)；backend 8000。
- 高保真原型已对齐真实组件布局，文件：`docs/后台界面-真实还原高保真原型.html`。

## 界面设计偏好（后台/管理界面高保真）
- **不要默认在每个页面顶部堆"统计卡 / 概览卡"**：用户明确反感这种套路化设计（原话"怎么老设计有统计了呢，不要这些"）。
- 若需传达状态/数量，用更轻量的方式：列表项角标、分类卡片上的小 pill（如「待配置 1/4」）、内联可关闭提示 banner。
- 仅在用户明确要求时才加统计/概览卡。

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
- 项目现状：小程序9页面已上线、viewer-native可用、Spark引擎6适配器已就绪；capacitor-app探针已落地（画廊+engine-core复用项目技术+流式加载+多格式离线渲染），待真机验证后推进 Forge/Visionary/device-capability/mobile-optimizer/neon-cyber主题

## capacitor-app 探针项目（手机端 App）— Windows 踩坑
- **位置已迁移（2026-08-11）**：`mobile-apps/capacitor-app/`（从根 `capacitor-app/` 迁至统一规范目录 `mobile-apps/`，与 `miniprogram` 并列）。根 `package.json` workspaces 已改 `["src/web-frontend","mobile-apps/capacitor-app"]`。
- appId=com.web3d.viewer；配置用 `capacitor.config.json`（非 .ts，因 Win 装 TS 失败）。
- **致命坑：`npx cap sync android` 在 Windows 上因 genie-safe-delete 的 trash 操作失败而中断**（删旧 assets/public 后不复制新文件）。可靠替代：`mkdir -p android/app/src/main/assets/public && cp -r www/. android/app/src/main/assets/public/` 手动镜像（Capacitor copy 本质即此）。
- 同样 trash bug 使 `npm install -D typescript` 失败 → 故本项目放弃 .ts 配置，纯 JSON。
- **monorepo 依赖链接坑**：根 `D:\HBuilderProjects\web3D` 是 npm workspaces，`@capacitor/*` 被 hoist 到根 `node_modules`。若 app 级 `mobile-apps/capacitor-app/node_modules/@capacitor/` 被「规整依赖」误删成空目录，Gradle 报 `Could not resolve project :capacitor-android ... No variants exist`。修复：手动在 `mobile-apps/capacitor-app/node_modules/@capacitor/` 下 `ln -s ../../../../node_modules/@capacitor/{android,core,ios,splash-screen,cli}`。根 node_modules 完好对业务零影响，仅影响打包。
- **gradle 构建锁坑（2026-08-11 解决）**：`C:\Users\boston\.gradle` 被外部进程/Defender 独占，`.lck` 锁无法 `takeown`/删除（无管理员权限），`gradlew` 与直接调 gradle 二进制均失败（native-platform.dll 初始化失败）。**可靠解法**：`$env:GRADLE_USER_HOME="D:\HBuilderProjects\web3D\.gradle-home"`，直接调已解压的 gradle 二进制 `C:\Users\boston\.gradle\wrapper\dists\gradle-8.14.3-all\<hash>\gradle-8.14.3\bin\gradle.bat assembleDebug --no-daemon` → BUILD SUCCESSFUL。已把 `.gradle-home/` 加入根 `.gitignore`。
- **现状**：画廊首页已重构为顶部滑动分类标签（全部/流式加载/3DGS点云/网格模型）+ 流式横滑区。内置 13 个离线模型：5 个流式（four-models/dino-skeleton/raccoon/ferrari-race/fireplace，JSON+WebP格式）+ 5 个 PLY（butterfly/burger/penguin/robot-head/dessert）+ 3 个网格 Demo。流式模型用 `viewer.html?content=meta.json&webgl=1&noanim=1` 加载（noanim=干净查看器，剥离模型自带动画），PLY 用 `spark-viewer.html`，网格用 `mesh-viewer.html`。
- 引擎复用：showcase 页面的引擎（EngineManager + Spark/Threepipe/Aholo/Iframe 6 适配器）**可以复用但需适配**：iframe 同源策略、模型文件本地化、CDN 依赖离线化、后端 API 本地 mock 是主要挑战。手机端当前用 engine-core.js（手动移植版）做 GPU 检测+格式路由。

## 公共前端 i18n 架构（官网中英文切换）— 重要
- 双 locale 文件：`src/web-frontend/src/i18n/zh-CN.ts` 与 `en-US.ts`；`export type Translations = typeof zhCN`，**类型由 zh-CN 自动推导** → 在 zh-CN 加分区/键后 en-US 必须对称补，否则 TS 报类型错。
- 公共前端用 React hook：`const { t, language, setLanguage } = useTranslation()`；`t` 为 `Translations`，`language` 为 `'zh-CN' | 'en-US'`。
- **非组件模块**（纯 .ts 工具/引擎类，如 `ModelLoader.ts`）不能用 hook，改用非 hook 访问器 `getT()`（`import { getT } from '<rel>/i18n'`，返回 `Translations`）；类方法内直接 `getT().viewer.xxx`。
- 增键规范：每个 UI 串加进对应分区（如 `footer`/`viewer`/`week2`/`showcase`/`gallery`/`annotationEditor`），zh/en 同步；Vite(oxc) **不做类型检查**，漏键只在运行时变 `undefined`，务必脚本核对两份 locale 都含该键。
- 数据驱动文案（导航菜单/模型名/分类/布局/环绕预设）走后端或本地数据双语字段（`label.zh/en`、`name/nameEn`、`titleZh/titleEn` 等），前端按 `language` 取，不写死在组件里。
- 导航菜单走后端 `nav-menus` API，前端 `App.tsx getLabel` 已按 `language` 取 `label.zh/en`；后台 `NavMenuManagement.tsx` 有「英文名称」字段可运营维护。
- 后台(admin) 有**独立** locale 系统（`src/admin/core/providers/locales/`），与公共前端 i18n 不互通；`src/editor/**` 页面构建器属后台，接 admin i18n，不应接公共 `useTranslation`。
- 验证手段：`curl -s -o /dev/null -w "%{http_code}" http://localhost:5173/<file>` → 200 编译通过，500 为 oxc 转换/解析错误。
