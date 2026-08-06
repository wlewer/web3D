# Showcase 双引擎渲染模块——最终可执行方案 v9.0

> 单一完整文件，吸收 v3.0~v8.0+补丁 全部内容
> 本文件是唯一有效方案，其他版本全部作废
> 日期：2026-06-28

---

## 卷一：商业级技术指标（来自 v4.0）

### 1.1 加载速度提升目标

| 格式 | 当前水平 | 双引擎目标 | 关键手段 |
|------|---------|-----------|---------|
| .ply | 5-15s 全量下载 | 0.5s 首帧+渐进 | PagedSplats 流式 |
| .spz | 3-8s 全量下载 | 0.5s 首帧+渐进 | PagedSplats 流式 |
| .sog | 2-5s(iframe) | 1s 首帧 | Aholo 原生加载 |
| .RAD | 新格式 | < 0.5s | PagedSplats 原生 |
| .glb | 1-3s | 0.5s | Three.js DRACO 解码 |
| .obj | 2-5s | 0.8s | Three.js OBJLoader |
| .stl | 1-3s | 0.5s | Three.js STLLoader |

### 1.2 渲染帧率与内存

| 设备 | 场景 | 当前 FPS | 目标 FPS | 关键手段 |
|------|------|---------|---------|---------|
| 桌面高端 | 500万 | 45 | 60 | Spark + 后处理 |
| 桌面中端 | 500万 | 25 | 50 | Aholo Chunk-LOD |
| 移动旗舰 | 500万 | 15 | 35 | Spark 注视点+LoD |
| 移动低端 | 100万 | 12 | 30 | Aholo 极限模式 |

内存标准：500万 splat < 500MB（当前 1.2GB）

### 1.3 7 大类 32 项硬指标

```
Category 1 加载（5项）：首屏<1.5s / 渐进首帧<0.5s / 全量<5s / 无黑屏 / 海报过渡
Category 2 渲染（4项）：桌面60fps / 移动30fps / WebGL自动恢复 / 帧同步锁
Category 3 内存（4项）：500万<500MB / 卸载即释放 / LRU缓存 / 显存回收
Category 4 视觉（4项）：bloom / tone mapping / vignette / HDR环境
Category 5 格式（5项）：.ply/.spz/.RAD/.sog/.lcc / .glb/.obj/.stl / 纹理 / 自动检测
Category 6 交互（5项）：触摸旋转/缩放/双击聚焦 / 键盘 / 引擎切换<500ms
Category 7 移动（5项）：微信兼容 / 低端降级 / 离线缓存 / 用量提示 / Service Worker
```

---

## 卷二：零风险架构（来自 v3.0）

### 2.1 物理隔离原则

```
src/web-frontend/src/showcase/       ← 全新独立模块
  ├── ShowcaseApp.tsx                ← 独立入口
  ├── engine/                        ← SparkAdapter + AholoAdapter + EngineManager
  ├── components/                    ← 全新组件（不引用旧组件）
  ├── hooks/                         ← 全新 Hook
  ├── store/                         ← Zustand（engine/template/camera/viewer）
  ├── types/                         ← 独立类型，零 any
  ├── config/                        ← 预设配置
  ├── utils/                         ← 工具函数
  └── __tests__/                     ← 测试

✅ 允许引用：
  react / three / @sparkjsdev/spark / @manycore/aholo-viewer
  ../../i18n                        ← 项目通用工具
  ../Gallery/gallery.api             ← 共享 API 层

❌ 禁止引用：
  ../pages/                          ← 任何页面组件
  ../components/3d/                   ← 任何旧 3D 组件
```

### 2.2 统一适配器接口（来自 v3.0 源码映射）

```typescript
// showcase/engine/EngineAdapter.ts
export interface EngineAdapter {
  mount(container: HTMLElement): Promise<void>;
  unmount(): Promise<void>;
  loadModel(url: string, options?: LoadOptions): Promise<void>;
  unloadModel(): Promise<void>;
  startLoop(): void;
  stopLoop(): void;
  getCamera(): CameraState;
  setCamera(state: CameraState): void;
  resetCamera(): void;
  setPerformanceTier(tier: 'high' | 'medium' | 'low'): void;
}

// CameraState 定义
interface CameraState {
  position: [number, number, number];
  target: [number, number, number];
  zoom: number;
}

// LoadOptions 定义
interface LoadOptions {
  onProgress?: (p: number) => void;
  signal?: AbortSignal;         // 取消支持
  deviceTier?: DeviceTier;
}
```

### 2.3 三档预设配置（来自 v3.0）

| 档位 | 默认引擎 | Spark 配置 | Aholo 配置 | 适用场景 |
|------|---------|-----------|-----------|---------|
| performance | Aholo | budget=100万 | quality=low, res=0.6 | 低端设备/极限性能 |
| balanced | 自动 | budget=300万 | quality=medium, res=0.8 | 中端设备/均衡 |
| quality | Spark | budget=600万+后处理 | — | 高端设备/最佳画质 |

### 2.4 引擎选择逻辑

```
function selectEngine(context): 'spark' | 'aholo' {
  const { deviceTier, splatSize, userPref } = context;
  if (userPref === 'spark') return 'spark';
  if (userPref === 'aholo') return 'aholo';
  if (splatSize > 5_000_000) return 'aholo';
  if (deviceTier === 'low') return 'aholo';
  if (deviceTier === 'high') return 'spark';
  return 'spark';  // 默认
}
```

### 2.5 EngineManager 统一管理器

```
状态机：idle → mounting → ready → switching → error

切换流程 switch(target):
  1. 保存当前相机位置 → cameraState
  2. 停止当前引擎 → currentAdapter.stopLoop()
  3. 卸载当前模型 → currentAdapter.unloadModel()
  4. 销毁当前引擎 → currentAdapter.unmount()
  5. 创建目标引擎 → newAdapter = createAdapter(target)
  6. 挂载目标引擎 → newAdapter.mount(container)
  7. 加载模型 → newAdapter.loadModel(url)
  8. 恢复相机 → newAdapter.setCamera(cameraState)
  9. 启动渲染 → newAdapter.startLoop()
  10. 完成切换，总耗时 < 500ms
  11. 任一步骤失败 → 自动回退到原引擎
```

---

## 卷三：完整执行任务（来自 v5.0/v5.2/v6.0/v7.0）

### Pre-Phase（5 天）技术尽职调查

### P-001 沙盒验证 Spark + Aholo 独立运行

```
耗时：8h
步骤：
 1. 创建 showcase/__sandbox__/ 目录
 2. 创建 sandbox-spark.tsx：
    const renderer = new THREE.WebGLRenderer();
    const spark = new SparkRenderer({ renderer });
    const mesh = new SplatMesh({ url: 'test.ply' });
    spark.add(mesh);
    await mesh.initialized;
    确认渲染正常
 3. 创建 sandbox-aholo.tsx：
    const viewer = createViewer({ container });
    viewer.loadSplat(url);
    确认渲染正常
 4. 创建 sandbox-dual.tsx：两个引擎在同页面验证无 WebGL context 冲突
 5. 记录所有问题
 6. 测试完成删除 __sandbox__

验收：3 个沙盒全部通过
回退：Aholo 失败→退回纯 Spark；Spark 也失败→退回纯 Three.js
```

### P-002 性能基线记录

```
步骤：Chrome DevTools Performance 录制 → FCP/LCP/FPS/内存/模型加载时间
验收：基线已存档 docs/references/performance-baseline.md
```

### P-003 Bundle 体积预算

```
步骤：分析当前 bundle → 设定上限 3MB → Spark/Aholo 配置动态 import
验收：预算已设定，超限自动懒加载
```

### P-004 浏览器兼容性矩阵

覆盖 8 种环境：Chrome/Firefox/Safari/Edge/iOS Safari/Android Chrome/微信 iOS/微信 Android
验收：每种环境的降级策略明确

### P-005 API 契约确认

```
后端 API：GET /models/public / GET /models/{id} / POST /models/{id}/thumbnail / GET|POST /templates
Spark API：SparkRenderer/X2B/ SplatMesh/X2B/ SplatLoader/X2B/ PagedSplats（从 .d.ts 逐项确认）
Aholo API：createViewer / loadSplat / setConfig（需 npm install 后从 .d.ts 确认）
验收：全部确认可用
```

### P-006 错误分类学

定义 6 类错误处理策略：WebGL lost、Spark 崩溃、Aholo 崩溃、模型加载失败、模板配置错误、网络离线

### P-007 质量门禁定义

5 道 Gate 标准写入项目文档

### P-008 业界官网分析

分析 superspl.at / splatware.com / poly.cam 等，提取 5 个设计模式

### Phase -1（2 天）模型预处理流水线（来自 v5.1）

```
T-MP-01 后端转换 API [4h]
  POST /api/v1/models/{id}/convert?format=rad
  调用 CLI: spark build-lod input.ply output.rad/
  更新 model.stream_url
  失败回退：model.stream_url 保持原 .ply 地址

T-MP-02 前端转换按钮 [2h]
  模型管理页面"转换格式"按钮 + 进度显示
  失败回退：隐藏按钮，手动调用 API

T-MP-03 本地转换脚本 [2h]
  scripts/convert-to-rad.bat
  用法: convert-to-rad input.ply output-dir/
  依赖: npx @playcanvas/splat-transform
```

### Phase 0（3 天）基础设施

#### T-001 清理 src/ 冗余

```
步骤：
 1. 备份：移动 src/editor/(964文件) → oldFile/
 2. 备份：移动 src/supersplat/(19344文件) → oldFile/
 3. 备份：移动 src/supersplat-viewer/(17962文件) → oldFile/
 4. 备份：移动 src/splat-transform/(200文件) → oldFile/
 5. src/ 只保留 web-frontend/ 和 opensource/

验收：src/ 从 87532 文件减少到 49062 文件
回退：可从备份目录还原
```

#### T-002 升级 Spark 到 ^2.1.0

```
npm install @sparkjsdev/spark@^2.1.0
验收：package.json 版本更新，npm run dev 正常
回退：npm install @sparkjsdev/spark@^2.0.0
```

#### T-003 安装 Aholo Viewer

```
npm install @manycore/aholo-viewer
验收：编译通过
回退：npm uninstall @manycore/aholo-viewer
```

#### T-004 验证 Spark API（读 .d.ts）

```
按实际 .d.ts 确认以下 API 存在：
  □ SparkRenderer          □ SplatMesh
  □ SplatLoader            □ PagedSplats
  □ SplatLoader.loadAsync  □ PagedSplats.getRadMeta
  □ PagedSplats.fetchDecodeChunk

验收：所有 API 已确认
回退：API 差异 → 更新 T-102 设计
```

#### T-005 创建模块目录

```
mkdir showcase/{components,hooks,store,types,api,utils,config,engine,__tests__}
创建 showcase/index.ts（统一导出）
创建 showcase/types/showcase.ts（空类型文件）

验收：目录完整，index.ts 可 import
```

#### T-006 验证 Aholo API（读 .d.ts）

```
读取 node_modules/@manycore/aholo-viewer 的 .d.ts
确认 createViewer / loadSplat / setConfig / destroy 存在
如果 API 与假设严重不符 → 退回纯 Spark
```

#### T-007 更新 Vite 配置

```
配置 build.rollupOptions.output.manualChunks → showcase 单独 chunk
确认 WASM 文件被正确 serve
配置 build.target = 'es2020'
验收：build 产物中包含 showcase chunk
回退：git checkout -- vite.config.ts
```

#### T-008 安装 CLI

```
npm install -g @playcanvas/splat-transform
npx @playcanvas/splat-transform build-lod --help 验证可执行
验收：CLI 命令可用
```

#### T-S-01 Zustand Store

```
创建 showcase/store/showcaseStore.ts
4 个 slice: engine(tier/adapter/status) / template(lighting/background/camera) / camera(position/target/zoom) / viewer(expanded/modelId)
验收：类型完整，零 any
```

#### T-S-02 路由注册

```
App.tsx 加一行: '/showcase' → React.lazy(() => import('./showcase'))
验收：/showcase 可访问，/gallery 不受影响
```

#### T-S-03 懒加载配置

```
ShowcaseApp 使用 React.lazy()
Spark/Aholo 引擎代码动态 import()
验收：首屏不加载 WASM
```

### Phase 1（5 天）Spark 引擎

#### T-101 useDeviceDetect [4h]

```
步骤：
 1. try { document.createElement('canvas') } catch → { tier: 'low', error: 'no-canvas' }
 2. 优先尝试 getContext('webgl2')，失败尝试 getContext('webgl')
 3. 读取 UNMASKED_RENDERER_WEBGL（iOS 隐私模式返回 "Apple GPU"，通过 UA 回退）
 4. 正则分级（覆盖 10+ 设备型号）
    high: /RTX 40|RTX 50|RX 79|Apple M[2-4] Pro|Adreno 74[05]/
    medium: /GTX 16|RTX 20|RTX 30|Apple M1|Apple A1[4-8]|Adreno 6[0-9]{2}|Mali-G[7-9]/
    low: 其他 / 无法检测
 5. navigator.deviceMemory || 4
 6. navigator.connection.effectiveType
 7. 检测微信小程序: /miniprogram/.test(UA) || window.__wxjs_environment
 8. 返回 DeviceInfo { tier, webgl, webglVersion, webgpu, gpu, memory, network, isMobile, isIOS, isWechat, screenSize }

验收：3 级设备各测试通过
单测覆盖：RTX4090→high / iPhone15→medium / 低端Andro → low / 无WebGL→{webgl:false} / iOS→UA回退
回退：无法检测时默认 'low'
```

#### T-102 sparkLoader 纯函数（！注意：非 Hook，真实 API 见下）[5h]

```
！重要：以下使用真实的 Spark npm API，而非虚构的 loadRad()

创建 showcase/engine/sparkLoader.ts（纯函数，非 React Hook）

function loadSmallSplat(url: string, signal?: AbortSignal): Promise<SplatMesh>
  实现：new SplatMesh({ url }) + await mesh.initialized + signal 取消支持
  适用：< 50MB 的小场景

function loadWithLod(url: string, options?: LodOptions): Promise<SplatMesh>
  实现：new SplatLoader().loadAsync(url, { lod: true }) + loader.parse(packed)
  适用：50MB~500MB，需 LoD 的场景

function loadPagedSplat(rootUrl: string): Promise<{
  paged: PagedSplats;
  loadChunk: (i: number) => Promise<void>;
  dispose: () => void;
}>
  实现：new PagedSplats({ rootUrl }) + await paged.getRadMeta()
  适用：> 500MB 或 .RAD 格式的流式场景

function getLoaderType(url: string, fileSize?: number): 'small' | 'lod' | 'paged'
  检测逻辑：.rad → paged / < 50MB → small / 其他 → lod

验收：三种加载方式均可工作
回退：PagedSplats 失败 → 降级到 loadWithLod → 降级到 loadSmallSplat
```

#### T-103 ProgressiveRenderer [8h]

```
组件 5 状态机：idle → poster → loading → ready | error

关键 Props：
  interface Props {
    modelUrl: string; thumbnailUrl?: string; deviceTier: DeviceTier;
    onReady?: () => void; onProgress?: (p: number) => void;
  }

Stage 0 idle：空 div 占位 + aspect-ratio: 1/1（防布局偏移）
Stage 1 poster：显示 WebP 缩略图 + 旋转加载环
Stage 2 loading：创建 Three.js 场景 + 调用 sparkLoader 加载 + canvas blur(20px)
Stage 3 ready：blur 渐变 20→10→5→0（每 500ms，iOS 跳过 blur）
Stage error：保持海报 + 错误提示 + 重试按钮

隐藏问题处理：
  □ ResizeObserver 监听容器尺寸变化
  □ 组件卸载时设置 unmounted 标志，阻止异步操作
  □ iOS blur 跳过（CSS filter 性能差）
  □ WebGL context 数量管理（上限 16 个）
  □ 海报→canvas 过渡使用 opacity 淡出

验收：加载过程无黑屏 / 海报到 canvas 过渡平滑 / 卸载无泄漏 / iOS 不卡顿
失败回退：海报保持显示 + 重试按钮
```

#### T-104 useSplatCamera [4h]

```
CameraState { position: [3] / target: [3] / zoom: number }

saveCamera(camera, controls) → CameraState
restoreCamera(camera, controls, state) → void
saveToUrl(state) → URL hash（超长时截断）
restoreFromUrl() → CameraState | null

自动保存：停止交互 3s 后 / 关闭详情 / 切换引擎
自动恢复：页面加载 / 引擎切换完成

验收：调整视角→刷新→恢复一致
```

#### T-105 后处理系统 [6h]

```
EffectComposer 管线：RenderPass → UnrealBloomPass(strength:0.3) → OutputPass
ToneMapping：renderer.toneMapping = ACESFilmicToneMapping
Vignette：强度 0.15，开启/关闭可切换
低端设备自动关闭全部后处理

验收：开启后视觉效果明显提升，FPS 下降 < 10%
```

#### T-106 SparkEngineAdapter [6h]

```
纯类（非 Hook），内部调用 sparkLoader 纯函数

实现 EngineAdapter 全部接口：
  mount：创建 Three.js 场景 + WebGLRenderer + SparkRenderer + OrbitControls + 灯光
  loadModel：根据格式选择 small/lod/paged 加载器
  startLoop/stopLoop：requestAnimationFrame 循环
  setPerformanceTier：调整 LoD 预算
  unmount：dispose 所有对象 + 释放 WebGL context

验收：完整实现 EngineAdapter 接口，加载渲染正常
```

#### T-107 useEngine Hook [2h]

```
React 封装层：创建 SparkEngineAdapter + 管理生命周期 + 组件卸载清理
export function useSparkEngine(containerRef, url, options) → { adapter, isReady, fps }

验收：React 组件可直接使用
```

### Phase 2（5 天）Aholo 引擎

#### T-201 Aholo 基础渲染 [6h]

```
根据 T-006 验证的实际 API 实现：
  mount：createViewer({ container })
  loadModel：viewer.loadSplat(url)
  unmount：viewer.destroy()

验收：Aholo 独立渲染 3DGS 模型正常
回退：Aholo 不兼容 → 退回纯 Spark
```

#### T-202 Aholo 多档位配置 [4h]

```
实现 3 档预设：效果优先(bloom+shadow) / 性能均衡(medium) / 极限性能(low+降采样)
验收：3 档切换 FPS 变化可测量，极限模式是效果模式的 2x+
```

#### T-203 Aholo Chunk-LOD 流式 [5h]

```
实现流式加载 + 进度事件监听
验收：大模型可见逐步加载效果
```

#### T-204 AholoEngineAdapter [5h]

```
完整实现 EngineAdapter 接口
验收：与 SparkAdapter 可互换
```

### Phase 3（3 天）引擎管理

#### T-301 EngineManager [8h]

```
状态机 idle→mounting→ready→switching→error
switch(target) 10步流程，失败自动回退
统一管理两个 Adapter 的生命周期

验收：自动选择正确，手动切换 < 500ms，10次零失败
```

#### T-302 EngineSelector UI [4h]

```
双按钮：极致性能(Aholo) / 定制展示(Spark)
当前引擎高亮，点击触发 EngineManager.switch()
验收：UI 交互正常，切换成功
```

#### T-303 切换动画 [4h]

```
旧画布淡出(0.2s) → 新画布淡入(0.2s)，总 < 500ms
验收：视觉上几乎无感知
```

#### T-S-04 过渡动画组件 [4h]

```
可复用组件：引擎切换/模板切换/页面切换
验收：多场景可复用
```

### Phase 4（5 天）模板系统

#### T-401 灯光预设 [6h]

```
5 种：daylight(暖色)/night(冷色)/studio(双光)/art(彩色)/product(亮白)
Spark 模式下 Three.js 灯光控制
Aholo 模式下隐藏灯光按钮

验收：5 种效果可区分
失败回退：先出 3 种
```

#### T-402 背景预设 [4h]

```
5 种：black/white/gradient-blue/HDR/transparent
验收：5 种正常显示
```

#### T-403 相机预设 [6h]

```
5 种：orbit(自动旋转)/fly(飞行路径)/closeup(特写)/panoramic(全景)/custom(用户保存)
fly 使用 Catmull-Rom 曲线路径动画，8 秒循环
验收：切换动画平滑 < 300ms
```

#### T-404 模板选择器 UI [6h]

```
3 个 Tab（灯光/背景/相机）× 5 种预设 = 15 种可切换
点击实时生效，当前预设高亮
验收：15 种全部可切换
```

#### T-405 飞行路径动画 [4h]

```
CatmullRomCurve3 曲线 + flyPath 异步函数
验收：路径平滑无跳变
```

### Phase 5（5 天）质量保障

#### T-501 触摸手势 [6h]

```
touchstart/touchmove/touchend 事件处理：
  单指→旋转（映射到 OrbitControls）
  双指→缩放
  双击（<300ms间隔/<30px距离）→聚焦
  上滑（>100px）→关闭全屏
阻止默认手势冲突

验收：移动端操作流畅，iOS 无冲突
```

#### T-502 性能基准测试 [6h]

```
自动化脚本：加载时间 / FPS 30s 平均 / 内存 / 引擎切换 / 模板切换
输出标准化报告
验收：可重复运行
```

#### T-503 性能修复 [8h]

```
按基准测试结果优化：
  加载慢→检查压缩/WASM预热
  FPS低→降低LoD预算/关闭后处理/切换Aholo
  内存高→启用多精度/降低缓存
验收：全部指标达标
```

#### T-504 错误降级链 [6h]

```
EngineAdapter.loadModel 内部：
  try { 加载 .RAD } catch {
    try { 加载 .ply } catch {
      try { 切换到另一引擎 } catch {
        显示海报 + 错误提示 + 重试按钮
      }
    }
  }

验收：每个加载步骤有 try-catch-降级
```

#### T-S-05 WebGL 自动恢复 [4h]

```
监听 webglcontextlost / webglcontextrestored
丢失时自动重建引擎
重建失败→切换到备用引擎→都失败→海报

验收：Context 丢失后自动恢复
```

#### T-S-06 代码分割验证 [2h]

```
首屏 JS < 500KB（不含引擎）
Spark chunk < 1MB（懒加载）
Aholo chunk < 1MB（懒加载）
验收：符合预算
```

### 商业级补丁（2 天）

```
T-BIZ-01 Sentry 集成 [4h]
  @sentry/react 安装配置，所有 catch 中上报

T-BIZ-02 Web Vitals [2h]
  web-vitals 库，上报 LCP/FID/CLS

T-BIZ-03 SEO 元标签 [3h]
  og:title/og:image/og:description + JSON-LD

T-BIZ-04 a11y 审计 [4h]
  键盘导航 + aria-label + 色彩对比度 > 4.5:1

T-BIZ-05 用户行为分析 [4h]
  自建轻量分析：页面访问/引擎切换/模板切换/截图保存/加载失败

T-BIZ-06 CDN 缓存 [2h]
  .RAD = 7天 / WASM = 30天(带hash) / JS/CSS = 1年(带hash) / 缩略图 = 30天

T-BIZ-07 首次用户引导 [3h]
  3 步引导：拖拽旋转/滚轮缩放/切换引擎
```

---

## 卷四：7 道 Gate Review

### Gate 0（Pre-Phase 完成后）

```
□ P-001 沙盒全部通过
□ P-002 基线已存档
□ P-003 预算上限 3MB，已配懒加载
□ P-004 8 种浏览器降级策略明确
□ P-005 所有 API 确认
□ P-006 错误分类已定义
□ P-007 5 道门禁已写入
□ P-008 5 种设计模式已提取
```

### Gate 1（Phase 0 + Phase -1 完成后）

```
□ T-001~008 + T-MP-01~03 + T-S-01~03 全部验收
□ npm run build 通过
□ /showcase 路由可访问（空壳）
□ /gallery /supersplat-gallery 不受影响
```

### Gate 2（Phase 1 完成后）

```
□ Spark 3DGS 渲染正常 FPS > 45
□ 渐进渲染：海报→canvas 过渡无黑屏
□ grep -r 'pages/\|components/3d/' src/showcase/ → 空
□ npm run type-check → 0 errors
□ npm test --coverage → > 80%
```

### Gate 3（Phase 2 完成后）

```
□ Aholo 渲染正常，FPS 比 Spark 高 30%+
□ 多档位切换 FPS 变化可测量
```

### Gate 4（Phase 3 完成后）

```
□ 引擎切换 < 500ms，10 次零失败
□ 切换失败自动回退
```

### Gate 5（Phase 4 完成后）

```
□ 15 种预设全部可切换
□ 飞行路径平滑
```

### Gate 6（Phase 5 + 商业补丁完成后）

```
□ 性能达标：加载<1.5s / 桌面60fps / 移动30fps / 内存<500MB
□ Sentry 上报正常
□ SEO 元标签正确
□ a11y 通过
□ GA 事件上报正常
□ 用户引导正常
```

---

## 卷五：质量保障（每周执行）

### 每周合规扫描命令

```
1. 引用检查：find showcase/ -name '*.ts' -o -name '*.tsx' | xargs grep -l 'pages/\|components/3d/' → 必须空
2. 类型检查：npm run type-check → 0 errors
3. 性能快照：npm run test:performance → 对比基线，下降>10%回退
4. 覆盖率：npm test --coverage --collectCoverageFrom='src/showcase/**' → > 80%
```

### 北极星三问（每个任务完成后）

```
① 是否偏离"让 3DGS 渲染更快更好"的核心目标？
② 是否引用了 pages/ 或 components/3d/ 的旧代码？
③ 是否导致现有测试失败？
任一"是"→ 立即修正
```

### 错误降级链（全局）

```
EngineAdapter.loadModel:
  try { 加载 .RAD } catch {
    try { 加载 .ply } catch {
      try { 切换到另一引擎 } catch {
        显示海报 + 错误提示 + 重试按钮
      }
    }
  }
```

---

## 卷六：时间线与统计

### 阶段时间

```
Pre-Phase  技术验证       5天 → Gate 0
Phase -1   模型预处理      2天
Phase 0    基础设施        3天 → Gate 1
Phase 1    Spark 引擎     5天 → Gate 2
Phase 2    Aholo 引擎     5天 → Gate 3
Phase 3    引擎管理        3天 → Gate 4
Phase 4    模板系统        5天 → Gate 5
Phase 5    质量保障        5天 → Gate 6
商业补丁   上线准备        2天 → 上线审查
─────────────────────────────────────
总计                      35天
```

### 任务统计

```
总任务数：43 个（Pre-Phase 8 + MP 3 + Phase0 11 + Phase1 7 + Phase2 4 + Phase3 4 + Phase4 5 + Phase5 6 + BIZ 7）
预估总工时：约 200 小时
```

### 7 道不可跳过的 Gate

```
Gate 0: Pre-Phase 验证通过 → 才能开工
Gate 1: 基础设施就绪 → 才能写渲染代码
Gate 2: Spark 引擎完成 → 才能集成 Aholo
Gate 3: Aholo 引擎完成 → 才能做引擎管理
Gate 4: 引擎管理完成 → 才能做模板系统
Gate 5: 模板系统完成 → 才能做质量保障
Gate 6: 全面达标 → 才能上线

前序 Gate 未通过 → 后序阶段绝不启动
```

---

## 附录：文档废弃声明

```
本文件 v9.0 是唯一有效执行方案。以下文档全部作废：
  v3.0 双引擎顶尖渲染方案
  v4.0 双引擎终极提升方案
  v5.0 双引擎最终评估与可执行任务书
  v5.1 双引擎审查与修正
  v5.2 双引擎前端极致审查
  v6.0 双引擎零风险执行前审查
  v7.0 双引擎商业级执行质量保障
  v8.0 Showcase 双引擎最终可执行方案
  v8.0-补丁 关键遗漏修正

所有核心内容已全部吸收到本文件。
```
