# PlayCanvas 官方仓库比对与增强实施计划

> 分析版本：v2.0 | 分析日期：2026-05-31
> 分析范围：`D:\HBuilderProjects\web3D\src\` 下的四个官方仓库 + 现有前后端代码

---

## 第一章：现有能力全景

### 1.1 后端现有能力（Python FastAPI）

| 能力域 | 现有实现 | 状态 |
|--------|---------|------|
| **格式上传** | glb/gltf/ply/spz/obj/fbx/stl/splat | ✅ 完整 |
| **格式转换-PLY→SOG/SPZ/GLB** | 通过 splat-transform CLI 调用 | ✅ |
| **流式渲染数据生成** | auto模式 → meta.json + .webp | ✅ |
| **LOD多级生成** | `build-lod` API | ✅ |
| **SuperSplat CDN下载** | 从 cloudfront CDN 拉取 | ✅ |
| **AI 3D生成** | 混元3D/TripoSR/SF3D/InstantMesh | ✅ |
| **模型优化管线** | 分析+减面+纹理压缩+缩略图 | ✅ |
| **静态文件服务** | supersplat-viewer/ /static-models/ | ✅ |
| **多租户隔离** | tenant_id + 中间件 | ✅ |
| **任务持久化** | Redis/Memory TaskStore | ✅ |
| **❌splat-transform 库直接集成** | 目前仅 CLI 调用，无 Python 绑定 | ⚠️ 待增强 |
| **❌SOG超压缩输出** | 仅 CLI 调用，无后端 API 直接支持 | ⚠️ 待增强 |
| **❌体素碰撞生成** | 尚未集成 | ❌ 缺失 |
| **❌GLB KHR扩展写入** | 尚未集成 | ❌ 缺失 |

### 1.2 前端现有能力（React + Three.js + Spark.js）

| 能力域 | 现有实现 | 状态 |
|--------|---------|------|
| **3DGS卡片展示** | UniversalGaussianCardV3 → Base3DViewer → Spark.js | ✅ |
| **流式展示(iframe)** | GalleryStreamCard → supersplat-viewer | ✅ |
| **支持格式** | spz/splat/ply/glb/gltf/stl/obj | ✅ |
| **Orbit相机** | OrbitControls | ✅ |
| **Fly相机** | FlyControls(WASD) + 点击飞行 | ✅ |
| **Walk相机** | 新增工具栏支持 | ✅ |
| **5种环绕模式** | OrbitController + presets | ✅ |
| **智能居中** | SmartCenteringEngine | ✅ |
| **场景装饰** | 粒子/展示台/标签 | ✅ |
| **模型缓存** | GlobalModelCache LRU-30 | ✅ |
| **LOD自适应** | LODSelector 设备+距离 | ✅ |
| **性能监控** | PerformanceMonitor FPS | ✅ |
| **渐变加载** | ProgressiveLoader | ✅ |
| **❌WebGPU渲染** | 仅 WebGL (Spark.js) | ❌ 缺失 |
| **❌后处理特效(Bloom/调色)** | 无 | ❌ 缺失 |
| **❌碰撞检测** | 无 (Walk模式无碰撞) | ❌ 缺失 |
| **❌惰性渲染(性能优化)** | 持续渲染 | ❌ 缺失 |
| **❌WebXR AR/VR** | 无 | ❌ 缺失 |
| **❌3D标注系统** | 无 | ❌ 缺失 |
| **❌视频导出** | 无 | ❌ 缺失 |

---

## 第二章：深度模块比对（官方 vs 现有）

### 2.1 splat-transform 深度比对

#### 格式读取器

| 官方模块 | 官方文件 | 现有能力 | 差距 | 建议 |
|---------|---------|---------|------|------|
| **read-ply.ts** | readers/read-ply.ts | 后端支持PLY上传 | ✅ 已有 | 可直接用 splat-transform 库替换 |
| **read-sog.ts** | readers/read-sog.ts | 无直接读取 | ⚠️ 后端尚未解析SOG | 需要集成 |
| **read-spz.ts** | readers/read-spz.ts | 前端支持SPZ展示 | ✅ 前端解析，后端无 | 后端可增加SPZ解析 |
| **read-ksplat.ts** | readers/read-ksplat.ts | 不支持 | ❌ 新格式支持 | P2任务 |
| **read-lcc.ts** | readers/read-lcc.ts | 不支持 | ❌ 新格式支持 | P2任务 |

#### 格式写入器

| 官方模块 | 官方文件 | 现有能力 | 差距 | 建议 |
|---------|---------|---------|------|------|
| **write-sog.ts** | writers/write-sog.ts | CLI调用支持 | ⚠️ 非API集成 | P0: 后端API直接调用 |
| **write-lod.ts** | writers/write-lod.ts | 后端build-lod API | ⚠️ CLI包装 | P0: 优化为库直接调用 |
| **write-glb.ts** | writers/write-glb.ts | 不支持KHR扩展 | ❌ 缺失 | P1: 添加GLB高斯标准格式输出 |
| **write-html.ts** | writers/write-html.ts | 不支持 | ❌ 缺失 | P1: 生成自包含HTML查看器 |
| **write-image.ts** | writers/write-image.ts | 无WebP渲染输出 | ❌ 缺失 | P1: GPU渲染为图片 |
| **write-voxel.ts** | writers/write-voxel.ts | 不支持 | ❌ 缺失 | P2: 碰撞检测体素 |
| **write-compressed-ply.ts** | writers/write-compressed-ply.ts | CLI支持 | ⚠️ 非API | P1: 后端API |

#### 核心处理引擎

| 官方模块 | 官方文件 | 现有能力 | 差距 | 建议 |
|---------|---------|---------|------|------|
| **data-table.ts** | data-table/data-table.ts | 无DataTable概念 | ❌ 缺失 | P1: 后端增加DataTable数据模型 |
| **decimate.ts(47KB)** | data-table/decimate.ts | 无渐进式简化 | ❌ 缺失 | P1: 嵌入简化能力 |
| **process.ts(24KB)** | process.ts | 无链式处理引擎 | ❌ 缺失 | P1: 构建处理管线 |
| **gpu-splat-rasterizer** | gpu/gpu-splat-rasterizer.ts | 前端Spark.js渲染 | ⚠️ 引擎不同 | P2: 参考其光栅化算法 |
| **sparse-octree.ts(40KB)** | writers/sparse-octree.ts | 不支持 | ❌ 缺失 | P2: 体素八叉树 |
| **marching-cubes.ts(67KB)** | mesh/marching-cubes.ts | 不支持 | ❌ 缺失 | P2: 体素→网格 |

### 2.2 supersplat-viewer 深度比对（前端价值最大）

#### 渲染管线

| 官方模块 | 官方文件 | 现有(V3)能力 | 差距 | 建议 |
|---------|---------|-------------|------|------|
| **CameraFrame后处理** | viewer.ts ~L100-200 | ❌ 无后处理 | **高** | P0: 在V3中实现Bloom/调色 |
| **惰性渲染** | viewer.ts `autoRender=false` | 持续渲染 | **高** | P0: 实现相机变化检测渲染 |
| **WebGPU回退机制** | index.ts `createGraphicsDevice` | 仅WebGL | **高** | P0: Base3DViewer增加WebGPU |
| **内存预算控制** | viewer.ts `calculateBudget` | 无 | **中** | P1: 自适应Splat数量 |
| **径向排序优化** | viewer.ts `radialSorting` | 无 | **中** | P1: 旋转时优化排序 |

#### 相机系统

| 官方模块 | 官方文件 | 现有(V3)能力 | 差距 | 建议 |
|---------|---------|-------------|------|------|
| **OrbitController** | camera-manager.ts | ✅ 有OrbitControls | 基本对齐 | 微调 |
| **FlyController** | camera-manager.ts | ✅ FlyControls+点击飞 | 基本对齐 | 微调 |
| **WalkController** | camera-manager.ts | ✅ 工具栏支持 | ⚠️ 无碰撞 | P0: 加碰撞检测 |
| **AnimController** | camera-manager.ts | ❌ 无 | **中** | P2: 动画路径 |
| **NavCursor** | nav-cursor.ts | ❌ 无 | **中** | P1: 导航光标指示器 |

#### 碰撞系统

| 官方模块 | 官方文件 | 现有能力 | 差距 | 建议 |
|---------|---------|---------|------|------|
| **MeshCollision** | collision/MeshCollision.ts | ❌ 无 | **高** | P1: GLB网格碰撞 |
| **VoxelCollision** | collision/VoxelCollision.ts | ❌ 无 | **高** | P2: 体素碰撞 |
| **碰撞查询(射线/球体)** | collision/Collision.ts | ❌ 无 | **高** | P1: 实现交互查询 |

#### 交互系统

| 官方模块 | 官方文件 | 现有能力 | 差距 | 建议 |
|---------|---------|---------|------|------|
| **Picker(3D拾取)** | picker.ts (29KB) | Raycaster | ⚠️ 有限 | P1: 增强拾取精度 |
| **UI工具栏** | ui.ts (29KB) | 部分有 | ⚠️ 不完整 | P1: 参考UI布局 |
| **Annotations** | annotations.ts | ❌ 无 | **中** | P2: 3D标注系统 |
| **XR支持** | xr.ts | ❌ 无 | **中** | P2: WebXR接入 |
| **Debug面板** | debug/debug-panel.ts | ❌ 无 | **低** | P2: 调试工具 |

### 2.3 supersplat 深度比对（编辑器价值）

| 官方模块 | 官方文件 | 现有能力 | 差距 | 建议 |
|---------|---------|---------|------|------|
| **选择工具(7种)** | tools/ | ❌ 无 | **高** | P0: 框选+笔刷 |
| **变换工具** | tools/move/rotate/scale | ❌ 无 | **高** | P1: 移动/旋转/缩放Splat |
| **颜色面板** | color-panel.ts | ❌ 无 | **中** | P1: 色调/饱和度调整 |
| **数据面板** | data-panel.ts | ❌ 无 | **中** | P1: Splat属性查看 |
| **编辑历史** | edit-history.ts | ❌ 无 | **高** | P1: 撤销/重做 |
| **序列化导出** | splat-serialize.ts | ❌ 无编辑器 | **高** | P2: 编辑器导出 |
| **GPU选择计算** | data-processor/intersect.ts | ❌ 无 | **高** | P1: GPU加速选择 |
| **直方图** | histogram.ts | ❌ 无 | **低** | P2: 数据分布 |

### 2.4 editor 深度比对（资产管理价值）

| 官方模块 | 官方文件 | 现有能力 | 差距 | 建议 |
|---------|---------|---------|------|------|
| **资产管理CRUD** | editor/assets/ | ✅ 有models CRUD | 基本对齐 | 微调 |
| **GSplat组件化** | inspector/components/gsplat.ts | ❌ 无组件化 | **中** | P1: 属性面板 |
| **拖放创建GSplat** | viewport/viewport-drop-gsplat.ts | ❌ 无 | **中** | P2: 视口拖放 |
| **上传管道** | assets/assets-upload.ts | ✅ 有上传 | 基本对齐 | 可扩展格式 |
| **实时协作** | realtime/ (ShareDB+OT) | ❌ 无 | **低** | 远期 |
| **观察者模式** | @playcanvas/observer | ❌ 无 | **中** | P2: 响应式数据 |

---

## 第三章：差距分类汇总

### 🔴 高优先级差距（当前体验瓶颈）

| # | 差距 | 影响 | 来源 |
|---|------|------|------|
| G1 | **V3无后处理特效** | 渲染视觉效果平淡 | supersplat-viewer CameraFrame |
| G2 | **V3无WebGPU渲染** | 性能上限低 | supersplat-viewer WebGPU |
| G3 | **V3无惰性渲染** | GPU持续满载 | supersplat-viewer autoRender=false |
| G4 | **Walk模式无碰撞** | 穿模体验差 | supersplat-viewer collision/ |
| G5 | **无GPU选择工具** | 无法编辑Splat | supersplat tools/selection |
| G6 | **后端无splat-transform库集成** | 格式转换依赖CLI | splat-transform |
| G7 | **Gallery页加载慢(大PLY)** | 用户等待时间长 | 整体设计 |

### 🟡 中优先级差距（功能完善）

| # | 差距 | 影响 | 来源 |
|---|------|------|------|
| G8 | **无内存预算控制** | 低端设备卡顿 | supersplat-viewer budget |
| G9 | **无径向排序优化** | 旋转帧率低 | supersplat-viewer radialSorting |
| G10 | **无导航光标** | 交互反馈弱 | supersplat-viewer nav-cursor |
| G11 | **无3D拾取增强** | 点击不精确 | supersplat-viewer picker.ts |
| G12 | **无需撤销/重做** | 编辑不可逆 | supersplat edit-history |
| G13 | **无SOG超压缩API** | 传输体积大 | splat-transform write-sog |
| G14 | **无GLB KHR扩展输出** | 标准格式缺失 | splat-transform write-glb |
| G15 | **无自包含HTML查看器** | 分享不便 | splat-transform write-html |

### 🟢 低优先级差距（体验增强）

| # | 差距 | 影响 | 来源 |
|---|------|------|------|
| G16 | **无视频导出** | 无法录制动效 | supersplat render.ts |
| G17 | **无WebXR** | 无法AR/VR展示 | supersplat-viewer xr.ts |
| G18 | **无标注系统** | 无法标记热点 | supersplat-viewer annotations |
| G19 | **无体素碰撞** | 物理交互受限 | splat-transform write-voxel |
| G20 | **无动画路径** | 缺少自动漫游 | supersplat-viewer AnimController |
| G21 | **无响应式数据** | 状态管理复杂 | editor @playcanvas/observer |

---

## 第四章：可执行优先级任务

### 🥇 P0 任务（当前迭代，1-3天）

| ID | 任务 | 目标文件 | 官方参考 | 实施说明 |
|----|------|---------|---------|---------|
| **P0-1** | **V3集成惰性渲染** | `Base3DViewer.tsx` | `supersplat-viewer/viewer.ts` | 将 `autoRender = false` + 相机变化检测接入 animate() 循环。仅当相机/投影变化时渲染。4秒无交互后停止强制渲染。预计减GPU负载50%+ |
| **P0-2** | **V3增加后处理特效** | `Base3DViewer.tsx` | `supersplat-viewer CameraFrame` | 在Base3DViewer中实现：Bloom(泛光)、Sharpen(锐化)、ColorGrading(色调)、Vignette(暗角)。使用Three.js EffectComposer + UnrealBloomPass + ShaderPass |
| **P0-3** | **Walk模式碰撞检测** | `Base3DViewer.tsx` + `WalkController.ts` | `supersplat-viewer/collision/MeshCollision.ts` | 在Walk模式下实现射线碰撞检测。从模型包围盒生成简易碰撞网格。防止Walk模式穿模 |
| **P0-4** | **后端集成splat-transform库** | `backend/services/splat_service.py` | `splat-transform/src/lib/` | 创建Python子进程调用 Node.js splat-transform API。封装格式读取、SOG写入、LOD生成、GLB(KHR)写入为后端统一服务 |
| **P0-5** | **Gallery加载速度优化** | `GalleryPage.tsx` | `supersplat-viewer` 惰性渲染 | 实现：1) 不可见卡片暂停渲染 2) IntersectionObserver延迟加载 3) 卡片渐进式show |

### 🥈 P1 任务（下个迭代，1-2周）

| ID | 任务 | 目标文件 | 官方参考 | 实施说明 |
|----|------|---------|---------|---------|
| **P1-1** | **V3增加WebGPU渲染** | `Base3DViewer.tsx` | `supersplat-viewer/index.ts` | 检测WebGPU支持，可选WebGPU渲染后端。使用Three.js WebGPURenderer，自动回退WebGL |
| **P1-2** | **内存预算控制** | `Base3DViewer.tsx` | `supersplat-viewer/viewer.ts calculateBudget` | 根据设备内存/GPU能力自动控制最大Splat数量。移动端1M，桌面端4M |
| **P1-3** | **径向排序优化** | `Base3DViewer.tsx animate()` | `supersplat-viewer viewer.ts radialSorting` | 相机旋转时降低排序频率，静止时高质量排序。平衡旋转流畅度与静态画质 |
| **P1-4** | **导航光标系统** | `Base3DViewer.tsx` + CSS | `supersplat-viewer/nav-cursor.ts` | 鼠标悬浮显示模式指示光标：Orbit=旋转图标，Fly=十字准星，Walk=行走箭头 |
| **P1-5** | **3D拾取增强** | `Base3DViewer.tsx` | `supersplat-viewer/picker.ts` | 增强raycaster：包围球+包围盒混合检测，增加点击标记动画(辐射波纹)，支持SplatMesh无三角面拾取 |
| **P1-6** | **后端SOG超压缩API** | `backend/api/v1/model_convert.py` | `splat-transform/write-sog.ts` | 新增 `POST /api/v1/models/{id}/compress-to-sog` API，直接调用splat-transform生成SOG文件，返回WebP纹理+SH量化数据 |
| **P1-7** | **后端GLB(KHR扩展)输出** | `backend/services/splat_service.py` | `splat-transform/write-glb.ts` | 新增GLB输出(KHR_gaussian_splatting扩展)，为标准3D格式提供高斯渲染支持 |
| **P1-8** | **前端Splat框选工具** | `src/components/3d/tools/` | `supersplat/tools/rect-selection/` | 在V3中实现矩形框选+笔刷选择，使用GPU或CPU计算选中Splat，高亮显示选中区域 |
| **P1-9** | **颜色/色调调整面板** | `src/components/3d/panels/` | `supersplat/color-panel.ts` | 实现Splat颜色调整UI：色相偏移、饱和度、亮度、对比度滑块，实时更新Splat颜色 |

### 🥉 P2 任务（远期规划，1个月+）

| ID | 任务 | 目标文件 | 官方参考 | 实施说明 |
|----|------|---------|---------|---------|
| **P2-1** | **自包含HTML查看器导出** | `backend/api/v1/models/{id}/export-html` | `splat-transform/write-html.ts` | 生成自包含HTML查看器，内嵌supersplat-viewer打包产物，支持一键下载/分享 |
| **P2-2** | **WebXR AR/VR支持** | `Base3DViewer.tsx` | `supersplat-viewer/xr.ts` | 集成Three.js WebXR Manager，支持AR放置模型、VR沉浸式查看 |
| **P2-3** | **3D标注系统** | `src/components/3d/annotations/` | `supersplat-viewer/annotations.ts` | 在3D场景中添加标注点：标签、描述、链接，叠加到V3组件上 |
| **P2-4** | **变换工具(移动/旋转/缩放)** | `src/components/3d/tools/transform/` | `supersplat/tools/move-tool.ts` | 在V3中实现Gizmo操控器，支持选中Splat的移动/旋转/缩放，带undo/redo |
| **P2-5** | **体素碰撞生成** | `backend/api/v1/models/{id}/generate-collision` | `splat-transform/write-voxel.ts` | 从PLY生成稀疏体素八叉树碰撞网格，供前端Walk模式/游戏物理使用 |
| **P2-6** | **视频导出** | `backend/api/v1/models/{id}/render-video` | `supersplat/render.ts` | 自动环绕旋转渲染为MP4/WebM视频，支持透明背景 |
| **P2-7** | **撤销/重做系统** | `src/components/3d/edit-history.ts` | `supersplat/edit-history.ts` | 命令模式实现，支持Splat选择/变换/颜色调整的撤销/重做 |
| **P2-8** | **动画路径(自动漫游)** | `src/components/3d/orbits/AnimController.ts` | `supersplat-viewer/camera-manager.ts` | 预设路径动画，用于自动展示/展厅模式，支持路径编辑 |

---

## 第五章：实施路线图

```
迭代1 (1-3天)    迭代2 (4-10天)      迭代3 (11-30天)
══════════════    ══════════════      ═══════════════

P0-1 惰性渲染     P1-1 WebGPU         P2-1 HTML导出
P0-2 后处理       P1-2 内存预算       P2-2 WebXR
P0-3 Walk碰撞     P1-3 径向排序       P2-3 标注系统
P0-4 后端库集成    P1-4 导航光标       P2-4 变换工具
P0-5 Gallery加速   P1-5 拾取增强       P2-5 体素碰撞
                   P1-6 SOG超压缩      P2-6 视频导出
                   P1-7 GLB KHR        P2-7 撤销重做
                   P1-8 框选工具       P2-8 动画路径
                   P1-9 颜色面板
```

---

## 第六章：关键文件地图

### 6.1 待修改的前端文件

| 文件 | 涉及任务 |
|------|---------|
| `src/components/3d/Base3DViewer.tsx` | P0-1, P0-2, P0-3, P1-1, P1-2, P1-3, P1-4, P1-5 |
| `src/components/3d/UniversalGaussianCardV3.tsx` | 透传新props |
| `src/components/3d/UniversalGaussianCardV3.css` | 后处理/光标样式 |
| `src/pages/Gallery/GalleryPage.tsx` | P0-5 |
| `src/pages/Gallery/GalleryPage.css` | 卡片布局 |
| `src/components/3d/tools/*.ts` (新建) | P1-8, P2-4 |
| `src/components/3d/panels/*.ts` (新建) | P1-9 |
| `src/components/3d/edit-history.ts` (新建) | P2-7 |
| `src/components/3d/annotations/*.ts` (新建) | P2-3 |

### 6.2 待修改的后端文件

| 文件 | 涉及任务 |
|------|---------|
| `backend/services/splat_service.py` | P0-4, P1-6, P1-7, P2-1, P2-5 |
| `backend/api/v1/model_convert.py` | P0-4, P1-6 |
| `backend/api/v1/models.py` | P1-7, P2-1 |
| `backend/schemas/model.py` | 新API Schema |

### 6.3 官方可复用的参考文件

| 任务 | 官方参考文件 | 路径 |
|------|-------------|------|
| 惰性渲染 | `viewer.ts` autoRender | `supersplat-viewer/src/viewer.ts` |
| 后处理 | `CameraFrame` | `supersplat-viewer/src/viewer.ts` |
| 碰撞 | `MeshCollision.ts` | `supersplat-viewer/src/collision/MeshCollision.ts` |
| WebGPU | `createGraphicsDevice` | `supersplat-viewer/src/index.ts` |
| 预算控制 | `calculateBudget` | `supersplat-viewer/src/viewer.ts` |
| 径向排序 | `radialSorting` | `supersplat-viewer/src/viewer.ts` |
| 导航光标 | `nav-cursor.ts` | `supersplat-viewer/src/nav-cursor.ts` |
| 拾取 | `picker.ts` | `supersplat-viewer/src/picker.ts` |
| SOG写入 | `write-sog.ts` | `splat-transform/src/lib/writers/write-sog.ts` |
| GLB KHR | `write-glb.ts` | `splat-transform/src/lib/writers/write-glb.ts` |
| HTML导出 | `write-html.ts` | `splat-transform/src/lib/writers/write-html.ts` |
| 体素 | `write-voxel.ts` | `splat-transform/src/lib/writers/write-voxel.ts` |
| 框选 | `rect-selection` | `supersplat/src/tools/rect-selection/` |
| 颜色 | `color-panel.ts` | `supersplat/src/color-panel.ts` |
| 历史 | `edit-history.ts` | `supersplat/src/edit-history.ts` |
| 序列化 | `splat-serialize.ts` | `supersplat/src/splat-serialize.ts` |
| XR | `xr.ts` | `supersplat-viewer/src/xr.ts` |
| 标注 | `annotations.ts` | `supersplat-viewer/src/annotations.ts` |
| 动画路径 | `camera-manager.ts` | `supersplat-viewer/src/camera-manager.ts` |
| 视频导出 | `render.ts` | `supersplat/src/render.ts` |

---

## 第七章：依赖更新计划

```json
{
  "前端 (web-frontend/package.json)": {
    "新增依赖": [
      { "包名": "three", "说明": "已有 ^0.180.0，用于EffectComposer后处理" },
      { "包名": "postprocessing", "版本": "^6.36.0", "说明": "后处理特效库(Bloom/色调)" },
      { "包名": "@playcanvas/supersplat-viewer", "版本": "^1.26.0", "说明": "已有，保持更新" }
    ]
  },
  "后端 (backend/requirements.txt)": {
    "新增": [
      { "包名": "nodejs-bin", "说明": "确保Node.js环境，用于调用splat-transform" }
    ]
  }
}
```

---

## 附录：官方源码关键参考点速查

### A. supersplat-viewer 惰性渲染核心代码（viewer.ts）

```typescript
// 参考位置: ~L120-180
app.autoRender = false;  // 关闭自动渲染

// 相机变化时触发渲染
camera.on('set:position', () => render());
camera.on('set:projection', () => render());

// 首次加载后4秒持续渲染
let renderTimer: number;
const startRenderTimer = () => {
  clearTimeout(renderTimer);
  render();
  renderTimer = setTimeout(stopRenderTimer, 4000);
};
```

### B. splat-transform SOG写入管线（write-sog.ts）

```
DataTable → SH量化(K-Means) → WebP纹理压缩 → 稀疏八叉树 → SOG文件
                                                      ↓
                                            meta.json + .webp纹理
```

### C. supersplat-viewer 碰撞系统接口（Collision.ts）

```typescript
interface Collision {
  queryRay(ray: Ray): RayHitResult | null;
  querySphere(sphere: Sphere): SphereHitResult[];
  queryCapsule(capsule: Capsule): CapsuleHitResult[];
  querySurfaceNormal(point: Vec3): Vec3;
  isFreeAt(point: Vec3, radius: number): boolean;
}
```
