# Agent 开发纪律 · Web3D Change Gate 设计复审 v1.1

> 日期：2026-11-28
> 复审对象：[Agent开发纪律-Web3D Change Gate 设计规范-v1.0](./Agent开发纪律-Web3D%20Change%20Gate%20设计规范-v1.0.md)
> 复审目的：开发前逐条核对核心要求，排查遗漏、冲突与“新孤岛”，把方案改为可与后台既有能力联合调度的 v1.1
> 复审方法：四轮独立走查（需求 → 系统 → 调度/告警 → 影响面），每轮都回到仓库代码取证
> 结论：**方向保留，架构修正后允许进入实施**；未修正前不得开发

---

## 0. 复审结论摘要

v1.0 的“风险分级 + 证据先行 + 复用守卫 + 后台审计”方向正确，但作为可实施设计有 **6 个结构性缺陷**，其中 3 个直接违反本次核心要求：

| # | 缺陷 | 违反的要求 | 严重度 | v1.1 处置 |
|:--|:---|:---|:--|:---|
| D1 | `.change-gate/` 只存在本地，后台完全不可见；任务中心只看到一个 run，看不到变更详情 | 结合后台界面、共享信息数据 | 高 | 增加**后台投影表 + 只读 API + 研发知识页“变更闸门”视图** |
| D2 | 与 `dev_knowledge` / `agent_growth` / `agent_audit` / `audit_logs` 四套记录平行，没有统一 ID | 避免功能独立、无法联合 | 高 | 以 `change_id` 为贯通键，明确各库职责与关联字段 |
| D3 | 只把任务失败写 `ops_task_runs`，没有把数据问题接入既有健康巡检/通知链 | 后台搭建稳固 | 高 | 新增 `change_gate` 健康插件；复用 `ops_jobs` 与 `health_notify`，不新建通知通道 |
| D4 | 强制层最终硬拦、钩子覆盖现有 pre-commit，可能阻断日常开发 | 不要影响现有开发功能使用 | 高 | 改为**显式安装 + 默认 warn-only**；保留现有依赖检查钩子 |
| D5 | 后台审计假定仓库一定在本机；交付环境无仓库时会误报 | 后台搭建稳固 | 中 | 无仓库时返回 `skipped` 且任务成功；投影数据仍可查 |
| D6 | 只有“审计 handler”一个写入口，没有同步/重建机制，DB 投影会与文件漂移 | 共享信息数据 | 中 | 拆分 `change_gate_sync`（有界写入）与 `change_gate_audit`（只读判定） |

**v1.1 一句话架构**：

> 本地 `.change-gate/` 是**作者态真源**；后台 SQLite 是**可重建的查询投影**；`ops_center` 负责定时同步与审计；`platform_health` 负责把问题变成既有告警；`DevKnowledge` 页承载人读视图；`audit_logs` 与 `agent_tool_calls` 分别记录人工动作与代理轨迹。

---

## 1. 复审过程与取证

四轮走查均以当前仓库为准，不依赖 v1.0 的描述：

| 轮次 | 问题 | 取证位置 | 产出 |
|:--|:---|:---|:---|
| P1 需求 | 每条核心要求是否有着落？ | 本文 §2 | 7 条要求 → 6 个缺口 |
| P2 系统 | 后台已有哪几套记录？会不会重复？ | 本文 §3；`backend/app/models/dev_knowledge.py`、`services/dev_knowledge.py`、`services/agent_audit.py`、`models/audit_log.py`、`services/agent_growth.py` | 5 套能力 → 统一 ID 映射 |
| P3 调度/告警 | 任务中心、健康巡检、通知能否接上？ | `services/ops_center.py:208`、`:216`；`services/health_plugins/ops_jobs.py:20`；`services/health_notify.py`；`services/platform_health.py:120` | 2 个 handler + 1 个插件 + 复用通知 |
| P4 影响面 | 会不会影响现有开发与页面？ | `.git/hooks/pre-commit`；`api/v1/dev_knowledge.py`；`DevKnowledgePage.tsx`；`TaskCenterPage.tsx`；`api_contract.py`、`route_shadow.py` | 12 项影响 → 逐项缓解 |

取证原则：
- 只认当前代码与表结构，不认“应该已经存在”。
- 每一处“新增”都必须回答：谁调度、谁展示、谁告警、失败是否可见、能否回退。
- 每一处“修改既有”都必须回答：默认值是否变化、旧路径是否仍可用、测试基线是否覆盖。

---

## 2. P1：核心要求逐条对账

| # | 核心要求（原话） | v1.0 的做法 | 判定 | v1.1 修正 |
|:--|:---|:---|:--|:---|
| R1 | 开发前重新分析审查，多次比对 | 只有一份设计，没有复审记录 | 缺失 | 本文四轮走查 + 21 条发现全部留档 |
| R2 | 结合后台界面已有功能融合 | 只挂任务中心，且明说“不需要新页面” | 部分 | 复用研发知识页做“变更闸门”视图；任务中心只承担调度与日志 |
| R3 | 避免功能独立、无法联合调度 | `.change-gate/` 与 DB 完全分离 | 违反 | 同步投影 + 统一 `change_id` + 事件表 |
| R4 | 共享信息资源 | 证据只落本地 JSON | 违反 | 投影 `manifest/evidence` 摘要；关联 KB/审计/工具轨迹 |
| R5 | 后台搭建稳固 | 只考虑“跑一次审计” | 部分 | 同步/审计分离、幂等、无仓库降级、健康与通知闭环 |
| R6 | 设计细腻 | 生命周期与证据契约较完整 | 基本 | 补齐状态计算、冲突规则、保留策略、失败矩阵 |
| R7 | 不影响现有开发功能 | 渐进后硬拦 Git 钩子，且会覆盖现有 pre-commit | 违反 | 钩子显式安装、默认 warn-only、保留原 pre-commit |

### 2.1 关键判定

1. **“后台能跑”不等于“后台能管”**：v1.0 把 handler 出现在任务中心当成完成，但变更单、证据、复核结论在页面上都看不到，无法核账。因此必须有投影与只读 API。
2. **“不新增页面”不是目标**：用户要的是不新增**孤立**功能。把视图放进既有研发知识页，既满足融合，也避免多一个入口。
3. **“只读审计”不足以同步**：审计不应写业务数据；同步必须独立成有界写入的 handler，才能既安全又可重建。
4. **“强制”必须以不打断开发为前提**：本仓库已有 `.git/hooks/pre-commit` 在执行 `scripts/check-tracked-deps.mjs`；任何覆盖式安装都会造成回归。v1.1 改为可选安装、链式调用、默认只警告。

---

## 3. P2：后台既有能力与职责边界

### 3.1 已有五套记录，不能再来第六套

| 既有能力 | 现有真源 | 已解决的问题 | Change Gate 应如何复用 | 禁止做法 |
|:---|:---|:---|:---|:---|
| 研发知识闭环 | `dev_items` + `dev_attempts` + `dev_evidence` + `dev_relations` + `dev_activities`；阶段门禁见 `services/dev_knowledge.py:11` | 背景/决策/试错/证据/复盘/复用规则 | 变更单可**可选关联** `dev_item_id`；关闭时把证据摘要写成 `DevEvidence`；复核意见走 `DevComment` | 把变更单硬塞成 `DevItem`，污染知识库阶段语义 |
| 智能体成长 | `agent_lessons` / `agent_proposals`；`services/agent_growth.py` | 已验证经验、带证据的改进提案 | 审计发现的流程问题可由人一键转提案；不自动采纳 | 自动为每次失败生成提案，制造噪声 |
| 智能体工具审计 | `agent_tool_calls`；`services/agent_audit.py` | 谁在哪个平面调了什么工具、耗时、是否降级 | CLI/技能把 gate 命令按 `tool=change_gate.*` 上报，`session_id=change:<id>` | 把完整命令输出写进摘要，泄露密钥/大对象 |
| 业务审计 | `audit_logs`；`models/audit_log.py` | 人对业务对象的操作留痕 | 人工“重新同步/建立关联/转提案”写 `target_type=change_gate` | 把代理的每条命令都写业务审计，污染活动流 |
| 任务调度/执行 | `ops_tasks` / `ops_task_runs`；`services/ops_center.py:208`、`:216` | cron、立即执行、运行记录、日志、失败留痕 | 新增 `change_gate_sync` 与 `change_gate_audit` 两个内置 handler | 新建调度框架、执行 manifest 里的任意命令 |

### 3.2 监督与通知已经存在，不要重造

| 既有能力 | 事实 | 对 Change Gate 的意义 |
|:---|:---|:---|
| `health_plugins/ops_jobs.py:20` | 已监督 24h 任务失败、调度器卡住、打包失败 | 新增任务自动获得“跑没跑成”的监督，无需再写一套 |
| `platform_health.register_check` | 插件契约：`name/scope/order/title/module/route/description/boundary` | 变更单业务问题应注册为 `change_gate` 插件，路由指向研发知识页 |
| `health_notify` | 跃迁通知、防抖、恢复通知，支持企业微信/钉钉/飞书/Slack/通用 webhook | 复用现有通道；不新增通知配置页、不新增发送器 |
| `page_heartbeat` / `runtime_meta` | 页面会话与进程自证 | 仅在证据环境信息中记录 `boot_count` 等，不参与判定 |

### 3.3 结论：新增的是“投影”，不是“第六套真源”

- 变更的业务真源仍是本地 `manifest.json` / `evidence.json`（可提交、可离线、可 diff）。
- DB 只存**可重建的投影**：列表、详情摘要、审计状态、关联 ID、事件流水。
- 任何投影丢失都能由 `change_gate_sync` 从文件重建；文件丢失才需要人工处理。
- 因此既不形成孤岛，也不把数据库变成不可回滚的第二真源。

---

## 4. 修订架构

### 4.1 分层与数据流

```text
代理 / 开发者
  │  skill 指导 + CLI 执行
  ▼
.change-gate/changes/<id>/manifest.json      作者态真源（提交）
.change-gate/evidence/<id>.json              机器证据（提交）
.change-gate/logs/<id>/*.log                 原始输出（gitignore）
  │
  │  change_gate_sync（ops 任务 / 手动按钮）——只读文件，有界写投影
  ▼
SQLite: change_gate_changes + change_gate_events     可重建投影
  │
  ├─ GET /api/v1/system/change-gate/*                只读 API
  │     └─ 研发知识页“变更闸门”视图（列表/详情/证据时间线）
  ├─ change_gate_audit（只读判定）→ ops_task_runs.result
  │     └─ health_plugins/change_gate.py → platform_health → health_notify
  └─ 可选关联：dev_item_id / ops_run_id / agent_session_id
        ├─ DevKnowledge：证据/复核/决策的人读闭环
        ├─ agent_tool_calls：CLI 命令轨迹（session_id=change:<id>）
        └─ audit_logs：人工同步/关联/转提案的业务留痕
```

### 4.2 统一身份与贯通键

| 键 | 生成方 | 用途 | 规则 |
|:---|:---|:---|:---|
| `change_id` | `gate:start` | 全链路唯一 ID | `CG-YYYYMMDD-<6位随机>`；写入目录名、manifest、DB、审计、健康 subject |
| `manifest_hash` | sync | 判断文件是否变化 | 规范化 JSON 的 SHA-256；变化才更新投影并追加事件 |
| `evidence_hash` | sync | 判断证据是否变化 | 同上 |
| `dev_item_id` | 人工/技能 | 关联研发知识项 | 可空；关闭时可写 `DevEvidence` |
| `ops_run_id` | 任务执行 | 关联同步/审计运行 | 写入 `change_gate_changes.last_sync_run_id` |
| `agent_session_id` | CLI/技能 | 关联工具轨迹 | 约定 `change:<change_id>` |

**禁止**用标题、分支名或提交 SHA 充当主键；它们都会变化。

### 4.3 作者态真源 vs 查询投影

| 维度 | 本地文件 | 后台投影 |
|:---|:---|:---|
| 权威性 | 变更内容的唯一真源 | 可随时删除重建 |
| 离线 | 完全可用 | 不要求在线 |
| 冲突 | 文件新于投影 → 以文件为准 | 投影只读展示，不反向改文件 |
| 同步 | `gate:sync` 或定时任务 | 幂等 upsert，按 hash 去重 |
| 失败 | 本地仍可继续 | 投影标记 `sync_state=error`，不丢旧数据 |
| 部署 | 开发机有仓库 | 交付环境无仓库 → `skipped`，旧投影仍可查 |

**同步冲突规则**：
1. 同一 `change_id` 的 `manifest_hash` 未变且 `evidence_hash` 未变 → 不写，不追加事件。
2. 文件存在、投影不存在 → 插入。
3. 文件变化 → 更新投影 + 追加 `synced` 事件（保留旧事件）。
4. 投影存在、文件消失 → 不删除；标记 `source_missing=1`，审计报 `source_missing`。
5. 文件非法 JSON / 超限 / 路径越界 → 跳过该单，记录 `sync_state=error` 与原因；不影响其他单。

### 4.4 投影表（SQLite，新增，不改旧表）

```sql
CREATE TABLE IF NOT EXISTS change_gate_changes (
  change_id       TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  tier            TEXT NOT NULL,              -- L0..L3
  status          TEXT NOT NULL,              -- 计算后的状态
  intent          TEXT,
  owner           TEXT,
  branch          TEXT,
  base_commit     TEXT,
  head_commit     TEXT,
  manifest_hash   TEXT,
  evidence_hash   TEXT,
  evidence_status TEXT,                       -- missing|partial|pass|fail|stale
  gates_json      TEXT,                       -- [{id, required, status, ms}]
  scope_files     TEXT,                       -- JSON 数组
  drift_files     TEXT,                       -- JSON 数组（审计填）
  dev_item_id     TEXT,
  last_sync_run_id TEXT,
  last_audit_run_id TEXT,
  last_synced_at  TEXT,
  last_audited_at TEXT,
  source_missing  INTEGER DEFAULT 0,
  sync_state      TEXT DEFAULT 'ok',          -- ok|partial|error
  sync_error      TEXT,
  manifest_json   TEXT,                       -- 摘要/限长，便于无仓库时展示
  evidence_json   TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_cg_status ON change_gate_changes(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_cg_tier ON change_gate_changes(tier, updated_at DESC);

CREATE TABLE IF NOT EXISTS change_gate_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  change_id   TEXT NOT NULL,
  ts          TEXT NOT NULL,
  event       TEXT NOT NULL,                  -- started|synced|verified|reviewed|closed|audited|linked
  actor       TEXT,
  detail_json TEXT,
  event_key   TEXT UNIQUE,                    -- change_id|event|hash|ts，防重复
  run_id      TEXT
);
CREATE INDEX IF NOT EXISTS ix_cge_change ON change_gate_events(change_id, ts DESC);
```

约束：
- `manifest_json` / `evidence_json` 各限 64KB，超出只存摘要并标 `truncated=1`。
- 事件表只追加，不更新；默认**不自动删除**（与“历史累加”口径一致）。如需控制体积，另设显式清理任务与保留天数。
- 所有写入走单连接、短事务；读用只读连接（与 `ops_center` 一致）。
- 不新增 SQLAlchemy 模型，避免 `create_all` 与现有迁移链耦合；服务自建表，API 走线程池。
- DB 路径与 `ops_center` / `agent_audit` / `health_notify` 同源（`backend/web3d.db`）；若未来切 PostgreSQL，这些服务必须一起迁移，不能只迁 ORM 表。
- 服务 `init()` 懒加载，不在模块导入时建表；建表失败返回明确错误，不影响应用启动与其他路由。

### 4.5 只读 API（挂在 `/api/v1/system/change-gate`）

| 方法 | 路径 | 用途 | 权限 |
|:---|:---|:---|:---|
| GET | `/changes` | 列表：`status/tier/q/limit/offset` | 登录 |
| GET | `/changes/{change_id}` | 详情：投影 + 事件时间线 | 登录 |
| GET | `/summary` | 计数：open/stale/failed/drift/closed | 登录 |
| POST | `/sync` | 手动触发同步（`dry_run` 可选） | admin |
| POST | `/changes/{change_id}/link` | 关联 `dev_item_id`（只改投影关联，不改文件） | admin |

实现约束：
- 前端用现有 `adminFetch`，路径写 `/system/change-gate/...`（其 base 已含 `/api/v1`），与 `devKnowledgeApi` 同一写法。
- 全部查询用 `asyncio.to_thread`，不在事件循环里做文件/DB 扫描。
- `POST /sync` 复用同一个 sync 服务，带进程内锁与 `dry_run`；返回计数，不返回文件内容。
- 路径参数 `change_id` 用正则 `^CG-\d{8}-[A-Za-z0-9]{6}$`，防目录穿越。
- 所有响应字段显式声明（Pydantic），可选字段用 `Optional`，避免 FastAPI 序列化报错。
- 新路由必须在 `main.py` 显式 `include_router`，并通过 `api_contract` 与 `route_shadow` 巡检。

### 4.6 前端融合（不新增孤立页面）

**主入口：研发知识页新增“变更闸门”视图**，路由仍是 `/admin/dev-knowledge`：

```text
研发知识（/admin/dev-knowledge）
┌──────────────────────────────────────────────┐
│ [经验闭环] [变更闸门]        ← 新增视图切换   │
├──────────────────────────────────────────────┤
│ 筛选：状态 / 分级 / 搜索        [重新同步]    │
│ 表格：ID 标题 分级 状态 证据 范围 负责人 更新 │
│ 点击 → 抽屉：规格/计划/门禁/证据/事件/关联     │
└──────────────────────────────────────────────┘
```

实现要点：
- 用 `?view=gate` 持久化视图；默认仍是“经验闭环”，现有看板/列表/筛选完全不动。
- 新组件 `ChangeGatePanel.tsx` 独立加载，切到该视图才请求 `/change-gate/*`，不影响首屏。
- 详情抽屉只读；操作只有“重新同步”（admin）与“复制 ID/路径”。“关闭/复核”仍由 CLI 完成，避免双写。
- 关联的 `dev_item_id` 可点击跳转到现有知识项抽屉；`ops_run_id` 可跳转任务中心执行记录。
- 任务中心 `TaskCenterPage` 不改结构；同步/审计任务的 `result` 写紧凑摘要（`changes/open/stale/...`），日志里给明细。
- 平台健康页的 `change_gate` 问题带 `route=/admin/dev-knowledge?view=gate`，点击直达。

**AI 智能体总控台（既有页面，不改结构）**：
- 「执行日志」页可按 `session_id=change:<id>` 查 gate 命令轨迹（数据来自 `agent_tool_calls`）。
- 「成长抽屉」的“改进提案”可接收审计问题（人工点击“转提案”），不自动生成、不自动采纳。

**不做的 UI**：不新建一级菜单、不新建独立页面、不在仪表盘加大卡片、不做图表看板（P4 之后再评估）。

### 4.7 调度：同步与审计分离

| 任务 | handler | 默认 cron | 写什么 | 失败语义 |
|:---|:---|:---|:---|:---|
| 变更闸门同步 | `change_gate_sync` | `50 8 * * *` | 仅 `change_gate_*` 两表 | 异常 → 任务 failed；单文件错误 → `partial` 但任务 success |
| 变更闸门审计 | `change_gate_audit` | `0 9 * * *` | 仅 `change_gate_changes` 的审计字段 + `ops_task_runs.result` | 数据问题不抛异常；工具异常才 failed |

关键约束：
- `skip_if_running=1`、`max_instances=1`；sync 内再加 `outputs/ops/change_gate_sync.lock` 文件锁，防多 worker。
- 审计**不执行** manifest/evidence 里的任何命令；只读 git 与文件。
- 审计前不强制同步；`sync_lag_hours>24` 单独报 `sync_stale`。
- 无仓库（`ROOT/.git` 不存在或 `.change-gate` 不存在）：`sync` 返回 `{skipped:true, reason:"workspace_not_found"}`，任务 success；`audit` 用已有投影判定，不报“缺单”。
- 两个 handler 只读/写本项目文件与 SQLite，不访问网络、不调用外部服务。
- 注册方式沿用 `HANDLERS[...] = ("标题", fn)` 与 `_SEED_TASKS` 六元组；不改变现有任务与调度器行为。
- 审计结果用 `clean:false` 表达“有问题”，**不要用顶层 `ok:false`**：`ops_center` 只看 handler 是否抛异常来定任务 failed，混用会让任务中心与健康巡检误判。

### 4.8 健康与通知：复用现有链路

新增 `backend/app/services/health_plugins/change_gate.py`：

```python
@register_check(
    "change_gate", scope="infra", order=18,
    title="Agent 变更闸门（过期/失败/范围漂移）",
    default_severity="medium", module="研发纪律 / 变更闸门",
    route="/admin/dev-knowledge?view=gate",
    description="读取变更闸门投影，报告超时未收尾、证据过期、必跑项失败、范围漂移与同步滞后。",
    boundary="只读 change_gate_changes/change_gate_events；不执行命令、不改文件、不自动修复。",
)
def check_change_gate(ctx): ...
```

判定与级别：
- `stale_evidence`（head/files 不匹配）→ medium
- `open_too_long`（L1>72h、L2/L3>7d）→ medium
- `verify_failed`（required gate 失败）→ high
- `scope_drift` → high
- `sync_stale`（>24h 未同步）→ low
- `source_missing`（投影有、文件无）→ medium

约束：
- 每类最多报 3 条，detail 里带 `change_id`，避免刷屏。
- 不重复报 `ops_jobs` 已覆盖的“任务失败”；这里只报业务数据问题。
- 通知不新增代码：`platform_health` 汇总 → `health_notify.decide()` 按跃迁推送；默认配置仍关闭，零影响。
- 健康项 `fixable=False`，不提供自动修复，避免审计器变成执行器。

### 4.9 审计与工具轨迹

| 动作 | 记录到哪 | 内容 | 是否阻塞 |
|:---|:---|:---|:---|
| CLI `gate:start/verify/close` | `agent_tool_calls`（可选上报） | `tool=change_gate.verify`、`risk=write`、`args_digest`、`duration_ms`、`ok` | 否，失败只记日志 |
| 人工点击“重新同步” | `audit_logs` | `action=sync`、`target_type=change_gate`、`target_id`、计数 | 否 |
| 人工建立 KB 关联 | `audit_logs` | `action=link`、`target_id`、`dev_item_id` | 否 |
| 同步/审计任务 | `ops_task_runs` | 计数、耗时、错误、日志路径 | 由任务中心展示 |
| 状态变化 | `change_gate_events` | `started/synced/verified/reviewed/closed/audited/linked` | 否 |

注意：
- `audit_logs.user_id` 可空，但人工动作必须带当前用户；代理动作不要伪造用户。
- `agent_tool_calls` 只存摘要，参数中的 token/password 由现有 `digest()` 脱敏。
- 不把原始日志写 DB；原始输出留在 `.change-gate/logs/` 与 `outputs/ops/tasks/`。

### 4.10 与研发知识/成长库的联动规则

| 场景 | 联动 | 当前状态 |
|:---|:---|:---|
| L2/L3 变更关闭 | 若已关联 `dev_item_id`，可追加一条 `DevEvidence`（`kind=document/test`，`result=passed/failed`，`location=evidence 路径`） | **未自动实现**；当前只保存关联字段，证据回写留人工/后续 |
| 复核意见 | 写入 `DevComment`（`content` 带 `change_id` 与结论） | **未自动实现**；当前 UI 只展示复核字段 |
| 审计发现流程问题 | UI 提供“转改进提案”，调用现有 `/system/agent/proposals` | **未实现按钮**；设计保留，避免噪声 |
| 经验沉淀 | 技能在 `gate:close` 后提示是否写 `agent_lessons` | 技能提示，未自动写 |
| 知识项反查 | `DevRelation` 的 `metadata.change_id` 可反查变更 | 未自动写；保留人工 |

**不做**：不为每个变更自动创建 `DevItem`；不自动把审计问题变成提案；不自动修改知识项阶段。避免噪声与越权。
当前已实现的是**关联字段与只读展示**；自动回写需要跨库写入，留到后续单独评估。

### 4.11 安全边界

1. **不执行仓库内任意命令**：manifest 的 `gates` 只能是 `config/change-gate.json` 白名单 ID；后台只读。
2. **路径约束**：所有文件路径 `resolve()` 后必须 `is_relative_to(ROOT)`；拒绝 `..`、绝对路径、符号链接逃逸。
3. **输入约束**：JSON ≤1MB/文件；字段长度/枚举校验；未知字段忽略；非法即跳过并记错。
4. **注入约束**：前端只做文本渲染，不用 `dangerouslySetInnerHTML`；详情里的链接只允许 http(s) 或仓库相对路径。
5. **密钥约束**：证据摘要不得写 token/密码；`agent_audit.digest()` 继续脱敏；日志目录 gitignore。
6. **权限约束**：读接口登录即可；`/sync` 与 `/link` 仅 admin；所有写操作留审计。
7. **降级约束**：任何新功能失败不得阻塞既有 `ops` 调度、健康巡检、研发知识页；异常必须被捕获并留痕。

---

## 5. 状态与判定口径

### 5.1 生命周期（与 v1.0 对齐，补计算规则）

```text
draft → spec → plan → implement → verify → review → closed
                         ↘ blocked ↗        ↘ rolled-back
```

投影状态不直接信任 manifest 的 `status`，由 sync/audit 计算：

| 投影状态 | 判定 |
|:---|:---|
| `draft/spec/plan/implement` | 文件状态 + L2+ 必填项是否齐 |
| `verify` | 已跑验证但 required 未全过 |
| `review` | required 全过，等待独立复核 |
| `closed` | 复核通过 + head/files 匹配 + 无 drift |
| `blocked` | required 失败/缺失，或审计发现致命问题 |
| `stale` | 已 closed 但 head/files 与当前不一致 |
| `source_missing` | 投影有、文件无 |

### 5.2 证据判定

| 字段 | 规则 |
|:---|:---|
| `required` gate | 退出码必须为 0；`skipped` 不算通过，必须有批准人 |
| `headCommit` | 未 closed 时必须等于当前 HEAD；否则 `stale`。closed 后 HEAD 前进属历史，不反复报 |
| `filesHash` | 必须与当前文件一致；否则 `stale`。哈希按 git blob 字节计算，避免 CRLF/LF 误判；未跟踪文件按工作区原始字节 |
| `review.reviewer` | 不能等于 `owner`（L2+）；否则 `review_invalid`。后台只能校验声明，不能证明身份，身份真实性依赖 agent 审计 |
| `scope.files` | 与 `base..head` diff 比较；多出即 `scope_drift`。生成的 lock/产物可在配置里声明允许项 |
| `baseline` | L1+ 必须有；缺失即 `baseline_missing` |
| `baseCommit` | 找不到（rebase/force push）→ `base_missing`，不崩溃；提示重设基线 |

### 5.3 超时口径

- L1：打开超过 72h 未见 closed → `open_too_long`
- L2/L3：超过 7 天 → `open_too_long`
- 同步滞后 >24h → `sync_stale`
- 证据文件修改时间 >48h 且未重跑 → 仅提示，不直接判失败（避免长任务误伤）
- 已 closed 后 HEAD 前进：视为历史记录，不反复报 stale；只有未 closed 的 verify/review 才报。

---

## 6. P4：不影响现有开发功能的逐项分析

| # | 触及面 | 变更类型 | 风险 | 缓解 | 验证 |
|:--|:---|:---|:---|:---|:---|
| I1 | `.git/hooks/pre-commit` | 可能新增 | 覆盖现有依赖检查，导致提交被误拦 | **不自动安装**；安装脚本先检测已有钩子，生成链式包装；默认 `warn` | 手动安装后提交一次，确认 `check-tracked-deps` 仍执行 |
| I2 | commit-msg / pre-push | 新增（可选） | 阻断提交/推送 | 默认 warn-only；`GATE_ENFORCE=off` 可关；仅显式安装生效 | 缺 trailer 只告警不退出；`off` 时零输出 |
| I3 | `ops_center.HANDLERS` | 新增 2 项 | 任务下拉变长；未知 handler 报错 | 只加白名单函数；旧任务不受影响 | 现有任务手动执行一次，结果不变 |
| I4 | `_SEED_TASKS` | 新增 2 行 | 首启任务数变化，测试/界面计数变化 | 种子幂等；只在缺失时插入；无仓库环境返回 skipped | 任务列表出现 2 条；重复启动不重复插入 |
| I5 | 调度器 | 不改 | 新任务耗时长拖慢 tick | sync 只扫 `.change-gate`，上限 500 单；audit 上限 200 单；超时 120s | 单次执行耗时 <5s（空仓库）；任务中心记录正常 |
| I6 | `ops_jobs` 健康插件 | 不改 | 新任务失败会被它报出 | 这是期望行为；handler 对“数据问题”不抛异常 | 人为让 sync 抛错，确认健康项出现 |
| I7 | `health_notify` | 不改 | 新增健康项可能触发通知 | 默认通知关闭；仅跃迁推送；flap 阈值沿用 | 关闭状态下零发送；开启后用测试 webhook 验一次 |
| I8 | `DevKnowledgePage` | 新增视图 | 现有看板/列表/筛选回归 | 默认视图不变；新组件独立加载；API 失败只影响该视图 | 现有测试 + 浏览器探针：默认视图无变化 |
| I9 | 研发知识数据 | 只读/可选追加 | 污染知识库 | 不自动建 `DevItem`；仅在已关联时追加证据/评论 | 未关联的变更不产生任何 `dev_*` 行 |
| I10 | API 路由 | 新增前缀 | 路由遮蔽/契约缺失 | 显式 include；路径不与其他前缀重叠；跑 `api_contract`、`route_shadow` | 两项巡检 0 新增问题 |
| I11 | SQLite | 新增 2 表 | 锁竞争/库膨胀 | 短事务、只读连接、事件保留 365 天、摘要限长 | 并发跑 sync + 健康巡检，无 `database is locked` |
| I12 | 前端构建 | 新增组件/类型 | 类型错误、包体变大 | 复用 AntD/现有样式；`tsc -b` 0 错误；懒加载 | `npm run typecheck` + `guard:editor` |

### 6.1 默认值策略（避免“悄悄改变行为”）

| 配置 | 默认 | 理由 |
|:---|:---|:---|
| `changeGate.enabled` | `true`（投影可用） | 不加开关也能用；不影响旧功能 |
| `sync.enabled` | `true` | 仅在任务中心新增任务 |
| `audit.enabled` | `true` | 只读，风险低 |
| `hooks.enforce` | `warn` | 不阻断开发 |
| `kb.autoCreateItem` | `false` | 不污染知识库 |
| `kb.appendEvidence` | `true`（仅已关联） | 共享信息，但不越界 |
| `health.notify` | 沿用现有（默认关） | 零影响 |
| `strictMode` | `false`（前两周） | 先观察误报 |

### 6.2 回退方案

- 代码回退：新增文件可整体删除；`main.py` 去掉 router include；`ops_center` 去掉 2 个 handler 与 seed 行。
- 数据回退：删除 `change_gate_changes` / `change_gate_events` 两表即可，不影响其他表。
- 任务回退：任务中心停用/删除两条任务；不影响其他 cron。
- 钩子回退：`git config --unset core.hooksPath` 或恢复备份的 `.git/hooks/pre-commit`。
- 前端回退：移除“变更闸门”视图入口，默认视图与代码不变。

---

## 7. 修订后的实施计划

| 阶段 | 产出 | 验证 | 是否动现有功能 |
|:---|:---|:---|:---|
| **P0 设计复审（本文）** | 复审结论 + v1.1 架构 | 本文 §8 清单 | 否 |
| **P1 本地闸门** | `config/change-gate.json`、schemas、`scripts/change-gate.mjs`、skill、模板 | 在一个 L1 样例上 start→baseline→verify→close，证据 hash 正确 | 否 |
| **P2 投影与 API** | `services/change_gate.py`、`api/v1/change_gate.py`、路由、单测 | 同步幂等、路径越界拒绝、无仓库 skipped、API 契约通过 | 新增，不改旧 |
| **P3 调度与审计** | 2 个 handler + seed + audit 逻辑 | 任务中心可见、手动执行、run 日志、审计计数正确 | 仅新增任务 |
| **P4 UI 融合** | 研发知识页“变更闸门”视图 + 详情抽屉 | 默认视图回归；新视图列表/详情/同步可用 | 默认不变 |
| **P5 健康与钩子（可选）** | `change_gate` 健康插件、可选 Git 钩子 | 健康项出现/消失；warn 不阻断；off 零影响 | 默认不启用钩子 |

实施顺序理由：
- 先本地后后台：本地闸门不依赖服务，先证明流程可用。
- 先投影后 UI：没有稳定 API 不做页面。
- 先调度后健康：先有数据，再有告警。
- 钩子最后：强制层必须建立在流程稳定、误报可控之后。

**当前状态**：P1、P2、P3、P4 与 `change_gate` 健康插件已完成（§8.4/§8.5）；P5 的 Git 钩子按设计保持未安装，默认 warn。

---

## 8. 验收清单（开发完成后逐条取证）

### 8.1 要求映射

| 要求 | 验收证据 |
|:---|:---|
| 多次审查 | 本文四轮记录 + 21 条发现；每条有处置 |
| 结合后台界面 | 研发知识页出现“变更闸门”视图；任务中心出现 2 条任务；健康页出现 `change_gate` 项 |
| 避免孤岛 | 同一 `change_id` 可在投影、事件、任务结果、健康 subject、审计日志中查到 |
| 共享信息 | 已关联知识项能看到证据/评论；`agent_tool_calls` 能按 `change:<id>` 查轨迹 |
| 后台稳固 | sync 幂等、audit 只读、无仓库 skipped、锁与超时、失败留痕 |
| 不影响开发 | 默认视图不变；现有任务/健康/知识 API 回归通过；钩子默认 warn 且不自动安装 |

### 8.2 功能验收

1. L1 样例：`gate:start` 生成 manifest；缺 baseline 时 `verify` 拒绝；补 baseline 后通过；`close` 写 head/files hash。
2. 同步：首次插入 1 条变更 + N 条事件；第二次 hash 未变不新增；改文件后新增 1 条 `synced` 事件。
3. 投影：列表/详情字段完整；`status/evidence_status` 与文件一致；事件按时间倒序。
4. 审计：构造 stale（改 head）、scope_drift（多改文件）、failed gate，三类都能报出且级别正确。
5. 健康：`change_gate` 项出现，`route` 指向 `?view=gate`；修复后下次巡检消失。
6. 通知：通知关闭时零发送；开启且阈值=1 时，黄→红只推一次，恢复推一次（测试通道）。
7. 无仓库：删除/改名 `.change-gate` 后 sync 返回 skipped，任务 success，不产生健康红项。
8. 安全：`change_id=../../etc` 被 422；1MB+ JSON 被跳过；manifest 内命令不执行。
9. 权限：非 admin 调 `/sync` 403；读接口正常。
10. UI：默认研发知识视图截图/探针与改动前一致；新视图可用；切回不丢筛选。

### 8.3 回归验收

- `npm run typecheck` 0 错误。
- 后端相关测试通过（dev_knowledge、ops、health、agent_audit）。
- `api_contract`、`route_shadow` 巡检无新增问题。
- `TaskCenterPage` 现有任务 CRUD/执行记录回归。
- `DevKnowledgePage` 现有看板拖拽、列表、详情抽屉回归。
- `guard:editor` 通过（确认未触碰编辑器）。
- 健康巡检总项数变化被记录，不出现未知错误。

### 8.4 P1 实施证据（2026-11-28）

P1 只落地本地闸门，不触碰现有运行时：

| 交付 | 路径 | 状态 |
|:---|:---|:---|
| 分级/门禁配置 | `config/change-gate.json` | 已落地 |
| Manifest/Evidence schema | `config/change-gate/*.schema.json` | 已落地 |
| CLI | `scripts/change-gate.mjs` + `change-gate-lib.mjs` | 已落地 |
| npm 入口 | `package.json` 的 `gate:start/baseline/verify/review/close/audit/report/list/status/selftest` | 已落地 |
| 技能 | `.qoder/skills/web3d-change-gate/SKILL.md` + `references/` | 已落地 |
| 自测 | `scripts/change-gate-selftest.mjs` | 通过 |

实测结果（临时 git 仓库，不污染当前工作区）：

```text
[gate:selftest] OK
  gate1=CG-20261128-S4VMHS closed · filesHash=1
  L1=CG-20261128-L3XVCZ closed (no review required)
  stale=CG-20261128-STQFLB close=4 · drift=CG-20261128-HGGULX audit=3
  path-traversal=2 · tier-downgrade=2 · report=ok
```

覆盖：建单→基线→verify→review→close→report 全链路；stale 证据 close 退出码 4；
范围外改动 audit 报 `scope_drift` 退出码 3；`../` 越界与分级降级均被拒（退出码 2）。

回归：

```text
npm run typecheck  → 0 errors
npm run guard:editor → 通过（SOG v3 / 入口 / 姿态 / 档案）
npm run gate:list → 当前仓库 0 单（未创建真实变更）
npm run gate:audit -- --json --since 7d → {"checked":0,"clean":true}
```

P1 新增文件均为独立脚本/配置/技能；未改任何现有 API、页面、DB 表或任务。
P2–P5 已继续落地，见 §8.5。

### 8.5 P2–P5 实施证据（2026-11-28）

| 交付 | 路径 | 验证 |
|:---|:---|:---|
| 投影服务 | `backend/app/services/change_gate.py` | 幂等、source_missing、路径越界、无仓库 skipped、审计 |
| 只读 API | `backend/app/api/v1/change_gate.py` | 列表/详情/汇总/同步/关联；401/403/404 |
| 路由注册 | `backend/app/main.py` | `api_contract` 无新增缺失；`route_shadow=0` |
| 调度/审计 | `backend/app/services/ops_center.py` 两个 handler + seed | 任务种子存在；handler 包装/异常测试通过 |
| 研发知识视图 | `DevKnowledgePage.tsx` + `ChangeGatePanel.tsx` + `api.ts`/`types.ts` | 默认经验闭环不变；`?view=gate` 列表/详情/切回 |
| 健康插件 | `backend/app/services/health_plugins/change_gate.py` | 29 个插件加载 0 错误；`change_gate` 已注册；失败单可上报 |
| 后端测试 | `backend/tests/test_change_gate.py` | 8 passed |
| 现有回归 | ops/health/dev_knowledge + platform_health | 53 passed + 32 passed |
| 前端 | `typecheck` / `guard:editor` / dev-knowledge vitest | 0 错；guard 通过；21 passed |
| UI 探针 | Playwright（mock API） | `{ok:true, gateVisible:true, drawerHasGate:true, knowledgeVisible:true, errors:[]}`；空态探针 `coverage/steps/copy/tasks/stat` 全可见 |

关键实测：
- 同步两次：第二次 `unchanged=1`；改 manifest 后 `updated=1`；删除目录后 `source_missing=1`。
- 审计：`scope_drift`、`stale_evidence`、`verify_failed` 均能报出；`audit_status` 回写。
- 无仓库：`sync` 返回 `skipped` 且 ok；不会让任务失败。
- 任务种子：`change_gate_sync` / `change_gate_audit` 已插入（临时库测试）。
- API 契约脚本仍报 3 条**历史**缺失（`spatial-profile`、`panel-templates`、`system/page`），与本次无关；方法不匹配 0，路由遮蔽 0。

未做（按设计保持关闭）：
- Git pre-commit / commit-msg / pre-push 钩子未安装；默认 `warn`，用户显式安装才生效。
- 未向真实 `backend/web3d.db` 写入投影数据；当前两张投影表为空（0 行），同步/审计测试使用临时库，UI 探针使用 mock API。
- 未自动创建研发知识项、未自动采纳改进提案；**未自动回写 `DevEvidence`/`DevComment`**（当前只保存/展示 `dev_item_id` 关联）。
- 未实现“转改进提案”按钮与 `agent_tool_calls` 自动上报；这两项留作后续，不阻塞主链路。
- 未重启当前后端进程；新路由、两个 handler 与种子任务需重启后生效。

### 8.6 重启后真机核对（2026-11-28 14:54）

用户重启后端后，实际核对结果：

| 项 | 结果 |
|:---|:---|
| 新路由 | `/system/change-gate/summary`、`/changes` 返回 **401**（不是 404），路由已加载 |
| 种子任务 | `change_gate_sync` 下次 `2026-11-29 08:50`；`change_gate_audit` 下次 `2026-11-29 09:00`；均 enabled |
| 投影数据 | `change_gate_changes=0`、`change_gate_events=0`（还没有变更单，属正常） |
| 手动审计 | `audit()` 返回 `checked=0 / clean=true`；`change_gate_audit` 表写入 `last_audited_at=2026-11-28 14:54:05` |
| 任务中心真跑 | `change_gate_sync` run `r-1795848927678` success（skipped: workspace_not_found，6ms）；`change_gate_audit` run `r-1795848927694` success（0 issues，57ms） |
| 提交覆盖 | 自 `2026-11-28` 起统计，当前 `0/0`（今天的改动尚未提交；首个带 `Change-Gate:` 的提交后才有数字） |
| 空态 UI | Playwright 探针：`当前没有变更单（0 不是故障）`、提交覆盖率、接入三步、复制命令、任务中心入口均可见，`errors=[]` |

**界面现状**：骨架、同步/审计、健康、空态引导均已完成；0 条变更单是因为还没有真实变更单，
不是接口故障。下一步应先用一个真实 L1/L2 改动跑一遍 `gate:start → baseline → verify → close`，
让列表出现第一条真实记录，再观察提交覆盖与审计是否按预期变化。

### 8.7 任务中心版式优化（2026-11-28）

按反馈压缩了任务管理页：

- 去掉独立的大标题/说明行；调度状态、计数、筛选、操作合并为一条工具栏，减少两张空 Card。
- 工具栏补 `处理器` 筛选、`下次运行`、`失败数`，让空白处承载信息。
- 任务卡改为 `Descriptions` 双列：计划（人话+原始 cron）、处理器、下次、上次、参数、最近结果。
- 两个闸门任务卡内直接写明作用；同步卡显示 `limit=500`，审计卡显示 `limit/max_age_hours`；
  最近结果显示 `检查 0 · 干净 · 覆盖 0/0`。
- 卡片补 `并发跳过 / 最多 1 实例 / 有错误` 标签；宽度改为 3 列，减少卡片内空白。
- 调度启停只保留当前可用按钮（运行中只显示“停止调度”），不再摆灰色禁用按钮。
- 工具栏在 1584×900 下为单行（`任务调度` y=104，`停止调度/刷新` y=100），不再换行。
- Playwright 1584×900 探针：`任务调度`、闸门作用、`limit=500`、`检查 0 · 干净 · 覆盖 0/0` 均可见，
  旧大标题已移除，`pageErrors=[]`。

---

## 9. 复审发现清单（21 条）

| # | 轮次 | 发现 | 级别 | 处置 |
|:--|:--|:---|:--|:---|
| 1 | P1 | 本地文件后台不可见 | 高 | 投影 + API + UI |
| 2 | P1 | 没有统一 ID | 高 | `change_id` 贯通 |
| 3 | P1 | 只挂任务中心，无详情 | 高 | 研发知识页视图 |
| 4 | P1 | 默认硬拦影响开发 | 高 | warn-only + 可选安装 |
| 5 | P1 | 无仓库环境误报 | 中 | skipped |
| 6 | P1 | 无同步/重建 | 中 | sync handler |
| 7 | P2 | 与 `dev_knowledge` 语义重叠 | 高 | 可选关联，不硬塞 |
| 8 | P2 | 与 `agent_growth` 重叠 | 中 | 手动转提案 |
| 9 | P2 | 与 `agent_tool_calls` 无关联 | 中 | session_id 约定 |
| 10 | P2 | 与 `audit_logs` 职责混淆 | 中 | 只记人工动作 |
| 11 | P2 | 与 `ops_task_runs` 无关联 | 中 | 记录 run_id |
| 12 | P3 | 任务失败已有 `ops_jobs` 监督 | 中 | 不重复造 |
| 13 | P3 | 通知链未接 | 高 | 健康插件 + 现有 notify |
| 14 | P3 | 多 worker 重复同步 | 中 | 文件锁 + 幂等 |
| 15 | P3 | 审计执行任意命令的风险 | 高 | 白名单 + 只读 |
| 16 | P4 | 覆盖现有 pre-commit | 高 | 链式/可选 |
| 17 | P4 | 任务数/健康项变化影响测试 | 中 | 记录基线、幂等种子 |
| 18 | P4 | 知识库被自动写入污染 | 中 | 默认不建项 |
| 19 | P4 | API 契约/路由遮蔽 | 中 | 巡检 + 显式注册 |
| 20 | P4 | SQLite 锁竞争 | 中 | 短事务/只读连接 |
| 21 | P4 | 前端默认视图回归 | 中 | 默认不变 + 探针 |

---

## 10. 本轮默认取舍（已写入 v1.1，用户可直接否决）

| # | 取舍 | 建议 | 影响 |
|:--|:---|:---|:---|
| 1 | 投影表 vs 直接复用 `dev_items` | **独立投影表** | 不污染知识库阶段语义；多两张表 |
| 2 | 同步由后台扫仓库 vs CLI 推 API | **后台扫仓库** | 无需 token、离线可用；交付环境 skipped |
| 3 | UI 放研发知识页 vs 新页面 | **研发知识页视图** | 复用入口与权限；页面稍增复杂度 |
| 4 | Git 钩子默认策略 | **不自动安装 + warn** | 不阻断开发；强制力靠 CI/后台审计兜底 |

> 若用户不反对，按以上建议进入 P1；P1 不触碰任何现有运行时功能。

---

## 11. 证据索引

| 事实 | 代码/文档位置 |
|:---|:---|
| 任务 handler 白名单与种子 | `backend/app/services/ops_center.py:208`、`:216` |
| 任务 API | `backend/app/api/v1/ops.py:92`、`:98`、`:114`、`:139` |
| 任务失败监督 | `backend/app/services/health_plugins/ops_jobs.py:20` |
| 健康插件契约 | `backend/app/services/platform_health.py:120`；`health_plugins/TEMPLATE.py.tpl` |
| 通知跃迁/防抖 | `backend/app/services/health_notify.py` |
| 研发知识阶段门禁 | `backend/app/services/dev_knowledge.py:11`、`:50` |
| 研发知识模型 | `backend/app/models/dev_knowledge.py` |
| 研发知识 API | `backend/app/api/v1/dev_knowledge.py:327` 起 |
| 研发知识页面 | `src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx:398` |
| 任务中心页面 | `src/web-frontend/src/admin/modules/ops/TaskCenterPage.tsx:317` |
| 智能体工具审计 | `backend/app/services/agent_audit.py`；`api/v1/agent_audit.py:41` |
| 业务审计 | `backend/app/models/audit_log.py` |
| 成长库 | `backend/app/services/agent_growth.py`；`api/v1/agent_growth.py:59` |
| 现有 pre-commit | `.git/hooks/pre-commit`（`check-tracked-deps.mjs`） |
| API 契约/路由遮蔽巡检 | `backend/app/services/api_contract.py`；`health_plugins/api_contract.py`；`health_plugins/route_shadow.py` |
| 前端路由注册 | `src/web-frontend/src/admin/core/menu/registry.ts:41`、`:42` |

---

## 12. 修订稿二次走查

对 v1.1 修订稿再做一轮“会不会自己坑自己”的检查，发现 10 个残余点，已全部写入设计：

| # | 残余风险 | 处置 |
|:--|:---|:---|
| S1 | 后台可能是 PostgreSQL，而新服务走 SQLite | 明确与 `ops_center`/`agent_audit` 同源；未来切 PG 必须一起迁；当前不引入第二套连接 |
| S2 | Windows CRLF 导致 `filesHash` 误判 stale | 按 git blob 字节哈希；未跟踪文件按原始字节 |
| S3 | 事件表无限增长 | 默认不自动删（历史累加）；需要时用显式清理任务 |
| S4 | 审计 `ok:false` 被任务中心误判 failed | 改用 `clean:false`；任务 failed 只看异常 |
| S5 | rebase 后 `baseCommit` 不存在导致审计崩溃 | 报 `base_missing`，提示重设基线 |
| S6 | 研发知识页 `setSearchParams({})` 可能清掉 `view=gate` | `view` 只在知识视图内清理；新视图独立状态；加回归用例 |
| S7 | 新增种子任务改变现有任务计数，测试/界面误判 | 记录改动前后基线；种子幂等；测试断言改为“包含”而非“等于” |
| S8 | `/system/change-gate` 与其他 `/system` 路由遮蔽 | 显式注册；跑 `route_shadow`；路径不共享前缀通配 |
| S9 | 复核人只是字符串，无法证明独立 | 明确“只校验声明”；真实身份靠 `agent_tool_calls` 与人工流程，不宣称强证明 |
| S10 | 自动创建知识项会污染 KB | 默认关闭；只允许已关联时追加证据/评论 |

## 13. 复审结论

- **设计复审通过，P1–P4 与 `change_gate` 健康插件已按本文落地**；证据见 §8.4/§8.5。
- 本地 `.change-gate` 为真源；后台投影、同步/审计任务、研发知识页视图、健康插件已接通，统一使用 `change_id`。
- Git 钩子按设计**未安装**，默认 warn；需要强制时再显式安装，且必须保留现有 `pre-commit` 依赖检查。
- 真实 `backend/web3d.db` 只创建了空投影表（0 行）；上线前需重启后端一次，让新路由、两个 handler 与种子任务生效。
- 下一步：重启后端 → 任务中心手动跑一次同步/审计 → 研发知识页 `?view=gate` 真机验收 → 再用一个真实 L1 变更吃一次狗粮。
- 不得回退到 v1.0 的“纯本地 + 一个审计 handler”；任何阶段都不得默认改变现有开发行为。
