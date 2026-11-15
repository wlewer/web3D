# AI 开发环境能力配置指南（CodeBuddy 项目级配置模板）

> **版本**: v1.0
> **创建日期**: 2026-08-12
> **适用**: 任何 Web3D 技术栈的 AI 辅助开发项目（FastAPI + React/TS + 3D 模型管线）
> **目的**: 以后开发新项目时，按本清单配置 AI 能力，做到「雪中送炭」——真提升开发认知、代码质量、技术技能，而非锦上添花
> **配套**: `CodeBuddy设置面板诊断报告-v1.0.md`（本项目的落地诊断）

---

## 一、核心理念：什么才是「雪中送炭」配置

**❌ 锦上添花**（不是重点）：花哨的插件、无用的 skill、冗余规则
**✅ 雪中送炭**（必配）：直接影响「开发认知 + 代码质量 + 技术技能」的能力

```
雪中送炭四大支柱：
1. 开发认知   → 记忆 MEMORY.md（AI 不「失忆」）+ Agent 专属领域知识
2. 代码质量   → 质量审查 Agent + code-quality Skill（改动后自动把关）
3. 技术技能   → 领域 Skill（后端/前端/3D 架构约定）+ 测试 Skill（验证 SOP）
4. 技术雷达   → web3d-tech-radar Skill（追踪新技术/对标开源/避免闭门造车）
```

---

## 二、配置放置规则（🔴 关键安全决策）

| 配置类型 | 放置位置 | 理由 |
|:---|:---|:---|
| **Agent**（无密钥） | 项目级 `.codebuddy/agents/` | 进 Git，跨账号/换机器不变 |
| **Skill**（无密钥） | 项目级 `.codebuddy/skills/` | 进 Git，团队共享 |
| **规则**（无密钥） | 项目级 `.codebuddy/rules/` | 进 Git，硬约束 |
| **记忆** | 项目级 `.codebuddy/memory/` | 进 Git，跨会话认知 |
| **MCP**（含密钥） | **用户级** `C:\Users\xxx\.codebuddy\mcp.json` | 含 PAT token，**禁止进 Git**（防泄露） |
| **集成**（OAuth） | 用户级（IDE 弹窗授权） | 需账号授权，AI 无法代操作 |

> **铁律**：凡含密钥/Token/密码的配置，**只放用户级，绝不进项目级 `.codebuddy/`**（否则 commit 后泄露）。

---

## 三、能力配置清单（新项目必配 11 项）

### A. 开发认知层（2 项）

| # | 配置 | 文件 | 内容要点 |
|:---:|:---|:---|:---|
| 1 | **MEMORY.md** | `.codebuddy/memory/MEMORY.md` | 项目铁律/资源路径/静态挂载/端口/排障/编辑铁律。**目标 < 1 万字符**，超限会被截断 |
| 2 | **领域 Agent** | `.codebuddy/agents/web3d-*-dev.md` | 每个技术栈 1 个 Agent：项目结构、启动命令、排障铁律、编码规范 |

### B. 代码质量层（3 项）

| # | 配置 | 文件 | 内容要点 |
|:---:|:---|:---|:---|
| 3 | **质量审查 Agent** | `.codebuddy/agents/web3d-quality-reviewer.md` | 改动后按 P0致命/P1质量/P2技术债 三档审查，输出可执行修复 |
| 4 | **质量 Skill** | `.codebuddy/skills/web3d-code-quality/SKILL.md` | 审查维度 + 项目特有质量铁律 + 审查 SOP |
| 5 | **测试 Skill** | `.codebuddy/skills/web3d-testing/SKILL.md` | pytest/vitest 命令 + 测试数据归一口径 + 改动后验证 SOP |

### C. 技术技能层（按技术栈分，最少 3 项）

| # | 技术栈 | Skill 文件 | 内容要点 |
|:---:|:---|:---|:---|
| 6 | FastAPI 后端 | `.codebuddy/skills/web3d-fastapi-arch/SKILL.md` | 路由/Service/Model 分层、Async SQLAlchemy、Pydantic v2、API 设计 |
| 7 | React 前端 | `.codebuddy/skills/web3d-frontend-react/SKILL.md` | Vite/AntD5/Zustand、apiConfig 动态解析、antd 废弃 API |
| 8 | 3D 模型管线 | `.codebuddy/skills/web3d-3d-models/SKILL.md` | 格式转换、OpenSplat 续训门槛、静态挂载映射 |

### C+. 技术雷达层（避免闭门造车，🔴 强烈建议）

| # | 能力 | Skill 文件 | 内容要点 |
|:---:|:---|:---|:---|
| 9 | **技术雷达** | `.codebuddy/skills/web3d-tech-radar/SKILL.md` | 四象限追踪、版本 SOP、对标顶流开源、反闭门造车自查清单 |

### D. 硬约束规则（3 项）

| # | 规则 | 文件 | 内容要点 |
|:---:|:---|:---|:---|
| 9 | 代码模块化 | `.codebuddy/rules/code-modularity.mdc` | 文件大小限制、命名、依赖方向。**目标 < 1 万字符** |
| 10 | 根目录规范 | `.codebuddy/rules/root-cleanliness.mdc` | 根目录只放白名单文件 |
| 11 | 国内镜像 | `.codebuddy/rules/china-mirrors.mdc` | npm/pip/go/uvx 全部国内镜像 |

---

## 四、每项配置的「雪中送炭」内容标准

### 4.1 Agent 必备 6 要素
1. **项目结构**：文件树（含路径）
2. **技术约束**：🔴 项目特有坑（如后端不能漏 `/api/v1`、前端必须 `buildApiUrl`）
3. **启动命令**：真实可执行的命令
4. **排障铁律**：常见错误怎么查（CORS+500=后端500 等）
5. **编码规范**：框架要求（Pydantic v2 / antd 5.x 等）
6. **提交规范**：commit message 约定

### 4.2 Skill 必备 5 要素
1. **触发时机**：何时加载
2. **核心约束**：🔴 项目铁律（最关键的）
3. **实操命令**：可复制命令
4. **常见错误**：易踩的坑
5. **相关文档/Agent**：关联跳转

### 4.3 质量审查 Agent 必备 3 档
```
P0 致命（必须拦下）: 未捕获异常 / 资源泄漏 / 硬编码 / 标签括号 / 注入 / CORS / AbortController重试
P1 质量（建议修）  : 代码重复 / 函数超长 / any滥用 / 边界条件 / 循环依赖
P2 技术债（记录）  : N+1查询 / 大文件未流式 / 冗余状态 / antd 4.x
```

---

## 五、SOP：新项目配置流程（5 步）

```
第1步 建目录：mkdir .codebuddy/{agents,skills,rules,memory}
第2步 建记忆：写 MEMORY.md（项目铁律/路径/端口/排障）
第3步 建规则：复制 3 个 mdc（code-modularity/root-cleanliness/china-mirrors）并改项目相关路径
第4步 建 Agent：按技术栈建领域 Agent + 1 个 quality-reviewer
第5步 建 Skill：按技术栈建领域 Skill + code-quality + testing
第6步 配 MCP（用户级，不进 Git）：filesystem/github/sqlite/git/fetch
第7步 验证：read_lints 0 错 + tsc/py_compile 0 错 + dev server 跑通
第8步 提交：git add .codebuddy/ && git commit（不含 mcp.json 用户级）
```

---

## 六、质量审查必查的「项目特有坑」清单（随项目积累）

以 Web3D 为例（每项目自己维护）：

| 层 | 项目特有坑 |
|:---|:---|
| FastAPI | 路由漏 `/api/v1` → 404；不用 `settings.MODELS_DIR` 硬编码路径；AsyncSession 禁同步 |
| React | `useMemo` 同步调 async（resolveViewer 教训）；`buildApiUrl` 禁拼 IP；antd 4.x 废弃 API |
| 3D | 资源路径写 `backend/models/opensplat/`（应为 `models/`）；续训传 `uid` 应传 `task_uid`；静态资源白名单 .ply/.spz/.glb |
| 通用 | **fetch+AbortController 递归重试自我 abort**（本次教训） |

> 🔴 每次修 bug 后，把「根因 + 修法」沉淀到 code-quality Skill 的清单里，让质量 Agent 越来越懂项目。

---

## 七、本仓库当前已配置清单（2026-08-12 快照）

```
项目级 .codebuddy/（进 Git）
├── agents/ → 4 个
│   ├── web3d-backend-dev.md
│   ├── web3d-frontend-dev.md
│   ├── web3d-3d-pipeline-expert.md
│   └── web3d-quality-reviewer.md
├── skills/ → 6 个
│   ├── web3d-3d-models/SKILL.md
│   ├── web3d-fastapi-arch/SKILL.md
│   ├── web3d-frontend-react/SKILL.md
│   ├── web3d-code-quality/SKILL.md
│   ├── web3d-testing/SKILL.md
│   └── web3d-tech-radar/SKILL.md（🔴 避免闭门造车）
├── rules/ → 3 个
│   ├── china-mirrors.mdc
│   ├── code-modularity.mdc（已精简 5.7KB）
│   └── root-cleanliness.mdc
└── memory/
    ├── MEMORY.md（已精简）
    └── YYYY-MM-DD.md（每日记录）

用户级 C:\Users\boston\.codebuddy/（不进 Git，含密钥）
├── mcp.json → 5 个 MCP（filesystem/github/sqlite/git/fetch）
├── skills/ → 6 个通用方法论
├── agents/ → 测试工程师 + Agent_one
└── settings.json → 10 个插件
```

---

## 八、待用户手动完成的项（无法自动化）

| 项 | 操作 | 价值 |
|:---|:---|:---|
| GitHub PAT | 到 `github.com/settings/tokens` 生成，替换 mcp.json `<你的 PAT>` | github MCP 才能用 |
| CloudBase / EdgeOne 集成 | 设置→集成→连接（浏览器 OAuth 授权） | 一键部署前后端 |
| 复制用户级 Agent 到项目级 | 如需团队共享 | 跨设备可用 |

---

## 九、版本与维护

| 版本 | 日期 | 变更 |
|:---:|:---|:---|
| v1.0 | 2026-08-12 | 初版：整理「雪中送炭」配置体系 + 可复用清单 |

**维护原则**：
- 每修复一个 bug / 发现一个新坑 → 追加到 code-quality Skill 清单
- 每配置一个新技术栈 → 补一个领域 Agent + Skill
- 每季度审查 MEMORY.md 是否超限、是否有过时项

---

*本文档配套项目落地诊断：`CodeBuddy设置面板诊断报告-v1.0.md`*
