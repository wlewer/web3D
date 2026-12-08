# Agent 开发纪律 · Web3D Change Gate 设计规范 v1.0

> 日期：2026-11-28
> 范围：本仓库（前端 / 后端 / 3DGS 内核 / 脚本 / 文档）
> 性质：设计规范；本文只定义纪律与落地方案，不包含实现代码
> 依据：现有 `.qoder/rules`、`.codebuddy/agents`、`guard:*`、`verify-all`、`ops_center` 任务中心，以及社区 Superpowers / Spec Kit / AGENTS.md / Hooks 实践
>
> **v1.1 修订（2026-11-28，开发前复审）**：本文的“本地文件 + 单个审计 handler”方案会形成后台孤岛，
> 已按 [设计复审 v1.1](./Agent开发纪律-Web3D%20Change%20Gate%20设计复审-v1.1.md) 修正为：
> 本地文件为作者态真源、后台 `change_gate_*` 表为可重建投影、`change_gate_sync` + `change_gate_audit`
> 双任务、研发知识页“变更闸门”视图、`change_gate` 健康插件、Git 钩子可选且默认 warn-only。
> 开发以复审文档 §4/§6/§7 为准；本文 §7/§10/§12/§13/§14 的旧描述如与复审冲突，以复审为准。

---

## 0. 结论摘要

**不建议整套安装 Superpowers，也不建议另起一套框架。**

本项目的正确解法是：

> **风险分级 + 证据先行 + 项目守卫复用 + 后台定时审计**
> 即 `web3d-change-gate`：用一条统一的变更闸门，把「先想清楚 → 改前有基线 → 改后有证据 → 独立复核 → 可追溯」固化下来，同时不强迫 3D/UI 工作套用纯单测 TDD。

四层执行：

| 层 | 载体 | 作用 |
|:---|:---|:---|
| 1 | `.qoder/skills/web3d-change-gate/SKILL.md` | 代理入口：分级、建单、拒绝无证据收尾 |
| 2 | `scripts/change-gate.mjs` + `config/change-gate.json` | 本地/CI 可执行：建单、基线、验证、收尾、审计 |
| 3 | Git hooks / `verify-all` | 强制门禁：**可选安装、默认 warn-only**；缺单/缺证据/必跑项未过才拦 |
| 4 | `ops_center` 双任务 + 投影 + 健康插件 | 后台同步/审计、研发知识页查看、健康巡检与既有通知 |

**v1.1 关键补充**：后台不是“只看到一个审计 run”，而是有 `change_gate_changes` / `change_gate_events`
投影表和只读 API；研发知识页新增“变更闸门”视图；健康插件把过期/失败/范围漂移接入现有
`platform_health` 与 `health_notify`。本地文件仍是作者态真源，投影可重建。

---

## 1. 现状与问题

### 1.1 已有的好东西

- **规则层**：`.qoder/rules/CLAUDE.md` 已要求「先思考、简单优先、外科手术式修改、目标驱动」。
- **技能层**：`spec-driven-development`、`tdd`、`code-quality`、`code-simplification`、`architecture-decision-records`、`agent-team-orchestration`、`context-engineering`。
- **代理层**：`.codebuddy/agents/` 已有前端、后端、质量审查、3D 管线四个专用 Agent。
- **验证层**：`npm run typecheck`、13+ 个 `guard:*`、`scripts/verify-all.mjs`（20 步）、`tests/probe.mjs`、后端 pytest、agent vitest、`agent_eval.py`。
- **调度层**：`backend/app/services/ops_center.py` 已有 `ops_tasks` / `ops_task_runs`、5 段 cron、20s tick、手动执行、日志；后台「任务中心」可直接管理。
- **健康层**：`health_scheduler.py` 已有 60s tick、间隔配置、跨进程锁、失败留痕，可作为审计任务异常上报的参考。

### 1.2 真正的缺口

1. **规则是软的**：代理可以跳过 `.qoder/rules` 直接写代码；现有 skills 靠语义触发，不是必经流程。
2. **验证是散的**：`guard:*`、`verify:v26-*`、`probe` 很多，但没有「这次改动该跑哪几条」的统一映射。
3. **证据不留档**：改完口头说「已验证」，命令、退出码、截图、基线对比常丢失，无法复核。
4. **无变更单元**：一个分支/一次会话可能揉进多项改动，无法逐项核账。
5. **后台无审计**：定时任务中心能跑健康巡检，但不会检查「最近提交有没有漏掉验证」。
6. **v1.0 自身的孤岛风险**（复审新增）：只落本地 JSON、只加一个审计 handler，后台看不到变更详情，
   也无法与研发知识、智能体审计、健康通知联动；必须加投影、API、UI 视图与健康插件。

> 一句话：我们不缺工具，缺的是**把工具串成必经流程并留下证据**。

---

## 2. 目标与非目标

### 2.1 目标

1. 任一代码改动都能回答：**改了什么、属于什么风险级、改前基线是什么、改后跑了什么、证据在哪、谁复核**。
2. 不同风险级用不同成本：文档/小修不背重流程，核心链路必须重验证。
3. UI / 3D 视觉改动使用**可复现探针 + 截图/指标**作为证据，而不是硬套单测。
4. 复用现有 guards/verify/probe/agents，不新增运行时依赖，不重造 CI。
5. 后台任务中心可**每日自动审计**漏单、过期、证据失效，并留下运行记录。
6. 后台**看得到、查得回**：研发知识页展示变更单、证据、事件与关联，不是只有一个任务 run。
7. 与既有记录**共用身份与数据**：`change_id` 贯通任务、健康、审计、工具轨迹，不形成新孤岛。

### 2.2 非目标

- 不做自动修复、不做自动提交、不做远程代码执行。
- 不替代 `guard:*` / `verify-all` / PR 评审，只做统一编排与留痕。
- 不要求所有改动写单测；不把「无失败测试」当成唯一入口。
- 不为 L0 文档改动增加负担。
- 不引入 Superpowers 全量 14+ skills，不引入新调度框架。
- 不新建一级菜单/独立页面/独立通知通道；不默认安装 Git 钩子、不默认阻断开发。
- 不自动创建研发知识项、不自动采纳改进提案。

---

## 3. 社区纪律对标（2026-11）

| 体系 | 核心做法 | 优点 | 对本项目的问题 |
|:---|:---|:---|:---|
| **Superpowers** | brainstorming → worktree → writing-plans → subagent/TDD → review → finish；技能强制触发 | 把「先想、再计划、再 TDD、再评审」变成必经流程；产出落盘 | 14+ 通用技能与现有 skills 重叠；纯 TDD 不适合 3D/UI；Qoder 需按 `.qoder/skills/` 移植 |
| **GitHub Spec Kit** | spec → plan → tasks → implementation；constitution + 模板 + 可追溯 | 规格是源头，任务可核账；适合 L2/L3 | 对 L1 小修偏重；不直接管验证执行 |
| **AGENTS.md** | 仓库根/子目录的「面向代理的操作手册」，高密度可执行指令 | 轻量、跨工具、分层生效 | 只是上下文，不是硬门禁 |
| **Claude Code Hooks / Subagents** | PreToolUse / PostToolUse / Stop 事件拦截；只读 reviewer 子代理 | 真正能拦、能审、能停 | Qoder 不直接复用其 hooks；需换成项目 CLI + Git hooks + 后台任务 |
| **本项目现有体系** | guards + verify-all + probe + 4 个 Agent + ops 任务中心 | 最贴合仓库、可执行、已有证据链 | 缺统一入口、风险分级、留档与后台审计 |

**结论**：取 Superpowers 的「流程不可跳」、Spec Kit 的「规格可追溯」、AGENTS.md 的「高密度规则」、Hooks 的「强制执行」，合成一个**项目专用、风险分级**的 Change Gate；不搬框架。

参考：
- Superpowers 技能与七步工作流：<https://hermesatlas.com/projects/obra/superpowers>、<https://developer.aliyun.com/article/1786875>
- Qoder 技能安装路径（`.qoder/skills/` + `.qoder/rules/`）：<https://pi.dev/packages/superpowers-zh>
- Spec Kit：<https://github.github.com/spec-kit/>、<https://blog.codercops.com/blog/spec-driven-development-guide-2026>
- AGENTS.md 最佳实践：<https://developers.openai.ac.cn/codex/learn/best-practices>
- Claude Code Hooks：<https://www.shiplight.ai/blog/claude-code-hooks>

---

## 4. 设计原则

1. **风险分级，不做一刀切**：L0~L3 对应不同证据成本。
2. **证据优先于声明**：没有命令输出/截图/指标，不算完成。
3. **同一把尺子**：改前基线与改后验证必须同环境、同模型、同机位、同判据。
4. **可执行优先**：规则必须落到 CLI / hook / 任务，不靠代理自觉。
5. **复用优先**：guard、verify、probe、Agent 全部复用；只新增编排与留痕。
6. **失败可见**：缺单、缺证据、证据过期、必跑项失败必须显式报错，不许静默跳过。
7. **安全边界**：审计 handler 只读文件/git，不执行仓库内任意命令；验证命令来自白名单配置。
8. **Windows 友好**：路径、编码（UTF-8/GBK）、shell 调用按现有脚本经验处理。

---

## 5. 风险分级与最小证据

### 5.1 分级判定

默认按**改动路径**判定，允许在 manifest 中显式升级，不允许降级绕过。

| 级别 | 典型范围 | 示例 |
|:---|:---|:---|
| **L0 文档/说明** | `docs/**`、`*.md`、注释文案，且无代码改动 | 改规范、补 README |
| **L1 修复/小改** | 单模块、非核心链路、无新依赖、无接口变更 | 修一个 UI 文案、修一个已复现 bug |
| **L2 功能/界面** | 新增页面/面板/接口、跨 3+ 文件、UI 交互、数据字段 | 右栏新页签、场景编辑器新入口 |
| **L3 核心链路** | `SceneCanvas` / `Base3DViewer` / 引擎 mods / 认证 / DB 迁移 / LOD / 碰撞 / 上传向导 / API 契约 | 改渲染主循环、改发布校验、改模型转换 |

路径规则写入 `config/change-gate.json`；未命中任何规则时默认 **L2**（宁可多验，不静默放过）。

### 5.2 每级最小证据

| 级别 | 必须 | 可选/按需 |
|:---|:---|:---|
| L0 | 文档链接/结构检查；变更清单 | 预览截图 |
| L1 | 失败复现（单测或探针/基线指标）→ 修复 → 同判据复测；`tsc`；命中域的 `guard:*` | 截图、性能对比 |
| L2 | L1 全部 + 规格/计划 + 受影响 `guard/verify` + 浏览器/E2E 证据（截图或指标）+ 独立复核 | A/B、i18n 检查 |
| L3 | L2 全部 + 规格 + ADR/回滚方案 + `verify-all` 全量 + A/B/回归 + 双人复核 | 灰度/分阶段发布 |

**关键定义**：
- **失败复现**：L1 可以是单测/脚本；UI/3D 用「改前基线探针」——同一机位、同一模型、同一判据记录坏值/截图。
- **同判据复测**：改后必须用同一命令/同一探针/同一阈值再测一次；换判据视为无效。
- **独立复核**：由 `web3d-quality-reviewer`（或另一代理/人）只读审查 diff + 证据，不能由实现者自评通过。

---

## 6. Change Gate 生命周期

```
draft → spec（L2+）→ plan（L2+）→ implement → verify → review → closed
                                      ↘ blocked ↗        ↘ rolled-back
```

| 状态 | 进入条件 | 退出条件 |
|:---|:---|:---|
| `draft` | 创建 manifest | 分级完成、范围写清 |
| `spec` | L2+ | 规格/验收标准确认 |
| `plan` | L2+ | 文件清单、步骤、验证命令确认 |
| `implement` | 开始改代码 | 改动完成、未宣称完成 |
| `verify` | 跑必跑项 | 全部 required 通过，证据落盘 |
| `review` | 证据齐全 | 独立复核通过 |
| `closed` | 复核通过 | 记录 head commit、hash、时间 |
| `blocked` | 任一 required 失败/缺失 | 修复后重进 verify |
| `rolled-back` | 触发回滚 | 记录原因与回滚 commit |

**硬规则**：
- L1+ 未创建 manifest，不允许改生产代码（skill 层拒绝；可选 pre-commit 兜底，默认 warn）。
- `verify` 未通过，不允许 `review`，不允许说「已完成」。
- `review` 未通过，不允许 `closed`。
- 任何「跳过」必须在 manifest 写明理由与批准人；审计会把它标黄。

---

## 7. 变更单元与数据契约

### 7.1 目录

```
.change-gate/
├── index.json                    # 可选索引（提交；后台同步不依赖它）
├── changes/<id>/manifest.json    # 变更单（提交）
├── evidence/<id>.json            # 证据摘要（提交）
└── logs/<id>/                    # 原始输出（gitignore）
docs/04-开发文档/change-evidence/<date>-<id>.md   # 人读证据（提交）
config/change-gate.json           # 分级/门禁映射（提交）
```

### 7.2 manifest.json（最小字段）

```json
{
  "version": 1,
  "id": "CG-20261128-A1B2C3",
  "title": "修复编辑器底栏居中",
  "tier": "L1",
  "status": "implement",
  "owner": "agent",
  "branch": "dev",
  "baseCommit": "4bf4c99",
  "startedAt": "2026-11-28T12:00:00+08:00",
  "intent": "bugfix",
  "scope": {
    "files": ["src/web-frontend/src/admin/modules/spatial-composer/styles/spatial.css"],
    "outOfScope": ["不改 Dock 按钮数量"]
  },
  "baseline": {
    "kind": "probe",
    "command": "node tests/probe-editor-dock.mjs",
    "expectedFailure": "Dock 中心 756 ≠ 可视中心 748",
    "capturedAt": "2026-11-28T12:02:00+08:00"
  },
  "gates": ["typecheck", "guard:editor", "probe:editor-dock"],
  "rollback": "revert commit <sha>",
  "notes": ""
}
```

字段规则：
- `tier` 只能升不能降；降级需 `approvedBy` 与理由。
- `scope.files` 必须与实际 diff 一致；多出的文件审计会报 `scope_drift`。
- `gates` 只能引用 `config/change-gate.json` 中的白名单 gate id，不能写任意 shell。
- L2+ 必须补 `spec`（目标/非目标/验收标准）与 `plan`（步骤/文件/验证）。
- L3 必须补 `adr` 或 `designDoc` 链接与 `rollback`。

### 7.3 evidence.json（机器判据）

```json
{
  "version": 1,
  "changeId": "CG-20261128-A1B2C3",
  "tier": "L1",
  "baseCommit": "4bf4c99",
  "headCommit": "a1b2c3d",
  "createdAt": "2026-11-28T12:20:00+08:00",
  "env": { "os": "win32", "node": "v24.22.1", "browser": "chromium" },
  "commands": [
    {
      "id": "typecheck",
      "cmd": "npx tsc -b",
      "cwd": "src/web-frontend",
      "exit": 0,
      "ms": 18240,
      "tail": "0 errors",
      "logSha256": "…"
    }
  ],
  "checks": [
    { "id": "dock_center", "required": true, "status": "pass", "detail": "756 = 756" }
  ],
  "filesHash": { "src/…/spatial.css": "sha256:…" },
  "review": { "reviewer": "web3d-quality-reviewer", "verdict": "pass", "at": "…" }
}
```

**防过期**：
- `headCommit` 必须是当前分支 HEAD；不一致 → `stale_evidence`。
- `filesHash` 与当前文件不一致 → `stale_evidence`。
- `commands[].exit != 0` 且该 gate 为 required → `verify_failed`。
- 复核必须独立：`review.reviewer` 不能等于 `owner`（L2+ 强制，L1 建议）。

---

### 7.4 本地文件与后台投影（v1.1）

- `.change-gate/**` 是**作者态真源**：可提交、可离线、可 diff；代理和服务都不反向改写它。
- 后台 SQLite 新增 `change_gate_changes` / `change_gate_events`，只存**可重建投影**：
  列表字段、证据/门禁摘要、审计状态、`dev_item_id` / `ops_run_id` / `agent_session_id`、事件流水。
- 同步规则：`manifest_hash` / `evidence_hash` 未变不写；变化才 upsert + 追加事件；
  文件消失不删投影，标 `source_missing`；非法/超限/越界文件跳过并记 `sync_state=error`。
- 投影丢失可由 `change_gate_sync` 重建；文件丢失才需要人工处理。
- 交付环境无仓库时同步返回 `skipped`，旧投影仍可查，不产生误报。

### 7.5 统一贯通键（v1.1）

| 键 | 写入方 | 用途 |
|:---|:---|:---|
| `change_id` | `gate:start` | 全链路唯一 ID；目录名、manifest、DB、健康 subject、审计日志共用 |
| `manifest_hash` / `evidence_hash` | sync | 判断是否变化、是否过期 |
| `dev_item_id` | 人工/技能 | 关联研发知识项（可空，不默认创建） |
| `ops_run_id` | 任务执行 | 关联同步/审计运行记录 |
| `agent_session_id` | CLI/技能 | 约定 `change:<change_id>`，用于 `agent_tool_calls` 反查 |

禁止用标题、分支名、提交 SHA 当主键。完整 schema/API/UI/调度设计见复审文档 §4。

## 8. CLI 与配置

### 8.1 命令

| 命令 | 作用 |
|:---|:---|
| `npm run gate:start -- --title "…" [--tier L1]` | 创建 manifest，自动按路径建议级别 |
| `npm run gate:baseline -- --id <id> --record` | 记录改前基线（命令/截图/指标） |
| `npm run gate:verify -- --id <id>` | 按 tier 跑必跑项，写 evidence |
| `npm run gate:review -- --id <id>` | 调独立 reviewer（只读 diff + evidence） |
| `npm run gate:close -- --id <id>` | 全部通过后收尾，记录 headCommit |
| `npm run gate:audit -- --since 7d` | 审计漏单/过期/失败/范围漂移 |
| `npm run gate:report -- --id <id>` | 生成人读证据 Markdown |

退出码：`0` 通过；`2` 缺单/缺证据；`3` 必跑项失败；`4` 证据过期；`1` 工具错误。CI/后台按退出码判定。

### 8.2 配置 `config/change-gate.json`

```json
{
  "version": 1,
  "tiers": {
    "L0": { "paths": ["docs/**", "**/*.md"] },
    "L1": { "paths": ["src/web-frontend/src/components/**", "backend/app/services/**"] },
    "L2": { "paths": ["src/web-frontend/src/admin/modules/**", "backend/app/api/**"] },
    "L3": { "paths": ["**/SceneCanvas.tsx", "**/Base3DViewer.tsx", "backend/app/models/**", "backend/app/services/scene_manifest.py", "backend/app/services/collision_convert.py"] }
  },
  "gates": {
    "typecheck": { "cmd": "npx tsc -b", "cwd": "src/web-frontend", "timeoutMs": 420000 },
    "guard:editor": { "cmd": "npm run guard:editor", "cwd": ".", "timeoutMs": 180000 },
    "verify:v26-camera": { "cmd": "npm run verify:v26-camera", "cwd": ".", "timeoutMs": 300000 },
    "probe:editor-dock": { "cmd": "node tests/probe-editor-dock.mjs", "cwd": ".", "timeoutMs": 180000 }
  },
  "tierGates": {
    "L0": [],
    "L1": ["typecheck", "guard:editor"],
    "L2": ["typecheck", "guard:editor", "guard:editor-manip", "probe:editor-dock"],
    "L3": ["typecheck", "verify:v26-all", "guard:official"]
  },
  "commitTrailer": "Change-Gate",
  "staleHours": 48,
  "scopeDrift": "fail"
}
```

> gate 只允许引用白名单 id；manifest/审计都不能执行任意命令。

---

## 9. `web3d-change-gate` 技能设计

### 9.1 位置与形态

```
.qoder/skills/web3d-change-gate/
├── SKILL.md
├── references/
│   ├── manifest.schema.json
│   ├── evidence.schema.json
│   ├── tier-matrix.md
│   └── evidence-template.md
└── scripts/
    └── gate.mjs        # 薄包装，调用仓库根 scripts/change-gate.mjs
```

- 单一真源放 `.qoder/skills/`；需要给 CodeBuddy 用时由安装脚本复制/链接到 `.codebuddy/skills/`，避免两份漂移。
- `SKILL.md` 只放流程与硬规则；模板/长表放 `references/`（渐进披露）。

### 9.2 frontmatter 草案

```yaml
---
name: web3d-change-gate
description: 本仓库任何代码改动必须先建立 Change Gate 变更单，按 L0~L3 风险分级执行基线复现、验证、独立复核并落盘证据；用于修 bug、加功能、改 UI/3D、合并分支、发布前验收。纯问答/纯文档改动不触发。
version: 1.0.0
agent_created: true
---
```

### 9.3 技能内流程（必须按序）

1. **分级**：读 `config/change-gate.json` + 目标文件，给出 L0~L3；不确定取更高一级。
2. **建单**：L1+ 先 `gate:start`，写清 intent/scope/outOfScope/验收标准；L2+ 先出 spec/plan。
3. **基线**：L1+ 记录失败复现或改前指标；没有基线不得进入 implement。
4. **实现**：只改 scope 内文件；超范围先更新 manifest。
5. **验证**：`gate:verify` 跑 tierGates；失败不得宣称完成。
6. **复核**：L2+ 派 `web3d-quality-reviewer` 只读审查 diff + evidence；实现者不能自评通过。
7. **收尾**：`gate:close` 写 headCommit/filesHash；提交信息带 `Change-Gate: <id>`（钩子默认 warn）。
8. **上报**：可选把命令按 `tool=change_gate.*` 上报 `/system/agent/audit`；同步由后台任务/页面按钮完成。
9. **报告**：输出人读证据链接与「通过/失败项」，并说明在研发知识页“变更闸门”视图可查。

### 9.4 技能拒绝条件（硬）

- 目标涉及 L1+ 代码，但没有 manifest → 拒绝改码，先建单。
- 没有基线就要求「直接修」→ 拒绝，先写复现/基线。
- verify 有 required 失败 → 拒绝说「完成」，列出失败项。
- 证据 headCommit/filesHash 过期 → 拒绝收尾，重跑。
- 要求把验证命令改成「跳过/不跑」→ 必须写理由+批准人，否则拒绝。
- L3 没有回滚方案/ADR → 拒绝实现。

### 9.5 与其他技能的协作

| 场景 | 调用 |
|:---|:---|
| L2/L3 需求澄清与规格 | `spec-driven-development` |
| 纯逻辑 bug 的单测红绿 | `tdd` |
| 代码质量/安全/可访问性 | `code-quality` + `web3d-quality-reviewer` |
| 代码简化/重构 | `code-simplification` |
| 架构决策/回滚 | `architecture-decision-records` |
| 并行任务/独立复核 | `agent-team-orchestration` + `.codebuddy/agents` |

---

## 10. 后台挂载：任务管理与定时器

### 10.1 能挂在哪：现有 `ops_center`，不新增调度框架

本项目已有：

- `backend/app/services/ops_center.py`
  - `ops_tasks`（code/name/cron/handler/params/enabled/skip_if_running/max_instances）
  - `ops_task_runs`（status/duration/result/log_path）
  - 5 段 cron、20s tick、手动执行、失败只记录不抛出
  - `HANDLERS` 白名单：`log_cleanup` / `tech_radar` / `temp_cleanup` / `health_check`
- `backend/app/api/v1/ops.py`：`/system/ops/tasks`、`/tasks/{id}/run`、`/runs`、`/runs/{id}/log`
- 前端 `admin/modules/ops/TaskCenterPage.tsx`：任务 CRUD、cron、启停、立即执行、运行记录

调度器由 `app/main.py` 的 startup 钩子自动启动（`ops_center.start_scheduler()`），重启后按 `next_run_at` 续跑；任务中心也可手动启停与立即执行。

**v1.1 结论**：不是只加一个审计 handler，而是加**两个**内置 handler：

- `change_gate_sync`：只读 `.change-gate/**`，有界写入 `change_gate_*` 投影；
- `change_gate_audit`：只读投影 + 文件 + git，判定过期/失败/漂移，不写业务数据。

两者都出现在任务中心，无需重做调度框架；再配一个只读 API 与研发知识页视图，后台才真正“看得到、查得回”。

### 10.2 职责拆分（关键）

| 组件 | 职责 | 不做什么 |
|:---|:---|:---|
| `web3d-change-gate` skill | 指导代理建单、基线、验证、复核、收尾 | 不在后台常驻、不直接跑重命令 |
| `scripts/change-gate.mjs` | 本地/CI 执行验证与写证据 | 不自动改代码、不自动提交 |
| Git hooks | 提交前/推送前拦缺单与缺证据；**可选安装、默认 warn** | 不跑全量 verify-all（太慢） |
| 后台 `change_gate_sync` | 只读文件，有界写投影；幂等、可重建 | 不执行 manifest 命令、不改仓库 |
| 后台 `change_gate_audit` | 只读判定过期/失败/漂移/同步滞后 | 不写业务数据、不自动修复 |
| `DevKnowledgePage` 变更闸门视图 | 列表、详情、证据时间线、关联跳转 | 不做关闭/复核双写 |
| `TaskCenterPage` | 查看/手动执行/启停/日志 | 不承载变更详情 |
| `change_gate` 健康插件 | 把数据问题接入现有健康/通知链 | 不执行命令、不自动修 |

> 不能把 skill 本身当后台任务跑；后台只审计 skill/CLI 产出的文件与 git 记录。

### 10.3 新增 handler 设计（v1.1：同步与审计分离）

在 `ops_center.py`：

```python
def _h_change_gate_sync(params: dict) -> dict:
    """只读 .change-gate，有界写投影；幂等、可重建、可 dry_run。"""
    # 1) 校验 .change-gate 存在；无仓库/无目录 → skipped
    # 2) 遍历 changes/*/manifest.json + evidence/*.json，限 500 单、单文件 1MB
    # 3) 校验 change_id/路径/JSON；非法跳过并记 sync_state=error
    # 4) manifest_hash/evidence_hash 未变不写；变化才 upsert + 追加事件
    # 5) 文件消失不删投影，标 source_missing
    # 返回 {checked, inserted, updated, skipped, errors, dry_run}

def _h_change_gate_audit(params: dict) -> dict:
    """只读判定：过期/失败/漂移/同步滞后；不执行命令、不写业务数据。"""
    # 1) 无仓库时用已有投影判定，只报数据问题，不报“缺单”
    # 2) open_too_long / verify_failed / stale_evidence / scope_drift
    # 3) sync_stale / source_missing
    # 4) 每类限 3 条，写 result 摘要；异常才抛给任务失败
    # 返回 {checked, stale, failed, drift, source_missing, sync_stale, clean}
    # 注意：clean=false 不代表任务失败；任务是否 failed 只看 handler 是否抛异常。
```

注册：

```python
HANDLERS["change_gate_sync"] = ("Agent 变更闸门同步", _h_change_gate_sync)
HANDLERS["change_gate_audit"] = ("Agent 变更闸门审计", _h_change_gate_audit)
```

种子任务（`_SEED_TASKS`）：

```python
("change_gate_sync", "Agent 变更闸门同步", "50 8 * * *", "change_gate_sync",
 {"limit": 500, "dry_run": False}, 1),
("change_gate_audit", "Agent 变更闸门审计", "0 9 * * *", "change_gate_audit",
 {"lookback_days": 7, "max_age_hours": 48}, 1),
```

任务参数也可通过现有 API 管理（两条任务同一套字段）：

```http
POST /system/ops/tasks
{
  "code": "change_gate_audit",
  "name": "Agent 变更闸门审计",
  "cron": "0 9 * * *",
  "handler": "change_gate_audit",
  "params": { "lookback_days": 7, "max_age_hours": 48 },
  "enabled": true,
  "skip_if_running": true,
  "max_instances": 1
}
```

### 10.4 调度与安全约束

1. **边界分离**：`sync` 只读文件、只写 `change_gate_*` 两表；`audit` 只读，不写业务数据、不改仓库。
2. **白名单**：不读取 manifest 里的任意命令去执行；验证只在本地/CI 的 `gate:verify` 中跑。
3. **线程池**：`ops.py` 已有 `asyncio.to_thread(run_task)`；handler 内 git 子进程必须带超时与 UTF-8 环境。
4. **并发**：`skip_if_running=true`、`max_instances=1`；sync 再加 `outputs/ops/change_gate_sync.lock` 文件锁，防多 worker 重复写。
5. **日志**：结果写 `ops_task_runs.result/log_path`；数据问题不抛异常，工具异常才 failed，供任务中心查看。
6. **能力边界**：后台只能证明「证据齐不齐、是否过期、是否对得上提交」，**不能证明代码对不对**；正确性仍由 `gate:verify` 与独立复核负责。
7. **无仓库降级**：sync 返回 `{skipped:true, reason:"workspace_not_found"}` 且任务 success；audit 用已有投影判定，不报“缺单”。
8. **健康与通知**：新增 `change_gate` 健康插件（只读投影），复用 `platform_health` 汇总与 `health_notify` 跃迁通知；默认通知配置不变（关闭）。

### 10.5 定时策略

| 任务 | cron | 说明 |
|:---|:---|:---|
| 变更闸门同步 | `50 8 * * *` | 把本地文件投影到后台，供页面/健康查询 |
| 变更闸门审计 | `0 9 * * *` | 每天上班前出一次判定结果 |
| 发布前审计 | 手动 | 发版流程里 `gate:audit --since` |
| 提交前快检 | Git hook（可选） | 只查 manifest/trailer，不跑重验证；默认 warn |
| 推送前验证 | pre-push（可选） | 跑 tierGates 的快速子集；默认 warn |

> 后台审计是「事后兜底」，不能替代本地 `gate:verify`；二者互补。

### 10.6 后台界面融合（v1.1）

**研发知识页新增“变更闸门”视图**（路由仍是 `/admin/dev-knowledge`）：

- 顶部视图切换：`经验闭环`（默认，现有看板/列表不变） / `变更闸门`（`?view=gate`）。
- 变更闸门视图：筛选（状态/分级/搜索）+ 表格 + 详情抽屉（规格/计划/门禁/证据/事件/关联）。
- 详情只读；仅提供“重新同步”（admin）与复制/跳转；关闭与复核仍由 CLI 完成，避免双写。
- `dev_item_id` 可跳现有知识项；`ops_run_id` 可跳任务中心执行记录。
- 新组件 `ChangeGatePanel.tsx` 懒加载，切到该视图才请求 API；默认首屏零影响。

**任务中心**：调度/执行逻辑不变；版式压缩为“单工具栏 + 参数化任务卡”（计划/处理器/参数/最近结果/并发标签），
同步/审计任务直接出现在 handler 下拉与任务表；运行结果的 `result` 存紧凑计数，明细看日志。

**平台健康**：`change_gate` 插件问题带 `route=/admin/dev-knowledge?view=gate`，点击直达；通知复用 `health_notify`，不新增通道。

### 10.7 数据流（v1.1）

```text
agent/CLI → .change-gate 文件 → change_gate_sync → SQLite 投影 → 只读 API → 研发知识页视图
                                                   ├→ change_gate_audit → ops_task_runs
                                                   ├→ change_gate 健康插件 → platform_health → health_notify
                                                   └→ dev_item_id / agent_session_id / audit_logs 关联
```

---

## 11. 强制执行层（防御纵深）

| 层 | 触发 | 检查 | 失败行为 |
|:---|:---|:---|:---|
| Skill | 代理收到改码任务 | 是否建单、分级、基线、验证、复核 | 拒绝改码/拒绝收尾 |
| CLI | 开发者/代理手动 | manifest 合法、tierGates 全过、证据哈希 | 退出码非 0 |
| pre-commit（可选安装） | `git commit` | manifest 存在、scope 内文件、证据摘要 | 默认 warn；显式 hard 才拦 |
| commit-msg（可选安装） | `git commit` | 提交信息含 `Change-Gate: <id>` | 默认 warn；显式 hard 才拦 |
| pre-push（可选安装） | `git push` | L1+ 的快速 gates + evidence 未过期 | 默认 warn；显式 hard 才拦 |
| CI | PR/merge | `verify-all` + `gate:audit` | 红，不许合并 |
| 后台 cron | 每日 09:00 | 过期/失败/范围漂移/同步滞后 | 任务记录 + 健康项 + 既有通知 |

**渐进策略（v1.1 修正）**：钩子**不自动安装**；安装脚本必须保留现有 `.git/hooks/pre-commit`
（`check-tracked-deps.mjs`）并链式执行。默认 `warn` 两周；只有用户显式把 `hooks.enforce`
改为 `hard` 才阻断。`GATE_ENFORCE=off` 可临时关闭。CI 与后台审计始终保留最终兜底。

---

## 12. 与现有体系的映射

| 现有资产 | 在 Gate 中的角色 |
|:---|:---|
| `.qoder/rules/CLAUDE.md` | 原则层；Gate 负责把原则变成可执行步骤 |
| `spec-driven-development` | L2/L3 规格与任务拆解 |
| `tdd` | L1 纯逻辑 bug 的红绿循环 |
| `code-quality` / `code-simplification` | 复核清单与简化标准 |
| `architecture-decision-records` | L3 决策与回滚 |
| `.codebuddy/agents/web3d-quality-reviewer` | 独立复核 |
| `.codebuddy/agents/web3d-frontend-dev` / `backend-dev` / `3d-pipeline-expert` | 分域实现/复核 |
| `npm run typecheck` | 所有代码级必跑 |
| `guard:*` | 按路径/域映射到 tierGates |
| `scripts/verify-all.mjs` | L3/发布前全量 |
| `tests/probe.mjs` | UI/3D 的基线/复测证据 |
| `ops_center` + `TaskCenterPage` | 同步/审计两条任务、运行记录、日志 |
| `health_plugins/ops_jobs.py` | 自动监督两条任务的执行失败/调度卡住 |
| `platform_health` 插件 | `change_gate` 只读检查，路由指向研发知识页 |
| `health_notify` | 复用跃迁通知/防抖/恢复，不新增通道 |
| `dev_knowledge` | 可选关联知识项（当前只读展示 `dev_item_id`，未自动回写证据/评论） |
| `agent_growth` | 审计问题可人工转提案（当前未做按钮；避免噪声） |
| `agent_tool_calls` | CLI 命令轨迹，`session_id=change:<id>` |
| `audit_logs` | 人工同步/关联/转提案的业务留痕 |

---

## 13. 实施计划（v1.1）

| 阶段 | 产出 | 验收 |
|:---|:---|:---|
| **P0（本文+复审）** | 设计规范 + 复审 v1.1 | 评审通过；21 条发现均有处置 |
| **P1 本地闸门** | `config/change-gate.json`、schema、`scripts/change-gate.mjs`、skill、模板 | L1 样例跑通 start→baseline→verify→close；证据 hash 正确 |
| **P2 投影/API** | `services/change_gate.py`、`api/v1/change_gate.py`、路由、单测 | 同步幂等、越界拒绝、无仓库 skipped、API 契约通过 |
| **P3 调度/审计** | 2 个 handler + seed + 审计逻辑 + `TaskCenterPage` 验证 | 任务中心可见；执行有记录；审计计数正确；不阻塞事件循环 |
| **P4 UI 融合** | 研发知识页“变更闸门”视图 + 详情抽屉 | 默认视图回归；新视图可用；切回不丢筛选 |
| **P5 健康/钩子（可选）** | `change_gate` 健康插件 + 可选 Git 钩子（默认 warn） | 健康项可见；warn 不阻断；`off` 零影响 |

每个阶段都必须自身走一遍 Gate（吃自己的狗粮）；P2 起按复审文档 §4/§6 实施。

**实施状态（2026-11-28）**：
- P1：`config/change-gate.json`、Manifest/Evidence schema、`scripts/change-gate.mjs`（含 `gate:*` npm 入口）、`web3d-change-gate` 技能与临时仓库自测已落地。
- P2：`backend/app/services/change_gate.py` 投影服务 + `api/v1/change_gate.py` 只读 API + 路由已落地；测试 8 passed。
- P3：`ops_center` 的 `change_gate_sync` / `change_gate_audit` handler 与种子任务已落地；现有 ops/health/dev_knowledge 回归 53 passed。
- P4：研发知识页“变更闸门”视图已落地；默认经验闭环视图不变，Playwright 探针通过。
- P5：`health_plugins/change_gate.py` 已注册（29 插件加载 0 错误）；Git 钩子按设计**未安装**，默认 warn，用户显式安装才生效。
- 详细证据见复审文档 §8.4/§8.5/§8.6；真实 `backend/web3d.db` 仅新增空投影表（0 行），未写入业务数据。
- 重启后已核对：新路由返回 401（已加载）、两条种子任务已入库、手动审计写入 `change_gate_audit`；
  提交覆盖当前 `0/0`（今天的改动尚未提交），空态 UI 探针通过。
- 提交覆盖：`audit` 统计近 7 天代码提交是否带 `Change-Gate:`，写入 `change_gate_audit`，UI 显示 `with/checked`；
  当前 `0/0` 表示接入试运行后还没有代码提交，不是接口故障。

---

## 14. 验收标准（v1.1）

1. 新建 L1 变更：不建 manifest 时 skill 拒绝改码；建单后可正常改。
2. 没有基线时 `gate:verify` 拒绝；补基线后通过。
3. 改后文件与 evidence.filesHash 不一致时判 `stale_evidence`。
4. `typecheck` 失败时 `gate:close` 拒绝，并给出命令 tail。
5. L2 未派独立复核时不能 closed。
6. 提交信息缺 `Change-Gate: <id>`：默认只 warn；显式 hard 时才被 commit-msg 拦。
7. 任务中心能看到「同步」「审计」两条任务；手动执行有 run 记录与日志。
8. 审计能发现：超时未收尾、required 失败、`scope_drift`、`source_missing`、`sync_stale`。
9. L0 文档改动不被强制建单/跑重验证。
10. Windows 下路径/编码正常（UTF-8 + `PYTHONIOENCODING`），不阻塞事件循环。
11. 同步幂等：重复执行不新增行；改文件后只追加一条 `synced` 事件。
12. 研发知识页出现“变更闸门”视图；默认“经验闭环”视图与改动前一致。
13. 投影中的 `change_id` 可在任务结果、健康 subject、审计日志/工具轨迹中反查。
14. 无仓库环境 `sync` 返回 skipped、任务 success，不产生健康红项。
15. `dev_item_id` 未关联时不产生任何 `dev_*` 行；关联后关闭只追加证据/评论。
16. 健康插件问题可点击跳到 `?view=gate`；通知仍走现有 `health_notify`。
17. `api_contract`、`route_shadow` 无新增问题；`tsc -b` 0 错误；现有任务/知识页回归通过。

---

## 15. 风险与取舍

| 风险 | 取舍/缓解 |
|:---|:---|
| 流程变重、代理嫌麻烦 | 风险分级；L0/L1 轻量；只对 L1+ 强制 |
| 纯 TDD 不适合 3D/UI | 允许「基线探针 + 同判据复测」替代失败单测 |
| 证据造假/过期 | base/head commit、filesHash、时间戳、独立复核、后台审计 |
| 代理绕过 skill | CLI + 可选钩子 + CI + 后台审计多层兜底；默认 warn 不伤开发 |
| verify-all 太慢 | 只在 L3/发布跑；L1/L2 用定向 gates |
| 多 worker 重复调度/同步 | `skip_if_running` + 文件锁 + 幂等 upsert |
| 现有未提交改动多 | Gate 从「本变更基线」开始，不追溯历史脏工作区 |
| 证据目录膨胀 | 只提交摘要 JSON/MD；原始日志 gitignore；投影摘要限 64KB |
| 后台误报影响开发 | 无仓库 skipped；数据问题不抛任务失败；健康项限流 |
| 与知识库重复/污染 | 独立投影表；`DevItem` 只可选关联，不自动创建 |

---

## 16. 本轮默认决策（v1.1，可直接否决）

1. **严格模式**：钩子默认 warn-only，显式 `hard` 才阻断。
2. **证据入库**：manifest + 证据摘要提交 git，原始日志忽略。
3. **审计频率**：同步每日 08:50、审计每日 09:00，发版手动。
4. **技能安装范围**：`.qoder/skills/` 单一真源；需要时安装脚本复制到 `.codebuddy/skills/`。
5. **L1 基线形式**：允许探针/指标替代单测，但必须可重复。
6. **数据归属**：本地文件为真源，后台为可重建投影。
7. **UI 归属**：研发知识页新增视图，不新建页面。
8. **通知**：复用 `health_notify`，不新增通道。

---

## 17. 附录：任务中心挂载示意

```text
后台 → 运维中心 → 任务中心
┌──────────────────────────────────────────────────────┐
│ Agent 变更闸门同步     50 8 * * *   启用   ▶执行      │
│ 上次：2026-11-28 08:50  结果：ok（updated 3）         │
│ Agent 变更闸门审计      0 9 * * *   启用   ▶执行      │
│ 上次：2026-11-28 09:00  结果：warn（stale 1 / drift 0）│
└──────────────────────────────────────────────────────┘
研发知识 → [经验闭环] [变更闸门]
```

运行结果示例（审计）：

```json
{
  "clean": false,
  "checked": 12,
  "stale": 1,
  "failed": 0,
  "drift": 0,
  "source_missing": 1,
  "sync_stale": 0,
  "items": [
    { "change_id": "CG-20261126-yyy", "code": "stale_evidence", "ageHours": 61 },
    { "change_id": "CG-20261127-xxx", "code": "source_missing" }
  ]
}
```

---

## 18. 参考来源

- Superpowers 工作流与技能：<https://hermesatlas.com/projects/obra/superpowers>、<https://developer.aliyun.com/article/1786875>
- Qoder 技能路径（`.qoder/skills/`）：<https://pi.dev/packages/superpowers-zh>
- GitHub Spec Kit：<https://github.github.com/spec-kit/>
- Spec-Driven Development 实践：<https://blog.codercops.com/blog/spec-driven-development-guide-2026>
- AGENTS.md 最佳实践：<https://developers.openai.ac.cn/codex/learn/best-practices>
- Claude Code Hooks：<https://www.shiplight.ai/blog/claude-code-hooks>
- 本仓库开发前复审：[Agent开发纪律-Web3D Change Gate 设计复审-v1.1](./Agent开发纪律-Web3D%20Change%20Gate%20设计复审-v1.1.md)
