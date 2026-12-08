---
name: web3d-change-gate
description: 本仓库任何 L1+ 代码改动必须先建立 Change Gate 变更单，按 L0~L3 分级完成基线、门禁验证、独立复核并落盘证据；用于修 bug、加功能、改 UI/3D、合并分支、发布前验收。纯问答或纯文档改动不触发。
version: 1.0.0
agent_created: true
---

# Web3D Change Gate

把“先想清楚 → 改前有基线 → 改后有证据 → 独立复核 → 可追溯”变成必经流程。
本技能是**代理入口**；真正的执行器是仓库根 `scripts/change-gate.mjs`。

## 何时使用

- 修改 `src/**`、`backend/**`、`scripts/**`、`config/**` 等生产代码。
- 修 bug、加功能、改 UI/3D、合并分支、发布前验收。
- 需要回答“改了什么、风险几级、基线是什么、跑了什么、证据在哪、谁复核”。

## 何时不用

- 纯问答、只读排查、没有文件改动。
- 纯文档/注释且不涉及代码（L0）：可直接改，但建议 `gate:start --tier L0` 留档。
- 只跑一次性的外部命令、不产生仓库改动。

## 硬规则（不可跳过）

1. **L1+ 未建单，不改生产代码。** 先 `gate:start`，写清 `scope.files`。
2. **没有基线，不进入 verify。** L1+ 必须记录失败复现/改前指标（探针、单测、指标均可）。
3. **门禁失败，不说“完成”。** 只报失败项与下一步。
4. **证据与 HEAD/文件不一致，不收尾。** 先重跑 verify。
5. **L2+ 必须有独立复核**，复核人不能等于 owner。
6. **不执行 manifest 里的任意命令。** gate 只能来自 `config/change-gate.json` 白名单。
7. **不自动提交、不自动修复、不自动改知识库。**
8. **分级只能升不能降。** 不确定取更高一级。

## 标准流程（必须按序）

### 1. 分级

读 `config/change-gate.json` 的 `tiers`，按目标文件判断；不确定取更高一级。
完整矩阵见 [references/tier-matrix.md](references/tier-matrix.md)。

### 2. 建单

```bash
npm run gate:start -- --title "修复编辑器底栏居中" --files "src/web-frontend/src/admin/modules/spatial-composer/styles/spatial.css" --goal "底栏中心与可视中心对齐" --acceptance "dock center = visible center"
```

- `--files` 用逗号分隔，必须是仓库相对路径。
- L2/L3 同时写 `--goal` / `--acceptance` / `--steps`。
- 记下输出的 `CG-YYYYMMDD-XXXXXX`，后续都用它。

### 3. 基线

```bash
npm run gate:baseline -- --id CG-YYYYMMDD-XXXXXX --kind probe --command "node tests/probe-editor-dock.mjs" --expected "dock 中心 756 ≠ 748" --run
```

- `--run` 会执行命令并记录退出码/tail；不跑就只记录说明。
- UI/3D 用同一机位、同一模型、同一判据的探针/截图/指标。
- 没有基线就停在这里，不要往下改。

### 4. 实现

- 只改 `scope.files` 内文件；超出范围先更新 manifest（重新 `gate:start` 不合适，直接改 manifest 的 `scope.files` 并说明原因）。
- 不顺手重构无关代码。
- 改完先自测，再进入 verify。

### 5. 验证

```bash
npm run gate:verify -- --id CG-YYYYMMDD-XXXXXX
```

- 跑 `tierGates` 白名单门禁，写 `.change-gate/evidence/<id>.json` 与日志。
- 失败退出码 3；修完重跑，直到 required 全过。
- **注意 HEAD**：verify 记录当前 HEAD。若之后又提交，close 会判 stale；请提交后重跑 verify。

### 6. 独立复核（L2+）

```bash
npm run gate:review -- --id CG-YYYYMMDD-XXXXXX --reviewer web3d-quality-reviewer --verdict pass --note "只读审查 diff + evidence"
```

- 复核人不能等于 owner。
- 只读审查：改动范围、基线是否同判据、证据是否覆盖验收、是否有回归风险。
- 不通过就 `--verdict fail`，回到实现。

### 7. 收尾

```bash
npm run gate:close -- --id CG-YYYYMMDD-XXXXXX
```

- 校验：required 全过、HEAD 一致、文件 hash 一致、L2+ 复核通过。
- 成功后状态 `closed`，记录 `headCommit` / `closedAt`。
- 提交信息建议带 `Change-Gate: <id>`（钩子默认只 warn）。

### 8. 报告与留档

```bash
npm run gate:report -- --id CG-YYYYMMDD-XXXXXX
```

- 生成 `docs/04-开发文档/change-evidence/<date>-<id>.md`。
- 把命令、退出码、证据路径、复核结论一起交付。

### 9. 后台同步（P2 起）

本地完成后无需手动推库：后台 `change_gate_sync` 任务会扫描 `.change-gate` 投影到 SQLite，
`change_gate_audit` 每日审计；结果在「研发知识 → 变更闸门」查看。
若后台暂未部署该功能，本地文件仍是唯一真源，不阻塞开发。

## 命令速查

| 命令 | 作用 |
|:---|:---|
| `npm run gate:start -- --title ... --files ...` | 建单 |
| `npm run gate:baseline -- --id ... --command ... --expected ...` | 基线 |
| `npm run gate:verify -- --id ...` | 门禁验证 |
| `npm run gate:review -- --id ... --reviewer ...` | 独立复核 |
| `npm run gate:close -- --id ...` | 收尾 |
| `npm run gate:audit -- --since 7d` | 本地审计 |
| `npm run gate:report -- --id ...` | 人读报告 |
| `npm run gate:list` | 列出变更单 |
| `npm run gate:status -- --id ...` | 查看单据与证据 |
| `npm run gate:selftest` | 临时仓库自测（不碰当前仓库） |

退出码：`0` 通过；`1` 工具错误；`2` 缺单/缺证据；`3` 门禁失败/范围漂移；`4` 证据过期。

## 证据要求

- L1：失败复现/基线 → 同判据复测 + `typecheck` + 命中域 guard。
- L2：L1 + 规格/计划 + 受影响 guard + 浏览器/E2E 证据 + 独立复核。
- L3：L2 + ADR/回滚 + 全量 verify + A/B/回归 + 双人复核。
- 原始日志在 `.change-gate/logs/`（gitignore）；提交 Manifest/Evidence/报告摘要。
- 字段契约：`config/change-gate/manifest.schema.json` 与 `config/change-gate/evidence.schema.json`。

## 与其它技能协作

| 场景 | 调用 |
|:---|:---|
| L2/L3 需求澄清与规格 | `spec-driven-development` |
| 纯逻辑 bug 的单测红绿 | `tdd` |
| 代码质量/安全/可访问性 | `code-quality` + `web3d-quality-reviewer` |
| 代码简化/重构 | `code-simplification` |
| 架构决策/回滚 | `architecture-decision-records` |
| 并行任务/独立复核 | `agent-team-orchestration` + `.codebuddy/agents` |

## 反模式（发现即停）

- “先改，回头补单” → 拒绝，先建单。
- “这个不用基线，直接修” → 拒绝，先写复现/基线。
- “verify 失败了，但应该没问题” → 拒绝，列失败项。
- “把 gate 改成跳过/不跑” → 必须写理由 + 批准人，否则拒绝。
- “L3 先上，回滚方案 later” → 拒绝，先写 ADR/回滚。
- 把 `manifest.gates` 写成任意 shell → 拒绝，只能引用白名单 gate id。
