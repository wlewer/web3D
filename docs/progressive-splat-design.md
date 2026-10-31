# 微尘渐进渲染技术 · 引擎插件化设计方案

> 目标：把 `SparkLodDemo` 中验证成熟的「骨架先行 + 微尘薄膜 + 交叉淡化」渐进渲染技术，
> 抽成**引擎无关、对两侧核心代码零/最小侵入**的可复用模块，使 `/showcase` 的本地 Spark 引擎
> 能一行调用即获得「毫秒级轮廓 → 即时可见 → 无精度条长等待」的体验。
>
> 设计第一原则：**算法已在共享层，本方案只抽「编排胶水」**；新模块是纯 TS 类（非 React），
> 通过可选回调/hooks 与宿主解耦，任何一侧回归都可一键熔断（开关）。

---

## 1. 背景与问题

### 1.1 showcase 为什么慢
- `EngineManager` → `SparkEngineAdapter.loadModel` 直接调 `loadSplatModel` **整包加载完才显示**。
- 期间 UI 用「海报垫底 + 精度条」遮盖黑屏/空白 → 用户感知为长等待。
- 本地 Spark 引擎**完全没用上**任何渐进渲染；而流式/大场景走的 `IframeAdapter`（SuperSplat）另算。

### 1.2 微尘技术现在藏在哪里（关键盘点）
| 层 | 位置 | 内容 | 是否共享 |
|:---|:---|:---|:---|
| 算法真源 | `components/3d/utils/pointCloudSkeleton.ts` | `loadGaussianProgressive`、骨架/薄膜绘制序、`animateCameraTo`、`boxesSimilar`、`SkeletonLike`、交叉淡化 | ✅ 已共享 |
| SOG 算法 | `components/3d/utils/skeleton/loadSogs.ts` | `loadSogs`、`SogSkeleton`（revealIndices / applyFilmClosedLoop / randomizeDrawOrder / filmCap 密度上限） | ✅ 已共享 |
| **编排胶水** | `pages/Test/SparkLodDemo.tsx` | 四阶段**顺序编排**、相机取景决策、海报淡出时机、阶段信号、诊断 `[FIT]` 镜像 | ❌ **仅 demo 私有** |

**结论**：重算法 90% 已在共享 utils；真正要抽的是「demo 里的编排 + 取景决策 + 阶段信号」这一层薄胶水。
这恰恰是最适合抽出来做插件的部分——不动任何算法，风险面极小。

### 1.3 生产侧已有半套
`Base3DViewer → ModelLoader` 的 `.splat` 分支已接 `loadGaussianProgressive`，但 showcase 走自己的
`EngineManager`，**根本没调 Base3DViewer**，故享受不到。本方案让 showcase 直接复用同一套真源。

---

## 2. 设计原则（不可妥协）

1. **单一真源**：编排只实现一次（新模块），demo 与 showcase 都调用它；修一处，两侧同受益。
2. **引擎/框架无关**：新模块是纯 TS 类，不 import 任何 React 组件、不碰任何页面。
   依赖面仅：`three`、`@sparkjsdev/spark`、`pointCloudSkeleton`、`loadSogs`。
3. **可选、可熔断**：渐进是 `SparkEngineAdapter` 的一个 **默认开、可关** 的选项；任何回归 → 翻开关即回退到原 `loadSplatModel`，不影响主链路。
4. **接口向后兼容**：`EngineAdapter` 新增字段一律 `optional`；`loadModel(options)` 新增字段一律可选。
   现有 5 个适配器（spark/iframe/threepipe/mkkellogg/aholo）的现有行为**一行不改**。
5. **宿主拥有 DOM**：模块**不创建/不持有任何 DOM**（海报、控制条、chips 都是宿主的）。
   模块只通过 `onStage / onFit / onProgress` 回调发信号，宿主自行决定如何呈现。
6. **生命周期对称**：`unmount()` 必须完整释放（停止动画、dispose 骨架与 splat、移除监听）。
   因为 `EngineManager` 切引擎/回退链会频繁 mount/unmount 适配器。

---

## 3. 目标架构

### 3.1 模块定位
- 新文件：`src/components/3d/utils/progressiveSplat.ts`
- 形态：**纯 TS 类 `ProgressiveSplat`**（非组件）。若未来有 React 页面需要，再包一层薄 `<ProgressiveSplatViewer>` / `useProgressiveSplat` hook——但 showcase 的适配器是类，直接用类最自然、零额外耦合。
- 可插拔证据：同一类可被 ① `SparkEngineAdapter`（showcase）② `SparkLodDemo`（测试页）③ 任意未来页面 三处实例化。

### 3.2 接口定义（草案）

```ts
// 阶段事件：骨架先行 → 薄膜闭环 → 写实填充 → 真高斯接管 → 完成
export type ProgressiveStage = 'skeleton' | 'film' | 'fill' | 'handoff' | 'done';

export interface StageInfo {
  stage: ProgressiveStage;
  /** 进度 0~1（填充阶段细粒度可用） */
  progress?: number;
  /** 取景盒（onFit 用） */
  box?: { min: [number, number, number]; max: [number, number, number] };
  /** 调试/可读标签 */
  tag?: string;
}

export interface ProgressiveSplatHooks {
  /** 阶段切换（UI 据此渲染 chips / 淡出海报） */
  onStage?: (info: StageInfo) => void;
  /** 取景动作（demo 的 [FIT] 镜像继续复用：means 盒 / 剪影密集盒精化） */
  onFit?: (tag: string, box: THREE.Box3) => void;
  /** 细粒度下载/解码进度（可选，给精度条降级显示） */
  onProgress?: (p: number) => void;
  /** 视口提供器：薄膜闭环需当前相机+画布尺寸算密度上限 */
  getViewport?: () => { camera: THREE.Camera; width: number; height: number };
}

export interface ProgressiveSplatOptions {
  url: string;
  spark: SparkRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls?: OrbitControls;
  modelTransform?: ModelTransformParams;
  signal?: AbortSignal;
  hooks?: ProgressiveSplatHooks;
}

export class ProgressiveSplat {
  /** 统一入口：内部按格式分发 SOG / .splat / .ply / .spz / 流式 */
  async load(opts: ProgressiveSplatOptions): Promise<void>;
  /** 容器尺寸变化：重算视口并（如需）重跑薄膜闭环 */
  resize(w: number, h: number): void;
  /** 对称释放：停动画 + dispose 骨架/splat + 移除监听 */
  unmount(): void;
}
```

### 3.3 内部编排（四阶段，沿用已验证逻辑）

```
load(opts)
 ├─ 1) 解析格式
 │     SOG(meta.json / .sog / streaming) → loadSogs(...)
 │     其他(.splat/.ply/.spz)           → loadGaussianProgressive(...)
 │
 ├─ 2) 骨架先行（毫秒级）
 │     revealIndices(全剪影) → randomizeDrawOrder（截断=空间均匀，防止偏斜回归）
 │     → onStage('skeleton')
 │
 ├─ 3) 薄膜闭环（落点即定标）
 │     applyFilmClosedLoop(getViewport())  // filmCap 按全量投影面积定标，无反馈死循环
 │     → onStage('film')
 │
 ├─ 4) 取景（复用已修好的防俯冲逻辑，经 onFit 外发）
 │     means 盒权威取景 → 剪影密集盒精化（剔除 floater，避免 L4 俯冲回归）
 │
 ├─ 5) 写实填充 + 交叉淡化
 │     loadGaussianProgressive / loadSogs 的 fill 序推进；densityCapActive=true
 │     骨架与真高斯交叉淡化接管 → onStage('fill')…onStage('handoff')
 │
 └─ 6) 完成：onStage('done')；宿主据此淡出海报
```

> 算法细节（filmCap 定标、洗牌、闭环三段、取景精化）**全部已在 `loadSogs.ts` / `pointCloudSkeleton.ts` 中**，
> 本模块只负责「按顺序调用 + 信号外发」，不重写任何算法。

### 3.4 统一加载入口的分发规则
| 输入 | 走哪个真源 | 说明 |
|:---|:---|:---|
| `meta.json` / `.sog` / `?streaming` | `loadSogs` | SOG 流（西红柿类） |
| `.splat` / `.ply` / `.spz` | `loadGaussianProgressive` | 标准 3DGS |
| 其余传统网格(glb/obj) | **不接管**，回退 `loadSplatModel` | 插件只管高斯族；网格继续走原路径 |

---

## 4. 与两侧代码的融合（最小影响）

### 4.1 对 `SparkLodDemo.tsx`（测试页）
- **做法**：把页内编排逻辑改为 `new ProgressiveSplat().load({...})`，通过 `hooks` 把 `onStage/onFit/onProgress` 接到现有诊断（日志面板、`[FIT]` 镜像、FPS、调参滑块、双击重焦、翻转）。
- **保留不动**：模型库拉取、调参面板（dotTuning/progressiveSpeed 仍经单例读写）、双击重焦、翻转、GPU 自动恢复、`__wbDebug` 出口。
- **影响**：仅删「编排胶水」、加「模块调用 + hooks 接线」；行为在 tsc + e2e 帧证据下应完全一致。

### 4.2 对 showcase 引擎（核心诉求）
- `SparkEngineAdapter`：
  - `loadModel(url, options)` 新增可选 `progressive?: boolean = true`、`onStage?`。
  - `progressive` 为真 → 内部 `new ProgressiveSplat().load(...)`；为假 → **维持原 `loadSplatModel` 路径**（熔断兜底）。
  - `unmount()` 中若存在 `ProgressiveSplat` 实例则一并 `unmount()`（生命周期对称）。
  - `resize()` 透传 `resize(w,h)` 给实例。
- `EngineAdapter` 接口（`showcase/types/showcase.ts`）：`loadModel` 的 `options` 类型加可选 `progressive`、`onStage`；其余方法签名不变。
- `EngineManager.loadModel(options)`：把 `progressive` / `onStage` 透传给适配器（可选字段，向后兼容）。
- **完全不动**：`IframeAdapter`（流式最佳路径保留）、`ThreepipeAdapter`、`MKelloGGAdapter`、`AholoAdapter`、回退链、状态机、截图、相机存取。

### 4.3 对 `ShowcasePage` UI
- 把「海报 + 精度条」替换为**阶段 chips**（`骨架先行 → 薄膜 → 写实 → 完成`），由 `engine.onStage` 驱动。
- 海报淡出由 `onStage('handoff'/'done')` 触发（宿主自有 DOM，模块不碰 DOM——符合原则 5）。
- 精度条降级为可选副信息（订阅 `onProgress`）。

---

## 5. 影响面清单（透明审计）

| 文件 | 改动 | 不动 |
|:---|:---|:---|
| `components/3d/utils/progressiveSplat.ts` | **新增**（核心模块） | — |
| `pages/Test/SparkLodDemo.tsx` | 删编排胶水、加模块调用 + hooks 接线 | 调参/双击/翻转/恢复/诊断 |
| `showcase/engine/SparkEngineAdapter.ts` | `loadModel` 加 progressive 开关 + onStage；`unmount/resize` 透传 | 网格路径、灯光、LoD、fps |
| `showcase/types/showcase.ts` | `LoadModelOptions` 加 2 个可选字段 | 其余接口 |
| `showcase/engine/EngineManager.ts` | `loadModel` 透传 2 个可选字段 | 选择/回退/状态机/截图 |
| `showcase/pages/ShowcasePage.tsx` | 阶段 chips 替换海报+精度条 | 其余布局/交互 |
| `IframeAdapter` / 其他 3 适配器 | — | **全不动** |
| `Base3DViewer` / `ModelLoader` | — | **全不动**（算法真源） |
| `pointCloudSkeleton.ts` / `loadSogs.ts` | — | **全不动**（算法真源） |

---

## 6. 风险与缓解

| 风险 | 缓解 |
|:---|:---|
| 取景二次俯冲（西红柿 L4 回归） | 模块内**复用已修好的** means 盒权威 + 剪影密集盒精化；`onFit` 让 demo 继续可视化验证 |
| 薄膜偏亮/无颗粒（截断偏斜） | 复用 `randomizeDrawOrder` + `filmCap` 全量投影定标；已在 r9 验证达标 |
| 切引擎/回退时资源泄漏 | `ProgressiveSplat.unmount()` 对称释放；适配器 unmount 必调 |
| SOG vs 非 SOG 行为分裂 | 单一 `load()` 入口内部按格式分发，调用方无感 |
| showcase 大场景/流式仍慢 | 流式与超大场景走 `IframeAdapter`（不动），插件只接管本地 Spark 高斯族 |
| 任一回归需快速止血 | `progressive` 默认开、可关，翻开关即回退原路径 |

---

## 7. 灰度与回滚

- 开关即熔断：`SparkEngineAdapter` 的 `progressive` 默认 `true`；若上线观察有异常，置 `false` 立即回退。
- 可先做 A/B：URL `?progressive=0` 关闭，便于对比验证。
- demo 与 showcase 共用同一模块 → 任一侧的修复自动惠及另一侧，无双份维护。

---

## 8. 实施阶段

- **Phase 0 · 抽模块**：`progressiveSplat.ts` 落地，编排逻辑迁入；demo 改为调用并接 hooks（行为不变验证）。
- **Phase 1 · 接引擎**：`SparkEngineAdapter` 加开关 + onStage 透传；`EngineAdapter`/`EngineManager` 加可选字段。
- **Phase 2 · UI**：`ShowcasePage` 阶段 chips 替换海报+精度条；海报淡出接 `onStage`。
- **Phase 3 · 回归**：西红柿(SOG) / 小猫(.splat) / .ply / 流式 四模型；重点验证取景无俯冲、薄膜入窗、交叉淡化无缝、`tsc` 零红线 + e2e 帧证据。

---

## 9. 验证方案

1. `tsc -b` 零红线（两侧）。
2. e2e 取景轨迹（`[FIT]`）确认：起点取景 → 一次密集盒精化 → 无退场二次飞行（西红柿复测 r9 同款轨迹）。
3. 帧证据：L2 薄膜=彩色微尘轮廓、L4 写实填充、final=完整渲染；均亮/uniCV 在窗口（沿用 `verify-dust-quality.mjs`）。
4. showcase 实操：打开模型瞬间见轮廓（非海报黑屏），chips 走完四阶段，无精度条长等待；双击重焦、截图、相机存取不受影响。
5. 熔断验证：`?progressive=0` 回到原 `loadSplatModel` 行为，确认兜底可用。

---

*本方案刻意只抽「编排胶水」，算法真源（pointCloudSkeleton / loadSogs）与 Base3DViewer / Iframe 路径一律不动，
从而保证对两侧核心功能的最小侵入；所有新增均为可选字段 + 可熔断开关。*
