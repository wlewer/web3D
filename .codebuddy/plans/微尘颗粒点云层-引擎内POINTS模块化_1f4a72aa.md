---
name: 微尘颗粒点云层-引擎内POINTS模块化
overview: 先产出 demo（spark-lod-demo/pointCloudSkeleton.ts）与引擎 L1-L4 的详细代码逻辑对比分析文档，然后在 viewer26 引擎内新建模块化「微尘 POINTS 层」（一期灰白暖调，quad/GLSL 与 LOD/WGSL 双后端，覆盖 meta/SOG/LOD/spz 等格式），L1/L2 由真硬点均匀生长渲染、交接期与 splats 交叉淡化，L4 终态逐位不变；全链规范注解+探针验证。
todos:
  - id: demo-analysis-doc
    content: 产出 demo vs 引擎详细代码逻辑对比分析文档（pointCloudSkeleton 算法全解+差异表+移植映射），落盘 docs/04-开发文档
    status: completed
  - id: m31-points-core
    content: 新建 m31-wb-points.js：centers 读取+Fisher-Yates 洗牌索引+POINTS 网格+屏幕双钳制 shader（1.3~2.5px）+圆盘 mask+灰白暖调+fail-soft
    status: completed
    dependencies:
      - demo-analysis-doc
  - id: m31-growth-wiring
    content: 生长调度接线：m31 读 __wbPhase 驱动索引生长与末段 alpha 淡化；m15 补 growth 广播；m14 uWbPointsOn 让位闸（尘埃期 splat 隐藏）
    status: completed
    dependencies:
      - m31-points-core
  - id: m31-lod-route
    content: LOD/WGSL 路线接入：m27 瓦片节点 centers 追加入池+WGSL 尘埃让位闸，与 quad 同口径
    status: completed
    dependencies:
      - m31-growth-wiring
  - id: m31-tuning-api
    content: 运维模块化：__wbPoints.tune()/state() 诊断口+DOT_SAFE_DOMAIN 安全域旋钮（URL/sessionStorage）+坏值自愈
    status: completed
    dependencies:
      - m31-growth-wiring
  - id: verify-grain-probe
    content: 验证：_diag_dust 四点 grain/luma 对比（目标 L2 接近 demo 0.545 量级、L4 逐位不变）+probe 双路线全链（狮子山/日晷）+_diag_cam 相机不回归
    status: completed
    dependencies:
      - m31-lod-route
      - m31-tuning-api
  - id: annotate-and-memory
    content: bump _cb/VIEWER_VERSION；闭环规范 §2 铁律追加「POINTS 层契约」；更新四层架构记忆
    status: completed
    dependencies:
      - verify-grain-probe
  - id: quality-review
    content: 用 [subagent:web3d-quality-reviewer] 审查 m31 及接线改动质量并修复清单项
    status: completed
    dependencies:
      - annotate-and-memory
---

## Product Overview

以 `/test/spark-lod-demo`（pointCloudSkeleton.ts 产品级共享管线）的「微尘颗粒均匀点云」为权威观感基准，在 viewer26 引擎 iframe 内新建**模块化微尘 POINTS 层**，使 showcase 的 L1（微尘骨架）→L2（填充）两阶段以「屏幕恒定硬点、均匀生长、暗隙保留」的方式呈现，末段与真高斯交叉淡化交接；L4 终态逐位不变。先产出 demo 与引擎 L1-L4 的详细代码逻辑对比分析文档，再实施。

## Core Features

- **详细代码逻辑分析文档**：demo 算法全解（硬点渲染/双钳制点径/均匀生长/密度收细/覆盖率闭环/交接）vs 引擎现状（软高斯缩点+硬化）逐项对比与移植映射
- **引擎内 POINTS 微尘层**（新 mod）：PlayCanvas POINTS 网格 + 屏幕点径钳制 shader（1.3~2.5px）+ Fisher-Yates 均匀洗牌生长，一期灰白暖调（彩色二期）
- **双路线覆盖**：quad/meta/SOG（GSPL）+ LOD/WGSL（octree 节点级生长）同步接入；spz/.splat 静态路线已具备（确认启用即可）
- **渲染责任交接**：L1/L2 视觉由 POINTS 层承担（splat 尘埃让位），末段 15% 交叉淡化 → L4 逐位原生
- **模块化运维**：调参 API（屏幕最大/最小像素、生长倍速、颜色掺比，安全域+坏值自愈）+ 诊断口 state()
- **全链验证与注解**：_diag_dust 四点 grain/luma 对比、probe 双路线闸门、L4 逐位基线、规范文档+记忆

## Tech Stack

- 引擎：viewer26（PlayCanvas）运行时 chunk/uniform 注入 mods 体系（禁改 vendor-engine.js 磁盘文件）
- 数据源：`getApplication() → root.findComponents('gsplat') → resource.centers`（真实坐标 Float32Array，已被 tests/_diag_bound.mjs 验证可读）
- 参照实现：`src/web-frontend/src/components/3d/utils/pointCloudSkeleton.ts`（只读移植算法，不引入 THREE 到 iframe）
- 验证：tests/probe.mjs（规则230）+ _diag_dust/_diag_cam/_diag_bound

## Implementation Approach

**方法**：新建 `m31-wb-points.js` 模块承载 POINTS 微尘层全部逻辑，m15（时间轴真源）/m14（quad 闸门）/m27（LOD）只做接线，形成「一处算法、两路适配」的模块化结构。

**关键技术决策**：

1. **生长不重传顶点**：positions 一次性入 VertexBuffer，另建 Fisher-Yates 洗牌的 Uint32Array 索引缓冲，逐帧只推进 `mesh.primitive.count`（索引数）实现均匀生长——300 万点 O(n) 一次性、每帧 O(1)。
2. **屏幕双钳制 shader**：vertex 端 `gl_PointSize = clamp(投影点径, uMinPtPx, uMaxPtPx)`（默认 1.3~2.5px，demo 同值）；fragment 端圆盘 mask（`length(gl_PointCoord-0.5)>0.5 ⇒ discard`）+ depthWrite on ⇒ 硬点不叠层、暗隙天然（demo 本质）。
3. **渲染责任交接**：POINTS 层激活期间，m14 对 splat 尘埃下发「隐藏闸」（复用 uWbDust 通道：POINTS 激活时尘埃期 splats scale→0），避免双层叠影；末段 SKEL_HANDOVER_P=0.85 起 POINTS alpha→0、splats 尺寸/alpha 照现有窗口回归——同一管线内交接，无第二渲染器跳变（遵守 2026-09-30 裁决）。
4. **时间轴单一真源**：m31 不自建时钟，读 `window.__wbPhase`（m15 真源）驱动 revealed 数——L1 骨架水位→L2 长满→末段淡化全部继承 m15/m18 倍速/压缩，天然兼容现有节奏定稿。
5. **LOD 路线**：m27 逐瓦片解析后把该节点 centers 追加入 POINTS 池（池按 LOD 粗→细天然生长），setPhaseFromProgress 同口径驱动；WGSL 侧 splat 尘埃让位同 m14。
6. **模块化运维**：`window.__wbPoints = { tune(), state(), DOT_SAFE_DOMAIN }`——URL `?wbpts=`/sessionStorage 旋钮 + 安全域 + 坏值自愈（照抄 demo DOT_SAFE_DOMAIN 模式），为后续彩色二期/密度闭环留扩展点。

**性能与可靠性**：300 万点 positions 36MB + 索引 12MB（一次性，加载期分块写入）；POINTS 光栅化 300 万点单 pass，demo 435M 模型同规模已验证可行；全部 fail-soft（centers 缺失/Buffer 创建失败 ⇒ 层不启用，回退现有四刀观感）；L4 后 mesh.enabled=false 释放显存。

```mermaid
graph TD
  A[m15-wb-skeleton 时间轴真源] -->|__wbPhase phase/skelScale/prog| B[m31-wb-points POINTS 层]
  B -->|revealed=索引数生长/alpha 淡化| C[PlayCanvas POINTS Mesh<br/>双钳制点径+圆盘mask]
  B -->|POINTS 激活期| D[m14 uWbDust splat 尘埃让位闸]
  B -->|POINTS 激活期| E[m27 WGSL 尘埃让位闸]
  F[m10 sceneBound/centers] -->|resource.centers| B
  C -->|末段交叉淡化| G[L4 原生 splats 逐位不变]
  H[m27-wb-octree-fx LOD 瓦片解析] -->|节点 centers 追加| B
```

## Directory Structure Summary

```
backend/static/supersplat-viewer26/
├── mods/
│   ├── m31-wb-points.js          # [NEW] POINTS 微尘层核心模块：网格构建(centers+洗牌索引)、
│   │                             #   屏幕双钳制 shader、圆盘 mask、生长调度(读 __wbPhase)、
│   │                             #   末段 alpha 交叉淡化、tune()/state() 运维 API、fail-soft
│   ├── m14-wb-reveal.js          # [MODIFY] pushUniform 增加 uWbPointsOn 下发；quad 尘埃期
│   │                             #   splat 让位分支（POINTS 激活时尘埃 scale→0，L4 不变）
│   ├── m15-wb-skeleton.js        # [MODIFY] __wbPhase 广播补 growth 字段（L1/L2 水位与
│   │                             #   POINTS 开关语义），供 m31 单一真源驱动
│   ├── m27-wb-octree-fx.js       # [MODIFY] LOD 路线：瓦片解析后节点 centers 追加入 points 池；
│   │                             #   WGSL 尘埃让位闸（同 m14 口径）
│   └── index.html                # [MODIFY] 挂载 m31 script（_cb 戳）；m14/m15/m27 _cb bump
├── docs/04-开发文档/
│   └── 微尘颗粒点云-demo与引擎对比分析-v1.0.md  # [NEW] 详细代码逻辑分析：pointCloudSkeleton
│                                               #   算法全解、与 L1-L4 差异表、移植映射、参数对照
└── src/web-frontend/src/showcase/pages/ShowcasePage.tsx  # [MODIFY] VIEWER_VERSION bump
tests/_diag_dust.mjs             # [MODIFY] 增加 POINTS 层取证标记（__wbPoints.state 采样）
```

## Agent Extensions

### SubAgent

- **web3d-quality-reviewer**
- Purpose: m31-wb-points.js 新模块与 m14/m15/m27 接线改动完成后的质量审查（fail-soft 完备性/显存管理/红线回退风险）
- Expected outcome: 输出可执行质量修复清单并修复，保证零技术债入库