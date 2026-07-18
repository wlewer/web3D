# Spark 2.0 vs Aholo Viewer 全面技术对比 & 双引擎方案

> 从架构、性能、集成度、体验全面分析双引擎战略
> 日期：2026-06-28

---

## 一、两大引擎的基因差异

### 1.1 技术流派

```
Spark 2.0                       Aholo Viewer
────────────                     ────────────
World Labs（李飞飞团队）           群核科技（酷家乐母公司）
Three.js 生态                   独立自研引擎
"先有场景，再加3DGS"             "先有3DGS，再渲染"
MIT 开源                        MIT 开源
3.3K⭐                          新生项目
npm: @sparkjsdev/spark          npm: @manycore/aholo-viewer
```

### 1.2 架构差异

```
Spark 2.0 架构：
  Three.js Scene ← SparkRenderer ← SplatMesh / loadRad
      ↑                ↑
  OrbitControls     Three.js 灯光/相机/场景
  └── 一切都是在 Three.js 体系内

Aholo Viewer 架构：
  独立 GL 上下文（自建 Canvas）
  └── Chunk-LOD Tree ← SplatLoader ← .ply/.spz/.sog
        ↑
  自研渲染管线（不依赖 Three.js）
  └── 多档位预制（效果/性能/极限）
```

### 1.3 核心特性对比表

| 对比维度 | Spark 2.0 (v2.1.0) | Aholo Viewer (v1.5.1) | 差异分析 |
|---------|-------------------|---------------------|---------|
| **引擎类型** | Three.js 插件 | **独立渲染器** | 互补，非竞争 |
| **渲染速度** | 🅱 基准 | **🅰+ 快3倍** | Aholo 大幅领先 |
| **内存占用** | 🅱 基准 | **🅰+ 节省50%** | Aholo 更省 |
| **最大splats** | 1亿 | **10亿** | Aholo 多10倍 |
| **LoD策略** | 逐splat分级 | **按数据块分级(chunk)** | Aholo 缓存命中率更高 |
| **流式加载** | ✅ .RAD格式 | ✅ 自研chunk流式 | 都支持 |
| **后处理特效** | ❌ 无 | ✅ 多档位配置 | Aholo 有内置 |
| **物理碰撞** | ❌ 无 | ✅ 体素碰撞系统 | Aholo 独有 |
| **Three.js集成** | ✅ 原生 | ❌ 独立（可桥接） | Spark 可直接用 Three 生态 |
| **装饰系统** | ✅ 粒子/展示台/标签 | ❌ 无 | Spark 有现成的 |
| **模板定制** | ✅ 完全可控 | 🟡 API参数调 | Spark 更灵活 |
| **版本活跃度** | 月更（2.1.0） | 周更（1.5.1，4天前） | 都很活跃 |
| **文档** | sparkjs.dev 完整 | aholojs.dev 完整 | 都不错 |
| **微信小程序** | WebGL2 兼容 | 需测试 | 待验证 |

---

## 二、双引擎战略的理论基础

### 2.1 为什么单一引擎不够？

```
单一引擎的局限：

Spark 2.0 的短板：
  └── 性能不够极致（比 Aholo 慢3倍）
  └── 无内置后处理（需自己写 bloom/tone mapping）
  └── 大场景性能衰减快（1亿以上）
  └── 无物理碰撞系统

Aholo Viewer 的短板：
  └── 无 Three.js 集成（不能直接用 Three 的装饰/灯光系统）
  └── 无模板系统（API 调参不如 Three.js 灵活）
  └── 未在项目中集成过（集成成本高）
  └── 社区小（新生项目，问题可能多）
```

### 2.2 双引擎互补关系

```
┌──────────────────────────────────────────────────────────┐
│                  双引擎共存的合理性                        │
│                                                          │
│      Spark 2.0 强项              Aholo Viewer 强项        │
│      ──────────────              ────────────────        │
│      ✅ 模板系统                   ✅ 极致渲染速度           │
│      ✅ Three.js 装饰             ✅ 超大场景(10亿)        │
│      ✅ 自定义交互                 ✅ 多档位性能配置        │
│      ✅ 已有集成基础               ✅ 内存更省              │
│      ✅ 相机路径动画               ✅ 物理碰撞系统          │
│      ✅ 产品标签标注               ✅ 内置后处理            │
│      ──────────────              ────────────────        │
│      ❌ 性能不够极致               ❌ 无 Three.js 生态      │
│      ❌ 大场景吃力                 ❌ 无模板系统            │
│      ❌ 无后处理                   ❌ 集成成本高            │
│      ──────────────              ────────────────        │
│      最佳场景：                      最佳场景：              │
│      模板展示、交互编辑             纯浏览、大场景、低端设备 │
└──────────────────────────────────────────────────────────┘
```

---

## 三、双引擎用户体验设计

### 3.1 用户视角的渲染模式切换

```
用户在展示页可以看到两种模式：

┌────────────────────────────────────────┐
│          🚀 极致性能 | ✨ 定制展示       │  ← 用户选择
│          ─────────────────               │
│          Aholo      Spark 2.0           │
└────────────────────────────────────────┘

"极致性能" 模式（Aholo Viewer）：
  └── 最流畅的渲染体验
  └── 自动选择最佳性能档位
  └── 适合：快速浏览、低端设备、大场景

"定制展示" 模式（Spark 2.0 + Three.js）：
  └── 可切换灯光/背景/相机模板
  └── 产品标签、热点标注
  └── 适合：作品展示、交互式体验、模板编辑
```

### 3.2 自动引擎选择规则

```typescript
// 智能引擎选择
function selectEngine(context: EngineContext): EngineType {
  const { deviceTier, splatCount, userPreference, interactionMode } = context;
  
  // 用户手动选择优先
  if (userPreference === 'performance') return 'aholo';
  if (userPreference === 'interactive') return 'spark';
  
  // 自动选择规则
  if (splatCount > 5_000_000) return 'aholo';    // 超大场景 → Aholo
  if (deviceTier === 'low') return 'aholo';        // 低端设备 → Aholo（更省）
  if (interactionMode === 'template') return 'spark'; // 模板编辑 → Spark
  if (interactionMode === 'annotate') return 'spark';  // 标注功能 → Spark
  
  // 默认策略
  return deviceTier === 'high' ? 'spark' : 'aholo';
}
```

### 3.3 引擎切换体验

```
同一场景，两种渲染——切换引擎时：

引擎切换流程：
  1. 用户点击切换按钮
  2. 当前引擎暂停渲染（保存相机位置）
  3. 创建目标引擎上下文（复用 Canvas？或创建新 Canvas）
  4. 加载同一模型到目标引擎
  5. 恢复相机位置
  6. 开始渲染
  7. 整个过程 < 500ms（几乎无感）

技术实现：
  ┌────────────────────────────────────┐
  │  Canvas 共享方案                     │
  │                                      │
  │  方案A：双 Canvas 叠加               │
  │    ├── Canvas-1 (Spark) z-index: 1  │
  │    ├── Canvas-2 (Aholo) z-index: 1 │
  │    └── 切换时淡入淡出               │
  │                                      │
  │  方案B：单 Canvas 切换（推荐）        │
  │    ├── 销毁当前引擎 WebGL 上下文     │
  │    ├── 创建目标引擎上下文             │
  │    └── 最简单的实现，切换<300ms      │
  └────────────────────────────────────┘
```

---

## 四、技术集成方案

### 4.1 双引擎架构图

```
┌──────────────────────────────────────────────────────────────┐
│               React 展示层（Showcase 模块）                    │
│  ┌───────────┐  ┌───────────┐  ┌───────────┐  ┌───────────┐ │
│  │ 引擎选择器 │  │ 模板面板  │  │ 交互工具栏 │  │ 信息浮层  │ │
│  └─────┬─────┘  └─────┬─────┘  └─────┬─────┘  └─────┬─────┘ │
│        └──────────────┼──────────────┼──────────────┘        │
└───────────────────────┼──────────────┼────────────────────────┘
                        ▼              ▼
              ┌──────────────────────────────┐
              │    统一渲染适配层              │
              │    UnifiedShowcaseRenderer   │
              │  ┌────────┐  ┌────────────┐  │
              │  │ Spark  │  │ Aholo      │  │
              │  │ Engine │  │ Engine     │  │
              │  └────┬───┘  └─────┬──────┘  │
              └───────┼────────────┼──────────┘
                      │            │
              ┌───────▼──┐  ┌──────▼───────┐
              │ Three.js  │  │ Aholo 自研   │
              │ 场景      │  │ 渲染管线     │
              │ Spark     │  │ Chunk-LOD    │
              │ Renderer  │  │ 流式加载     │
              │ .RAD/.ply │  │ .ply/.spz    │
              └───────────┘  └──────────────┘
```

### 4.2 统一渲染适配层接口

```typescript
// showcase/engine/EngineAdapter.ts
// 两个引擎的统一接口

interface EngineAdapter {
  // 生命周期
  mount(container: HTMLElement): Promise<void>;
  unmount(): Promise<void>;
  
  // 加载
  loadModel(url: string, options?: LoadOptions): Promise<void>;
  unloadModel(): Promise<void>;
  
  // 渲染控制
  render(): void;              // 单帧渲染
  startLoop(): void;           // 开始动画循环
  stopLoop(): void;            // 停止动画循环
  
  // 相机
  getCamera(): CameraState;
  setCamera(state: CameraState): void;
  resetCamera(): void;
  
  // 性能控制
  setPerformanceTier(tier: 'high' | 'medium' | 'low'): void;
  
  // 事件
  onRenderReady: (() => void)[];
  onRenderError: ((err: Error) => void)[];
  onFpsUpdate: ((fps: number) => void)[];
}

// Spark 2.0 适配器
class SparkEngineAdapter implements EngineAdapter { /* ... */ }

// Aholo 适配器
class AholoEngineAdapter implements EngineAdapter { /* ... */ }
```

### 4.3 模型预处理流程

```
两种引擎共用同一套模型源文件，预处理流程：

用户上传 .ply / .spz
        │
        ├── spark build-lod → .RAD 格式（Spark 2.0 用）
        └── aholo convert → .aholo 格式（Aholo 用）

        存储于同一个模型目录下：
        models/
          └── {model-id}/
              ├── model.ply           ← 原始文件
              ├── scene.rad/          ← Spark 2.0 流式格式
              │   ├── header.json
              │   └── lod*.bin
              ├── scene.aholo/        ← Aholo 流式格式
              │   ├── manifest.json
              │   └── chunk*.dat
              └── thumbnail.webp      ← 通用缩略图
```

### 4.4 集成工作量预估

| 阶段 | 任务 | 工时 | 引擎 |
|------|------|------|------|
| **Phase 0** | 升级 Spark 到 2.1.0 | 0.5天 | Spark |
| | 补齐 Spark 流式加载 + LoD + 注视点 | 2天 | Spark |
| | 设备分级检测 + WebP 海报 | 1天 | 通用 |
| **Phase 1** | 集成 Aholo Viewer（npm install + 基础渲染） | 1天 | Aholo |
| | 创建 AholoEngineAdapter | 1天 | Aholo |
| | 创建 UnifiedShowcaseRenderer | 1天 | 统一 |
| | 模型预处理流水线（双格式） | 1天 | 通用 |
| **Phase 2** | 引擎选择器 UI + 自动选择逻辑 | 1天 | 通用 |
| | 引擎无缝切换（保存/恢复相机） | 1天 | 通用 |
| | Aholo 多档位配置 UI | 0.5天 | Aholo |
| **Phase 3** | 详细对比测试 + 性能调优 | 2天 | 通用 |
| | 移动端适配双引擎 | 1天 | 通用 |
| **总计** | | **12天** | |

---

## 五、双引擎 vs 单一引擎决策树

### 5.1 选择哪个开发策略？

```
你的项目有以下三种选择：

选项A：单一 Spark 2.0（保守，3天）
  ├── 补齐流式/LoD/海报
  ├── 性能提升：加载10s→2s, FPS 15→30
  ├── 风险：低（已集成）
  └── 够用程度：大概够用（对于<10万splat场景）

选项B：单一 Aholo（激进，7天）
  ├── 全新集成
  ├── 性能提升：加载<1s, FPS 45+
  ├── 风险：高（全新引擎，无 Three 生态）
  └── 够用程度：性能极致，但定制受限

选项C：双引擎（推荐，12天）
  ├── 兼顾性能 + 定制
  ├── 用户可选/自动切换
  ├── 风险：中（有回退方案：一个不行用另一个）
  └── 够用程度：既有极致性能(Aholo)又有深度定制(Spark)
```

### 5.2 推荐路线图

```
推荐选项C（双引擎），但分阶段实施：

Week 1：先让 Spark 跑满
  ├── 升级 Spark 2.1.0
  ├── 加流式加载 + LoD + 海报
  └── 快速见效（SEO友好、用户体验立即提升）

Week 2：集成 Aholo
  ├── 创建 EngineAdapter
  ├── 实现统一渲染层
  └── 跑通 Aholo 基础渲染

Week 3：双引擎切换
  ├── 引擎选择器 UI
  ├── 无缝切换
  ├── 模型双格式预处理
  └── 上线测试

Week 4：调优
  ├── 性能对比数据收集
  ├── 自动选择规则调优
  └── 用户反馈修改
```

---

## 六、结论

### 双引擎战略是否必要？——是的，非常合理

```
Spark 2.0 和 Aholo Viewer 不是竞争关系，而是互补关系：

  Spark 2.0 = "展示平台"     → 模板、交互、标注、定制
  Aholo Viewer = "渲染引擎"  → 速度、容量、多档位性能

  两者共存 = 既有深度定制能力，又有极致性能保障
```

### 最终建议

```
✅ 双引擎是正确方向
   └── 避免单一引擎的体验限制
   └── 给用户选择权："要性能"或"要定制"
   └── 一个引擎出问题，另一个是安全网

✅ 分阶段实施
   └── Week 1: Spark 用满（低风险，立即见效）
   └── Week 2: Aholo 集成（技术验证）
   └── Week 3: 双引擎切换（用户可见）
   └── Week 4: 调优 + 数据验证

✅ 总投资 12 天
   └── 但 Week 1 就有产出（Spark 优化），
   └── 后续每周末都有可上线的增量改进
```
