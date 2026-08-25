# web3D 项目长期笔记

## AI Agent 驱动编辑器（单一权威文档）
- **权威文档**：`docs/02-设计文档/AI智能体驱动的低代码大屏编辑器-命令总线架构与MCP集成设计规范-v0.2.md`（文档内版本 v0.2.14；我们实际已落地到 v0.2.18 对话框闭环）。**不新建文档**，所有设计维护在此一处。
- **四层 + 横切架构**：L4 自然语言入口 / L3 AI 运行时(LLM+ReAct) / L2 工具暴露层(MCP) / L1 命令总线；**L0 横切**审计与防护（状态机+GuardEngine+日志）。
- **核心诉求（最高优先级，用户反复强调）**：
  1. 自然语言谈话框底座（让用户直接发起动作）
  2. AI 自动调 **CLI/API/SDK 资源库** = 大厂术语 **Tool Set / Function Calling / Tool Use**（统一称 Tool）
  3. 删除类动作**必须弹确认按钮**防误删（L0 GuardEngine 的 confirm/deny）
- **资源工具域 §6.3**：`resource.exec`(Shell) / `resource.apiCall`(API) / `resource.sdkCall`(SDK) 三类 Tool，字段级规格 + 风险分级（read/write/destructive）；前端禁直连，走后端 `resource.py` 网关（防 Key 泄露+沙箱）。
- **大屏 / 100套模板 / GoView** = 扩展轨道，核心达标(Phase5)后启动，不稀释核心方向。
- **DSH(DeepSeek Harness)** = L3 候选增强（Cordis 插件范式），**非核心依赖**，不自底向上替换。
- **代码落点**：`src/web-frontend/src/agent/`（CommandBus/Provider/ReActAgent/CommandRegistry/AgentChatPanel 已 5/5 测试）；后端 `backend/app/api/v1/llm_agent.py`。资源域 adapter 与删除确认 audit 模块**尚未编码**。
- **防偏离纪律（§15.1/§15.6）**：Schema 先行、风险分级拦截、适配器隔离、每步可验证、真实链路验收、QA 验收节点。
- **实施顺序**：阶段0 融合开源 → 阶段1 资源工具域 → 阶段2 删除确认 → 阶段3 3D 编辑器端到端。
