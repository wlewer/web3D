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
- **Python 环境规范**：唯一标准安装路径 `C:\Users\boston\AppData\Local\Programs\Python\Python312` (3.12.10)；虚拟环境 `.venv312`（项目根目录，2.2GB/279包）；⚠️ `D:\Program Files\Python-3.12.13` 是源码目录非安装目录；所有启动脚本必须用 `.venv312\Scripts\python.exe` 绝对路径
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

---

## ⚠️ 代码编辑铁律（避免低级语法错误，用户强烈要求）

**核心原则：每次用 `replace_in_file` 删除/重构 JSX/代码块后，必须立即检查标签/括号配对完整性。**

### 高频错误类型（本项目已犯过）
1. **JSX 标签未闭合**：删掉一个 `<div>` 内的子元素时，漏掉对应的 `</div>`，导致父容器层级错位 → Vite 报 `PARSE_ERROR: Unexpected token` / `Did you mean {'}'}`
   - 例（2026-08-08 VideoToImgsPage.tsx）：删掉「保存结果到缓存」按钮后，少闭合了 1585 行的 `<div marginBottom:14>`，编译报错在 1632 行
   - **预防**：删除代码前，先数清楚 `{ (` `<div>` 开标签和 `}` `)` `</div>` 闭标签的配对关系；删除后立刻 `read_lints` 验证
2. **三元表达式包裹**：JSX 中 `{cond ? (<A/>) : (<B/>)}` 删改时容易漏掉 `)` 或 `}`
3. **字符串引号未闭合**：`style={{ color: '#1e40af }}` 漏单引号 → `PARSE_ERROR: Unterminated string`

### 强制流程（每次编辑后）
1. 改完立即调用 `read_lints` 确认 0 PARSE_ERROR
2. 若删除/重构涉及嵌套标签，用 `read_file` 复查开合标签层数
3. 不要连续 3 次以上对同文件 replace 而不重新 read 确认结构

### 🔴 交付前必须实际验证运行环境（用户强烈要求，2026-08-08 血泪教训）
**核心原则：不把语法/编译验证甩给用户。交付前自己跑通，确认无错再回复"完成"。**

1. **前端改完**：除 `read_lints` 外，还须**实际启动 dev server 验证**——
   - 若 5173 端口被旧进程占用，先 `netstat -ano | findstr :5173 | findstr LISTENING` 找 PID → `taskkill /F /PID <pid>` 杀掉，**再启新的**
   - 启动后检查日志无 `[vite] Internal server error` / `PARSE_ERROR` / `Transform failed`
   - 也可用 `npx vite build --outDir dist-check --emptyOutDir false` 快速验证编译（绕过 safe-delete 删除确认），验证后提醒用户清理 `dist-check/`
2. **后端改完（Python）**：用 `python -m py_compile <file>` 或 `python -c "import ast; ast.parse(open('<file>').read())"` 验证语法；改了运行期逻辑要重启后端（`.venv312\Scripts\python.exe` 绝对路径，非 reload 模式改代码需重启）
3. **绝不**在 dev server 还跑着旧进程（缓存旧代码）的情况下就声称"已修复"——用户访问的是旧进程，会一直看到旧错误
4. 验证命令真实跑通（exit 0 / 日志 ready）再回复，不要只凭"我改对了"主观判断

### antd 废弃 API（避免 Hint 噪声，2026-08-08 已修）
- `addonBefore`/`addonAfter` 传 **string** 已废弃 → 改用 `<span>文字</span>`（ReactNode）
- `Slider tipFormatter={v => ...}` 已废弃 → 改用 `tooltip={{ formatter: v => ... }}`
- `Modal destroyOnClose` 已废弃 → 改用 `destroyOnHidden`