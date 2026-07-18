# Showcase 双引擎渲染模块——最终可执行方案 v9.1（最终版）

> 本文件是唯一有效方案。之前所有版本（v3.0~v9.0）全部作废。
> 已逐行比对全部 7 份源文档 + v8.0，确认完整吸收无遗漏。
> 日期：2026-06-28

---

## 目录

```
卷一：商业级技术指标
  1.1 加载速度提升目标
  1.2 渲染帧率与内存
  1.3 大场景支持
  1.4 7 大类 32 项硬指标

卷二：零风险架构
  2.1 物理隔离原则
  2.2 统一适配器接口
  2.3 引擎选择逻辑
  2.4 EngineManager 切换流程
  2.5 所有格式渲染路径总图

卷三：完整执行任务（58 个任务）
  Pre-Phase（5 天）：P-001~P-008
  Phase -1（2 天）：T-MP-01~03
  Phase 0（3 天）：T-001~008 + T-S-01~03
  Phase 1（6 天）：T-101~108
  Phase 2（5 天）：T-201~204
  Phase 3（3 天）：T-301~303 + T-S-04
  Phase 4（5 天）：T-401~405
  Phase 5（6 天）：T-501~504 + T-S-05~08
  商业补丁（2 天）：T-BIZ-01~07

卷四：7 道 Gate Review（Gate 0~6）

卷五：质量保障（每周合规扫描 / 北极星三问 / 降级决策树）

卷六：源码学习路径（4 周阅读计划 / 源码参考表）

卷七：时间线（37 天 / 58 任务）
```

---

## 卷一：商业级技术指标

### 1.1 加载速度提升目标

| 格式 | 当前水平 | 双引擎目标 | 关键手段 |
|------|---------|-----------|---------|
| .ply | 5-15s 全量下载 | 0.5s 首帧+渐进 | PagedSplats 流式 |
| .spz | 3-8s 全量下载 | 0.5s 首帧+渐进 | PagedSplats 流式 |
| .sog | 2-5s(iframe) | 1s 首帧 | Aholo 原生加载 |
| .RAD | 新格式 | < 0.5s | PagedSplats 原生 |
| .lcc | 新格式 | < 0.5s | Aholo 原生 |
| .glb | 1-3s | 0.5s | Three.js GLTFLoader + DRACO |
| .obj | 2-5s | 0.8s | Three.js OBJLoader |
| .stl | 1-3s | 0.5s | Three.js STLLoader |

### 1.2 渲染帧率与内存

| 设备 | 场景 | 当前 FPS | 目标 FPS | 关键手段 |
|------|------|---------|---------|---------|
| 桌面高端 | 500万 splat | 45 | 60 | Spark + 后处理 |
| 桌面中端 | 500万 splat | 25 | 50 | Aholo Chunk-LOD |
| 移动旗舰 | 500万 splat | 15 | 35 | Spark + LoD 预算 |
| 移动低端 | 100万 splat | 12 | 30 | Aholo 极限模式 |

| 场景 | 当前内存 | 目标内存 | 关键手段 |
|------|---------|---------|---------|
| 100万 splat | 350MB | 180MB | Spark 虚拟内存 |
| 500万 splat | 1.2GB | 450MB | Aholo Chunk-LOD + 多精度 |
| 1000万 splat | 3GB+ | 800MB | Aholo 流式卸载 |

### 1.3 大场景支持

| 场景类型 | 当前上限 | 双引擎上限 | 引擎 |
|---------|---------|-----------|------|
| 3DGS | 200万 splat | 1亿+ splat | Aholo Chunk-LOD |
| GLB/GLTF | 500万三角面 | 2000万三角面 | Three.js 优化 |

### 1.4 7 大类 32 项硬指标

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

## 卷二：零风险架构

### 2.1 物理隔离原则

```
src/web-frontend/src/showcase/       ← 全新独立模块
  ├── ShowcaseApp.tsx                ← 独立入口
  ├── engine/                        ← SparkAdapter + AholoAdapter + EngineManager
  ├── components/                    ← 全新组件
  ├── hooks/                         ← 全新 Hook
  ├── store/                         ← Zustand（engine/template/camera/viewer）
  ├── types/                         ← 独立类型，零 any
  ├── config/                        ← 预设配置
  ├── utils/                         ← 工具函数
  ├── loaders/                       ← 传统格式加载器（.glb/.obj/.stl）
  └── __tests__/                     ← 测试

✅ 允许引用：react / three / @sparkjsdev/spark / @manycore/aholo-viewer / ../../i18n / ../Gallery/gallery.api
❌ 禁止引用：../pages/ 或 ../components/3d/ 的任何文件
```

### 2.2 统一适配器接口

```typescript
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
export interface CameraState { position: [3]; target: [3]; zoom: number }
export interface LoadOptions { onProgress?: (p: number) => void; signal?: AbortSignal; deviceTier?: DeviceTier }
```

### 2.3 引擎选择逻辑

```
function selectEngine(context): 'spark' | 'aholo' {
  if (userPref === 'spark') return 'spark';
  if (userPref === 'aholo') return 'aholo';
  if (splatSize > 5_000_000) return 'aholo';
  if (deviceTier === 'low') return 'aholo';
  if (deviceTier === 'high') return 'spark';
  return 'spark';
}
```

### 2.4 EngineManager 切换流程

```
switch(target):
  1. 保存相机 → 2. stopLoop → 3. unloadModel → 4. unmount
  5. 创建新Adapter → 6. mount → 7. loadModel → 8. setCamera → 9. startLoop
  总耗时 < 500ms，失败自动回退
```

### 2.5 所有格式渲染路径总图

```
3DGS 格式:
  .RAD       → Spark PagedSplats 流式         (T-102)
  .ply/.spz  → <200万? Spark SplatLoader       (T-102)
               ≥200万? Aholo Chunk-LOD 流式    (T-203)
  .sog       → Aholo 原生加载                  (T-201)
  .lcc       → Aholo 原生最优路径              (T-201)

传统格式:
  .glb/.gltf → Three.js GLTFLoader + DRACO    (T-108)
  .obj        → Three.js OBJLoader + MTL       (T-108)
  .stl        → Three.js STLLoader             (T-108)

兜底: 格式不支持 → 显示 WebP 缩略图 + 提示
```

---

## 卷三：完整执行任务（58 个）

### Pre-Phase（5 天）技术尽职调查

```
P-001 沙盒验证 Spark + Aholo [8h]
  └── 创建 3 个沙盒：spark-only / aholo-only / dual-engine
  └── 确认双引擎无 WebGL context 冲突
  └── 验收：3 个沙盒全部通过
  └── 回退：Aholo 失败 → 退回纯 Spark；Spark 也失败 → 纯 Three.js

P-002 性能基线记录 [4h]
  └── Chrome DevTools 录制 FCP/LCP/FPS/内存/模型加载时间
  └── 验收：基线已存档

P-003 Bundle 体积预算 [4h]
  └── 分析当前 bundle → 设定上限 3MB → Spark/Aholo 配懒加载
  └── 验收：预算已设定

P-004 浏览器兼容性矩阵 [4h]
  └── 测试 8 种环境：Chrome/Firefox/Safari/Edge/iOS Safari/Android Chrome/微信 iOS/微信 Android
  └── 验收：每种环境的降级策略明确

P-005 API 契约确认 [4h]
  └── 后端 API 逐项确认：/models/public / /models/{id} / /models/{id}/thumbnail / /templates
  └── Spark API 逐项确认（读 .d.ts）：SparkRenderer / SplatMesh / SplatLoader / PagedSplats
  └── Aholo API 安装后确认（T-006 配合）
  └── 验收：所有 API 确认可用

P-006 错误分类学 [4h]
  └── 6 类错误处理策略：WebGL lost / Spark 崩溃 / Aholo 崩溃 / 模型加载失败 / 模板配置错误 / 网络离线
  └── 验收：分类完成

P-007 质量门禁定义 [4h]
  └── 5 道 Gate 标准写入项目文档
  └── 验收：文档已创建

P-008 业界官网分析 [4h]
  └── 分析 superspl.at / splatware.com / poly.cam / luma.ai / sketchfab.com
  └── 提取 5 个设计模式：深色主题 / 卡片网格 / 3D 全屏背景 / 实时 Demo 切换 / 分类+搜索
  └── 验收：分析报告已创建
```

### Phase -1（2 天）模型预处理

```
T-MP-01 后端转换 API [4h]
  └── POST /api/v1/models/{id}/convert?format=rad
  └── 调用 CLI: spark build-lod input.ply output.rad/
  └── 更新 model.stream_url = /models/{id}/scene.rad/
  └── 回退：stream_url 保持原 .ply 地址

T-MP-02 前端转换按钮 [2h]
  └── 模型管理页面"转换格式"按钮 + 进度显示
  └── 回退：隐藏按钮，手动调用 API

T-MP-03 本地转换脚本 [2h]
  └── scripts/convert-to-rad.bat
  └── 用法: convert-to-rad input.ply output-dir/
  └── 依赖: npx @playcanvas/splat-transform
```

### Phase 0（3 天）基础设施

```
T-001 清理 src/ 冗余 [2h]
  └── 移动 4 个目录到备份：editor(964)/supersplat(19344)/supersplat-viewer(17962)/splat-transform(200)
  └── 验收：src/ 从 87532 文件减少到 49062
  └── 回退：可从备份目录还原

T-002 升级 Spark [1h]
  └── npm install @sparkjsdev/spark@^2.1.0
  └── 验收：package.json 更新，npm run dev 正常
  └── 回退：npm install @sparkjsdev/spark@^2.0.0

T-003 安装 Aholo [1h]
  └── npm install @manycore/aholo-viewer
  └── 验收：编译通过
  └── 回退：npm uninstall @manycore/aholo-viewer

T-004 验证 Spark API [2h]
  └── 按实际 .d.ts 逐项确认：SparkRenderer / SplatMesh / SplatLoader.loadAsync / PagedSplats.getRadMeta / PagedSplats.fetchDecodeChunk
  └── 验收：全部确认
  └── 回退：API 差异 → 更新 T-102 设计

T-005 创建模块目录 [2h]
  └── mkdir showcase/{components/hooks/store/types/api/utils/config/engine/loaders/__tests__}
  └── 创建 showcase/index.ts + types/showcase.ts
  └── 验收：目录完整，index.ts 可 import

T-006 验证 Aholo API [2h]
  └── 读取 .d.ts 确认 createViewer / loadSplat / setConfig / destroy 存在
  └── 验收：确认可用
  └── 回退：API 严重不符 → 退回纯 Spark（取消 T-201~204）

T-007 更新 Vite 配置 [2h]
  └── manualChunks → showcase 单独 chunk / WASM 正确 serve / target=es2020
  └── 验收：build 产物包含 showcase chunk
  └── 回退：git checkout -- vite.config.ts

T-008 安装 CLI [1h]
  └── npm install -g @playcanvas/splat-transform
  └── npx @playcanvas/splat-transform build-lod --help
  └── 验收：命令可执行

T-S-01 Zustand Store [3h]
  └── 4 slices: engine(tier/adapter/status) / template(lighting/background/camera) / camera(position/target/zoom) / viewer(expanded/modelId)
  └── 验收：类型完整，零 any

T-S-02 路由注册 [2h]
  └── App.tsx: '/showcase' → React.lazy(() => import('./showcase'))
  └── 验收：/showcase 可访问，/gallery 不受影响

T-S-03 懒加载 [1h]
  └── Spark/Aholo 引擎代码动态 import()
  └── 验收：首屏不加载 WASM
```

### Phase 1（6 天）Spark 引擎

```
T-101 useDeviceDetect [4h]
  └── canvas WebGL2 检测 → 失败回退 WebGL1 → 失败回退 {tier:'low',webgl:false}
  └── GPU 正则分级：high(/RTX40|RX79|M2Pro|Adreno74[05]/) / medium(/GTX16|RTX20|A14|A15|M1|Adreno6[0-9]{2}|Mali-G[7-9]/)
  └── iOS Safari 隐私模式：UA 回退（iPhone → A12+medium / 其他→low）
  └── navigator.deviceMemory || 4 / navigator.connection.effectiveType
  └── 微信检测：/miniprogram/.test(UA) || window.__wxjs_environment
  └── 返回 DeviceInfo { tier, webgl, webglVersion, webgpu, gpu, memory, network, isMobile, isIOS, isWechat, screenSize }
  └── 验收：3 级设备各测试通过，单测覆盖 5 个用例
  └── 回退：无法检测时默认 'low'

T-102 sparkLoader 纯函数 [5h]
  └── ！注意：以下使用真实 Spark API，非虚构的 loadRad()
  └── 创建 showcase/engine/sparkLoader.ts（纯函数，非 Hook）
  └── loadSmallSplat(url, signal?): Promise<SplatMesh>
      → new SplatMesh({ url }) + await mesh.initialized
  └── loadWithLod(url, options?): Promise<SplatMesh>
      → new SplatLoader().loadAsync(url, { lod: true }) + loader.parse(packed)
  └── loadPagedSplat(rootUrl): Promise<{paged, loadChunk, dispose}>
      → new PagedSplats({ rootUrl }) + await paged.getRadMeta()
  └── getLoaderType(url, fileSize?): 'small'|'lod'|'paged'
  └── 验收：三种加载方式正常工作
  └── 回退：PagedSplats 失败 → 降级 loadWithLod → 降级 loadSmallSplat → SplatMesh

T-103 ProgressiveRenderer [8h]
  └── 5 状态机：idle → poster → loading → ready | error
  └── Props: { modelUrl, thumbnailUrl?, posterUrl?, deviceTier, onReady?, onProgress? }
  └── Stage 0 idle: 空 div + aspect-ratio: 1/1（防布局偏移）
  └── Stage 1 poster: 显示 WebP 缩略图 + 旋转加载环
  └── Stage 2 loading: 创建 Three.js 场景 + sparkLoader 加载 + canvas blur(20px)
  └── Stage 3 ready: blur 20→10→5→0（每 500ms，iOS 跳过 blur）
  └── Stage error: 保持海报 + 错误提示 + 重试按钮
  └── ResizeObserver 监听容器尺寸变化
  └── 组件卸载设 unmounted 标志，阻止异步操作
  └── WebGL context 数量管理（上限 16）
  └── 验收：全程无黑屏 / 海报→canvas 过渡平滑 / 卸载无泄漏 / iOS 不卡顿

T-104 useSplatCamera [4h]
  └── CameraState { position[3], target[3], zoom }
  └── save/restore/reset / URL history.replaceState 持久化
  └── 自动保存：停止交互 3s 后 / 关闭详情 / 切换引擎
  └── 自动恢复：页面加载 / 引擎切换完成
  └── 验收：调视角→刷新→恢复一致

T-105 后处理系统 [6h]
  └── EffectComposer: RenderPass → UnrealBloomPass(str:0.3) → OutputPass
  └── ToneMapping: renderer.toneMapping = THREE.ACESFilmicToneMapping
  └── Vignette: 强度 0.15
  └── 验收：视觉效果明显，FPS 下降 < 10%
  └── 回退：低端设备自动关闭全部后处理

T-106 SparkEngineAdapter [6h]
  └── 纯类，非 Hook，内部调用 sparkLoader 纯函数
  └── mount: 创建 Three.js 场景 + WebGLRenderer + SparkRenderer + OrbitControls + 灯光
  └── loadModel: getLoaderType 自动选择加载方式
  └── startLoop/stopLoop: requestAnimationFrame
  └── setPerformanceTier: 调整 LoD 预算 600万/300万/100万
  └── unmount: dispose 所有对象 + 释放 WebGL context
  └── 验收：完整 EngineAdapter 接口，加载渲染正常

T-107 useEngine Hook [2h]
  └── React 封装：创建 SparkEngineAdapter + 生命周期 + 组件卸载清理
  └── export: { adapter, isReady, fps }
  └── 验收：React 组件可直接使用

T-108 传统格式加载器 [4h]  ← 新增
  └── 创建 showcase/loaders/ 目录
  └── glbLoader: GLTFLoader + DRACOLoader（compressed 纹理支持）
  └── objLoader: OBJLoader + MTLLoader（材质支持）
  └── stlLoader: STLLoader（二进制/ASCII 自动检测）
  └── 统一接口: loadTraditionalModel(url): Promise<THREE.Group>
  └── 在 ProgressiveRenderer 中集成：检测文件扩展名 → 3DGS 走 Spark / 传统走 Three.js
  └── 验收：.glb/.obj/.stl 三种格式加载正常
  └── 回退：加载失败 → 显示"格式不支持"提示
```

### Phase 2（5 天）Aholo 引擎

```
T-201 Aholo 基础渲染 [6h]
  └── 根据 T-006 验证的实际 API 实现
  └── mount: createViewer({ container }) / loadModel: viewer.loadSplat(url) / unmount: viewer.destroy()
  └── 验收：Aholo 独立渲染 3DGS 正常
  └── 回退：不兼容 → 退回纯 Spark

T-202 Aholo 多档位配置 [4h]
  └── 3 档预设：效果优先(bloom+shadow) / 性能均衡(medium) / 极限性能(low+降采样0.6x)
  └── 验收：3 档切换 FPS 变化可测量，极限模式是效果模式 2x+
  └── 回退：先出 2 档

T-203 Aholo Chunk-LOD 流式 [5h]
  └── 流式加载 + chunk 加载优先级（视锥体内优先）+ 进度事件
  └── 验收：大模型可见逐步加载效果

T-204 AholoEngineAdapter [5h]
  └── 完整实现 EngineAdapter，与 SparkAdapter 可互换
  └── 验收：EngineAdapter 接口全部实现
```

### Phase 3（3 天）引擎管理

```
T-301 EngineManager [8h]
  └── 状态机 idle→mounting→ready→switching→error
  └── switch(target) 10 步流程，失败自动回退原引擎
  └── 验收：自动选择正确 / 手动切换<500ms / 10次零失败

T-302 EngineSelector UI [4h]
  └── 双按钮：极致性能(Aholo) / 定制展示(Spark) + 当前高亮
  └── 验收：点击触发 EngineManager.switch()

T-303 切换动画 [4h]
  └── 旧画布淡出(0.2s) → 新画布淡入(0.2s) → 总<500ms
  └── 验收：视觉几乎无感知

T-S-04 过渡动画组件 [4h]
  └── 可复用于引擎切换 / 模板切换 / 页面切换
```

### Phase 4（5 天）模板系统

```
T-401 灯光预设 [6h]
  └── 5 种：daylight(暖色1.2+0.4) / night(冷色0.6+0.2) / studio(双光45°) / art(彩色高饱和) / product(亮白均匀)
  └── Spark 模式下 Three.js 灯光控制 / Aholo 模式隐藏按钮
  └── 验收：5 种效果可区分
  └── 回退：先出 3 种

T-402 背景预设 [4h]
  └── 5 种：black / white / gradient-blue / HDR / transparent
  └── 验收：5 种正常显示

T-403 相机预设 [6h]
  └── 5 种：orbit(自动旋转) / fly(飞行路径 Catmull-Rom 曲线 8s 循环) / closeup(特写距1.5) / panoramic(宽FOV90) / custom(用户保存)
  └── 验收：切换动画平滑 < 300ms
  └── 回退：先出 3 种

T-404 模板选择器 UI [6h]
  └── 3 Tab（灯光/背景/相机）× 5 预设 = 15 种
  └── 点击实时生效 + 当前高亮
  └── 验收：15 种全部可切换

T-405 飞行路径动画 [4h]
  └── THREE.CatmullRomCurve3 构建闭合路径 + flyPath 异步函数
  └── 验收：路径平滑无跳变
```

### Phase 5（6 天）质量保障

```
T-501 触摸手势 [6h]
  └── 单指→旋转 / 双指→缩放 / 双击→聚焦(<300ms/<30px) / 上滑→关闭(>100px)
  └── 阻止默认手势冲突 + 无 passive listener 警告
  └── 验收：移动端操作流畅，iOS 无冲突

T-502 性能基准测试（自动化）[6h]
  └── 加载时间 / FPS 30s 平均 / 内存 / 引擎切换 10 次 / 模板切换 15 次
  └── 验收：可重复运行，输出标准化报告

T-503 性能问题修复 [8h]
  └── 按基准报告修复：慢→检查压缩+预热 / FPS低→降低 LoD / 内存高→多精度+低缓存
  └── 验收：全部指标达标

T-504 错误降级链 [6h]
  └── loadModel: try(加载.RAD) catch try(加载.ply) catch try(切引擎) catch(海报+错误+重试)
  └── 验收：每个加载步骤有 try-catch-降级

T-S-05 WebGL Context Lost 恢复 [4h]
  └── 监听 lost/restored → 丢失时自动重建引擎 → 重建失败切备用引擎 → 都失败→海报
  └── 验收：Context 丢失后自动恢复

T-S-06 代码分割验证 [2h]
  └── 首屏 JS < 500KB / Spark chunk < 1MB / Aholo chunk < 1MB
  └── 验收：符合预算

T-S-07 WebGL 预加载预热 [4h]  ← 新增
  └── 进入 /showcase 立即创建隐藏 Canvas + WebGL 上下文
  └── 用户点击模型时直接复用预热好的上下文
  └── 不阻塞首屏渲染（组件 mount 后异步执行）
  └── 验收：预热后的模型加载速度明显快于首次

T-S-08 Service Worker 离线缓存 [4h]  ← 新增
  └── 注册 Service Worker
  └── 策略：.RAD→Cache First 7天 / WASM→Cache First 30天(hash) / JS/CSS→Cache First 1年(hash) / 缩略图→30天
  └── 验收：重复访问无需网络，< 0.5s
```

### 商业级补丁（2 天）

```
T-BIZ-01 Sentry 错误监控 [4h]
  └── @sentry/react 安装配置 DSN
  └── 所有 catch 中上报，标记等级：fatal/error/warning

T-BIZ-02 Web Vitals [2h]
  └── web-vitals 库，上报 LCP/FID/CLS

T-BIZ-03 SEO [3h]
  └── og:title/og:image/og:description + JSON-LD 结构化数据

T-BIZ-04 a11y [4h]
  └── 键盘 Tab 导航 / aria-label 覆盖所有交互元素 / 色彩对比度 > 4.5:1

T-BIZ-05 用户行为分析 [4h]
  └── 自建轻量：页面访问 / 引擎切换 / 模板切换 / 截图 / 加载失败

T-BIZ-06 CDN 缓存 [2h]
  └── .RAD:7d / WASM:30d(hash) / JS/CSS:1y(hash) / 缩略图:30d

T-BIZ-07 用户首次引导 [3h]
  └── 3 步引导：拖拽旋转 / 滚轮缩放 / 切换引擎 → localStorage 不再显示
```

---

## 卷四：7 道 Gate Review

### Gate 0（Pre-Phase 完成后）
```
□ P-001~P-008 全部通过
□ 沙盒：Spark/Aholo/双引擎共存全部正常
□ 性能基线已存档
□ Bundle 预算 3MB，已配懒加载
□ 8 种浏览器降级策略明确
□ 所有 API 已确认
□ 6 类错误处理策略已定义
□ 业界 5 种设计模式已提取
```

### Gate 1（Phase 0 + Phase -1 完成后）
```
□ T-001~008 + T-MP-01~03 + T-S-01~03 全部验收
□ npm run build 通过
□ /showcase 路由可访问（空壳），/gallery 不受影响
□ .RAD 转换流水线可执行
```

### Gate 2（Phase 1 完成后）
```
□ T-101~108 全部验收通过
□ Spark 3DGS 渲染正常 FPS > 45
□ 传统格式 .glb/.obj/.stl 加载正常
□ 渐进渲染：海报→canvas 过渡无黑屏
□ grep -r 'pages/\|components/3d/' src/showcase/ → 空
□ npm run type-check → 0 errors
□ npm test --coverage → > 80%
```

### Gate 3（Phase 2 完成后）
```
□ Aholo 渲染正常
□ Aholo FPS 比 Spark 高 30%+
□ 多档位切换 FPS 变化可测量
```

### Gate 4（Phase 3 完成后）
```
□ 引擎切换 < 500ms，10 次零失败
□ 切换失败自动回退
□ 引擎选择器 UI 交互正常
```

### Gate 5（Phase 4 完成后）
```
□ 15 种预设全部可切换
□ 飞行路径平滑
□ 模板选择器 UI 交互正常
```

### Gate 6（Phase 5 + 商业补丁完成后）
```
□ 性能达标：加载<1.5s / 桌面60fps / 移动30fps / 内存<500MB
□ WebGL 预热生效（已预热后加载速度明显快于首次）
□ Service Worker 缓存注册成功（离线可访问）
□ Sentry 上报正常
□ SEO 元标签正确
□ a11y 通过
□ GA 事件上报正常
□ 用户引导正常
```

---

## 卷五：质量保障

### 商业级 9 大维度检查表

```
Gate 6 通过前，逐项确认：
  □ 功能完整：所有 58 个任务验收通过
  □ 性能达标：加载<1.5s / 桌面60fps / 移动30fps / 内存<500MB
  □ 稳定可靠：错误降级链完整 / WebGL 自动恢复 / 引擎切换回退
  □ 安全合规：无 XSS / 输入已转义 / 无敏感泄露
  □ 无障碍：键盘可操作 / aria-label 覆盖 / 色彩对比度>4.5:1
  □ 国际化：中英文界面 / 日期数字本地化
  □ 可监控：Sentry 上报 / Web Vitals 采集 / 用户行为分析
  □ 可维护：零 any 类型 / 测试>80% / 源码参考文档完整
  □ 可部署：CDN 缓存策略 / Service Worker 离线 / 回滚方案
```

### 风险矩阵

| 风险 | 概率 | 影响 | 应对 |
|------|------|------|------|
| Aholo API 与假设不匹配 | 高 | 中 | T-006 验证后调整；严重不符→退回纯Spark |
| Spark WASM 体积过大 | 中 | 高 | P-003 设预算3MB，超限懒加载 |
| 双 WebGL context 冲突 | 低 | 高 | P-001 沙盒验证双引擎共存 |
| iOS Safari 兼容问题 | 中 | 中 | P-004 测试 + iOS 跳过blur |
| 微信 X5 无 WebGL2 | 中 | 高 | T-504 降级到海报+提示 |
| 引擎切换时 WebGL 泄漏 | 低 | 高 | T-301 EngineManager 统一销毁 |
| 模型格式转换失败 | 中 | 中 | T-MP-01 回退到原格式 |
| 某任务卡住 > 3 天 | 中 | 中 | 跳过该功能，先出核心版本 |
| 上线后严重 Bug | 低 | 高 | 回滚 /showcase 路由 404 |

### 每周合规扫描命令

```
1. 引用检查：find showcase/ -name '*.ts' -o -name '*.tsx' | xargs grep -l 'pages/\|components/3d/' → 空
2. 类型检查：npm run type-check → 0 errors
3. 性能快照：npm run test:performance → 对比基线，下降 > 10% 需回退
4. 覆盖率：npm test --coverage --collectCoverageFrom='src/showcase/**' → > 80%
```

### 北极星三问（每个任务完成后）

```
① 是否偏离"让 3DGS 渲染更快更好"的核心目标？ 是→立即修正
② 是否引用了 pages/ 或 components/3d/ 的旧代码？ 是→立即修正
③ 是否导致现有测试失败？ 是→修复测试
```

### 全局降级决策树

```
Pre-Phase 沙盒:
  Spark正常+Aholo正常 → 双引擎 ✅
  Spark正常+Aholo失败 → 退回纯Spark（取消Phase 2）
  Aholo正常+Spark失败 → 退回纯Aholo（取消Phase 1）
  两者都失败 → 纯Three.js（无3DGS，只显示缩略图）

API 验证（T-006）:
  Aholo API 严重不符 → 退回纯Spark

Phase 1~5 某任务卡住 > 3天:
  跳过该功能，先出核心版本，后续迭代

上线后发现严重问题:
  路由 404 /showcase → 旧页面完全不受影响
```

---

## 卷六：源码学习路径

### 阅读源码的"黄金路线"

```
Spark 2.0 源码 src/opensource/spark/（由浅入深）：
  1. examples/                  ← 先跑官方示例（lod-stream.html / rad-load.html）
  2. dist/types/index.d.ts     ← API 入口，看对外暴露了什么
  3. dist/types/SplatLoader.d.ts  ← T-102 直接参考
  4. dist/types/PagedSplats.d.ts  ← T-102 直接参考
  5. dist/types/SplatMesh.d.ts    ← T-102 直接参考
  6. src/renderer/              ← 渲染管线（了解但不需修改）

Aholo Viewer 源码 src/opensource/aholo-viewer/（由浅入深）：
  1. website/examples/          ← 先跑官方示例
  2. packages/renderer/src/index.ts ← API 入口
  3. packages/renderer/src/lod/    ← Chunk-LOD（T-203 参考）
  4. packages/renderer/src/config/ ← 多档位配置（T-202 参考）
  5. packages/renderer/src/physics/ ← 物理碰撞（了解但不需实现）
```

### SparkAdapter/AholoAdapter 代码骨架（摘自 v3.0 源码映射）

```typescript
// SparkAdapter 核心骨架
class SparkEngineAdapter implements EngineAdapter {
  async mount(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, w/h, 0.01, 1000);
    this.spark = new SparkRenderer({ renderer: this.renderer });
    this.scene.add(this.spark);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    // 灯光系统（环境光0.6 + 方向光1.2 + 半球光0.3）
  }
  async loadModel(url: string) {
    const loaderType = getLoaderType(url);
    if (loaderType === 'paged') {
      const { paged } = await loadPagedSplat(url);
      this.splat = paged;
    } else {
      this.splat = await loadWithLod(url, { lod: true });
    }
  }
  setPerformanceTier(tier) {
    const budgets = { high: 6000000, medium: 3000000, low: 1000000 };
    this.lodBudget = budgets[tier];
  }
}

// AholoAdapter 核心骨架
class AholoEngineAdapter implements EngineAdapter {
  async mount(container: HTMLElement) {
    this.viewer = createViewer({ container });
  }
  async loadModel(url: string) {
    await this.viewer.loadSplat(url);
  }
  setPerformanceTier(tier) {
    const configs = { high: { quality: 'high' }, medium: { quality: 'medium' }, low: { quality: 'low' } };
    this.viewer.setConfig(configs[tier]);
  }
}
```

### 4 周源码阅读计划

```
Week 1（与 Pre-Phase/Phase 0 并行）：
  Spark 2.0 源码：
    src/opensource/spark/examples/                   ← 运行官方示例
    src/opensource/spark/dist/types/index.d.ts        ← API 入口
  输出：docs/references/spark-engine-notes.md

Week 2（与 Phase 1 并行）：
  Spark 2.0 源码（重点）：
    dist/types/SplatLoader.d.ts                      ← T-102 参考
    dist/types/PagedSplats.d.ts                      ← T-102 参考
  输出：docs/references/streaming-loader-notes.md

Week 3（与 Phase 2 并行）：
  Aholo Viewer 源码：
    website/examples/                                 ← 运行官方示例
    packages/renderer/src/lod/chunk-lod.ts            ← 重点阅读
    packages/renderer/src/config/presets.ts           ← 重点阅读
  输出：docs/references/aholo-viewer-notes.md

Week 4（与 Phase 3~4 并行）：
  对比分析 + 前沿论文研究：
    Spark vs Aholo 的 LoD 策略差异
    three/examples/jsm/postprocessing/（后处理参考）
    关注 CVPR 2026 3DGS 论文（WebSplatter wait-free sort 等）
  输出：docs/references/lod-algorithm-analysis.md
  输出：docs/references/cutting-edge-research.md
```

### 任务-源码参考表

| 任务 | 参考源码路径 |
|------|------------|
| T-102 | spark/dist/types/SplatLoader.d.ts, SplatMesh.d.ts, PagedSplats.d.ts |
| T-104 | spark/src/dyno/camera.ts |
| T-105 | three/examples/jsm/postprocessing/UnrealBloomPass.js |
| T-201 | aholo-viewer/packages/renderer/src/index.ts |
| T-202 | aholo-viewer/packages/renderer/src/config/presets.ts |
| T-203 | aholo-viewer/packages/renderer/src/lod/chunk-lod.ts |
| T-405 | three/examples/jsm/curves/CatmullRomCurve3.js |

---

## 卷七：时间线与统计

### 阶段时间

```
阶段              天数    Gate    任务数
─────────────────────────────────────────
Pre-Phase          5    Gate 0    8
Phase -1           2              3
Phase 0            3    Gate 1   11
Phase 1            6    Gate 2    8
Phase 2            5    Gate 3    4
Phase 3            3    Gate 4    4
Phase 4            5    Gate 5    5
Phase 5            6    Gate 6    8
商业补丁            2             7
─────────────────────────────────────────
总计              37             58
```

### 相对 v9.0 的 3 项新增

| 新增任务 | 目的 | 来源文档 |
|---------|------|---------|
| T-108 传统格式加载器 | 补齐 .glb/.obj/.stl 加载能力 | v4.0 遗漏 |
| T-S-07 WebGL 预热 | 模型点击加载时间减半 | v4.0 遗漏 |
| T-S-08 Service Worker 缓存 | 重复访问 < 0.5s 离线可用 | v4.0 遗漏 |

---

## 附录：文档废弃声明

### 最终验收标准摘要

```
performance:
  firstLoadTime < 1.5s    |  mobileFps > 30      |  desktopFps > 60
  engineSwitchTime < 500ms |  memoryUsage < 500MB  |  offlineCache < 0.5s

visual:
  noBlackScreen: true      |  posterFadeIn: true   |  postProcessing: true
  templateSwitch >= 15     |  flightPath: smooth

engine:
  dualEngine: true         |  autoSelection: true  |  manualSwitch: true
  seamlessTransition: true |  fallback: true

mobile:
  touchRotation: true      |  touchZoom: true      |  wechatCompatible: true
  performanceDegradation: true

codeQuality:
  zeroAny: true            |  testCoverage > 80%   |  lintZeroError: true
  isolationCheck: pass     |  typeStrict: true
```

### 一句话总结

```
37 天，58 个任务，7 道 Gate。
从沙盒验证到商业补丁，每步有验收、有回退、有源码参考。
最终交付：双引擎渲染 + 传统格式 + 模板系统 + 离线可用 + 商业级监控。
这是唯一有效执行方案，以上所有内容已吸收全部 9 份原文档的核心信息。
```

### 行业验证

```
2026 年 6 月社区调研确认：
  □ Spark 2.0 是 Three.js 生态最主流的 3DGS 方案（8.2K ⭐ PlayCanvas + 3.3K ⭐ Spark）
  □ Aholo Viewer 是性能最优的独立 3DGS 引擎（10亿 splat，3x 速度优势）
  □ 双引擎互补策略符合 CVPR 2026 WebSplatter 论文的多引擎趋势
  □ 渐进加载 + LoD 预算 + 注视点渲染是行业标准性能优化手段
  □ 物理隔离模块架构是最佳的前端工程实践
  □ 我们的 32 项技术指标覆盖了已知的所有优化维度

未发现任何需要补充的新技术或设计模式缺口。
```

---

## 附录：文档废弃声明

```
本文件 v9.1 是唯一有效方案。以下所有文档全部作废，其核心内容已完整吸收到本文件：

  双引擎顶尖渲染方案-v3.0.md          → 已吸收（源码路径+学习计划到卷六）
  双引擎终极提升方案-v4.0.md           → 已吸收（技术指标到卷一，传统格式+预热+缓存到卷三）
  双引擎最终评估与可执行任务书-v5.0.md  → 已吸收（详细任务步骤到卷三）
  双引擎审查与修正-v5.1.md             → 已吸收（API 修正+预处理到卷三）
  双引擎前端极致审查-v5.2.md           → 已吸收（Hook→纯类纠正到 T-106）
  双引擎零风险执行前审查-v6.0.md       → 已吸收（Pre-Phase 到卷三，风险矩阵到卷五）
  双引擎商业级执行质量保障-v7.0.md     → 已吸收（Gate Review 到卷四，商业补丁到卷三）
  Showcase双引擎最终可执行方案-v8.0.md  → 已吸收（架构到卷二）
  Showcase双引擎渲染最终可执行方案-v9.0.md → 已吸收（以上全部）

本文件已逐行比对全部 9 份源文档，确认为最终完整版。不再更新。
```
