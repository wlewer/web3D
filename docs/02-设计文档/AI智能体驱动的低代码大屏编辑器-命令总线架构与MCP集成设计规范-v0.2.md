# AI 智能体驱动的可视化编辑器 · 命令总线 + MCP 架构设计规范 v0.2

> 文档状态：**v0.2.14**（设计图 1:1 对齐；版本链：v0.2.1 开源核验 / v0.2.3 L0 审计 §14 / v0.2.5 全量主计划 §15 / v0.2.7 可移植架构 §16 / v0.2.8 数据层 §17 / v0.2.9 缺口闭环+审查 / v0.2.10 任务管理三要素 / v0.2.11 AI 后台落地 / v0.2.12 资源工具域真执行 / v0.2.13 UI-3+UI-4 / v0.2.14 设计图对齐）  
> 维护位置：**D:\HBuilderProjects\web3D\docs\02-设计文档**（唯一权威源，BI-ECharts 副本已废弃）  
> 核心主张：**不重复造轮子；在成熟开源之上，先建 editor-agnostic 的「大脑→调度→执行」三件套底层，再逐个接入编辑器**

---

## 0. 文档变更说明（v0.1 → v0.2）

| 项     | v0.1（错误）                           | v0.2（修正）                                          |
| ----- | ---------------------------------- | ------------------------------------------------- |
| 项目归属  | 写在 BI-ECharts，绑定 GoView(Vue/Pinia) | 落在 **web3D**，底座 editor-agnostic                   |
| 执行层基座 | "GoView 的 Pinia store"             | **web3D 的 zustand + 命令式 ref API**（React/Three.js） |
| 编辑器定位 | 只有大屏编辑器一条线                         | **3D 标注编辑器（第一落地）+ 大屏编辑器（第二产品线）并列**，共用底座           |
| 命令域   | 仅大屏命令                              | **3D 标注域 + 大屏域** 两套，证明可扩展                         |
| 执行纪律  | 松散 P0-P4                           | **Phase 1-10 每阶段 10 步** 的明确任务书                    |

> **版本链**：本文档自 v0.2.1 起持续维护，各版本变更摘要见文末页脚链式记录（v0.2.2 双命令域细化 / v0.2.3 L0 审计 §14 / v0.2.4 资源工具域 §6.3 / v0.2.5 全量主计划 §15 / v0.2.6 模型优先级 / v0.2.7 可移植架构 §16 / v0.2.8 数据层 §17 / v0.2.9 缺口闭环 + 全文档审查 / v0.2.10 任务管理三要素 §15.16 / v0.2.11 AI 后台管理落地 / v0.2.12 资源工具域真执行 / v0.2.13 UI-3 模型切换 + UI-4 上下文真实化 / v0.2.14 设计图 1:1 对齐（配置中心抽屉 + 共享模型表单 + 4 上下文））。

### 0.1 v0.2 → v0.2.1 变更（历史维护）

- **开源引用实测核验**：逐条 curl + GitHub API 验证。修正失效链接 1 处（`marcovaldiviesob/mcp-dashboard` 因大小写 404，实为 `MarcoValdiviesoB/mcp-dashboard`）；标注各引用实测状态与强弱。
- **核心方向聚焦（最重要）**：明确**唯一核心诉求 = 用自然语言驱动现有 3D 高斯标注编辑器**；Phase 1-5 为核心，Phase 6-10 降级为「扩展轨道（非核心，核心达标后再启动）」，避免方向发散。
- **阶段真实达标分析**：纠正此前"底层已可运行"的过度表述——当前为"架构跑通（mock 大脑 + mock 执行）"，端到端真实链路（真实 LLM → 真实 3D 编辑器）尚未打通，属 Phase 2。

---

## 1. 整体项目定位与范围

**web3D 是一个 3D 模型平台（React + Vite + Three.js/PlayCanvas + FastAPI）**，已有两个真实编辑器：

1. **3D 高斯标注编辑器**（`/annotation-editor`，`ModelAnnotationEditor` 组件）——查看 3D 高斯模型、打点标注、导入导出。技术栈 React/zustand/Three.js。已具备命令式 ref API。**这是 AI Agent 底座的第一个、也是最自然的落地场景。**
2. **大屏可视化编辑器**（规划中，可 GoView 二开或自建）——拖拽图表、绑数据、出大屏。技术栈 Vue/Pinia（若 GoView）或 React（若自建）。**这是第二产品线，通过 MCP 桥接同一底座。**

**统一诉求**：用户不再逐个点按钮，而是用自然语言驱动这两个编辑器（"给模型加 3 个区域标注并导出" / "新建大屏，左侧加红色销量饼图并绑 MySQL"）。AI 智能体执行系统操作。

**演进方向（与大厂一致）**：GUI → LUI（自然语言用户接口）→ Agentic OS。

### 1.1 ★ 核心方向聚焦（本规范最高优先级）

**唯一核心诉求**：用自然语言驱动 **web3D 现有 3D 高斯标注编辑器**（`/annotation-editor`，`ModelAnnotationEditor`）。用户说一句话（"给模型加 3 个区域标注并导出 JSON"），系统自动执行。

**核心 = 一条完整可运行链路**：

> 自然语言 → LLM 大脑(可换 DeepSeek/混元/Qwen) → Agent 调度(ReAct+MCP) → 命令总线 → 3D 标注编辑器真实执行 → 结果回传

**范围边界（避免方向发散，已据用户反馈收敛）**：

- ✅ **核心内（必做，Phase 1-5）**：三件套（大脑→调度→执行）+ 接入真实 3D 标注编辑器 + MCP 外部驱动 + 多步/vision + 防 Key 泄露。
- 🅿️ **扩展轨道（非核心，核心达标后再启动，Phase 6-10）**：大屏编辑器产品线、100 套模板 / 280 ECharts 资产、数据联动、案例库智能拼装、插件市场、商业化。
- ⚠️ **100 套模板 / GoView / 大屏 = 「另一条产品线的素材与底座」，不是本 Agent 规范的核心**。它们未来可被同一套 agent 底座通过 adapter 驱动，但当前不投入，避免稀释核心方向。

**为什么这样切（决策依据）**：用户手上真实可运行的是 3D 标注编辑器；大屏编辑器尚未存在（GoView 仍在 clone/二开评估）。先把 agent 底座落在"已存在、可立即验证"的 3D 编辑器上，最快证明"NL 驱动"可行，不被大屏产品的不确定性拖住。

---

## 2. 历史存档：v0.1 缺口分析 —— 当初没考虑周全的 12 点（v0.1 文档已删除，本节仅存档）

1. **项目栈混淆**：v0.1 把 GoView(Vue/Pinia) 当唯一内核，但 web3D 是 React/zustand。执行层基座选错。
2. **单编辑器假设**：没有"editor-agnostic 底座 + 多适配器"概念，导致 3D 与大屏无法共用 Agent。
3. **3D 命令域缺失**：命令全是 `createDashboard/setChartOption` 这类大屏专用，没有 `model.load / annotation.add / camera.focus / scene.screenshot`（vision 前置）。
4. **MCP transport 未定义**：浏览器编辑器无法直接跑 stdio MCP。缺"本地 Node 桥（SSE/WebSocket）"方案，否则外部客户端驱不动。
5. **LLM 代理缺失（安全漏洞）**：浏览器直连 LLM 会泄露 API Key。需后端/FastAPI 代理统一转发。
6. **Provider 差异未抽象**：DeepSeek/混元/Qwen 的 function-calling 格式、流式协议不同，需统一接口。
7. **上下文/状态感知缺失**：Agent 不知道"当前加载了哪个模型、有几个标注"，决策质量低。需把编辑器状态注入 system prompt。
8. **多模态/vision 未考虑**：3D 场景 AI 需"看"截图才能做语义操作，缺 `scene.screenshot` + 多模态 prompt 构造。
9. **可观测性/评估缺失**：无会话日志、token 成本、命令轨迹回放、幻觉率统计，无法迭代优化。
10. **持久化缺失**：Agent 会话、命令历史、撤销栈未落盘，刷新即丢。
11. **执行纪律缺失**：只有松散 P0-P4，无"每阶段必须做完 1-10 步再进下一阶段"的硬约束。
12. **undo 覆盖不全**：仅提 undo 栈，未定义命令如何可逆（inverse 或快照），3D 标注增删改必须可撤销。

---

## 3. 核心原则（★ 决定成败）

1. **命令总线是唯一入口**：UI 按钮、AI 智能体、自动化脚本、MCP 客户端，都是命令总线的**平等调用方**。AI **绝不模拟鼠标点击**，直接 `dispatch({type, payload})`。
2. **LLM 只决策、不执行**：大模型只输出结构化 Tool Call(JSON)，执行权永远在本地命令总线。
3. **三层解耦、任意可换**：大脑（LLM，可换 DeepSeek/混元/Qwen）→ 调度（Agent 运行时 + MCP，可换框架）→ 执行（命令总线，紧贴编辑器内核）。
4. **editor-agnostic 底座 + 适配器**：三件套不依赖任何具体编辑器；3D 标注、大屏各写一个 adapter 接入。
5. **机器可读优先**：每个能力先有"原子命令 + JSON Schema 说明书"，UI 只是命令总线的一个前端表现。
6. **安全内建**：命令分级 + Schema 校验 + 危险操作二次确认 + undo 栈 + LLM 代理防 Key 泄露，不是事后补丁。
7. **阶段硬约束**：按 §15 全量主计划（Phase A→5 核心链 + 扩展轨道 6/7/8）逐阶段完整做完并通过验收才进下一阶段（§10 历史任务书已建映射，**执行以 §15 为准**）。

---

## 4. 整体架构（四层 + 安全护栏，editor-agnostic）

```
┌──────────────────────────────────────────────────────────┐
│  L4 · 自然语言入口（用户侧）                                  │
│     编辑器内 AI 命令面板 / 任意 MCP 客户端（Claude/Cursor）    │
└───────────────────────────┬──────────────────────────────┘
                            │  NL 文本
                            ▼
┌──────────────────────────────────────────────────────────┐
│  L3 · AI 智能体运行时（Agent Runtime）                      │
│     · LLM 大脑（Provider 接口，可换 DeepSeek/混元/Qwen）     │
│     · ReAct 循环：思考→调工具→看结果→再思考（多步任务）       │
│     · JSON Schema 校验（防幻觉）/ 权限裁剪 / 上下文注入       │
│     选型：自研最小 ReAct（纯 TS）或 LangGraph(MIT)          │
└───────────────────────────┬──────────────────────────────┘
                            │  Tool Call(JSON) 经 MCP 协议
                            ▼
┌──────────────────────────────────────────────────────────┐
│  L2 · 工具暴露层（MCP Server / Tool Registry）              │
│     · 命令清单 → MCP 兼容 tool(JSON Schema「说明书」)        │
│     · 外部客户端：本地 Node 桥(SSE/WebSocket) 转发到浏览器   │
│     选型：@modelcontextprotocol/sdk（Phase 3 接入）          │
└───────────────────────────┬──────────────────────────────┘
                            │  dispatch(command)
                            ▼
┌──────────────────────────────────────────────────────────┐
│  L1 · 命令总线 Command Bus（编辑器内核，紧贴但解耦）          │
│     · dispatch / subscribe / undo / redo / 审计日志 / 中间件  │
│     · **编辑器适配器**：3D 标注适配器 / 大屏适配器（并列）    │
│     · 基座：web3D 的 zustand + 命令式 ref（非 Pinia）        │
└──────────────────────────────────────────────────────────┘
        ▲
        │ 回传执行结果
┌──────────────────────────────────────────────────────────┐
│  安全护栏（横切）：命令分级 / Schema 校验 / 二次确认 /        │
│  LLM 代理防 Key 泄露 / 权限上下文 / undo 栈 / 可观测性        │
└──────────────────────────────────────────────────────────┘
```

**两个编辑器适配器并列接入同一命令总线**：

| 适配器                       | 编辑器            | 技术栈                    | 落点                                   |
| ------------------------- | -------------- | ---------------------- | ------------------------------------ |
| `annotationEditorAdapter` | 3D 标注编辑器（第一落地） | React/zustand/Three.js | 包装 `ModelAnnotationEditor` 的 ref API |
| `dashboardAdapter`        | 大屏编辑器（第二产品线）   | Vue(GoView) 或 React    | 包装画布/组件/数据源操作                        |



---

## 5. 成熟开源选型（全部建立在开源之上，不自研内核）

| 架构层         | 成熟开源                                                                                                                               | 协议        | 我们额外自研（仅两块）               |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------- |
| 编辑器内核（大屏）   | [GoView](https://gitee.com/dromara/go-view)                                                                                        | **MIT**   | 二开 + 写 dashboardAdapter   |
| 3D 渲染/编辑器   | web3D 现有（Three.js/PlayCanvas/zustand）                                                                                              | 自有        | 写 annotationEditorAdapter |
| 命令总线基座      | zustand + 自研 `CommandBus`（thin layer）                                                                                              | MIT 思路    | 抽象 dispatch + undo + 中间件  |
| MCP 暴露      | [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk)                                                | MIT       | 命令↔tool 映射 + 本地桥          |
| Agent 运行时   | 自研最小 ReAct（纯 TS）/ [LangGraph](https://github.com/langchain-ai/langgraph)                                                           | MIT       | 系统提示词 + 命令清单注入            |
| NL→大屏 参考    | [mcp-dashboard-server](https://github.com/ematavfr/mcp-dashboard-server)                                                           | MIT       | 对齐命令 Schema               |
| 企业标杆        | [Grafana MCP Server](https://grafana.com/blog/going-beyond-ai-chat-response-how-were-building-an-agentic-system-to-drive-grafana/) | 开源        | 学其 tool 设计/安全边界           |
| 可选 Agent 平台 | [Dify](https://github.com/langgenius/dify) / Coze Studio                                                                           | Apache2.0 | 备选，非必需                    |

> **结论**：真正自研只有 ① `CommandBus` 抽象层 ② 命令↔tool 注册适配器 ③ 两个编辑器适配器。其余"拿来即用"。

---

## 6. 命令总线接口规范 v0.2（双命令域，证明可扩展）

命令分级：`read` / `write` / `destructive`。每条命令必须声明 `inverse`（用于 undo）或依赖快照。

### 6.1 3D 标注域（第一落地，对应 `ModelAnnotationEditor` ref API）

| 命令                  | 分级          | 关键参数                                   | 映射自                         |
| ------------------- | ----------- | -------------------------------------- | --------------------------- |
| `annotation.add`    | write       | `{ position:[x,y,z], label?, color? }` | `addAnnotation`             |
| `annotation.update` | write       | `{ id, patch }`                        | `updateAnnotation`          |
| `annotation.remove` | destructive | `{ id }`                               | `removeAnnotation`          |
| `annotation.clear`  | destructive | `{}`                                   | `clearAnnotations`          |
| `annotation.focus`  | read        | `{ id }`                               | `focusAnnotation`           |
| `annotation.export` | read        | `{ format:'json' }`                    | `exportJSON`                |
| `annotation.import` | write       | `{ json }`                             | `importJSON`                |
| `editMode.set`      | write       | `{ on:boolean }`                       | `setEditMode`               |
| `camera.set`        | write       | `{ position, target }`                 | viewer focus                |
| `camera.focus`      | read        | `{ id }`                               | viewer.focus                |
| `model.load`        | write       | `{ modelUrl }`                         | viewer load                 |
| `scene.screenshot`  | read        | `{}`                                   | canvas.toDataURL（vision 前置） |

### 6.2 大屏域（第二产品线，复用同一总线）

| 命令                        | 分级          | 关键参数                        |
| ------------------------- | ----------- | --------------------------- |
| `dashboard.create`        | write       | `{ name, resolution }`      |
| `dashboard.applyTemplate` | write       | `{ templateId }`            |
| `component.add`           | write       | `{ chartType, x, y, w, h }` |
| `component.move`          | write       | `{ id, x, y }`              |
| `component.delete`        | destructive | `{ id }`                    |
| `chart.setOption`         | write       | `{ id, option }`            |
| `chart.setStyle`          | write       | `{ id, style }`             |
| `data.bindSource`         | write       | `{ id, sourceId }`          |
| `data.setMapping`         | write       | `{ id, x, y, series }`      |
| `data.refresh`            | read        | `{ sourceId }`              |

### 6.3 通用资源工具域（Resource Tools）—— AI 调 CLI/API/SDK 的统一落点

> 对应核心诉求②：AI 自动调 CLI/API/SDK 资源库理解并执行。该域「编辑器无关」，驱动**外部资源**而非编辑器内部状态。大厂标准术语 = **Tool / Tool Use / Function Calling**；集合 = Tool Set / Action Space。
>
> **关于「OpenAI 标准」的澄清（消除"国外标准锁定"疑虑）**：`function calling / tools` 格式虽由美国 OpenAI 率先提出，但已成为**国际事实标准**——Anthropic(Claude)、Google(Gemini) 乃至**国内 DeepSeek / 通义千问 / 混元 全部提供 OpenAI 兼容接口**。因此本协议采用「OpenAI tools 格式 + MCP tool schema」**并非绑定国外**，而是**天然兼容国产主模型的最优解**：同一套 schema 可直接喂给 DeepSeek（主）、通义/混元（备），零代码改动切换。MCP 协议（Anthropic 提出）同样模型无关，DeepSeek 可正常消费。
>
> **模型优先级（锁定）**：**主选 = DeepSeek API**（已接通真实后端代理 `/api/v1/llm/deepseek`，function calling 已 5/5 验证）；**备 = 通义 / 混元**（Provider 留桩，可热切换，不阻塞主链路）。本协议所有 tool schema 与 OpenAI 格式一致（详见 §15 融合计划）。

**6.3.1 实体模型（表 / 字段）**

表 A · `ResourceTool`（工具定义）

| 字段                | 类型                            | 必填 | 说明                            |
| ----------------- | ----------------------------- | -- | ----------------------------- |
| `id`              | string                        | ✅  | 全局唯一，如 `resource.exec`        |
| `name`            | string                        | ✅  | 工具名（LLM 可见，选 tool 依据）         |
| `description`     | string                        | ✅  | 人类/LLM 可读说明（决定 LLM 何时选它）      |
| `category`        | enum(shell|api|sdk)           | ✅  | 资源类型                          |
| `risk`            | enum(read|write|destructive)  | ✅  | 风险分级（驱动 GuardEngine 处置）       |
| `inputSchema`     | JSON Schema (Draft-07)        | ✅  | 参数「说明书」（LLM 填参依据）             |
| `handler`         | `(args)=>Promise<ToolResult>` | ✅  | 真实执行逻辑                        |
| `confirmRequired` | boolean                       | ✅  | 是否强制二次确认（destructive 默认 true） |
| `source`          | enum(panel|mcp|cli|sdk)       | ✅  | 调用来源（审计用）                     |
| `timeoutMs`       | number                        | ❌  | 执行超时（shell/api 建议必填，默认 10000） |
| `sandbox`         | boolean                       | ❌  | 是否沙箱执行（shell 默认 true）         |

表 B · `ToolCall`（一次调用实例，关联审计）

| 字段                      | 类型                                           | 说明                        |
| ----------------------- | -------------------------------------------- | ------------------------- |
| `callId`                | string                                       | 调用唯一 ID（uuid）             |
| `traceId`               | string                                       | 一次 NL 请求链路 ID（ReAct 多步共享） |
| `toolId`                | string                                       | 关联 `ResourceTool.id`      |
| `args`                  | object                                       | 实际参数（写入前脱敏）               |
| `status`                | enum(pending|running|success|failed|blocked) | 状态机（同 AuditEvent）         |
| `result`                | object?                                      | 执行结果摘要（脱敏）                |
| `auditEventId`          | string                                       | 关联 `AuditEvent.id`（强关联）   |
| `startedAt` / `endedAt` | number                                       | 耗时统计                      |

**6.3.2 三类工具规格（字段级）**

**(A) `resource.exec` — Shell Tool**

- `inputSchema`：`command:string(必填)`、`args:string[]`、`cwd:string(受限白名单目录)`、`timeoutMs:number(默认10000)`
- **行为**：经**后端 `backend/app/api/v1/resource.py`** 在受控沙箱（subprocess，禁 shell 注入）执行；**前端禁止直接 exec**（无能力且危险）。
- **风险**：`destructive`。规则：command ∈ {rm,del,format,shutdown,kill,drop,delete...} 或含 `-rf` → `confirmRequired=true`；高危组合（`rm -rf /`、fork 炸弹等）→ GuardEngine 直接 `deny`。
- **落点**：`adapters/resourceAdapter.ts` handler → `POST /api/v1/resource/exec`。

**(B) `resource.apiCall` — API Tool**

- `inputSchema`：`method:enum(GET/POST/PUT/PATCH/DELETE)(必填)`、`url:string(必填,域名白名单)`、`headers:object`、`body:object(POST/PUT/PATCH 必填)`、`authProfile:string(引用后端凭证,不暴露密钥)`。
- **行为**：优先走**后端代理** `resource.py` 转发（防 CORS、防密钥泄露、域名白名单）；纯公开 GET 可前端 fetch。
- **风险**：GET/HEAD=read；其余=write；DELETE 默认 destructive+confirm。
- **落点**：`resourceAdapter.ts` handler → `POST /api/v1/resource/api`。

**(C) `resource.sdkCall` — SDK Tool**

- `inputSchema`：`sdk:string(必填,已注册SDK名)`、`method:string(必填,如 s3.putObject)`、`params:object(必填)`。
- **行为**：调用**已注入命令总线的 SDK 封装模块**（启动时 `registerSdk(name, module)`）；未知 sdk→deny。
- **风险**：按 method 映射（默认 write；含 delete/remove/drop→destructive+confirm）。
- **落点**：`resourceAdapter.ts` handler → 查注册表动态调用。

**6.3.3 结构与关联（调用链）**

```
NL 文本
  │ AgentChatPanel.tsx（L4 入口）
  ▼
ReActAgent.ts（L3：LLM 选 tool）
  │ tools=[resource.exec, resource.apiCall, resource.sdkCall, ...]
  ▼
ToolCaller → CommandRegistry.ts（校验 inputSchema，防幻觉）
  ▼
CommandBus.dispatch(command)          ← 统一入口
  ▼
GuardEngine.ts（L0-2：risk → allow/confirm/deny）
  │ confirm → 弹「即将删除 XXX，确认？」→ 用户确认才继续
  ▼
resourceAdapter.ts handler（真实执行）
  │ → 后端 resource.py（exec/api）或本地 sdk 注册表
  ▼
AuditStore.ts（L0-1：写 AuditEvent + ToolCall）
  ▼
结果回传 AgentChatPanel 渲染
```

**关联关系**

- `ResourceTool.id` ↔ `Command.name`（一一映射，command 是 tool 在总线内的别名）
- `ToolCall.traceId` ↔ `AuditEvent.traceId`（同一链路）
- `ToolCall.auditEventId` ↔ `AuditEvent.id`（强关联）
- `resourceAdapter` 与 `annotationEditorAdapter` / `dashboardAdapter` **并列**，共用 CommandBus + GuardEngine + AuditStore（插件化后落于 `plugins/` 目录，见 §16.2）

**6.3.4 与开源标准融合（避免自造轮子）**

- 所有 `ResourceTool.inputSchema` 用 **JSON Schema Draft-07**，与 **OpenAI tools / Anthropic tool use / MCP tool** 格式一致 → LLM 直接消费，无需转换。
- 经 `CommandRegistry` 自动生成 MCP 兼容 tool 列表（Phase 3 暴露给外部客户端）。
- 后端 `resource.py` = 「资源执行网关」，对应 MCP 的 **server-side tool execution**，密钥/沙箱在服务端。

**6.3.5 端到端示例（验收用例）**

- 用例1「查模型列表」：NL → `resource.apiCall{GET,/api/models}` → GuardEngine:read→allow → 后端代理 → 结果回传「共 12 个模型…」
- 用例2「删除模型」：NL → `resource.apiCall{DELETE,/api/models/raccoon}` → GuardEngine:destructive→confirm → 弹「即将删除 raccoon，不可恢复，确认？」→ 确认才执行。

---

**Tool Schema 示例（发给 LLM 的"说明书"，MCP 兼容）：**

```json
{
  "name": "annotation.add",
  "description": "在 3D 模型上添加一个热点标注",
  "inputSchema": {
    "type": "object",
    "properties": {
      "position": { "type": "array", "items": {"type":"number"}, "description":"世界坐标 [x,y,z]" },
      "label": { "type": "string", "description": "标注文本" },
      "color": { "type": "string", "description": "引脚颜色，如 #ff4757" }
    },
    "required": ["position"]
  }
}
```

---

## 7. AI 智能体交互流程（ReAct 循环）

```
用户："给当前模型加 3 个区域标注，分别叫 A/B/C，然后导出 JSON"
   │
   ▼
LLM 决策 → Tool Call:
   annotation.add({position:[...], label:"A"})
   annotation.add({position:[...], label:"B"})
   annotation.add({position:[...], label:"C"})
   annotation.export({format:"json"})
   ▼
命令总线依次 dispatch（actor='ai'）→ 编辑器实时渲染 + 状态变更
   │
   ▼
回传结果 → LLM 组织自然语言："已添加 A/B/C 三个标注，导出 JSON 如下：..."
```

多步/判断任务（如"亏损超 50% 就预警"）由 ReAct 循环驱动，直到完成或需人工确认。

---

## 8. 安全护栏（必须内建）

| 风险             | 对策                                              |
| -------------- | ----------------------------------------------- |
| 幻觉调不存在的命令      | 每次 Tool Call 先过 JSON Schema 校验，不合法直接驳回让 LLM 重生成 |
| 危险操作（删标注/清数据）  | `destructive` 级强制二次确认（弹窗/桥回调），不自动执行             |
| **API Key 泄露** | LLM 调用统一走**后端代理**（FastAPI/node），浏览器不持 Key       |
| 越权             | AI 以**当前登录用户 token** 操作，权限=该用户权限                |
| 多步断点           | ReAct 循环 + checkpointer（Phase 5）                |
| 误操作            | 命令总线 undo 栈（每条命令提供 inverse），每步可回退               |
| MCP 外部越权       | 本地桥校验来源 + 命令分级白名单                               |

---

## 9. 技术栈与依赖

- 前端：React18 + Vite + TypeScript + zustand（web3D 现有）
- 3D：Three.js(@react-three/fiber) + PlayCanvas（web3D 现有）
- 命令总线：自研 `CommandBus`（thin layer over zustand）
- MCP：`@modelcontextprotocol/sdk`（Phase 3）
- Agent：自研最小 ReAct（纯 TS）或 LangGraph（MIT）
- LLM：**主 = DeepSeek API**（已实装 + 验证）；备 = 通义 / 混元 / Qwen（Provider 留桩，可热切换）
- LLM 代理：FastAPI（web3D 现有后端）或 node 代理

---

## 10. ★ 分阶段执行任务书（Phase 1-10，每阶段 10 步，硬约束做完再进）

> 规则：每阶段 1-10 步全部完成并通过验收，才允许进入下一阶段。底层（Phase 1-5）决定 AI 能力天花板；产品（Phase 6-10）建其上。
>
> ⚠️ **双阶段体系对照（v0.2.9 审查修正）**：本节 §10 为**历史任务书**（Phase 1-10），§15 为**现行全量主计划**（Phase A/0-8，编号与内容已对齐当前架构）。**执行以 §15 为准**，两者映射如下，避免阅读混乱：

| §10 历史任务书             | §15 现行主计划                                         | 状态         |
| --------------------- | ------------------------------------------------- | ---------- |
| Phase 1 底层三件套         | **Phase A 底座四层**（§15.4）                           | ✅ 已完成（5/5） |
| Phase 4 AI 面板+多模型     | 已并入 Phase A（AgentChatPanel + ProviderManager 热切换） | ✅ 已完成      |
| Phase 2 接入 3D 标注编辑器   | **Phase 3 端到端打通**（§15.8）                          | 待阶段 1-2 后  |
| Phase 3 MCP Server 暴露 | **Phase 5 MCP 外部暴露**（§15.10）                      | 核心达标后      |
| Phase 5 多步+记忆+视觉      | **Phase 4 多步+记忆+视觉**（§15.9）                       | 核心达标后      |
| Phase 6 大屏产品线         | **Phase 6 大屏/模板**（§15.11）                         | 扩展轨道       |
| Phase 7 数据联动          | 并入 **§17 数据层可移植性**（含 PG 迁移）                       | 扩展轨道       |
| Phase 8 案例库智能拼装       | 大屏杀手锏（§15.11 扩展）                                  | 扩展轨道       |
| Phase 9 插件市场+多编辑器     | **Phase 8 插件市场+权限**（§15.13）+ **§16 插件化**          | 扩展轨道       |
| Phase 10 商业化+部署+监控    | 扩展轨道（§15 未单列，商业化在产品线落地后）                          | 扩展轨道       |

### Phase 1 · 底层三件套骨架（editor-agnostic）✅ 已完成（5/5 测试绿，见 §15.4）

1. 在 `src/web-frontend/src/agent/` 建模块目录：`command-bus / llm / agent / mcp / registry / adapters`
2. 实现 `CommandBus`：dispatch / subscribe / undo / redo / 审计日志 / 中间件链
3. 定义 `CommandHandler` 接口（type/risk/description/inputSchema/execute/inverse）
4. 实现 `UndoStack`（命令可逆：每条命令提供 inverse 或状态快照）
5. 定义 `LLMProvider` 接口（chat/functionCall/stream），实现 `ProviderManager`（注册+切换）
6. 实现 `DeepSeekProvider`（真实 API + function calling 格式），混元/Qwen 留桩可热切换
7. 定义 `AgentRuntime` 接口，实现最小 `ReActAgent`（纯 TS，带 JSON Schema 校验）
8. 实现 `CommandRegistry`：注册命令 → 自动生成 MCP 兼容 JSON Schema tool
9. 实现 `ToolCaller`：Agent 的 tool_call → 路由到 `CommandBus.dispatch`（调度→执行桥）
10. 写 Phase 1 冒烟测试（vitest）：(a) 直接 dispatch (b) 模拟 LLM tool_call (c) 三层串联 + undo 生效 → 验收

### Phase 2 · 接入真实 3D 标注编辑器（第一落地）

1. 通读 `ModelAnnotationEditor` ref API，梳理为 3D 命令清单（§6.1）
2. 写 `adapters/annotationEditorAdapter.ts`：把 ref 方法包装成命令
3. 把 `useModelAnnotations` 状态变更统一经 CommandBus（undo 覆盖增删改）
4. 在 `AnnotationEditorPage` 挂载 CommandBus + 注册适配器
5. 实现 3D 专属命令：`camera.set/focus`、`model.load`、`scene.screenshot`（vision 预留）
6. 写 3D 命令单测（模拟 ref，验证 命令→状态→undo）
7. 页面加隐藏"命令调试面板"（开发者手输 JSON 命令验证）
8. 接 Phase 1 ReActAgent，真实 LLM 试一条简单指令（"添加标注在点(0,1,0)"）
9. 打通 (a) 直接 dispatch (b) Agent tool_call (c) 未来 MCP 三者一致
10. 输出 Phase 2 验收报告 + 命令清单 v1（3D 域）

### Phase 3 · MCP Server 暴露 + 安全护栏

1. 定 MCP transport：浏览器内走 in-app ToolCaller；外部客户端走**本地 Node 桥(SSE/WebSocket)**
2. 安装 `@modelcontextprotocol/sdk`，实现 `McpServer` 包装 `CommandRegistry` 的 tools
3. 实现本地桥服务（node）：MCP 请求 → 转发浏览器内 CommandBus（postMessage/WebSocket）
4. 命令分级落实：dispatch 前校验 read/write/destructive
5. 实现 Schema 校验中间件（拦截幻觉/参数错误，返回可重生成错误）
6. 实现 destructive 二次确认（UI 弹窗/桥回调，超时拒绝）
7. 实现权限上下文（用户 token/scope 注入命令，越权拒绝）
8. 实现 **LLM 代理**（FastAPI/node）：浏览器不持 Key，统一转发
9. 写 MCP 端到端测试（官方 MCP client SDK 连本地桥，发命令验证执行）
10. 输出 Phase 3 验收 + 安全设计文档 v1

### Phase 4 · 编辑器内 AI 面板 + 多模型可换

1. 在 `AnnotationEditorPage` 加 AI 命令面板 UI（输入框 + 消息流 + 执行态）
2. 面板接 `AgentRuntime`：NL → ReAct → dispatch → 渲染 → 回 NL
3. 实现流式输出（SSE/stream）展示思考与工具调用过程
4. 实现多 Provider 切换 UI（DeepSeek/混元/Qwen 下拉，配置存 localStorage）
5. 实现"命令预览/审阅"：AI 改动作前展示将执行的命令，可取消（防幻觉误执行）
6. 实现对话上下文：当前编辑器状态（模型/标注数）注入 system prompt
7. 实现 undo 一键回退刚执行的 AI 批次命令
8. 写面板交互测试（含误指令、拒绝执行场景）
9. 接 Phase 3 安全护栏（destructive 弹确认）
10. 输出 Phase 4 验收 + 用户手册 v1

### Phase 5 · 多步任务 + 记忆 + 3D 视觉 ★ 底层完成线

1. 增强 ReAct：支持多步依赖（A 结果→决定 B），加 checkpointer
2. 实现短期记忆（会话上下文窗口）+ 长期记忆（标注/项目知识库可选）
3. 实现 3D 场景截图→vision：`scene.screenshot` + 多模态 prompt 构造
4. 实现"描述此标注/此模型"类查询（只读命令 + vision）
5. 实现批量任务（"给所有标注加前缀"、"导出并分类"）Agent 自循环
6. 实现错误自愈：tool 报错 → Agent 重试/换策略（最多 N 次）
7. 实现可观测性：会话日志、token 消耗、命令轨迹回放 UI
8. 写多步任务集成测试（"加载模型X→加3标注→导出JSON"）
9. 性能基线：单次指令端到端延迟 P95 < 3s
10. 输出 Phase 5 验收 + Agent 能力矩阵 v1 → **底层三件套至此完整**

### Phase 6 · 大屏编辑器产品线（独立/二开）

1. 决策大屏形态：GoView 二开(Vue,独立进程) vs web3D 内自建 React 大屏编辑器
2. 若 GoView：独立部署，经 MCP 桥接本 Agent 底座（复用 Phase 1-5）
3. 若自建：用 web3D 的 React/zustand 搭最小拖拽画布 + 套命令总线
4. 实现大屏命令域（§6.2）
5. 写 `adapters/dashboardAdapter.ts` 接入 CommandBus（与 3D 适配器并列）
6. 写大屏命令单测
7. 打通 AI 面板对大屏的 NL 指令（复用 Phase 4 面板，切编辑器上下文）
8. 大屏端到端冒烟（"新建大屏，左侧加饼图"）
9. 输出 Phase 6 验收 + 命令清单 v2（大屏域）
10. 两条编辑器统一命令总线架构文档

### Phase 7 · 数据联动

1. 数据源插件接口（MySQL/Postgres/Excel/REST/WebSocket）
2. 实现 1-2 个内置数据源（REST + Excel 上传）
3. 字段映射 UI（拖字段绑 X/Y）
4. 绑定命令 `data.bindSource/setMapping/refresh` 落地大屏域
5. 大屏图表实时刷新（轮询/订阅）
6. 3D 域数据联动（标注随外部数据高亮/过滤，可选）
7. 写数据联动测试
8. 接 AI：NL 描述数据 → 自动映射（Phase 8 前置）
9. 输出 Phase 7 验收
10. 数据源插件开发规范

### Phase 8 · 案例库智能拼装（NL→大屏/场景）★ 杀手锏

1. 案例库结构（100套/280示例 元数据 + 可注入命令序列）
2. 案例→命令模板转换（静态模板抽成参数化命令流）
3. NL 业务描述 → 检索最相似案例（embedding/关键词）
4. Agent 拼装：选案例 → 套用 → 按描述微调 → 交付
5. 接 Phase 7 数据：拼装后自动绑数据源
6. 接 Phase 4 面板：一句话生成初版
7. 写拼装集成测试
8. 输出 Phase 8 验收 + 案例库运营规范
9. 3D 场景模板化（"标准质检标注模板"可复用）
10. 案例库 v1 发布

### Phase 9 · 插件市场 + 多编辑器统一

1. 插件规范（模板/图表/数据源/主题/命令插件）
2. 插件注册中心（本地 + 远端）
3. 3D 与大屏命令/插件互通（同一 Agent 底座）
4. 第三方命令/数据源接入文档 + 示例插件
5. 插件审核/签名（安全）
6. 插件市场 UI（浏览/安装/启用）
7. 写插件加载测试
8. 输出 Phase 9 验收 + 插件开发 SDK
9. 多编辑器切换框架（统一 AI 面板切上下文）
10. 生态 v1 发布

### Phase 10 · 商业化 + 部署 + 监控

1. 部署架构（前端/后端/MCP桥/LLM代理 容器化）
2. 多租户/权限（商业化前置）
3. 计费/配额（API 调用/模型 token）
4. 监控（Agent 成功率/延迟/幻觉率/成本 dashboard）
5. 日志与审计合规
6. 文档站（用户/开发者/插件）
7. 灰度发布
8. 性能压测（并发指令）
9. 安全渗透（MCP 接口/越权）
10. 上线 v1.0 + 复盘

---

## 11. "整体架构要做到怎样程度才算达到最终诉求？"

**最终诉求** = 自然语言驱动 3D 标注 + 大屏两类编辑器，带数据联动、AI 自动拼装、插件生态、可商用。

**架构"足够完整"的里程碑 = Phase 5 结束**：

- 三件套（大脑→调度→执行）跑通且 editor-agnostic ✅
- 第一个真实编辑器（3D 标注）已命令化并可由 NL 驱动 ✅
- 外部 MCP 客户端可驱动（安全护栏内）✅
- ReAct 多步 + 上下文 + 3D vision ✅
- LLM 代理防 Key 泄露 ✅

Phase 6-10 是在这个**已完整的底座**上长出的"产品功能"（第二条编辑器、数据、案例拼装、插件市场、商业化），**现已明确降级为「扩展轨道（非核心）」**，核心达标（Phase 5 结束）后才启动，不再改动底层范式。

> **一句话**：底层（Phase 1-5）做到"任何编辑器插个 adapter 就能被 NL 驱动、安全、可换模型"即达标；产品（Phase 6-10）只是往这套范式里填内容。

---

## 12. 风险与边界

- **协议**：GoView = MIT（可闭源/销售，仅保留版权声明）；MCP SDK / LangGraph / mcp-dashboard-server 均 MIT/Apache2.0，可商用。
- **100 套模板授权**：来源购买、授权不明；内部参考/素材提取为主，对外销售前需确认授权或仅取"装饰素材+布局范式"。
- **不绑死模型/框架**：MCP + 命令总线双层解耦，换 LLM、换 Agent 框架不影响编辑器内核。
- **3D 与大屏技术栈隔离**：3D 是 React/zustand，大屏(GoView)是 Vue/Pinia；通过 MCP 桥 + 命令总线解耦，不强行合并。

---

## 13. 参考资源（实测核验状态，2026-08-19 curl + GitHub API 验证）

> 实测结论：核心依赖（MCP SDK）与标杆（Grafana/LangGraph/GoView）均可获取；两个社区小项目真实存在但极低星，仅作参考、非必需。

| 引用                        | 链接                                                                                                             | 实测                     | 协议        | 角色               | 必要性  |
| ------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------- | --------- | ---------------- | ---- |
| web3D 3D 标注编辑器（自有）        | `src/web-frontend/src/components/3d/annotations/ModelAnnotationEditor.tsx`                                     | 本地存在 ✅                 | 自有        | **核心落地编辑器**      | ★ 必需 |
| MCP TypeScript SDK        | <https://github.com/modelcontextprotocol/typescript-sdk>                                                       | 200 ✅                  | MIT       | 命令↔tool 暴露（核心依赖） | ★ 必需 |
| LangGraph                 | <https://github.com/langchain-ai/langgraph>                                                                    | 200 ✅                  | MIT       | Agent 编排（可换框架）   | 可选   |
| Grafana MCP Server（企业标杆）  | <https://github.com/grafana/mcp-grafana>                                                                       | 200 ✅                  | 开源        | 学其 tool 设计/安全边界  | 参考   |
| Grafana Agentic 博客        | <https://grafana.com/blog/going-beyond-ai-chat-response-how-were-building-an-agentic-system-to-drive-grafana/> | 200 ✅                  | —         | 设计思路参考           | 参考   |
| GoView（大屏底座，未来）           | <https://gitee.com/dromara/go-view>                                                                            | 200 ✅                  | MIT       | 扩展轨道：大屏编辑器二开     | 扩展轨道 |
| mcp-dashboard-server（小项目） | <https://github.com/ematavfr/mcp-dashboard-server>                                                             | API 确认存在（1★, Python）⚠️ | —         | NL→大屏思路参考        | 弱参考  |
| mcp-dashboard（小项目，已修正大小写） | <https://github.com/MarcoValdiviesoB/mcp-dashboard>                                                            | API 确认存在（0★, TS）⚠️     | —         | 工具化 widget 思路参考  | 弱参考  |
| Dify（可选 Agent 平台）         | <https://github.com/langgenius/dify>                                                                           | 未实测                    | Apache2.0 | 备选，非必需           | 可选   |

> **失效链接已修正**：原 `github.com/marcovaldiviesob/mcp-dashboard` 因 GitHub 大小写敏感返回 404，正确为 `MarcoValdiviesoB/mcp-dashboard`（已更正）。本规范未出现 `ematavfr/mcp-dashboard`（404）此类失效链接。  
> **核心依赖仅 2 个**：MCP TypeScript SDK（必需）+ 可选 LangGraph。其余均为参考或扩展轨道，缺失不影响核心落地。

---

### 13.1 早期达标分析（历史存档 · 旧编号 Phase 1-5；现行进度以 §15.15 / §16.8 为准）

| 阶段                    | 真实状态     | 说明                                                                                                                                                                                                                                                                                                               |
| --------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 1** 三件套骨架     | 🟢 约 90% | L1 命令总线 + L2 工具注册 + L3 ReActAgent + L4 自然语言交互框(AgentChatPanel) 均落地；**DeepSeekProvider 已接通真实后端代理**（**v0.2.18 修正为 `/api/v1/llm/deepseek` 并补鉴权 token**，原文档写的 `/api/llm/deepseek` 已不准确）；后端 LLMClient 新增 `chat_with_tools` + function calling 网关；前端测试 5/5 通过（含真实 Provider 形状端到端）。剩余：真实 LLM Key 联调 + 接真实编辑器（属 Phase 2） |
| **Phase 2** 接 3D 编辑器  | 🟡 已铺路   | 交互框已挂载 `/annotation-editor` 演示页；待写 `annotationEditorAdapter` 把 `ModelAnnotationEditor` ref API 包成命令替换 demo handlers                                                                                                                                                                                              |
| **Phase 3** MCP+护栏    | ⚪ 0%     | 待做（命令→MCP tool 已能生成，缺本地 Node 桥 + 防 Key 泄露落库）                                                                                                                                                                                                                                                                     |
| **Phase 4** AI 面板增强   | ⚪ 0%     | 当前面板为基础版，待流式输出 + 审阅/撤销 UI                                                                                                                                                                                                                                                                                        |
| **Phase 5** 多步+vision | ⚪ 0%     | 底层完成线                                                                                                                                                                                                                                                                                                            |
| Phase 6-10 扩展轨道       | ⚪ 0%     | 已降级为非核心，暂缓                                                                                                                                                                                                                                                                                                       |

**当前诚实结论**：

- 底座四层（L1-L4）逻辑已**完整可跑**（mock 执行 + 真实 DeepSeek 代理）；端到端"真实 NL → 真实编辑器"仅差 Phase 2 的适配器（执行层从 demo handler 换成真实 ref API）。
- 下一步核心动作 = **Phase 2 写 `annotationEditorAdapter`**，让自然语言真正驱动你那个 3D 标注编辑器——这是核心达标的第一个硬证据。

### 13.2 此前偏离核心的设计（已收敛）

| 偏离项                                      | 原状                    | 现处理                                     |
| ---------------------------------------- | --------------------- | --------------------------------------- |
| 大屏域命令 §6.2 + Phase 6-10 与核心并列            | 造成"方向散、开发无核心"         | 降级为「扩展轨道」，核心只含 3D 标注域 + 三件套             |
| 100 套模板/280 ECharts/GoView 混入 agent 架构讨论 | 范围不清、像要做两条产品线         | 明确为「另一条产品线的素材与底座」，本规范不展开，未来经 adapter 接入 |
| "底层已可运行"表述                               | 过度乐观（实为 mock-to-mock） | 已纠正；现底座四层已真实跑通（含真实 DeepSeek 代理）         |

### 13.3 DeepSeek Harness（dsh）实测结论（2026-08-19）

用户关注"DeepSeek Harness 能否直接拉源码用"——**结论：能，它是真实存在的官方开源 Agent 框架**。

- 仓库：`github.com/deepseek-ai/deepseek-harness`（DeepSeek AI 官方开源，开发者预览，迭代快、**会有破坏性变更**）。
- 运行：`npx @deepseek-ai/dsh web`（Web UI 默认 `http://127.0.0.1:3080`）或 `git clone` + `pnpm install && pnpm run build && pnpm dsh web`。
- 架构：**"一切皆插件"（Everything is a Plugin）**，由 **Cordis** 驱动；模型适配器、工具注册表、会话日志、甚至 agent loop 本身都是可替换插件；核心特性含**可逆副作用（undo）、事件溯源、显式能力边界（审批策略）**。
- **与本架构的高度契合**：dsh 的"插件=工具注册表"≈ 我们的 L2；"可逆副作用"≈ 我们的 L1 undo 栈；"审批策略"≈ 我们的安全护栏；"一切皆插件"≈ 我们的适配器并列模式。理念完全一致。
- **风险**：开发者预览、破坏性变更频繁、框架体量大（Cordis 学习成本）、作为独立产品（Web UI）而非可直接嵌入的库。
- **本规范决策**：**暂不自底向上替换为 dsh**。理由：① 我们已在 React 应用内可控地落地了 L1-L4（无预览变更风险）；② dsh 的 Cordis 范式与我们的 zustand 命令总线需额外桥接成本；③ dsh 适合"独立 Agent OS"，而我们是要把 Agent 能力嵌入现有编辑器。    
  → **定位**：dsh 作为 **L3 候选增强**（未来若需更完整的 agent 编排/插件生态，可经 MCP 桥接或局部采用其 Cordis 插件机制），不作为当前底座依赖。核心底座仍以自研最小 ReAct + 真实 DeepSeek 代理为准。

---

## 14. AI 行为审计与防护层（L0 横切）

> **用户诉求（2026-08-19）**：AI 助手调用 API/CLI/SDK 执行动作时，必须有状态追踪（执行中是否触犯敏感命令）；AI 助理需要行为日志列表作为检测手段（类似审计日志）。

**14.1 为什么必须作为底座横切层（而非某个页面功能）**

AI 的危险不在"能不能执行"，而在"执行了什么、是否被拦下、事后能否追溯"。这三件事必须**横切覆盖 L1-L4 所有调用来源**（面板 / MCP / CLI / SDK），不能散落在各页面。因此单独立为 **L0 横切层**，与 L1-L4 平级但横切。

**14.2 三层职责划分**

| 子层             | 职责                                             | 不做什么     |
| -------------- | ---------------------------------------------- | -------- |
| **L0-1 行为日志**  | 每次 AI 调用产生一条 `AuditEvent`，含状态机 + 完整链路（traceId） | 不做拦截，只记录 |
| **L0-2 敏感防护**  | 规则引擎实时匹配命令 + 参数，输出 `allow/confirm/deny` 处置     | 不存储，只决策  |
| **L0-3 日志 UI** | 列表 + 筛选（状态/风险/工具/来源）+ 详情抽屉                     | 不直接执行命令  |

**14.3 核心数据结构（落 `src/agent/audit/types.ts`）**

```ts
// 一次 AI 调用的完整行为记录
export interface AuditEvent {
  id: string;              // 事件唯一 ID（uuid）
  traceId: string;         // 一次 NL 请求的链路 ID（ReAct 多步共享）
  ts: number;              // 发起时间戳（ms）
  actor: 'user' | 'ai';    // 发起者
  source: 'panel' | 'mcp' | 'cli' | 'sdk';  // 调用来源（对应 API/CLI/SDK）
  command: string;         // 命令名（如 bindDataSource）
  args: unknown;           // 参数（写入前脱敏：密钥/密码字段打码）
  risk: 'read' | 'write' | 'destructive';  // 风险等级
  status: 'pending' | 'running' | 'success' | 'failed' | 'blocked';
  reason?: string;         // 阻断/失败原因（如 "触犯规则 G-DELETE"）
  durationMs?: number;     // 执行耗时
  result?: unknown;        // 执行结果摘要（脱敏）
}

// 敏感防护规则
export interface GuardRule {
  id: string;                                      // 规则 ID（如 G-DELETE）
  desc: string;                                    // 人类可读说明
  match: (cmd: string, args: unknown) => boolean;  // 命中条件
  risk: 'read' | 'write' | 'destructive';
  action: 'allow' | 'confirm' | 'deny';            // 处置：放行/二次确认/阻断
  message: string;                                 // 给用户的提示
}
```

**14.4 状态机（L0-1 行为日志驱动）**

```
                 dispatch 进入
                      │
                      ▼
                 [ pending ]  ──→  GuardEngine 评估
                      │
            ┌─────────┴──────────┐
            │ 命中 deny          │ 命中 confirm / allow
            ▼                    ▼
        [ blocked ]         [ running ]  ──→ 命令总线执行
                                 │
                        ┌────────┴────────┐
                        ▼                 ▼
                   [ success ]        [ failed ]
```

每个状态都会回写 `AuditEvent.status`，前端日志列表实时刷新。

**14.5 开发步骤（每步真实可行，含验证）**

| Step  | 动作                                                                                     | 产出文件                             | 验证方式                                                  |
| ----- | -------------------------------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------- |
| **1** | 定义 `AuditEvent` / `GuardRule` 类型                                                       | `src/agent/audit/types.ts`       | `tsc --noEmit` 编译通过                                   |
| **2** | 写 `AuditStore`（内存 Map + localStorage 持久化 + 订阅）                                         | `src/agent/audit/AuditStore.ts`  | 单元测试：写入→查询→按 traceId 过滤                               |
| **3** | 写 `GuardEngine`（规则匹配 + 处置决策 + 内置 3 条规则）                                                | `src/agent/audit/GuardEngine.ts` | 单元测试：destructive 命中 confirm；`rm -rf`/`DROP` 参数命中 deny |
| **4** | **命令总线接入**：dispatch 前查 GuardEngine → 写 pending；执行中写 running；结束写 success/failed/blocked | 改造 `CommandBus.ts`               | 集成测试：触发 deleteX → 日志出现 blocked + reason               |
| **5** | 行为日志 UI 列表（React）：列 source/command/risk/status/ts + 筛选 + 详情抽屉                          | `src/agent/AuditLogPanel.tsx`    | 手动：跑一条命令，列表出现对应记录                                     |
| **6** | 敏感触发 UI：confirm 弹二次确认；deny 弹阻断提示                                                       | 接 GuardEngine action             | 手动：触发 deleteX → 弹确认；触发 rm -rf 参数 → 弹阻断                |
| **7** | 真联调：用 preset 卡片跑通一条 destructive 命令，验证日志 + 阻断 + 撤销全链路                                   | e2e                              | 截图 + 日志截图                                             |

**14.6 与现有代码关系（不重复造轮子）**

- `CommandBus.ts` 已有 `audit` 字段（简单版）→ Step 4 升级为完整 `AuditStore` 写入
- 已有 `risk` 分级（`read/write/destructive`）→ Step 3 扩展为 `GuardEngine` 规则
- 已有 `destructive` 二次确认（在 ReActAgent 里）→ Step 6 统一收口到 `GuardEngine`
- `AuditLogPanel.tsx` 与 `AgentChatPanel.tsx` 同源，共用 `AuditStore` 订阅

**14.7 当前诚实状态**

| 项                        | 现状                              |
| ------------------------ | ------------------------------- |
| 基础审计字段                   | 🟢 `CommandBus` 已有 `audit`      |
| 风险分级                     | 🟢 `read/write/destructive` 已定义 |
| 状态机（pending/running/...） | ⚪ 缺失                            |
| 敏感规则引擎（实时检测）             | ⚪ 缺失（仅有静态分级）                    |
| 行为日志 UI                  | ⚪ 缺失                            |
| 参数脱敏                     | ⚪ 缺失                            |

→ **L0 层当前约 30%**：有记录骨架 + 分级，缺状态机/规则引擎/UI/脱敏。Step 1-7 即为补齐路径，全部基于现有底座，无新依赖。

## 15. 实施设计计划（全量分阶段主计划 · 核心优先 + 扩展轨道）

> 目标：把「自然语言谈话框 → AI 自动调 CLI/API/SDK 资源库理解并执行 → 删除类动作强制确认防误删 → 真实 3D 编辑器端到端」这条**核心链路**，以及其后的增强与扩展，**全量分阶段**做成可推行、不空架的代码。每阶段有「处理什么 / 产出文件 / 验证方式」，不达标不进下一阶段（沿用 §10 硬约束 + §15.14 QA 验收）。

### 15.1 ★ 核心 vs 扩展 边界图（防止偏离）

本计划全部内容映射到核心诉求三句话，先划清红线：

| 类别             | 阶段             | 对应核心诉求             | 说明       |
| -------------- | -------------- | ------------------ | -------- |
| **核心链（必须做完）**  | A 底座四层         | ①②③ 地基             | 已 5/5    |
| **核心链**        | 0 融合开源标准化      | ②③ 地基              | 对齐大厂标准   |
| **核心链**        | 1 资源工具域        | ② AI 调 CLI/API/SDK | P0-B     |
| **核心链**        | 2 L0 审计与删除确认   | ③ 防误删              | P0-C     |
| **核心链**        | 3 真实 3D 编辑器端到端 | ① 用户发起→真实执行        | 收口       |
| **核心增强线**      | 4 多步任务+记忆+视觉   | ②③ 复杂化             | 核心达标后    |
| **核心延伸线**      | 5 MCP 外部暴露     | ②③ 对外赋能            | 核心达标后    |
| 扩展轨道（核心达标后才启动） | 6 大屏/模板产品线     | —                  | 复用底座，非核心 |
| 扩展轨道（可选）       | 7 DSH 集成候选     | —                  | §13.3 定位 |
| 扩展轨道           | 8 插件市场+权限      | —                  | 商业化      |

**红线**：阶段 0–3 验收前，不得引入大屏/模板/DSH/插件等扩展内容；每阶段若发现偏离，回到本表重对齐。

### 15.2 设计纪律（如何不失误 / 不偏离 / 不出差错）

1. **Schema 先行**：任何 tool 先定义 `inputSchema`（JSON Schema Draft-07），LLM 填参有据；`CommandRegistry` 校验拦截幻觉/缺参。
2. **风险分级 + GuardEngine 拦截**：`read/write/destructive` 三级；destructive 强制 confirm，高危组合 deny。从根杜绝误删（核心诉求③）。
3. **适配器隔离**：每资源/编辑器一个 adapter（`resourceAdapter` / `annotationEditorAdapter` / `dashboardAdapter`），底座（CommandBus / ReActAgent / GuardEngine）不重造。
4. **每步可验证**：每步「处理 / 产出 / 验证」三栏，不达标不进下一阶段。
5. **真实链路验收**：每阶段用一条**真实 NL** 跑通端到端，不靠 mock 自嗨。
6. **QA 验收节点**：每阶段结束由 QA（即你）对照 §15.14 清单验收签字，再推行下一阶段，避免空架子。

### 15.3 阶段总览（一图看清做什么 / 红线）

| 阶段 | 归属      | 目标        | 核心交付                              | 验收红线           |
| -- | ------- | --------- | --------------------------------- | -------------- |
| A  | 核心·已完成  | 底座四层      | CommandBus/L3/L2/L4 + DeepSeek 代理 | 5/5 回归         |
| 0  | 核心·地基   | 融合开源标准    | 统一 tool schema + 后端资源网关           | 导出标准 `tools[]` |
| 1  | 核心·P0-B | 资源工具域     | resourceAdapter 三类 tool 实调        | NL「列目录」跑通      |
| 2  | 核心·P0-C | 删除确认      | GuardEngine+AuditStore+确认弹窗       | 删除弹「正在删什么」     |
| 3  | 核心·收口   | 真实 3D 编辑器 | annotationEditorAdapter 端到端       | NL 加标注真实执行     |
| 4  | 核心增强    | 多步+记忆+视觉  | 多步编排 / 记忆 / 截图理解                  | 跨域多步 NL 跑通     |
| 5  | 核心延伸    | MCP 外部暴露  | 内部总线→MCP Server                   | 外部客户端驱动        |
| 6  | 扩展轨道    | 大屏/模板     | dashboardAdapter                  | NL 生成看板        |
| 7  | 扩展轨道·可选 | DSH 集成    | 多 Agent/插件桥接                      | 可选，非红线         |
| 8  | 扩展轨道    | 插件市场+权限   | PluginManifest + RBAC             | 装插件权限生效        |

### 15.4 Phase A · 底座四层（已完成，5/5，保持回归门槛）

| 项            | 已落地                                                                      | 验收证据            |
| ------------ | ------------------------------------------------------------------------ | --------------- |
| L1 命令总线      | `command-bus/CommandBus.ts`（dispatch/undo/Schema 校验/destructive 护栏/审计钩子） | 单测通过            |
| L2 工具注册      | `registry/CommandRegistry.ts`（命令→MCP tool 自动生成）                          | 单测通过            |
| L3 Agent 运行时 | `agent/ReActAgent.ts`（最小 ReAct，onThink/onTool/onResult 回显）               | 单测通过            |
| L4 谈话框       | `AgentChatPanel.tsx`（浮窗，挂 /annotation-editor）                            | 5/5 通过          |
| LLM 代理       | 后端 `llm_agent.py` + `DeepSeekProvider.ts`（function calling）              | 真实 DeepSeek 5/5 |

> 保持：任何后续改动不得破坏上述 5/5；新增 tool/命令须复用此底座，禁止在面板里重新发明调用链。

### 15.5 Phase 0 · 融合开源标准化（先把大厂标准融合进来）

| 步      | 处理什么                                                    | 产出文件                             | 验证方式                         |
| ------ | ------------------------------------------------------- | -------------------------------- | ---------------------------- |
| 0.1    | 引入 `@modelcontextprotocol/sdk`（MIT），定义统一 tool schema 类型 | `src/agent/mcp/types.ts`         | `tsc --noEmit` 通过            |
| 0.2    | 统一 command ↔ MCP tool 映射（对齐 OpenAI tools 格式）            | 改造 `CommandRegistry.ts`          | 导出标准 `tools[]`，符合 OpenAI/MCP |
| 0.3    | LLM Provider 对接 OpenAI tools 格式（DeepSeekProvider 已支持）   | `DeepSeekProvider.ts`            | 回归 5/5 测试通过                  |
| 0.4    | 后端「资源执行网关」骨架：exec/api 路由 + 域名白名单 + 沙箱占位                 | `backend/app/api/v1/resource.py` | `curl` 接口 200，白名单外拒绝         |
| **验收** | 系统能向任意兼容 LLM 输出标准 `tools[]`，LLM 能正确选 tool               | —                                | 标准 schema 导出 + 回归绿           |

### 15.6 Phase 1 · 资源工具域注册（P0-B 核心，对应 §6.3）

| 步      | 处理什么                                                                         | 产出文件                          | 验证方式                        |
| ------ | ---------------------------------------------------------------------------- | ----------------------------- | --------------------------- |
| 1.1    | §6.3 资源工具域规格入文档（已完成）                                                         | 本规范 §6.3                      | 评审通过                        |
| 1.2    | 定义 `ResourceTool` / `ToolCall` 类型（字段见 §6.3.1）                                | `adapters/resourceTypes.ts`   | tsc 通过                      |
| 1.3    | 写 `resourceAdapter.ts`：注册 resource.exec/apiCall/sdkCall 三类 tool（handler 接后端） | `adapters/resourceAdapter.ts` | 单测：注册 3 tool，schema 正确      |
| 1.4    | 后端实现 exec（subprocess 沙箱）/ apiCall（代理+白名单）/ sdkCall（注册表）                      | `resource.py`                 | 单测：ls 返回、GET 代理、未知 sdk deny |
| 1.5    | 风险分级接入：destructive→confirm；高危→deny（先静态分级，阶段 2 接 GuardEngine）                 | `resourceAdapter.ts` + 分级雏形   | DELETE→confirmRequired=true |
| **验收** | AI 说「列出当前目录」→ `resource.exec ls` → 返回结果                                      | —                             | 真实 NL 跑通一条                  |

### 15.7 Phase 2 · L0 审计与删除确认（P0-C，按 §14 Step1-7）

| 步      | 处理什么                                                               | 产出文件                   | 验证方式                                |
| ------ | ------------------------------------------------------------------ | ---------------------- | ----------------------------------- |
| 2.1    | 定义 `AuditEvent` / `GuardRule` 类型（§14 字段）                           | `audit/types.ts`       | tsc 通过                              |
| 2.2    | 写 `AuditStore`（内存+localStorage+订阅）                                 | `audit/AuditStore.ts`  | 单测：写入→查询→按 traceId 过滤               |
| 2.3    | 写 `GuardEngine`（3 规则：destructive→confirm；rm -rf/DROP→deny）         | `audit/GuardEngine.ts` | 单测：destructive 命中 confirm；高危命中 deny |
| 2.4    | 改造 `CommandBus` 接 GuardEngine（pending/running/success/blocked 状态机） | `CommandBus.ts`        | 集成：deleteX→日志 blocked+reason        |
| 2.5    | 行为日志 UI 列表（source/command/risk/status/ts + 筛选 + 详情）                | `AuditLogPanel.tsx`    | 手动：跑命令，列表出现记录                       |
| 2.6    | 敏感触发 UI：confirm 弹「即将删除 XXX，确认？」；deny 弹阻断                           | 接 GuardEngine action   | 删除→弹确认；rm -rf→弹阻断                   |
| 2.7    | 真联调：destructive 全链路（日志+阻断+撤销）                                      | e2e                    | 截图 + 日志截图                           |
| **验收** | 任何删除类命令触发 → 弹窗明确「正在删除什么」→ 用户确认才执行                                  | —                      | 真实 NL + 防误删生效                       |

### 15.8 Phase 3 · 端到端打通真实 3D 编辑器（核心收口）

| 步      | 处理什么                                                                  | 产出文件                                  | 验证方式                             |
| ------ | --------------------------------------------------------------------- | ------------------------------------- | -------------------------------- |
| 3.1    | 写 `annotationEditorAdapter` 包装 ModelAnnotationEditor ref API（§6.1 命令） | `adapters/annotationEditorAdapter.ts` | 单测：命令→ref 方法                     |
| 3.2    | 挂载 CommandBus + 注册适配器到 AnnotationEditorPage                           | `AnnotationEditorPage`                | 页面加载无报错                          |
| 3.3    | 接 ReActAgent 真实 LLM 跑一条指令                                             | 集成                                    | NL「添加标注在点(0,1,0)」→ 真实执行 + 可 undo |
| **验收** | 核心链路全通：NL → 资源库/编辑器真实执行 → 日志可见 → 删除受控                                 | —                                     | 真实 NL 端到端 + 防误删                  |

### 15.9 Phase 4 · 多步任务 + 记忆 + 3D 视觉（核心增强线）

| 步      | 处理什么                                                                       | 产出文件                                    | 验证方式               |
| ------ | -------------------------------------------------------------------------- | --------------------------------------- | ------------------ |
| 4.1    | 多步 ReAct 编排：跨域串联（先 `resource.apiCall` 取数 → 再 `annotationEditorAdapter` 落点） | `agent/ReActAgent.ts` 增强                | 集成：多 tool 顺序执行     |
| 4.2    | 上下文/记忆：短期（本轮 tool 结果缓存）+ 长期（常用命令/偏好，落 AuditStore/localStorage）             | `agent/memory.ts`                       | 单测：记忆读写            |
| 4.3    | 3D 视觉输入：截图→base64→多模态 LLM（DeepSeek-VL/通义/混元视觉）→ 生成命令                       | `vision/ImageIntent.ts` + Provider 视觉分支 | NL+截图「按这图还原标注」→ 执行 |
| **验收** | 跨域多步 NL（含截图）跑通，记忆可用                                                        | —                                       | 真实 NL 多步 + 视觉      |

### 15.10 Phase 5 · MCP 外部暴露（核心延伸线）

| 步      | 处理什么                                                        | 产出文件                          | 验证方式               |
| ------ | ----------------------------------------------------------- | ----------------------------- | ------------------ |
| 5.1    | 内部命令总线 → MCP Server 适配器（`tools/list` + `tools/call`）        | `mcp/server.ts`（Node MCP SDK） | 单测：tools 列表 = 命令清单 |
| 5.2    | 启动器：stdio transport 供 Claude Desktop/Cursor 配置 `mcpServers` | `mcp/start.ts` + 配置示例         | 外部客户端连上            |
| 5.3    | 守卫复用：外部调用同样过 GuardEngine + AuditStore                       | 复用 L0                         | 外部删除仍弹确认           |
| **验收** | Claude Desktop 配置后说「在 web3D 加个标注」→ 经 MCP → 真实执行             | —                             | 外部客户端驱动成功          |

### 15.11 Phase 6 · 大屏/模板产品线（扩展轨道 · 核心达标后）

| 步      | 处理什么                               | 产出文件                           | 验证方式       |
| ------ | ---------------------------------- | ------------------------------ | ---------- |
| 6.1    | `dashboardAdapter` 包装大屏编辑器命令（§6.2） | `adapters/dashboardAdapter.ts` | 单测：命令→大屏方法 |
| 6.2    | 模板库 NL 拼装：NL「做销售看板」→ 调模板库 API → 渲染 | 接资源工具域                         | NL 生成看板    |
| **验收** | 复用 Phase 1-3 底座，新增一个产品线不重造         | —                              | NL 生成看板    |

### 15.12 Phase 7 · DSH 集成候选（扩展轨道 · 可选增强，按 §13.3）

- **定位**：DSH 是 L3 Agent 运行时**候选增强**（Cordis「一切皆插件」），**非核心底座依赖**；核心达标后才评估。
- 7.1 桥接：把 CommandBus 作为 dsh 的 toolkit/plugin 接入。
- 7.2 多 Agent 编排：复杂任务拆子 Agent。
- **验收**：可选，非红线；不阻塞核心。

### 15.13 Phase 8 · 插件市场 + 权限体系（扩展轨道）

| 步      | 处理什么                                                      | 产出文件                      | 验证方式      |
| ------ | --------------------------------------------------------- | ------------------------- | --------- |
| 8.1    | 插件注册表：`PluginManifest`（id/name/version/tools/permissions） | `plugins/types.ts`        | tsc 通过    |
| 8.2    | RBAC：按角色限制 tool 调用（运营只读，管理员可 destructive）                 | `audit/GuardEngine.ts` 扩展 | 越权调用 deny |
| **验收** | 装一个插件，权限生效                                                | —                         | 权限拦截验证    |

### 15.14 防偏离检查清单（每阶段结束 QA 验收）

- [ ] 本阶段所有步「验证方式」已通过（非口头）
- [ ] 新增命令/tool 均已声明 `risk` 分级
- [ ] destructive 命令均经 confirm/deny 拦截（无裸奔删除）
- [ ] 新增代码经 `tsc` + 单测（vitest）无红
- [ ] 至少一条真实 NL 端到端跑通
- [ ] 未引入大屏/模板/DSH/插件等扩展轨道内容（核心聚焦，除非已达 Phase 6+）
- [ ] 文档（本规范）已同步更新对应章节

### 15.15 诚实进度总表

| 模块                      | 现状               | 说明                                                                                   |
| ----------------------- | ---------------- | ------------------------------------------------------------------------------------ |
| 底座四层（L1-L4）             | 🟢 已完成 5/5       | CommandBus / Provider / ReActAgent / CommandRegistry / AgentChatPanel                |
| 后台 AI 助手对话框（UI-1/2/3/4） | 🟡 闭环可用 / 体验 30% | 真实对话 + 模型切换 + 配置中心已通（v0.2.18）；缺流式 / Markdown / 语音 / 停止 / 重试（详见 §15.15 末尾 v0.2.18 说明） |
| 可移植 ACS（§16）            | 🟢 已建            | plugin 插件机制 / host 宿主层 / createAgentSystem 工厂 / ui 宿主无关组件（v0.2.7）                    |
| 数据层可移植（§17）             | 🟢 已闭环           | alembic 骨架 + 种子脚本改读 settings + 迁移工具验证（v0.2.9）                                        |
| 阶段 0 融合开源               | 🟡 设计完成 / 待编码    | §15.5 计划，待启动（MCP SDK 未引入）                                                            |
| 资源工具域（§6.3）             | 🟡 插件骨架已立        | `plugins/resource` 三命令已注册（经 host 网关）；后端 resource.py 待阶段 1                            |
| L0 审计与删除确认（§14）         | 🟡 设计完成 / 代码 30% | 待阶段 2（GuardEngine + 确认弹窗）                                                            |
| annotationEditor 插件     | 🟡 插件骨架已立        | `plugins/annotation-editor` add/remove(destructive)/export 已注册；真实编辑器接线待阶段 3          |
| 多步/记忆/视觉                | ⚪ 0%             | 待阶段 4                                                                                |
| MCP 外部暴露                | ⚪ 0%             | 待阶段 5                                                                                |
| 大屏/模板（扩展轨道）             | ⚪ 锁定未启动          | 核心达标后                                                                                |
| DSH 集成（可选）              | ⚪ 未启动            | 按 §13.3                                                                              |
| 插件市场/权限                 | ⚪ 未启动            | 扩展轨道                                                                                 |

> 推行顺序（核心优先）：**Phase A(已完成) → 0(融合) → 1(资源工具域) → 2(删除确认) → 3(真实 3D 编辑器) → 4(多步/记忆/视觉) → 5(MCP 暴露)**；之后才进入扩展轨道 6/7/8。每一步先对 §15.14 验收再推行，确保不空架、不偏离。

> **📌 v0.2.18 后台 AI 智能助手对话框 —— 实测达成状态（2026-08-20）**
>
> **✅ 已闭环（铁证：Playwright 真实前端 UI 实测，DeepSeek 返回真实回答）**
>
> - 自然语言谈话框底座（L4）：欢迎页 + 消息气泡（用户右紫 / AI 左灰）+ 自动滚动 + 多轮会话（localStorage 持久化）
> - 真实对话链路：选「系统默认」→ DeepSeekProvider（后端代理 `/api/v1/llm/deepseek`，已补鉴权 token）；选自建模型 → ModelConfigProvider（后端 `/api/v1/llm/models/{id}/chat`，Key Fernet 加密）。两条路径均 HTTP 200 返回真实内容
> - 模型配置中心：配置中心抽屉（新增 / 编辑 / 删除）+ 模型选择（TopNav）+ 空状态引导；加密 Key 持久化（`.env` 的 `LLM_KEY_ENCRYPTION_KEY`）
> - 上下文预设切换：系统默认 / 数据分析 / 代码生成 / 文档问答
> - 执行可视化：进度条（ProgressPanel）+ 执行日志抽屉（ExecLogDrawer）+ 连接状态探活
> - 开发环境登录自动预填 admin / Admin123456（`import.meta.env.DEV` 判断，生产构建自动失效）
>
> **❌ 仍缺失（商业级体验必备，当前 0%）**
>
> 1. **语音对话（用户报"发起语音没回应"的根因）**：全前端无麦克风按钮、无 STT（Web Speech API）、无 TTS 播报 → 功能根本不存在，需全新开发
> 2. **流式输出（Streaming）**：`agent.run()` 等完整响应才返回，ChatArea 无 token 渐进渲染 → 长回答像"卡死"
> 3. **Markdown / 代码块渲染**：`{t.text}` 纯文本，无加粗 / 列表 / 代码高亮 / 复制
> 4. **停止生成 / 重新生成 / 复制消息**：running 仅 spinner，无中断与重试
> 5. **附件**：InputArea 禁用"即将支持"
> 6. **会话历史后端持久化**：仅 localStorage，换浏览器 / 清缓存即丢
>
> **商业要求断层（达成最终诉求的两道坎）**
>
> - 断层 A（体验层）：缺流式 / Markdown / 语音 / 停止 → 像"玩具壳"不像产品（需补齐到 Tier-2 体验级）
> - 断层 B（价值层 / 核心诉求）：尚未真正驱动 3D 标注编辑器（Phase 3 `annotationEditorAdapter` = 0%）→ 没解决"用嘴指挥 3D 编辑器干活"的核心价值
> - 商业交付阈值：对话 UI 需补齐断层 A（Tier-2 体验）；但真正商业闭环 = 断层 B 打通（Phase 3 端到端 + Phase 2 防误删护栏）

### 15.16 任务管理三要素（任务 ID / 里程碑 / 验收证据 · v0.2.10 补充）

**15.16.1 任务 ID 编码规范**  
每个步骤天然有唯一任务 ID = `T{阶段}-{步号}`，由各阶段步骤表的「步」列自动映射，**无需另建编号体系**，便于在 Issue / 看板 / 对话中引用跟踪：

| 阶段             | 步列              | 任务 ID                       | 引用示例                   |
| -------------- | --------------- | --------------------------- | ---------------------- |
| Phase 0 融合开源   | 0.1 / 0.2 / ... | `T0-01` / `T0-02` / ...     | "T0-01 引入 MCP SDK"     |
| Phase 1 资源工具域  | 1.1 / 1.2 / ... | `T1-01` / `T1-02` / ...     | "T1-04 后端 resource.py" |
| Phase 2 删除确认   | 2.1 / 2.2 / ... | `T2-01` / `T2-02` / ...     | "T2-06 确认弹窗"           |
| Phase 3 3D 端到端 | 3.1 / 3.2 / ... | `T3-01` / `T3-02` / ...     |                        |
| Phase 4 多步/视觉  | 4.1 / ...       | `T4-01` / ...               |                        |
| Phase 5 MCP 暴露 | 5.1 / ...       | `T5-01` / ...               |                        |
| 扩展轨道 6/7/8     | 6.x / 7.x / 8.x | `T6-xx` / `T7-xx` / `T8-xx` |                        |

规则：任务状态 = 待办 → 进行中 → 已完成；**完成标记 = 对应「验证方式」通过 + 证据落位（见 15.16.3）**。

**15.16.2 里程碑定义**

| 里程碑              | 覆盖        | 验收判据（全部通过才算达成）                                          |
| ---------------- | --------- | ------------------------------------------------------- |
| **M1 · 资源工具域可用** | Phase 0+1 | 标准 `tools[]` 导出 + 真实 NL「列出当前目录」→ `resource.exec` 返回结果   |
| **M2 · 防误删闭环**   | Phase 2   | 任何删除类命令 → 弹「即将删除 XXX，确认？」→ 确认才执行；`rm -rf`/`DROP` → deny |
| **M3 · 核心链收口**   | Phase 3   | 真实 NL → 真实 3D 编辑器执行 + 可 undo + 日志可见 + 删除受控              |
| **M4 · 增强线**     | Phase 4+5 | 跨域多步 + 记忆 + 3D 视觉跑通；外部客户端经 MCP 驱动                       |

> 扩展轨道（6/7/8）不设里程碑；**M1-M4 全部达成后才启动扩展轨道**（与 §15.1 红线一致）。

**15.16.3 验收证据要求（禁止口头通过，验收必须有证据）**

| 证据类型   | 要求                      | 示例                                |
| ------ | ----------------------- | --------------------------------- |
| 单测输出   | vitest / pytest 全绿，保留输出 | `src/agent/__tests__/` 5/5 绿      |
| 真实链路回显 | 真实 NL 对话截图（浏览器）         | AI 助手对话回显截图                       |
| 行为日志   | L0 日志截图（Phase 2 后）      | 命令 / 风险 / 状态 / 时间列表               |
| 接口验证   | curl / 浏览器网络面板          | `curl /api/v1/llm/deepseek` → 200 |
| 文档同步   | 本规范对应章节已更新              | §6.3 / §15 等                      |

> 落位：证据随任务完成放入 `docs/验收/`（截图 + 输出），§15.14 清单勾选时对应填写。

---

## 16. 可移植 Agent 控制系统架构（模块化 / 组件化 / 插件化 / 跨宿主）

> 目标（用户定调）：这套系统不止服务 web3D 后台，而是要做成**可整体移植到任意系统后台的 Agent 控制系统（ACS）**——完整设计、模块化、组件化、插件化，随时接入其他界面后台，成为通用「控制系统」。

### 16.1 设计目标与定位

- 从「web3D 后台一个页面」升维为「宿主无关的 Agent 控制系统」。
- 核心诉求 ①②③ 不变：① 谈话框自然语言发起动作 / ② AI 自动调 CLI·API·SDK 资源库理解并执行 / ③ 删除类动作强制确认防误删。
- 新增硬约束：**换宿主不重造**——接入任意系统只需「实现 Host 接口 + 选插件 + 挂 UI」，core 零改动。

### 16.2 代码结构（模块化 · 依赖单向）

```
src/agent/                        # Agent 控制系统（ACS）根
  command-bus/                    # 【core】L1 命令总线（CommandBus + types）
  llm/                            # 【core】L3 模型 Provider（主 DeepSeek，备通义/混元）
  agent/                          # 【core】ReActAgent 推理运行时
  registry/                       # 【core】命令 → MCP tool 注册（L2 桥）
  plugin/                         # 【core·新增】插件化机制：types + PluginManager
  system.ts                       # 【core·新增】createAgentSystem 可移植工厂
  host/                           # 【宿主适配层】Host 接口 + web3d/ 实现
  plugins/                        # 【插件层】resource / annotation-editor / ...
  ui/                             # 【组件层】宿主无关 UI（AgentChatPanel ...）
  __tests__/                      # 单测（5/5 保持绿）
  index.ts                        # 统一出口（旧 API 兼容）
```

**依赖铁律**：core（command-bus/llm/agent/registry/plugin/system）与 plugins **绝不 import** host 具体实现与业务代码；host 与 ui 只依赖 core 接口。依赖方向：`ui → core ← plugins`，host 仅以接口注入。违反即破坏可移植性。

### 16.3 插件化规范（Plugin = 能力的标准封装）

```ts
interface AgentPlugin {
  id: string; name: string; version: string; description?: string;
  commands?: CommandHandler[];                          // 原子命令（自动注册进命令总线）
  activate?(ctx: PluginContext): void | Promise<void>;  // 激活钩子（注册服务/监听/动态命令）
  deactivate?(): void | Promise<void>;
}
interface PluginContext {
  bus: CommandBus; providers: ProviderManager; host: Host;
  registerCommand(h: CommandHandler): void;             // 动态注册一条命令
}
```

- `PluginManager.load(plugin)`：自动注册 `commands` → 调 `activate` → 入插件清单；`unload` 反向卸载。
- **新增能力 = 新增一个 Plugin 文件**（如 dashboard 插件、CRM 插件），core 零改动。
- 命令自动继承命令总线护栏：`risk='destructive'` 的命令未经确认一律拦截（核心诉求③ 的机制保障）。

### 16.4 宿主适配规范（Host = 移植的唯一契约）

```ts
interface Host {
  id: string;                           // 宿主标识，如 'web3d-admin'
  mountPoint: string;                   // Agent UI 挂载点（路由路径或 DOM 容器）
  callGateway<T>(path: string, body?: unknown): Promise<T>; // 统一后端网关
  getContext(): Record<string, unknown>;// 业务上下文（租户/编辑器实例/权限等）
  ui?: { theme?: unknown; components?: Record<string, unknown> }; // UI 框架适配
}
```

**移植 SOP（标准 4 步，任意后台均可接入）**：

1. 引入 `src/agent`（未来可打包发布 `@web3d/agent-core`）；
2. 实现 `Host`：填 `mountPoint` + `callGateway`（指向你的后端代理，密钥留服务端）+ `getContext`；
3. 选定插件集（resource / annotation-editor / 自定义）传给 `createAgentSystem({ host, plugins, provider })`；
4. 把 `<AgentChatPanel system={system} />` 挂到 `mountPoint`。**core 零改动**。

### 16.5 组件化 UI（宿主无关复用）

| 组件                       | 职责                                             | 依赖      |
| ------------------------ | ---------------------------------------------- | ------- |
| `AgentChatPanel`         | 谈话框（L4），接收 `system`（可移植模式）或兼容旧 `handlers` 快捷模式 | core 接口 |
| `AuditLogPanel`（Phase 2） | 行为日志列表，订阅 AuditStore                           | L0      |
| `ConfirmDialog`（Phase 2） | 删除确认弹窗「即将删除 XXX，确认？」，订阅 GuardEngine            | L0      |

纯 props / 订阅驱动，不读宿主全局状态，任意后台直接复用。

### 16.6 可移植工厂 createAgentSystem

```ts
createAgentSystem({ host, plugins, provider })
  → { bus, providers, registry, pluginMgr, agent, host,
      dispatch(type, payload, ctx),   // 统一派发入口，自动注入 host 上下文
      tools() }                        // 全部插件 tool 定义（喂给 LLM）
```

一句话创建完整可运行系统；组装顺序固定在 core，外部只配置「插什么、挂哪」。

### 16.7 防耦合铁律（保证随时可移植）

1. core / plugins 不 import host 具体实现与业务代码；
2. 插件经 `PluginContext` 拿能力，不直连宿主；
3. 所有外部调用（CLI/API/SDK）只经 `Host.callGateway`（防密钥泄露 + 白名单 + 沙箱）；
4. UI 组件 props / 订阅驱动，不读全局业务状态；
5. 模型 Provider 可热换（主 DeepSeek、备通义/混元）。

### 16.8 落地进度（诚实）

| 层                                | 现状     | 说明                                                 |
| -------------------------------- | ------ | -------------------------------------------------- |
| core 四层（命令总线/llm/agent/registry） | 🟢 已完成 | 5/5 测试绿                                            |
| plugin 插件化机制                     | 🟢 已建  | Plugin 接口 + PluginManager                          |
| system 可移植工厂                     | 🟢 已建  | createAgentSystem                                  |
| host 宿主适配层                       | 🟢 已建  | Host 接口 + Web3dHost（网关 → /api/v1）                  |
| plugins 示例插件                     | 🟡 骨架  | resource / annotation-editor 命令已注册，真实执行接 Phase 1/3 |
| ui 宿主无关组件                        | 🟢 已建  | AgentChatPanel 支持 system 模式                        |

---

## 17. 数据层可移植性设计（SQLite ↔ PostgreSQL 随时可迁）

> 背景（用户定调）：当前数据为 SQLite，须保证**将来可完整、随时迁移到 PostgreSQL**。选型理由：PostgreSQL 为 BSD 式开源许可（PostgreSQL License ≈ MIT），**无单一企业控制、社区中立（PGDG）**，不会被任何企业限制；MySQL 虽开源但发展受 Oracle 商业利益影响。本规范把「可迁移 PostgreSQL」固化为设计约束，而非未来难题。

### 17.1 现状盘点（已核验 backend 代码，非口头）

| 项       | 现状                                                | 说明                                                                                                                           |
| ------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 主数据层    | 🟢 **SQLAlchemy Async + `settings.DATABASE_URL`** | `app/database.py` 已按 sqlite/postgres 分支处理连接池参数，改一行环境变量即切换                                                                    |
| 配置切换    | 🟢 `.env` 驱动（pydantic-settings）                   | 默认 `sqlite+aiosqlite:///…web3d.db`；注释已备 `postgresql://web3d_user:…@localhost:5432/web3d`                                     |
| 全量迁移工具  | 🟢 **已存在** `scripts/migrate_to_postgres.py`       | 按外键依赖序（MIGRATION_ORDER 11 表）逐表迁移 + 行数一致性校验 + 迁移报告；另有 `verify_postgres.py`。v0.2.9 已 py_compile + import 验证通过                  |
| 版本化迁移   | 🟢 **alembic 已建**（v0.2.9 闭环）                      | `backend/alembic.ini` + `alembic/env.py`（读 settings.DATABASE_URL，不硬编码，SQLite/PG 通用）+ `script.py.mako` + baseline 迁移已生成验证     |
| 种子/运维脚本 | 🟢 **已改读 settings.DATABASE_URL**（v0.2.9 闭环）       | `seed_admin_menus.py` / `seed_ai_admin_menu.py` 从硬编码 sqlite 路径改为统一配置（SQLAlchemy 层，SQLite/PG 一键切换），运行验证通过；`add_*.py` 历史补丁存档只读 |
| 测试      | 🟢 `sqlite+aiosqlite:///:memory:`                 | SQLAlchemy 抽象下测试可继续用 SQLite，或切 PG 测试库                                                                                        |

**结论**：可迁移性基础已具备（ORM 抽象 + 迁移脚本），v0.2.9 已闭环 alembic 与种子脚本两缺口；剩余「真实 PG 实例完整演练」待部署时执行。

### 17.2 数据层铁律（保证随时可迁）

1. **业务代码只走 SQLAlchemy ORM**，禁止原生 `sqlite3` 连接（一次性迁移/修复脚本除外，且须标注用途）；
2. **禁止 SQLite 方言 SQL** 进入 ORM 查询（`PRAGMA`、`IF NOT EXISTS`、SQLite 自动时间戳等），用 SQLAlchemy 标准构造；
3. 模型字段只用**双库通用类型**（见 17.3），新加字段必须同步可迁移；
4. 新写迁移一律 **alembic**（17.4），不再手写一次性补丁；
5. 种子脚本改为经 SQLAlchemy Session + 读 `settings.DATABASE_URL`，不再硬编码 sqlite 路径。

### 17.3 双库兼容写法约束（SQLite / PostgreSQL 通用）

| 类型   | 推荐写法                                                                 | 注意                             |
| ---- | -------------------------------------------------------------------- | ------------------------------ |
| 主键自增 | `Integer, primary_key=True`（SQLAlchemy 自动处理 sqlite 自增 / PG identity） | 不写 `AUTOINCREMENT`             |
| JSON | `JSON`（SQLAlchemy）→ PG 存 JSONB 语义，SQLite 存 TEXT                      | 不写 PG 专属 `JSONB` 字面量           |
| 时间   | `DateTime(timezone=True)` 存 UTC                                      | SQLite 无时区，统一存 UTC 字符串由 ORM 转换 |
| 布尔   | `Boolean`                                                            | 不用 SQLite 的 0/1 手写             |
| 大文本  | `Text`                                                               | 不用 PG `TEXT` 专属语法              |
| 浮点精度 | `Numeric(12,2)`（金额类）                                                 | 不用 float 存钱                    |

### 17.4 alembic 版本化迁移（v0.2.9 已落地）

1. ✅ 根目录已建 `alembic.ini` + `alembic/`（env.py 读取 `settings.DATABASE_URL`，不硬编码；离线/在线双模式）；
2. `alembic revision --autogenerate` 生成迁移 → `alembic upgrade head` 应用（baseline 已生成验证：`alembic/versions/b8cb445fa620_baseline.py`）；
3. 迁移文件纳入版本控制；升级部署时先 `upgrade head` 再启服务；
4. 现有 `database/migrations/*.py` 一次性脚本保持只读存档，新改动全部走 alembic。

### 17.5 迁移 SOP（SQLite → PostgreSQL 三步）

1. **装驱动**：`pip install psycopg2-binary`（或 asyncpg）；建库：`CREATE DATABASE web3d;`
2. **切配置**：`.env` 改 `DATABASE_URL=postgresql://web3d_user:pass@host:5432/web3d`；
3. **迁数据**：`python scripts/migrate_to_postgres.py --sqlite-path ./web3d.db --pg-url <PG_URL>` → 校验行数一致 → 重启 backend。     
   之后：种子脚本按 17.2-5 改造后同样指向 PG；新增表用 alembic。

### 17.6 选型结论（PG vs MySQL）

- **PostgreSQL**：BSD 式许可、社区中立（PGDG）、无单一企业控制；功能强（JSONB/CTE/窗口函数/扩展/GIS）；与用户「不被企业控制、不被限制」诉求完全一致。
- **MySQL**：GPL 开源但由 Oracle 控制发展方向，许可/功能决策受商业利益影响（历史上多次引发社区顾虑）。
- **定论**：主推 PostgreSQL；SQLite 保留为「单机开发/测试」默认库（零部署成本），生产可随时切 PG，两者由 SQLAlchemy 抽象无缝切换。

### 17.7 落地清单（补齐缺口）

- [x] 建 alembic 版本化迁移骨架（alembic.ini + env.py 读 DATABASE_URL）✅ v0.2.9
- [x] 改造 `seed_admin_menus.py` / `seed_ai_admin_menu.py` 读 settings.DATABASE_URL（不再硬编码 sqlite 路径）✅ v0.2.9
- [x] 迁移工具 `migrate_to_postgres.py` / `verify_postgres.py` py_compile + import 验证 ✅ v0.2.9
- [ ] 用 `migrate_to_postgres.py` 在真实 PostgreSQL 测试库完整演练一次（含行数校验 + verify_postgres.py）——需 PG 实例，部署时执行
- [ ] 新迁移一律走 alembic（旧一次性脚本只读存档）——自本规范起执行

---

*本规范为架构基线 v0.2.14（UI-3/UI-4 完成 + **设计图 1:1 对齐**：参考原型 `docs/mage-UI/deepseek_html_20260819_ec82d8.html`。改动：① Sidebar 左下角 Dropdown 重构为【个人中心/设置/退出登录】；② 新增 `SettingsDrawer`（设置→配置中心抽屉：当前使用徽标 + 已配置模型列表 + 空状态引导「添加你的第一个 AI 模型」，不跳转页面）；③ 新增共享 `ModelFormModal`（预设下拉 6 厂商 OpenAI/DeepSeek/通义/Moonshot/智谱/Ollama + Temperature 滑块 + 「新增并使用」保存即切换），`ModelConfigPage` 去重复用（220→120 行）；④ 上下文完整化 4 选项（系统默认/数据分析库/代码生成库/文档问答库），`InputArea` 与 `contextPrompts` 选项常量合并去重；⑤ 个人中心占位 Modal；执行日志详情抽屉沿用既有「详情卡+状态+回退」形态。QA 自查修复 P2（loadModels 卸载守卫 aliveRef）。验证：前端 7 文件 oxc 200 + agent 5/5 + 后端 15/15。核心诉求①②③ 不变）。*
