# 园区 3DGS 数字孪生看板 · Phase 2 设计稿
## 真实数据绑定层（datasource 插件化）+ 后端看板数据源

> 本文档是 Phase 1（`/studio/park-overview` 垂直切片，已交付并通过 F1–F5 验收）的**直接延续**。
> 目标：把 Phase 1 里「前端 `resolveBindingData` 手写的 mock/rest 分支」升级为**插件化数据源体系**，并补齐**真实后端 REST 端点**，让点击红框拉到的是真接口返回的（可动态刷新的）数据，而非前端造数。
>
> ★ **硬约束（用户反复强调，本次仍遵守）**：不影响其他界面功能代码。所有前端改动=新增 `binding/` 目录 + 单文件改造 `ParkOverviewStudioPage.tsx`；后端改动=新增 `dashboard.py` 并注册，**不触碰** `models.py` / `annotation-editor` / `dashboard-templates`。
>
> 📌 **v0.2 修订（2026-08-23 代码审查后回写）**：本稿已吸收 Phase 1 代码审查结论——① `restPlugin` 用项目铁律 `buildApiUrl` 替代裸 fetch；② 绑定解析链路增加 `AbortSignal`（卸载/切换即中断，杜绝竞态与泄漏）；③ `fields ?? {}` 空值防御；④ 底层 `AnnotationLayer` 的 rect 超距「幽灵点击」已在 Phase 1 修复，Phase 2 直接继承。

---

## 1. 目标与范围边界

| 项 | Phase 2 做 | Phase 2 不做（留给后续阶段） |
|---|---|---|
| 数据来源 | 真实 `GET /api/v1/dashboard/park/{park}/buildings/{bid}` 返回确定性「实时感」数据 | 接入真实 IoT/数据库（仅留 service 接缝） |
| 前端架构 | `datasource` 插件化（mock / rest / ws 占位），统一字段路径解析 | ws 真实推送（Phase 3） |
| 动态性 | rest 源按固定间隔轮询刷新 HUD（模拟实时） | 后端 SSE / 真实 WebSocket 推流 |
| 持久化 | 复用 Phase 1 的 `PUT /api/v1/models/{id}`（binding 已入库） | 新增 park/building 目录表（Phase 3） |
| 后台关联 | 不涉及 | `dashboard-templates` 加「绑定配置」Tab（Phase 3） |
| 影响面 | 新增 8 个前端文件 + 改 1 个页面；新增 1 个后端文件 + 注册 1 行 | 其他界面零改动 |

---

## 2. 数据流（端到端）

```
[点击红框 G1]
   │  ModelAnnotationEditor.onSelect(ann)  →  ParkOverviewStudioPage 设置 selected
   ▼
[BindingHud 子组件]  useBindingData(selected?.binding)
   │  1) 按 binding.source 查 datasourceRegistry
   │  2) plugin.resolve(binding)  →  raw 数据（任意结构）
   │  3) applyFields(raw, binding.fields) 用 resolveJsonPath 把字段路径映射成卡片行
   │  4) 若 source==='rest'|'ws'（或统一策略）→ 每 intervalMs 重新执行 1~3
   ▼
[HudPanel]  渲染 rows（温度/湿度/告警…），随轮询实时变化
```

**关键说明**：前端不再「手写 if mock else fetch」。所有数据源都是 **plugin**，新增一种数据源 = 注册一个 plugin，**不改任何调用方**。这正是用户要的「容易扩展、组件化、插件化」。

---

## 3. 前端：datasource 插件体系（全部新增文件）

> 位置：`src/web-frontend/src/components/3d/annotations/binding/`
> 复用既有类型 `AnnotationBinding`（`ModelAnnotationTypes.ts`，**不改动**）。

### 3.1 目录结构

```
binding/
├── index.ts                     # 桶文件，统一导出
├── types.ts                     # DatasourcePlugin 接口 + ResolveContext
├── resolveJsonPath.ts          # 字段路径解析（env.temperature / sensors.0.value）
├── datasourceRegistry.ts       # 插件注册表（单例）
├── resolveBinding.ts           # 编排：plugin.resolve → applyFields → rows
├── useBindingData.ts           # React Hook：选中即订阅，轮询刷新
└── plugins/
    ├── mockPlugin.ts           # 前端造数（按字段路径生成嵌套对象，时间分桶→动态）
    └── restPlugin.ts           # fetch endpoint → json（失败回退 mock，保证永不空）
```

### 3.2 `types.ts` — 插件契约

```ts
import type { AnnotationBinding } from '../types/ModelAnnotationTypes';

export interface BindingRow {
  label: string;        // 卡片显示名（来自 binding.fields 的 key，如 "温度(℃)"）
  value: string;        // 已格式化的值
  raw: unknown;         // 原始值（供后续图表/类型判断）
}

export interface ResolveContext {
  /** 当前时间分桶（毫秒），用于 mock/ws 模拟动态 */
  tick: number;
  /** 是否处于「实时轮询」模式 */
  live: boolean;
}

export interface DatasourcePlugin {
  /** 对应 AnnotationBinding.source */
  source: 'mock' | 'rest' | 'ws';
  /**
   * 拉取原始数据。返回结构任意，由 resolveBinding 统一走字段路径解析。
   * - mock：按 binding.fields 的路径生成嵌套随机对象
   * - rest：buildApiUrl(endpoint) 发起 fetch（支持 AbortSignal 中断）
   * - ws（Phase 3）：订阅后返回最近一帧
   * @param signal 可选中止信号：组件卸载/切换选中时中断进行中的请求（防竞态与泄漏）
   */
  resolve(binding: AnnotationBinding, ctx: ResolveContext, signal?: AbortSignal): Promise<unknown>;
  /** 是否支持轮询（决定 useBindingData 是否起定时器） */
  supportsPolling?: boolean;
}
```

### 3.3 `resolveJsonPath.ts` — 统一字段路径解析

```ts
/** 解析 'env.temperature' / 'sensors.0.value' 这类路径，返回末节点值；缺失返回 undefined */
export function resolveJsonPath(obj: unknown, path: string): unknown {
  if (obj == null) return undefined;
  const keys = path.split('.');
  let cur: any = obj;
  for (const k of keys) {
    if (cur == null) return undefined;
    cur = cur[k];
  }
  return cur;
}
```

### 3.4 `plugins/mockPlugin.ts` — 造数也走「嵌套对象 + 路径解析」

> 设计要点：mock 不再是「按 slot 给随机值」，而是**按 binding.fields 的路径反向构造嵌套对象**，再交给统一 `resolveJsonPath`。这样 mock 与 rest 走同一套映射逻辑，未来切真实数据零成本。

```ts
import type { AnnotationBinding } from '../types/ModelAnnotationTypes';
import type { DatasourcePlugin, ResolveContext } from '../types';

function setByPath(target: Record<string, any>, path: string, value: unknown) {
  const keys = path.split('.');
  let cur = target;
  keys.forEach((k, i) => {
    if (i === keys.length - 1) cur[k] = value;
    else cur[k] = cur[k] || {};
    cur = cur[k];
  });
}

export const mockPlugin: DatasourcePlugin = {
  source: 'mock',
  supportsPolling: true,
  async resolve(binding: AnnotationBinding, ctx: ResolveContext) {
    const out: Record<string, any> = {};
    // 时间分桶：每 5s 换一批数，制造「动态」观感
    const bucket = Math.floor(ctx.tick / 5000);
    Object.values(binding.fields).forEach((path, idx) => {
      const seed = (bucket * 31 + path.length * 7 + idx) % 100;
      const v = Math.round((seed + Math.random() * 10) * 10) / 10;
      setByPath(out, path, v);
    });
    return out;
  },
};
```

### 3.5 `plugins/restPlugin.ts` — 真实请求（带降级）

```ts
import { buildApiUrl } from '../../../../utils/apiConfig'; // ★ 项目铁律：禁裸拼地址，统一走 buildApiUrl

export const restPlugin: DatasourcePlugin = {
  source: 'rest',
  supportsPolling: true,
  async resolve(binding: AnnotationBinding, _ctx: ResolveContext, signal?: AbortSignal) {
    if (!binding.endpoint) throw new Error('rest binding 缺少 endpoint');
    // ★ buildApiUrl：dev（无 base → 相对路径走 Vite 代理）与生产（有 base → 直连后端）统一
    const r = await fetch(buildApiUrl(binding.endpoint), {
      headers: { Accept: 'application/json' },
      signal, // 由 useBindingData 传入 AbortController.signal，卸载/切换即中断
    });
    if (!r.ok) throw new Error(`rest ${r.status}`);
    return r.json();
  },
};
```

> **关键说明（降级纪律）**：`resolveBinding.ts` 里若 rest 抛错，**自动回退 mock**（复用 mockPlugin 同样构造），保证 HUD 永远有数、页面永不白屏。这与 Phase 1 行为一致，但逻辑收敛到编排层。

### 3.6 `datasourceRegistry.ts` + `resolveBinding.ts`

```ts
// datasourceRegistry.ts
import type { DatasourcePlugin } from './types';
import { mockPlugin } from './plugins/mockPlugin';
import { restPlugin } from './plugins/restPlugin';

const registry = new Map<string, DatasourcePlugin>();
export function registerDatasource(p: DatasourcePlugin) { registry.set(p.source, p); }
export function getDatasource(source: string): DatasourcePlugin | undefined { return registry.get(source); }

registerDatasource(mockPlugin);
registerDatasource(restPlugin);
// Phase 3: registerDatasource(wsPlugin)

// resolveBinding.ts
import type { AnnotationBinding } from '../types/ModelAnnotationTypes';
import type { BindingRow } from './types';
import { getDatasource } from './datasourceRegistry';
import { resolveJsonPath } from './resolveJsonPath';
import { mockPlugin } from './plugins/mockPlugin';

export async function resolveBinding(
  binding: AnnotationBinding,
  tick: number,
  signal?: AbortSignal,
): Promise<BindingRow[]> {
  const plugin = getDatasource(binding.source) ?? mockPlugin;
  let raw: unknown;
  try {
    raw = await plugin.resolve(binding, { tick, live: true }, signal);
  } catch {
    raw = await mockPlugin.resolve(binding, { tick, live: true }); // 降级（保证永不白屏）
  }
  const fields = binding.fields ?? {}; // ★ 防御：binding 存在但 fields 缺失（历史脏数据）不崩
  return Object.entries(fields).map(([slot, path]) => {
    const v = resolveJsonPath(raw, path);
    return {
      label: slot,
      value: v == null ? '—' : typeof v === 'number' ? String(Math.round(v * 10) / 10) : String(v),
      raw: v,
    };
  });
}
```

### 3.7 `useBindingData.ts` — 选中即订阅、轮询刷新（动态核心）

```ts
import { useEffect, useState } from 'react';
import type { AnnotationBinding } from '../types/ModelAnnotationTypes';
import type { BindingRow } from './types';
import { resolveBinding } from './resolveBinding';

export function useBindingData(binding: AnnotationBinding | undefined, intervalMs = 5000) {
  const [rows, setRows] = useState<BindingRow[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!binding) { setRows([]); return; }
    let alive = true;
    let ac: AbortController | null = null;
    const tick = async () => {
      ac?.abort();               // ★ 中止上一轮进行中的请求（防竞态）
      ac = new AbortController();
      setLoading(true);
      try {
        const r = await resolveBinding(binding, Date.now(), ac.signal);
        if (alive) { setRows(r); setLoading(false); }
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError' && alive) setLoading(false); // AbortError 静默
      }
    };
    tick();
    const timer = setInterval(tick, intervalMs);
    return () => { alive = false; clearInterval(timer); ac?.abort(); }; // ★ 卸载即中断
  }, [binding, intervalMs]);

  return { rows, loading };
}
```

> **关键说明**：把「轮询」收敛进 Hook，页面只关心 `const { rows } = useBindingData(selected?.binding)`。后续接 ws 时，Hook 内部换成订阅即可，**页面零改动**。

### 3.8 单文件改造 `ParkOverviewStudioPage.tsx`

- **删除**：页内 `resolveBindingData` 函数（整段）。
- **替换** `handleSelect` 中手写的 `resolveBindingData(...).then(...)` 逻辑：改为仅设置 `selectedId` + `emit` 总线（总线保留给未来外部 HUD），HUD 渲染交给 `<BindingHud annotation={selected} />` 子组件内部用 `useBindingData`。
- 新增子组件 `BindingHud`：
  ```tsx
  const BindingHud: React.FC<{ annotation: ModelAnnotation | null }> = ({ annotation }) => {
    const { rows } = useBindingData(annotation?.binding);
    return <HudPanel title={annotation?.title || '园区看板'}
                     rows={rows.length ? rows.map(r => ({ label: r.label, value: r.value }))
                                       : [{ label: '数据源', value: annotation?.binding ? '加载中…' : '未绑定' }]} />;
  };
  ```
- 其余工具栏 / 绑定面板 / 编辑逻辑 / 路由 **完全不动**。
- 📌 前置说明：Phase 1 代码审查已给 `handleSelect` 加过「请求序号令牌」（快速切选丢弃过期结果）+ `fields ?? {}` 防御，Phase 2 用 `useBindingData` 替换后由 Hook 内的 AbortController 承担同等职责，页面进一步瘦身。

---

## 4. 后端：看板数据源端点（新增 1 文件 + 注册 1 行）

> 位置：`backend/app/api/v1/dashboard.py`
> 注册：`main.py` 增加 `app.include_router(dashboard.router, prefix="/api/v1", tags=["数字孪生看板"])`

### 4.1 路由与鉴权

```python
from fastapi import APIRouter, Depends
from app.dependencies import get_optional_current_user
from app.models.user import User
from app.services.dashboard_service import DashboardService
from app.schemas.dashboard import BuildingMetrics

router = APIRouter(prefix="/dashboard", tags=["数字孪生看板"])

@router.get("/park/{park_id}/buildings/{building_id}", response_model=BuildingMetrics)
async def get_building_metrics(
    park_id: str,
    building_id: str,
    current_user: User | None = Depends(get_optional_current_user),  # ★ 可选鉴权：dev 页无 token 也能拉通
):
    """
    园区单栋建筑的数字孪生指标。
    当前由 DashboardService 返回「确定性 + 时间分桶」的模拟数据（制造实时感），
    ★ 接缝处（见 service）未来替换为真实 IoT / 数据库查询，接口契约不变。
    """
    return await DashboardService.get_building_metrics(park_id, building_id)
```

> **关键说明（安全）**：用 `get_optional_current_user` 而非 `get_current_user`，是为保证 Phase 2 垂直切片在 dev 页无需登录即可验证。数据为模拟指标、无 PII。**Phase 3 接真实数据时须改为 `get_current_user` + 租户隔离**（在 service 内按 `current_user.tenant_id` 过滤）。

### 4.2 响应 Schema（`app/schemas/dashboard.py`，Pydantic v2）

```python
from pydantic import BaseModel

class EnvMetrics(BaseModel):
    temperature: float   # ℃
    humidity: float      # %

class AlarmMetrics(BaseModel):
    count: int

class StockMetrics(BaseModel):
    count: int

class PowerMetrics(BaseModel):
    kwh: float

class BuildingMetrics(BaseModel):
    park_id: str
    building_id: str
    updated_at: str                          # ISO8601，前端可显示「更新于」
    env: EnvMetrics
    alarms: AlarmMetrics
    stock: StockMetrics
    power: PowerMetrics
```

> 与前端 `binding.fields` 路径对齐：G1 的 `env.temperature` / `env.humidity` / `alarms.count`，G2 的 `env.temperature` / `stock.count` 均可经 `resolveJsonPath` 命中。

### 4.3 Service 接缝（`app/services/dashboard_service.py`）

```python
import hashlib, math, time
from app.schemas.dashboard import BuildingMetrics, EnvMetrics, AlarmMetrics, StockMetrics, PowerMetrics

class DashboardService:
    @staticmethod
    async def get_building_metrics(park_id: str, building_id: str) -> BuildingMetrics:
        # ★ 确定性基底：同一 building_id 永远落在同一区间（像真实设备量程）
        h = int(hashlib.md5(f"{park_id}/{building_id}".encode()).hexdigest(), 16)
        base_temp = 18 + (h % 20)          # 18~38℃
        base_hum = 30 + (h % 40)           # 30~70%
        base_alarm = h % 12
        base_stock = 20 + (h % 200)
        base_power = 10 + (h % 90)

        # ★ 时间分桶：每 5s 微动一次，制造「实时刷新」观感（接缝：换真实时序数据）
        bucket = int(time.time() // 5)
        wobble = math.sin(bucket * 0.7 + (h % 10)) * 1.5

        return BuildingMetrics(
            park_id=park_id, building_id=building_id,
            updated_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            env=EnvMetrics(temperature=round(base_temp + wobble, 1), humidity=round(base_hum + wobble, 1)),
            alarms=AlarmMetrics(count=base_alarm),
            stock=StockMetrics(count=base_stock),
            power=PowerMetrics(kwh=round(base_power + wobble, 1)),
        )
```

> **关键说明**：`# 接缝` 注释处即未来替换点——把确定性模拟换成真实查询（如 `SELECT ... FROM iot_metrics WHERE building_id=...`），**前端、接口路径、字段契约全部不变**，这正是插件化/分层架构的价值。

---

## 5. 数据契约对齐表（前端 ↔ 后端）

| 红框 | binding.endpoint（Phase 2 真实） | binding.fields（slot→path） | 后端返回命中 |
|---|---|---|---|
| G1 1号厂房 | `/api/v1/dashboard/park/demo/buildings/G1` | `温度(℃)→env.temperature`<br>`湿度(%)→env.humidity`<br>`告警数→alarms.count` | ✅ |
| G2 2号仓库 | `/api/v1/dashboard/park/demo/buildings/G2` | `温度(℃)→env.temperature`<br>`在库(件)→stock.count` | ✅ |

> Phase 2 把 SEED 里两个 `source:'mock'` 改为 `source:'rest'`，endpoint 保持上表路径即可**零改页面**切到真实数据。

---

## 6. 实施步骤（落地顺序）

1. **后端 schema**：`app/schemas/dashboard.py`（Pydantic 模型）。
2. **后端 service**：`app/services/dashboard_service.py`（确定性+时间分桶模拟，留接缝）。
3. **后端路由**：`app/api/v1/dashboard.py` + `main.py` 注册 1 行。
4. **前端 binding 目录**：`types.ts` → `resolveJsonPath.ts` → `mockPlugin.ts` → `restPlugin.ts` → `datasourceRegistry.ts` → `resolveBinding.ts` → `useBindingData.ts` → `index.ts`。
5. **前端单文件改造**：`ParkOverviewStudioPage.tsx` 删除内联 `resolveBindingData`，新增 `BindingHud` 用 `useBindingData`；SEED 两项的 `source` 改 `'rest'`。
6. **验证**：
   - 后端：`curl http://localhost:8000/api/v1/dashboard/park/demo/buildings/G1` → 看 JSON；隔 5s 再 curl 看 `updated_at`/数值微动。
   - 前端：`tsc --noEmit -p tsconfig.app.json` 按本任务文件过滤零错误；浏览器点 G1/G2 → HUD 显示真实接口值并每 5s 刷新。
   - 回归：另开 `/annotation-editor`、`/admin/dashboard-templates` 无变化。

---

## 7. Phase 2 验收项（QA）

| 编号 | 验收点 | 期望 |
|---|---|---|
| **P2-1** | 后端端点 | `GET /api/v1/dashboard/park/{park}/buildings/{bid}` 返回 `BuildingMetrics` JSON；无 token 也 200 |
| **P2-2** | 动态性 | 同一 endpoint 隔 5s 复测，`updated_at`/数值有微动 |
| **P2-3** | 前端插件化 | `datasourceRegistry` 含 mock/rest；`resolveBinding` 统一走 `resolveJsonPath`；mock 与 rest 共用映射逻辑 |
| **P2-4** | 点击联动真实数据 | 点 G1 → HUD 显示接口返回的 `env.temperature` 等（非前端造数） |
| **P2-5** | 轮询刷新 | 选中后 HUD 每 5s 自动刷新（动态看板） |
| **P2-6** | 降级 | rest endpoint 故意改错 → HUD 自动回退 mock，不白屏 |
| **P2-7** | fetch 纪律 | rest 请求走 `buildApiUrl`（不裸拼地址）；`useBindingData` 带 AbortSignal，快速切选/离开页面无竞态无泄漏 |
| **P2-8** | 不影响其他界面 | `annotation-editor` / `dashboard-templates` / showcase 无回归；`tsc` 过滤零错误 |

---

## 8. 已知限制 / 后续

- **L-P2-1**：后端数据为模拟（确定性+时间分桶），非真实 IoT；service 已留接缝，Phase 3 接真实源。
- **L-P2-2**：仅单栋 `buildings/{bid}` 粒度；园区级聚合 `GET /api/v1/dashboard/park/{park_id}` 留 Phase 3（需 building 目录 / 从模型 annotations 推导）。
- **L-P2-3**：ws 源仅占位（plugin 接口已预留 `source:'ws'`），真实推流属 Phase 3。
- **L-P2-4**：端点当前 `get_optional_current_user`，Phase 3 接真实数据须改 `get_current_user` + 租户隔离。
- **Phase 3 衔接**：HUD 多卡（env-monitor / 库存 / 能耗）+ `dashboard-templates` 后台「绑定配置」Tab（存 JSONB，复用本 Phase 的 `AnnotationBinding` 契约）。

---

## 9. 风险与回退纪律

- 所有前端变更独立于其他页面；若 `tsc` 出现本任务引入的新错误，**先全量 `tsc` 复验**（Phase 1 曾因仅按改动文件过滤而漏掉 `AnnotationEditorPage` 扩展冲突），确认零新增错误再交付。
- 后端为**纯新增路由**，不改 `models.py` / 不改现有表结构，不影响已有接口。
- 若后端未启动，`useBindingData` 的 rest 分支会抛错 → 自动降级 mock，前端页面始终可用（与 Phase 1 纪律一致）。
- fetch 全部带 `AbortSignal`：组件卸载 / 切换选中即中断，杜绝「面板关了还在跑 + 永远重试失败」这类 P0 场景（本项目 quality 铁律）。

---

## 10. 实施验证记录（2026-08-23 落地后实测）

| 项 | 结果 |
|---|---|
| 后端编译 | `py_compile` 4 文件通过 |
| 后端路由注册 | `create_application()` 冒烟 → `routes` 含 `/api/v1/dashboard/park/{park_id}/buildings/{building_id}` |
| P2-1 端点 | 8010 临时实例实测 G1/G2 均 **200**，无 token 可访问；返回 `BuildingMetrics` JSON |
| P2-2 动态性 | G1 隔 6s：`updated_at` 02:55:41→02:55:48，温度 32.5→31.7、湿度/能耗同步微动；告警/库存稳定（确定性基底，符合设计） |
| P2-3 插件化 | `binding/` 8 文件落盘；tsc 过滤零错误；Vite 逐个转译 9 模块全 **200** |
| P2-4/5 前端 | 页面 `/studio/park-overview` 路由 200；SEED 已切 `source:'rest'`（浏览器实测待后端就位） |
| P2-7 fetch 纪律 | restPlugin 走 `buildApiUrl`；useBindingData 每 tick 新建/中止 AbortController、卸载即断 |
| P2-8 回归 | `/annotation-editor`、`/admin/dashboard-templates`、`/showcase` 路由均 200 |
| 环境 | 验证用临时 8010/5173 已停止；8000 端口被 LifeVision 项目占用，**未动** |

### ⚠️ 浏览器端到端前提
web3D 后端（uvicorn app.main:app，端口 8000）当前**未运行**（8000 被 LifeVision Backend 占用）。
要让页面拉到真实数据需先释放 8000 并启动 web3D 后端（`d:/HBuilderProjects/web3D/backend` 下
`.venv312/Scripts/python.exe -m uvicorn app.main:app --reload --port 8000`）。
在此之前，页面点击红框会走 rest→失败→**自动降级 mock**（P2-6 行为，不会白屏），可先验证降级路径。
