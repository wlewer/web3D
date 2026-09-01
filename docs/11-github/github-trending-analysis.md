# GitHub Trending 开源框架选型方案（Weekly 2026-08-30）

> 来源：https://github.com/trending?since=weekly
> 用途：筛选与 web3D 数字孪生标注系统相关的开源项目，评估实用价值与落地场景
> 关联文档：`docs/annotation-reference/ANALYSIS.md`（工业巡检系统技术选型）

---

## 0. 本周趋势概览

本周 Trending 由 **AI/Agent/LLM 生态** 绝对主导（Claude Code / Cursor / OpenAI Codex 插件、Agent 框架、技能库）。
**直接 3D/WebGL/Splat/数字孪生类库缺席**（这类库在 `github.com/topics/3d-gaussian-splatting` 而非 trending）。
但以下几个与我们的 **React/TS 前端 + FastAPI 后端 + 多引擎 3D 渲染 + AI 特性** 有明确实用价值。

---

## 1. 高价值（直接用于当前项目）

### 1.1 abi/screenshot-to-code
- **地址**：https://github.com/abi/screenshot-to-code
- **语言**：Python
- **星标**：76,222（本周 +1,680）
- **做什么**：输入截图，自动生成 HTML / Tailwind / React / Vue 代码。
- **提供价值**：
  - 我们已存 13 张工业巡检系统参考截图（`docs/annotation-reference/`），正是要复刻的 UI。
  - 可把截图喂进去，快速生成 **设备树面板、点检表单、异常履历面板、三联屏布局** 的 React 组件骨架，省去从零手写布局。
- **落地场景**：Phase 2/3/4 前端组件建设（设备树 / 点检表单 / 异常履历）。
- **风险**：生成代码需按我们的 `apiConfig` 动态解析地址规范 + AntD5 组件库做改造，非直接可用。

### 1.2 tt-a1i/archify
- **地址**：https://github.com/tt-a1i/archify
- **语言**：JavaScript
- **星标**：32,871（本周 +14,875）
- **做什么**：Agent 技能，生成架构图 / 工作流 / 时序 / 数据流 / 生命周期图，输出自包含带动效的 HTML。
- **提供价值**：
  - 我们的多引擎架构（iframe / spark / threepipe）+ 标注数据流（pick → sync → DB）适合生成**可交互架构文档**。
  - 给团队/客户讲清"三引擎格式分流 + viewer26 标注内核"的设计。
- **落地场景**：技术文档产出、客户演示材料。

---

## 2. 中价值（工具链 / 流程增益）

### 2.1 apache/maka
- **地址**：https://github.com/apache/maka
- **语言**：TypeScript
- **星标**：4,110（本周 +1,876）
- **做什么**：本地优先的 AI Agent 工作区，把模型消息 / 工具调用 / 权限决策记录成 append-only 日志。
- **提供价值**：
  - "工具调用可追溯日志"模式可借鉴到 **OpenSplat 训练任务 `_pump` 进度追踪** 或标注操作审计，增强可观测性。
- **落地场景**：任务审计 / 操作日志架构参考。

### 2.2 anthropics/claude-plugins-official + claude-plugins-community
- **地址**：
  - https://github.com/anthropics/claude-plugins-official
  - https://github.com/anthropics/claude-plugins-community
- **语言**：Python
- **星标**：35,563 / 2,797
- **做什么**：Claude Code 官方 / 社区插件目录。
- **提供价值**：
  - 我们已有 `web3d-*` 技能（3d-models / fastapi-arch / frontend-react / code-quality 等）。
  - 可参考其规范把项目专属技能 **打包成可分发插件**，统一团队开发体验。
- **落地场景**：团队工程规范化。

### 2.3 freestylefly/awesome-gpt-image-2
- **地址**：https://github.com/freestylefly/awesome-gpt-image-2
- **语言**：JavaScript
- **星标**：25,385（本周 +13,141）
- **做什么**：GPT-Image2 工业级提示词引擎，530+ 案例 + 20+ 模板。
- **提供价值**：
  - 我们已有 `img2threejs` 功能（用视觉大模型写 Three.js）。
  - 这些图像生成提示词范式可反哺 **贴图 / 海报 / 标注图标** 的 AI 生成质量。
- **落地场景**：img2threejs 图像生成质量优化。

### 2.4 tashfeenahmed/freellmapi
- **地址**：https://github.com/tashfeenahmed/freellmapi
- **语言**：TypeScript
- **星标**：22,397（本周 +2,691）
- **做什么**：34 个免费 LLM provider + 635 端点，统一 `/v1` 接口，智能路由 + 故障转移。
- **提供价值**：
  - 我们 `AI_IMG2THREEJS_MODEL` 配阿里云 key 曾遇 403 额度耗尽。
  - 可作为 **多 provider 故障转移兜底**，避免单点 key 失效导致 img2threejs 不可用。
- **落地场景**：LLM 客户端高可用改造。

---

## 3. 低价值（记录，暂不适用）

| 项目 | 地址 | 说明 |
|------|------|------|
| google/googletest | https://github.com/google/googletest | C++ 测试框架，我们是 Python/TS 栈，不直接用 |
| openai/codex | https://github.com/openai/codex | 终端编码 Agent，我们已用 CodeBuddy |
| AprilNEA/OpenLogi | https://github.com/AprilNEA/OpenLogi | 罗技鼠标按键重映射，无关 |
| K-Dense-AI/scientific-agent-skills | https://github.com/K-Dense-AI/scientific-agent-skills | 科学 Agent 技能库，非工业场景 |
| MadsLorentzen/ai-job-search | https://github.com/MadsLorentzen/ai-job-search | 基于 Claude Code 的求职框架，无关 |
| Alishahryar1/free-claude-code | https://github.com/Alishahryar1/free-claude-code | 免费 Claude Code 聚合，无关 |
| tinyhumansai/openhuman | https://github.com/tinyhumansai/openhuman | 个人 AI 超级智能，无关 |
| THU-MAIC/OpenMAIC | https://github.com/THU-MAIC/OpenMAIC | 多 Agent 交互课堂，无关 |
| cursor/plugins | https://github.com/cursor/plugins | Cursor 插件规范，竞品参照 |
| ConardLi/garden-skills | https://github.com/ConardLi/garden-skills | Web 设计技能集，低相关 |
| omacom/omarchy | https://github.com/omacom/omarchy | Linux 发行版，无关 |
| rohitg00/ai-engineering-from-scratch | https://github.com/rohitg00/ai-engineering-from-scratch | AI 工程学习，无关 |

---

## 4. 落地优先级建议

| 优先级 | 项目 | 触发条件 |
|-------|------|---------|
| P0 | screenshot-to-code | 开始 Phase 2（设备树面板）时，先拿参考截图生成骨架 |
| P1 | archify | 标注内核 Phase 1 完成后，产出架构可视化文档 |
| P2 | claude-plugins | 团队技能稳定后打包分发 |
| P2 | freellmapi | img2threejs 再次遇 key 失效时接入兜底 |
| P3 | maka / awesome-gpt-image-2 | 按需借鉴模式，非紧迫 |

---

## 5. 结论

本周 Trending **无直接 3D 渲染/标注库**，但对复刻参考 UI 价值最高的是 **screenshot-to-code**（#1.1），建议优先用于 Phase 2~4 的 React 面板生成；**archify**（#1.2）用于生成架构可视化文档。其余为中低价值工具链参考。
