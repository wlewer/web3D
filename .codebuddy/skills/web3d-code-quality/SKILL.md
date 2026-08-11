---
name: web3d-code-quality
description: Web3D 代码质量审查领域知识 — 分优先级(P0/P1/P2)审查维度、项目特有质量铁律、可执行修复 SOP，用于提升代码质量与可维护性
---

# Web3D 代码质量审查 Skill

## 何时加载

当涉及以下话题时自动加载：
- 代码审查 / review / 质量检查
- 潜在 Bug、技术债、性能问题排查
- 代码重构、可维护性提升
- 提交前的质量把关

## 核心：分优先级审查（雪中送炭）

### P0 致命问题（必须拦下）

| 类型 | 检测点 |
|:---|:---|
| 未捕获异常 | 缺 try/except，async 异常被吞 |
| 资源泄漏 | AsyncSession 未用 `async with` context manager |
| 硬编码 | IP/密钥/路径（违反 `buildApiUrl`/`getModelBase`） |
| 标签/括号 | 删除/重构后 `read_lints` 报错 |
| 注入 | SQL 拼接、未参数化查询 |
| CORS | 来源未限制 |
| **🔴 fetch + AbortController 重试** | 递归重试只在 attempt===0 abort；catch 识别 AbortError 不重试；useEffect 必须 return 清理 abort（防「面板关了还在跑 + 永远 retry 失败」） |

### P1 质量隐患

- 代码重复 > 3 处 → 提取函数/Hook
- 函数超 50 行 / 组件超 300 行 → 违反 code-modularity
- `any` 滥用、类型缺失
- 边界条件未处理（空数组、null、超时）
- 循环依赖

### P2 性能与维护

- N+1 查询
- 大文件（>10MB）未流式处理
- 冗余状态（不必要的 useState/useEffect）
- antd 4.x 废弃 API

## 项目特有质量铁律

### FastAPI 后端
- 路由必须 `/api/v1/...` 前缀（漏写 → 404）
- 用 `from app.config import settings`（禁硬编码路径）
- SQLAlchemy 用 `AsyncSession` + `select`（禁同步）
- 错误用 `HTTPException`（禁手写 JSON）
- 新配置项先声明到 `models/settings.py` 的 `API_KEY_DEFINITIONS`

### React 前端
- 用 `buildApiUrl`/`getModelBase`（禁拼 IP）
- antd 5.x 写法（禁 4.x：`addonBefore`传span / `Slider tipFormatter`→`tooltip` / `Modal destroyOnClose`→`destroyOnHidden`）
- 组件超 300 行应拆分
- 用 `useEffect+await`（禁 `useMemo` 同步调 async，见 resolveViewer 教训）

### 3D 管线
- 资源路径禁写 `backend/models/opensplat/`（应 `models/`）
- 续训传 `task_uid`（禁 `uid`）
- 静态资源只放白名单 .ply/.spz/.glb

## 审查 SOP（可执行）

```
1. read_file + read_lints 目标文件
2. lsp 检查未使用引用/类型错误
3. 按 P0/P1/P2 逐维度打分
4. 输出报告：问题清单 + 具体行号修复建议
5. P0 当场修 → P1 建议修 → P2 记技术债
6. 修复后重新 read_lints 确认
```

## 审查报告格式

```markdown
# 代码审查报告：{文件名}
## 🔴 P0 致命（N 项）— 行号 | 问题 | 修复
## 🟠 P1 质量（N 项）
## 🟡 P2 技术债（N 项）
## ✅ 通过项
```

## 审查输出原则

- 必须给**可执行**修复建议，不是「看起来没问题」
- 优先项目自身规范（MEMORY.md 铁律）而非通用最佳实践
- P0 直接修；P1/P2 列清单让用户决策
- 审查完必须验证（read_lints / py_compile / tsc）

## 相关 Agent

- `web3d-quality-reviewer` — 自动质量审查（改动后介入）

## 相关规则

- `code-modularity.mdc`（文件大小/命名/依赖）
- `root-cleanliness.mdc`（根目录规范）
- `MEMORY.md`（项目铁律）
