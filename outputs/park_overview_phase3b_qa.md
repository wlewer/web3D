# ParkOverview PH3-B 验收清单：接入现成看板库

> 目标：把后台 `dashboard-templates` 看板库的图表能力（ECharts line/bar/pie/radar/gauge）**只读复用**进 `/studio/park-overview`，
> 让右侧从「单张文本 HUD」升级为「园区总览多卡看板」，**不新建图表组件、不改动 dashboard-templates 模块**。

## 交付文件

| 文件 | 动作 | 说明 |
|---|---|---|
| `src/web-frontend/src/components/3d/hud/HudDashboard.tsx` | **新增** | 园区总览多卡看板容器，只读复用 `ChartBlock` + `DashboardBlock` 模型 |
| `src/web-frontend/src/pages/ParkOverviewStudioPage.tsx` | 改 | 右侧 HUD 区加宽至 340px，改为 `HudDashboard`（常驻总览）+ `BindingHud`（选中详情）上下排列 |

> 未触碰：`admin/modules/dashboard-templates/*`、`annotation-editor`、`models.py`、`Base3DViewer`、App.tsx 路由（路由 Phase 1 已挂好）。

## 复用关系（关键纪律）

```
HudDashboard.tsx
  ├─ import type { DashboardBlock, DashboardTheme }  ← 只读复用 templateAssets.ts 类型
  └─ import ChartBlock                                ← 只读复用 components/ChartBlock.tsx（ECharts）
        └─ 渲染 5 张卡：header / line(人流量) / pie(产业占比) / number(在园人数) / list(实时告警)
```

- `ChartBlock` 数据：`block.data` 不传时自动用确定性 seed 生成 → 图表立即真实渲染（无需后端三件套）。
- 玻璃质感主题 `PARK_THEME` 字段与 `DashboardTheme` 完全对齐（9 字段）。

## 验收项（F 系列）

| # | 验收点 | 期望 | 来源 |
|---|---|---|---|
| **F9** | 右侧总览卡 | 出现「园区数字孪生总览」标题栏 + 5 张玻璃卡 | HudDashboard |
| **F10** | 折线图 | 「人流量趋势」卡显示平滑折线（青色渐变填充） | ChartBlock line |
| **F11** | 饼图 | 「产业占比」卡显示环形饼图（线上/线下/渠道…） | ChartBlock pie |
| **F12** | 大数字卡 | 「在园人数 1280 人」大字号高亮 | number block |
| **F13** | 告警列表 | 「实时告警」卡显示 3 条示例告警（左侧色条） | list block |
| **F14** | 选中联动不变 | 点击 G1/G2 红框 → 下方 BindingHud 仍显示该标注 mock/rest 数据（F4/F5 未退化） | BindingHud |
| **F15** | 滚动容纳 | 右侧总览 + 详情总高超出视口时，面板内部可滚动 | maxHeight+overflowY |
| **F16** | 不影响其他 | `/annotation-editor`、`/admin/dashboard-templates`、`/showcase` 正常（200） | 回归 |

## 已知限制（L 系列）

| # | 限制 | 后续 |
|---|---|---|
| **L-P3B-1** | 看板数据为 MVP 示例（seed + 静态 number/list），未接真实 binding | PH3-C：选中标注 binding → 喂对应 card |
| **L-P3B-2** | 总览卡布局硬编码 `PARK_BLOCKS`，未在后台编辑 | PH3-E：后台 dashboard-templates 加「绑定配置 Tab」下发 layout.json |
| **L-P3B-3** | 底图仍是 3DGS 蝴蝶模型（非截图航拍图） | PH3-A：底图层抽象（航拍图/3DGS/Cesium 三选一） |

## 验证记录

- `tsc --noEmit -p tsconfig.app.json` 过滤（hud/|annotations/binding|ParkOverviewStudioPage|admin/modules/dashboard-templates）→ **零错误**
- Vite 转译 `HudDashboard.tsx` / `ParkOverviewStudioPage.tsx` / `ChartBlock.tsx` → **200**
- 路由 `/studio/park-overview` → **200**；回归 `/annotation-editor`、`/admin/dashboard-templates`、`/showcase` → **200**
- 环境：验证用临时 5173 已停，8000 未动
