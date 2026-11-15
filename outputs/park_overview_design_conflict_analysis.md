# 他Agent《全链路闭环设计方案 v1.0》冲突/重复分析

> 分析对象：`outputs/park_overview_full_design.md`（另一 Agent 产出）
> 分析基准：本项目已交付并验证的 PH1 / PH2 / PH3-B，以及已规划的 PH3-A / C / D / E / F
> 日期：2026-08-23

## 0. 结论（一句话）

愿景**高度对齐**（闭环 / 后端驱动 / 复用不重写 / 不碰三处硬约束），但它是一份**从零重排的 6 阶段路线图**，与我们已经验收的 PH1 / PH2 / PH3-B **大量重叠**。直接照做 = 重复造轮子 + 返工已验证代码。**建议只吸收其「我们还没做的部分」**，已交付的沿用我们的实现。

## 1. 他Agent阶段 ↔ 我们现状 对照表

| 他文档阶段 | 我们现状 | 关系 | 处理 |
|---|---|---|---|
| Phase 0 真实园区模型 + 后端下发 modelUrl/format | 页面仍硬编码 `MODEL_URL='/models/butterfly.spz'` + `modelFormat="spz"`（ParkOverviewStudioPage:33/163） | **真实缺口**（非冲突） | 采纳：选园区级 GLB + 后端下发 |
| Phase 1 楼栋文字标注 G2/D3 | 我们的 PH1 已交付 `text`/`rect` 标注 + `AnnotationKind` 超集 + 投影跟随 | 重复 | 已做，映射到我们的，不重做 |
| Phase 2 右侧 4 张定制卡（天气/预报/环境/告警） | 我们的 PH3-B `HudDashboard` 已交付（5 卡，复用 `ChartBlock`） | **冲突：右栏双实现** | 二选一，保留我们的，扩展卡片覆盖其领域，**不新建** WeatherCard 等 |
| Phase 3 左栏图表（人流/车流/收入占比） | 我们只有右 HUD，左栏是净新增 | 净新增（可吸收） | 新增 `LeftPanel` 复用 `ChartBlock`（同 HudDashboard 手法），不重写 echarts |
| Phase 4 真实数据 mock→rest→ws | 我们 PH2 已是 rest+降级 mock；wsPlugin 净新增 | 净新增（可选） | wsPlugin 可加，不冲突 |
| Phase 5 后台编辑闭环（park_designs + design GET/PUT） | 我们的未来 PH3-E(绑定配置Tab)/PH3-F(JSONB) | 对齐但命名不同 | 对齐端点，勿新建平行 `park_designs` 与我们 schema 规划打架 |
| Phase 6 WebView Overlay parkBridge | 我们已确认范式满足（canvas+DOM 浮层）；parkBridge 净新增可选 | 净新增（可选） | 仅原生需要时做 |

## 2. 必须规避的 4 类冲突/重复（用户核心诉求）

### (1) 右栏双实现 —— 最危险
- 他文档 Phase 2 要新建 `WeatherCard / ForecastCard / EnvMonitorCard / AlertCard`（基于 `HudPanel`）。
- 我们 PH3-B 已有 `HudDashboard.tsx`（5 卡：header/人流量折线/产业占比饼/在园人数/实时告警），**直接 import `ChartBlock`**，渲染在右栏 340px 区。
- **同时保留两套 = 死代码 + 维护分叉**。→ 保留 `HudDashboard`，把天气/预报/环境/告警作为新 `DashboardBlock` 加进 `PARK_BLOCKS`（或直接扩 PARK_BLOCKS），**不新建独立卡片组件**。

### (2) ChartBlock 抽取（他 Phase 3 方案 A）—— 违反硬约束
- 他方案 A：把 `ChartBlock` 抽/挪到公共 `components/charts/`。
- 这**直接违反**我们「不动 `dashboard-templates`」硬约束，且与我们已落地的「直接 import」手法冲突（HudDashboard:17-18 已 `import ChartBlock from '../../../admin/modules/dashboard-templates/components/ChartBlock'`）。
- → **否决方案 A**，保留直接 import。方案 B（新写 `LeftPanel` 用 echarts）也冗余，因 `ChartBlock` 已覆盖 line/pie。

### (3) 后端服务分叉
- 他文档 `get_park_overview(park_id)` 与我们 `DashboardService.get_building_metrics` 同名不同域（park 级聚合 vs building 级）。
- → 在**同一个 `DashboardService` 类 / 同一个 `dashboard` router** 扩展 park 级方法，勿新建平行 service 文件，保持 `# 接缝` 注释风格一致。

### (4) 阶段重编号导致返工
- 他 Phase 1/2/3 ≈ 我们的 PH1 / PH3-B /（左栏）。照做 = 重做已验收代码。
- → 映射到我们的阶段编号，跳过已完成项。

## 3. 他有而我们没有（真正可吸收的新增量）

1. **真实园区/城市模型（Phase 0）**：当前 `butterfly.spz` 是与截图（航拍实景园区）最大的视觉差距。需从 `models/` 选/备一个园区级 GLB（候选：`车间/hunyuan_cloud_*.glb`、`实例模型/塔*.glb`、`车间/混元车间-new.glb`），并由后端下发 `modelUrl + modelFormat`。
2. **园区级聚合接口 `get_park_overview(park_id)`**：返回 weather/forecast/env/alert/flow/revenue。我们后端当前**仅有 building 级**。→ 在同一 Service 扩展。
3. **左栏图表（Phase 3）**：我们只有右 HUD，左栏净新增，复用 `ChartBlock` 做 `LeftPanel`。
4. **wsPlugin（Phase 4）**：净新增可选。
5. **后台闭环（Phase 5）= 我们的 PH3-E/F**：对齐端点即可。
6. **parkBridge（Phase 6）**：范式已满足，净新增可选。

## 4. PH3-A（航拍底图）不在他文档中 → 无冲突，继续按我们方案

- 他文档无「base-layer 抽象 / 航拍图作可切换第二底图」概念。
- 我们的 PH3-A（`ImageMapLayer` 暴露同款 `AnnotationViewerHandle`，复用 `AnnotationViewerProvider` 鸭子类型）独立成立，互不干扰。

## 5. 推荐合并路线（避免重复，守硬约束）

1. 保留 PH1 / PH2 / PH3-B 不动。
2. **Phase 0 缺口**：选园区 GLB + 后端下发 `modelUrl/format`（真实视觉差距）。
3. **右 HUD**：扩展 `HudDashboard.PARK_BLOCKS` 覆盖天气/预报/环境/告警（不新建组件）。
4. **左栏**：新增 `LeftPanel` 复用 `ChartBlock`（人流/车流折线 + 收入占比饼）。
5. **后端**：`DashboardService` 增 `get_park_overview`，同 router。
6. 继续 **PH3-A**（航拍底图）。
7. 后续按需：wsPlugin / PH3-E-F 后台闭环 / parkBridge。

## 6. 关键纪律（重申）

- **不碰** `annotation-editor` / `dashboard-templates` 核心 / `Base3DViewer` / `models.py`。
- `ChartBlock` **只 import 不复写、不抽取**。
- 新增文件 + 单文件改 `ParkOverviewStudioPage.tsx` / `HudDashboard.tsx`。
- 每次改动后全量 `tsc` 复验（吸取 Phase 1 按改动文件过滤漏掉 `AnnotationEditorPage` 冲突的教训）。
