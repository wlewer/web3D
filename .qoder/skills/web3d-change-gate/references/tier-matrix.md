# 风险分级与最小证据

> 真源：`config/change-gate.json` 的 `tiers` / `tierGates` / `requireBaseline` / `requireReview`。
> 本表是速查；冲突时以配置为准。

| 级别 | 典型范围 | 最小证据 | 复核 | 回滚 |
|:---|:---|:---|:---|:---|
| **L0** 文档/说明 | `docs/**`、`*.md`、注释文案，且无代码改动 | 变更清单/链接；结构检查 | 不需要 | 不需要 |
| **L1** 修复/小改 | 单模块、非核心链路、`components/**`、`services/**`、`scripts/**`、`tests/**` | 基线复现 → 同判据复测；`typecheck`；命中域 guard | 建议 | 视情况 |
| **L2** 功能/界面 | `admin/**`、`backend/app/api/**`、跨 3+ 文件、UI 交互、数据字段 | L1 + spec/plan + 受影响 guard + 浏览器/E2E 证据 | **必须**（复核人 ≠ owner） | 建议 |
| **L3** 核心链路 | `SceneCanvas`、`Base3DViewer`、引擎 mods、认证、DB 模型、LOD/碰撞、上传向导、API 契约 | L2 + ADR/回滚方案 + 全量 `verify:v26-all` + A/B/回归 + 双人复核 | **必须** | **必须** |

## 判定顺序

1. 先按**路径**匹配；命中最高级即最终级。
2. 混合改动（文档+代码）取最高级。
3. 不确定时取更高一级；**只能升不能降**。
4. 未命中任何规则 → `defaultTier`（默认 L2）。

## 常用门禁映射

| 改动域 | 建议 gates |
|:---|:---|
| 通用前端/后台 | `typecheck` |
| 编辑器/场景 | `typecheck` + `guard:editor` + `guard:editor-manip` |
| 官方内核合并 | `guard:official` |
| Showcase/UI 共享样式 | `guard:showcase-ui` |
| LOD/碰撞 | `guard:lod-policy` / `guard:collision-claims` |
| viewer26 取景/擦除 | `verify:v26-camera` / `verify:v26-all` |

具体以 `config/change-gate.json` 的 `tierGates` 为准。

## 基线形式

- 逻辑 bug：失败的单元测试。
- UI/3D：同一机位、同一模型、同一判据的探针/截图/指标（改前坏值，改后好值）。
- 接口/数据：真实请求/查询结果、错误码、行数。
- 性能：同一场景的帧率/耗时/内存对比。

**同判据**是硬要求：改后必须用同一命令/探针/阈值复测，换判据视为无效。
