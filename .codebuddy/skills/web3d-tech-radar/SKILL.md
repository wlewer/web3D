---
name: web3d-tech-radar
description: Web3D 技术雷达与持续自我提升 — 追踪新技术/竞品/前沿理念，识别过时认知，对标顶级开源项目，避免闭门造车
---

# Web3D 技术雷达 Skill（避免闭门造车）

## 何时加载

以下场景**必须**加载本 Skill：
- 用户提到「新技术 / 新版本 / 前沿 / 闭门造车 / 自我提升 / 技术差距」
- 开发中要引入新的库 / 框架 / 引擎 / API
- 发现现有实现「可能已过时 / 有更好的方案」
- 要做技术选型、性能优化、架构升级
- 每次**季度技术复盘**、每月新版本核查时

## 核心原则（🔴 避免闭门造车）

```
闭门造车的三大症状 → 本 Skill 的对抗机制
1. 只用一个方案 → 技术雷达（对标竞品/替代方案）
2. 认知停在旧版本 → 版本追踪（每月核查新版本/迁移指南）
3. 重复造轮子 → 开源对标（GitHub 顶流项目借鉴）
```

## 技术雷达四象限

把「要追踪的技术」分为四象限，按项目相关度排序：

```
高相关 + 高演进    → 主动追踪（每季度核查）
    （3D渲染引擎 / 生成模型 / WebGPU / 流式格式）
高相关 + 低演进    → 定期维护（每年核查）
    （FastAPI / React / AntD / SQLite）
低相关 + 高演进    → 观望关注（半年核查）
    （新兴AI框架 / 新3D格式标准）
低相关 + 低演进    → 忽略（不用花时间）
```

## Web3D 当前技术雷达（🔴 重点追踪清单）

### 一、3D 渲染引擎 / 流式加载（高相关+高演进）

| 技术 | 现状 | 追踪动作 | 对标源 |
|:---|:---|:---|:---|
| viewer26 / Base3DViewer | 在用 | 查新版本、性能对标 | GitHub releases |
| PlayCanvas / SuperSplat | 在用（D 类克隆） | 跟进上游 release | `src/supersplat` 上游 |
| three.js / react-three-fiber | 在用 | 查 breaking changes | npm / GitHub |
| **WebGPU 渲染** | 已做 4 级检测 | 查 WebGPU 新特性（compute shader） | MDN / W3C |
| KSPLAT / RAD 压缩格式 | MKelloGG 引擎 | 查新压缩算法 | GitHub 前沿仓库 |
| SOG 流式优化 | 在用 | 查 LOD 新方案 | viewer26 上游 |

### 二、3D 生成模型（高相关+高演进）

| 技术 | 现状 | 追踪动作 | 对标源 |
|:---|:---|:---|:---|
| 腾讯混元3D（3.0/3.1/Express） | 在用 | 查新版本 API | 腾讯云文档 |
| 阿里通义3D | 已集成 | 查新模型版本 | DashScope 文档 |
| TRELLIS.2 | 已集成 | 查开源新作 | GitHub |
| **Gamba（图→高斯）** | 已集成 | 查续作 | GitHub |
| 新生成模型（如 SF3D、TripoSR） | mock | 评估升级为真实 | HuggingFace |

### 三、前端 / 后端框架（高相关+低演进）

| 技术 | 现状 | 追踪动作 | 对标源 |
|:---|:---|:---|:---|
| React 18 / TS 5 | 在用 | 关注 React 19 迁移 | React 官方 |
| AntD 5 | 在用 | 查废弃 API（如 Modal→destroyOnHidden） | AntD changelog |
| Vite 5 | 在用 | 查新版本构建优化 | Vite 官方 |
| FastAPI / Pydantic v2 | 在用 | 查新特性 | FastAPI changelog |
| SQLAlchemy 2.0 async | 在用 | 查新 API | SQLAlchemy 文档 |

### 四、基础设施（低相关）

| 技术 | 现状 | 追踪动作 |
|:---|:---|:---|
| MinIO 对象存储 | 备选 | 每半年核查 |
| PostgreSQL | 生产备选 | 已决策，不用 |

## 对标顶级开源项目（避免重复造轮子）

在开发新功能前，**先查这些顶流项目怎么做的**：

| 本项目的功能 | 对标开源项目 | 借鉴什么 |
|:---|:---|:---|
| 3D 模型查看器 | SuperSplat / PlayCanvas 官方 | 引擎适配、压缩格式 |
| 流式加载 | Antimatter15/splat（GS）| 渐进式加载 |
| 零代码设计器 | 各种 low-code（如 Webflow） | 拖拽交互、状态设计 |
| OpenSplat 训练 | opensplat 上游 | 续训逻辑、COLMAP |
| FastAPI 后台 | FastAPI 官方 best-practice | 分层、依赖注入 |

## 版本追踪 SOP（每月/季度）

```
1. 列出当前依赖版本（package.json / requirements.txt）
2. 用 npm outdated / pip list --outdated 查新版本
3. 重点看：major 版本（可能有 breaking change）
4. 对高相关+高演进项：查 changelog 里的 breaking changes
5. 评估：是否值得升级？成本？收益？
6. 升级前：先查是否与项目约束冲突（如 playcanvas 2.18 vs 2.21 版本互斥）
7. 记录决策到 docs（技术雷达文档）
```

## 反「闭门造车」自查清单（开发前必答）

在开始新功能/新技术开发前，自问：

```
✅ 1. 这个功能，业界顶流项目是怎么做的？（已查 GitHub/竞品？）
✅ 2. 我正在用的技术，有没有更新的版本/替代方案？（已查版本？）
✅ 3. 我的方案，有没有更简洁/更现代的做法？（已对比？）
✅ 4. 是否有现成开源库能复用，而非自己造轮子？（已搜？）
✅ 5. 我的认知，是否停在 1 年前的旧 API？（已核对文档？）
```

> 任何一项答「否」→ 停止开发，先做技术调研再动手。

## 技术调研模板（开发新技术前用）

```markdown
# 技术调研：{技术名}
## 1. 是什么 / 解决什么问题
## 2. 当前最新版本（{日期}）/ 是否稳定
## 3. 对标：同类的 2-3 个替代方案（含各自的优劣）
## 4. 与本项目结合点（哪些模块能用到）
## 5. 落地成本 / 风险 / 迁移路径
## 6. 结论：值得引入吗？如果值得，怎么引入
```

## 相关 Agent / Skill

- `web3d-quality-reviewer`：审查代码是否用了过时 API
- `web3d-3d-models` / `web3d-fastapi-arch` / `web3d-frontend-react`：领域知识
- 用户级 `Agent_one`：持续监控 Bug

## 相关文档

- `docs/04-开发文档/Web3D核心技术认知地图-v1.0.md`（🔴 项目技术底座，追踪前先读）
- `docs/04-开发文档/AI开发环境能力配置指南-v1.0.md`（配置体系）
- `docs/04-开发文档/技术提升执行任务-v1.0.md`（历史技术提升成果）
- `docs/04-开发文档/技术雷达与持续自我提升-v1.0.md`（技术追踪清单）
