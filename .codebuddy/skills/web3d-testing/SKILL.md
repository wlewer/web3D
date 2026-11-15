---
name: web3d-testing
description: Web3D 测试规范与自动化保障 — pytest 后端测试、vitest/Playwright 前端测试、测试数据归一口径、关键改动后验证 SOP，用于保障代码质量
---

# Web3D 测试规范 Skill

## 何时加载

当涉及以下话题时自动加载：
- 写测试 / 测试用例 / 覆盖率
- 测试数据、测试脚本
- 改动后的验证、回归测试
- Bug 复现

## 测试数据/脚本归一口径（🔴 用户强约束）

| 内容 | 位置 |
|:---|:---|
| 测试脚本 | `tests/` |
| 测试数据 | `tests/data/` |
| 运行 DB | `backend/database/` |
| 运行日志 | `backend/logs/` |
| **禁止** | 项目根 / backend 根写 `.db`、`nul`、`$null`、`*_test.db`、`run_*_smoke.bat`、`_*.mjs`、`_*.py`、`*.log` |

⚠️ 用 `> nul`（带空格）或 `> /dev/null`，**禁止** `>nul`（无空格会生成 nul 垃圾文件）。

## 后端测试（pytest）

```bash
# 用虚拟环境跑
d:\HBuilderProjects\web3D\.venv312\Scripts\python.exe -m pytest backend/tests/ -v

# 单文件
... -m pytest backend/tests/test_settings.py -v

# 覆盖
... -m pytest backend/tests/ -v --cov=app --cov-report=term-missing
```

**后端测试要点**：
- 异步测试用 `pytest.mark.asyncio`（pytest-asyncio）
- 数据库测试用独立测试库（`web3d_test.db`），**不污染** `backend/web3d.db`
- 路由测试用 `fastapi.testclient` / `httpx.AsyncClient`

## 前端测试（vitest）

```bash
# 从项目根（npm workspaces）
cd d:\HBuilderProjects\web3D && npm run test -w src/web-frontend
```

**前端测试要点**：
- 组件测试用 vitest + Testing Library
- 快照测试慎用（AntD 更新易失效）
- Hook 测试用 `renderHook`

## 关键改动后验证 SOP（🔴 交付铁律）

```
1. 改前端：npm run dev -w src/web-frontend → 查无 PARSE_ERROR
2. 改后端：.venv312\Scripts\python.exe -m py_compile <file>（语法）
           或 ast.parse 验证；运行期逻辑重启后端验证
3. 改 SQL/模型：连 backend/web3d.db 验证查询
4. 改静态资源：curl 对应 URL 查 200
5. 改 3D：验证模型可加载（.ply/.spz/.glb）
6. 提交前：read_lints 确认无新错误
```

**绝不**把语法/编译验证甩给用户；验证真实跑通（exit 0 / 日志 ready）再回复"完成"。

## 排障铁律

- **CORS + 500 同时出现 = 后端 500，先查后端日志**（不是 CORS）
- 测试连不上库：确认 `backend/web3d.db` 存在
- 前端依赖问题：**根目录** `npm install`（禁 cd src/web-frontend 单独装）

## 相关 Agent

- `web3d-quality-reviewer` — 质量审查
- 用户级 `测试工程师` / `Agent_one` — 自动化 Bug 检测

## 相关规则

- `MEMORY.md`（测试数据归一口径）
- `code-modularity.mdc`（代码可测试性）

## 相关文档

- `docs/04-开发文档/` 下各模块测试文档
- `tests/` 目录实际测试脚本
