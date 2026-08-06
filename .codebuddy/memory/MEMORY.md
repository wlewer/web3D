# MEMORY — 跨会话长期事实（CodeBuddy 必读）

> 本文件由 CodeBuddy 维护，存放跨多日、有持久价值的事实/约定/偏好。
> 每次会话开始前，CodeBuddy 应读取本文件 + 最新 daily log（`YYYY-MM-DD.md`）。

---

## 跨 Agent 衔接 SOP（重要）

**场景**：同一项目可能在不同账号/不同 Agent/不同时段下工作，必须保证记忆无丢失。

### 已有保障（项目自带）
1. **`.codebuddy/memory/YYYY-MM-DD.md`** — 每日日志（append-only），存放在项目根 Git 仓库，所有 clone 的 Agent 都可读取
2. **`.codebuddy/rules/*.mdc`** — 规则文件强制每个新会话开始前自动加载项目总纲 + 最新 memory
3. **`docs/项目执行总纲/`** + `TASKS.md` — 任务清单与项目主线持久化
4. **数据库 `current_tasks` 表** — 任务状态数据库持久化（可选增强通道）

### 交接流程（固化约定）
- **当前 Agent 结束工作前**：在当天 `.codebuddy/memory/YYYY-MM-DD.md` 末尾追加「## 交接记录」段：
  - 今日完成
  - 进行中/未完成
  - 下次接手第一步
- **新 Agent 接手第一步**：
  1. `git pull`（确保拉到最新 memory）
  2. 读本 `MEMORY.md`（长期事实）
  3. 读最新 `YYYY-MM-DD.md`（含交接记录）
  4. 读 `docs/项目执行总纲/项目执行框架总纲-v2.1.md`
- **commit 约定**：完成实质性工作后 `git add .codebuddy/memory/ && git commit -m "docs(memory): YYYY-MM-DD 进度更新"`

### 与账号本地记忆的区别
- **CodeBuddy IDE 记忆面板**（用户截图所示）是**账号本地**，换账号丢失，不能作为跨 Agent 共享通道
- **本项目 `.codebuddy/memory/`** 是**项目仓库级**，跟 Git 走，能跨账号共享 ← **正确通道**

---

## 项目关键约定（速查）

- **根目录规范**：只允许 README 系列、CHANGELOG、CONTRIBUTING、FAQ、LICENSE、go.mod/package.json/.gitignore 等配置文件（详见 `docs/04-开发文档/根目录规范总结-v1.1.md`）
- **端口**：前端 5173（Vite dev），后端 8000（FastAPI），重启后端需 `cmd //c "taskkill /F /PID <pid>"`（Git Bash 环境）
- **vendors/**：纯源码学习目录，禁止 npm install/build
- **后端存储**：nav_menus.config 用 JSON 字段，新增布局参数无需 schema 迁移
- **镜像源**：所有下载必须使用国内镜像（详见 `.codebuddy/rules/china-mirrors.mdc`）
- **AI 成长路径**：规则执行者 → 智能预判者 → 自我学习者 → 专家顾问（详见 `docs/04-开发文档/AI-Self-Learning-and-Auto-Verification.md`）

---

## 偏好与历史决策

- 用户偏好 **蓝色调**（BSERP 官网已将所有紫色 `#4f46e5` 改为蓝色 `#3b82f6`）
- 用户偏好 **嵌套 Tabs 形式**组织大量配置项（参考 `AdminMenuManagement/NavMenuManagement` 布局属性页签）
- 用户偏好 **「实际能跑通 + 截图验证」** 而非纯文档承诺
- 阶段划分：v2.1 总纲分 6 个阶段（基础框架 / 可视化设计器 / AI智能 / 应用运行时 / 平台完善 / 测试上线）