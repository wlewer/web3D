---
name: web3d-feature-delivery
description: Web3D 端到端功能开发与合并交付流程。用于新增或修改功能、UI/3D、后端 API、数据库、引擎、合并外部分支，或需要从需求、影响面、Change Gate、实现、测试、独立复核到知识归档完整闭环时。触发词：开发新功能、功能交付、端到端、合并、提交规范、验收、知识沉淀。
version: 1.0.0
agent_created: true
---

# Web3D Feature Delivery

把 Web3D 的功能开发从“直接写代码”变成可审计的端到端交付：先确认验收，再评估影响面，按 Change Gate 留基线，最小实现，真实测试，独立复核，按边界合并，最后写入开发经验库。

## 权威来源

开始前按顺序读取：

1. 本次需求对应的 Issue / 用户验收口径。
2. 知识库 `KB-0003`《作者全栈协作与合并规范 v1.2》：
   `http://localhost:5173/admin/dev-knowledge?item=ae50c2e1-b6da-4c5c-a480-ac802aa99adb`
3. 知识库 `KB-0005`《外部开发者分支合并与引擎升级经验》：
   `http://localhost:5173/admin/dev-knowledge?item=a9ef241d-7ab3-4202-9485-ce3aed513e94`
4. `docs/09-规范标准/作者全栈协作与合并规范-v1.2.md`
5. `docs/09-规范标准/外部开发者功能提交与合并规范.md`
6. 涉及训练/引擎时：`docs/09-规范标准/生成高斯界面与OpenSplat引擎升级规范-v1.0.md`
7. 涉及生产代码时：`web3d-change-gate` Skill 与 `config/change-gate.json`

当前作者全栈集成分支为 `dev-one`，功能分支按 `dev-hongyang-<主题>-<YYYYMMDD>` 命名，先合入 `dev-one`；官方只从 `dev-one` 接收前后端功能。训练默认档以实际代码为准：录制小/中/大件 CPU 1000/2000/1500 步、GPU 3000；生成页本机 CPU 预览 1000 步 / 960px / 6 线程，视频导入 1000/960，48v 最低 1500；7000/2000/4 保留为通用/GPU/离线档。新功能、合并和验收以 v1.2、KB-0003 与 KB-0005 为准。

知识库是规范索引，不是代码真源；代码行为仍以当前仓库和实测为准。

## 何时使用

- 新增功能、修 bug、改 UI/3D、改后端 API、改数据库、改训练引擎。
- 合并 `dev-one` 或其他外部分支。
- 需要输出“改了什么、风险几级、基线是什么、跑了什么、谁复核、如何回滚”。
- 需要把本轮经验沉淀为后续 Agent 可复用的知识条目。

## 何时不用

- 纯问答、只读排查、无文件改动。
- 纯文案/文档且不涉及代码，可按 L0 直接处理，但仍应遵守敏感文件边界。

## 硬规则

1. **先读现状再改代码**。检查分支、工作区、远端、现有实现、表结构和依赖，不凭记忆。
2. **L1+ 先建 Change Gate 单**，没有基线不进入 verify；门禁失败不宣称完成。
3. **不覆盖用户未提交工作**；不擅自提交、推送或清理无关文件。
4. **不 `git add -A`**。按白名单/清单暂存，提交前核对 `git diff --cached --name-only`。
5. **不入库**：`.env`、API Key/Token/密码、`.db`、数据库备份、模型/BVH/截图、WASM、sourcemap、构建产物、`.workbuddy` 工作记忆、嵌套仓库改动。
6. **数据库 DDL 单独 PR**：model + migration + 测试 + 备份/回滚；UI 不混入 DDL/种子。
7. **已发布分支不 force push**；普通 merge/PR；先 fetch，再同步。
8. **没有真实证据不写“通过”**：clean clone、类型、测试、构建、浏览器/数据库/远端至少覆盖本次改动面。
9. **L2+ 必须独立复核**，复核人不能是 owner；复核失败先修再重跑。
10. **完成后写知识库**：任务、背景、决策、试错、证据、预防规则、关联；达到 `reuse` 才能说可复用。
11. **作者 `dev-one` 是唯一全栈功能来源**：前后端功能先合入 `dev-one`，官方从 `dev-one` 接收；功能分支先合 `dev-one`，不整分支覆盖、不 force push；后端/DB/迁移仍需独立门禁和独立复核。
12. **数据只增不改**：训练表与任务经验表分组隔离；种子/迁移幂等，禁止 DELETE/TRUNCATE/INSERT OR REPLACE 和覆盖人工字段；第二次 seed 期望 created=0；迁移前备份并跑 integrity_check。

## 端到端流程

### 0. 需求与验收

先输出：

- 目标用户与使用路径
- 必须满足的验收口径
- 明确不做的范围
- 涉及的数据、接口、引擎、权限、i18n、资产

需求含糊时先问；不要用“先实现再猜”。

### 1. 现状与影响面

执行并记录：

```bash
git status --short
git branch -vv
git fetch origin
git diff --name-only <merge-base>..<source-branch>
git diff --stat <merge-base>..<source-branch>
```

再查：

- 是否已有同类实现/接口/表，避免重复造轮子。
- 前端入口、后端路由、ORM、schema、菜单、i18n key。
- 引擎是否在独立 `vendors` 仓库、镜像是否就绪。
- 目标改动是否落在允许的模块/作者边界内。

输出“影响面表”：文件/接口/表/引擎/资产/风险。

### 2. 分级与 Change Gate

```bash
npm run gate:start -- --title "<标题>" --files "<逗号分隔文件>" --goal "<目标>" --acceptance "<验收>"
npm run gate:baseline -- --id <CG-ID> --kind probe --command "<复现/基线命令>" --expected "<坏值>"
```

- 不确定等级取更高一级。
- L1+ 先基线；L2+ 准备独立复核。
- 不绕过 hook，不改白名单来“变绿”。

### 3. 设计与契约

先定：

- 前端状态/交互/空态/错误态/i18n
- API 请求/响应/错误语义/权限
- DB 表/字段/索引/外键/默认值/回滚
- 引擎参数/镜像/能力检测
- 兼容旧数据和旧客户端

数据库/引擎改动必须能独立回滚；UI 不能假设尚未部署的 schema。

### 4. 实现

- 只改本次范围；复用现有工具/组件，不复制内核。
- 模块边界：作者三界面（`orbit-capture`、`opensplat`、`dev-knowledge`）由作者维护；后端、DB、引擎、共享基础设施由维护者审核。
- 不硬编码账号/路径/端口；敏感值走环境变量或后台配置。
- 新增可选能力默认关闭，不静默改变既有默认行为。
- 不用“降画质/降档位/藏界面”掩盖问题。

### 5. 验证

最低：

```bash
git diff --cached --check
npm run typecheck          # 按项目实际命令
npx vitest run <命中模块>
npm run build
py -3.12 -m pytest backend/tests/<命中测试> -q
node scripts/check-tracked-deps.mjs
```

按改动追加：

- 从 `origin/dev` 干净检出验证（不能依赖本机残留文件）
- UI：真实浏览器打开入口，检查控制台/空态/错误态/关键交互
- DB：备份 + `integrity_check` + 表/外键/迁移幂等
- 引擎：参数能力检查、镜像/分支版本、失败要明确
- 远端：`git ls-remote` / `git rev-parse origin/<branch>` 对账

### 6. 独立复核

L2+ 用独立 Agent 只读复核：

- 范围是否越界
- 基线是否同判据
- 测试/构建是否覆盖验收
- 是否有回归、静默降级、资源泄漏、安全/数据风险
- 复核结论必须是 PASS/FAIL；FAIL 不合并

### 7. 合并与同步

- 先 `git fetch origin`，基于最新 `dev` 做 merge-base 三点 diff。
- 普通 merge/PR；已发布分支不 force push。
- 作者负责三界面及对应前后端；功能分支先合最新 `dev`，再合入 `dev-one`，必要时维护者预解冲突分支。
- 作者先把最新 `dev`、UI 分支、后端分支合入 `dev-one`；官方从 `dev-one` 接收前后端功能，不整分支覆盖。
- 合并前用 `git merge-tree --write-tree` 只读试算；除 `DB-CHANGES.md` 外的冲突退回作者在 `dev-one` 解决。
- 普通 merge/PR 合入 `dev`，保留作者提交；合并后复验并让作者把 `dev` 合回 `dev-one`。

### 8. 知识归档

每个完成的功能至少写一条 KB：

- 项目/标题/背景/验收
- 最终决策与后果
- 试错（成功/失败/放弃）
- 证据（测试、构建、浏览器、数据库、远端）
- 预防规则与复检条件
- 代码/文档/仓库/测试关联

通过 API 或幂等种子写入；阶段至少 `verify`，可复用才 `reuse`。不要把“页面存在”当成“功能闭环”。

### 9. 清理与回滚

- 临时 worktree 先移除 `node_modules` junction，再 `git worktree remove`。
- 清理自己创建的临时文件/进程；不动用户文件。
- 回滚必须写清：代码、数据、迁移、镜像、配置各自怎么退。
- 数据库改动先备份再动；不删历史行，除非有明确授权。

## 提交前清单

```text
[ ] 验收口径已确认
[ ] 只暂存白名单源码/配置/测试/文档
[ ] 无 .env/API Key/Token/密码/DB/资产/构建产物
[ ] Change Gate 基线/证据齐全
[ ] tsc/测试/构建/命中浏览器或数据库验证通过
[ ] L2+ 独立复核 PASS
[ ] 合并基于最新 dev，未 force push
[ ] 知识库条目与证据已写
[ ] 回滚步骤明确
```

## 提示词

直接复制 [references/agent-prompt-template.md](references/agent-prompt-template.md)，填入功能名、验收口径和允许范围后交给 Agent。
