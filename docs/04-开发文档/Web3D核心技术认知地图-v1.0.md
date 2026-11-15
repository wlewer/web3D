# Web3D 核心技术认知地图 v1.0

> **版本**: v1.0
> **创建日期**: 2026-08-12
> **目的**: 系统梳理项目核心技术栈与核心功能能力，作为开发认知底座 + 自动学习提升的基础
> **适用**: 所有 Agent 开发前必读，了解项目「真正」的技术核心（而非文档里的旧描述）

---

## 一、核心技术栈（实际 vs 文档）

> ⚠️ 初始架构文档（2026-04-18）只写了 Spark 2.0，但项目已大幅演进为**多引擎 3D 渲染 + 多厂商 AI 生成**的完整平台。

| 层 | 实际技术 | 说明 |
|:---|:---|:---|
| **前端框架** | React 18 + TypeScript 5 + Vite 5 | npm workspaces（根依赖单源） |
| **UI 库** | Ant Design 5 | 后台管理 |
| **状态管理** | Zustand | 轻量全局状态 |
| **3D 渲染** | **多引擎体系**（见下） | 不再是单一 Spark |
| **后端** | Python 3.12 + FastAPI + SQLAlchemy 2.0 async | Pydantic v2 |
| **数据库** | SQLite（开发）/ PostgreSQL（生产备选） | 唯一活跃库 `backend/web3d.db` |
| **3D 格式** | PLY / SPZ / SOG / Splat / GLB / KSPLAT | 流式加载 |
| **AI 生成** | 腾讯混元3D + 阿里通义3D + 开源模型 | 多厂商 |

---

## 二、3D 渲染引擎体系（前端核心技术）

`src/web-frontend/src/showcase/engine/EngineManager.ts` 统一管理 6 大引擎：

| 引擎 | 用途 | 格式 | 适配器 |
|:---|:---|:---|:---|
| **spark** | 3DGS + 传统3D（默认） | PLY/SPZ/GLB/OBJ/STL | `SparkEngineAdapter.ts` |
| **mkkellogg** | KSPLAT 压缩专用 | KSPLAT | `MKelloGGEngineAdapter.ts` |
| **threepipe** | 多格式通用 | GLB/OBJ/STL/PLY | `ThreepipeEngineAdapter.ts` |
| **aholo** | 国产引擎（实验性） | - | `AholoEngineAdapter.ts` |
| **iframe** | 独立 viewer 页（兼容最好） | 全部 | `IframeEngineAdapter.ts` |
| **playcanvas** | 高画质 PLY/SPZ | PLY/SPZ | 独立 |

### 关键机制
- **状态机**：idle → mounting → ready → switching → error
- **回退链**：spark→aholo→threepipe→iframe（引擎失败自动降级）
- **智能选择**：`WebGPUDetector` 4 级 GPU 分级 + 格式检测
- **引擎绑定**：`resolveViewer.ts` 统一解析层（URL ?engine= > 菜单 config.render_engine > 模板 > 全局 > 兜底）
- **🔴 教训**：`useMemo` 同步调 async `resolveViewer` 会返回 Promise 导致绑定失效，必须 `useEffect+await`

---

## 三、3D 模型处理管线（后端核心技术）

`backend/app/services/model_pipeline/pipeline.py` — 四阶段管线：

```
analyze(10%) → LOD减面(40%) → 纹理压缩(70%) → 缩略图(90%) → done(100%)
```

| 阶段 | 服务 | 功能 |
|:---|:---|:---|
| 分析 | `model_analyzer.py` | 面数/顶点数/包围盒分析 |
| LOD | `lod_generator.py` | 多级减面（1.0/0.5/0.2） |
| 压缩 | `texture_compressor.py` | 纹理压缩 + 压缩率 |
| 缩略图 | `thumbnail_generator.py` | 多角度渲染 |

---

## 四、模型格式转换服务（Node 微服务）

**路径**：`services/splat-convert-service/`（**原名 backend-node/，已改名**，端口 3001）

**功能**：PLY→SPZ/SOG/GLB/LOD/MetaJson 转换（`@playcanvas/splat-transform` GPU 加速）

**调用链**：
```
前端 ModelConvertPage → /api/v1/settings/model-convert/* → model_convert.py → HTTP localhost:3001
                                                                     ↘ 失败回退 CLI splat-transform
```
> 🔴 前端不直接调 3001，全部经 Python 后端中转；Node 服务未启动自动回退 CLI，不整体报错。

---

## 五、3D AI 生成服务（后端核心技术）

`backend/app/services/generation/` — 多厂商生成：

| 服务 | 厂商/模型 | 文件 |
|:---|:---|:---|
| 腾讯混元3D | cloud/mock 双模式 | `hunyuan3d_cloud_service.py` |
| 阿里通义3D | 云端 API | `tongyi3d_cloud_service.py` |
| TRELLIS.2 | 微软开源 | `trellis2_service.py` |
| Gamba | 图→高斯 | `gamba_service.py` |
| TripoSR | CPU/GPU 双模式 | `triposr_service.py` / `triposr_cpu_service.py` |
| InstantMesh / SF3D / STL | 开源 | 各自 service |

**配置体系**：密钥在 `API_KEY_DEFINITIONS`（models/settings.py）声明，`model_versions.py` 管理多版本/多厂商。

---

## 六、OpenSplat 训练/续训（3D 核心）

**目录**：`models/opensplat/`（唯一真源）

**续训门槛（🔴 v2.31 实证）**：
```
「有 PLY」≠ 能续训：opensplat.cpp 先加载 COLMAP（残缺 throw），最后才读 PLY
```
| 模式 | 硬条件 | 起始 step |
|:---|:---|:---|
| Checkpoint-Resume | 合格 PLY + 完整 COLMAP | N+1 |
| COLMAP-Resume | 完整 COLMAP | 1 |

**完整 COLMAP** = `database.db>1MB` + `sparse/0/{cameras,images,points3D}.bin` 三件套 + `images/` 非空

**任务标识**：UID 前缀 `opensplat_{hex8}`；续训选择器键必须传 `item.task_uid`（带前缀）

---

## 七、流式加载与资源路径

### 流式 SOG
- `sog_service.py`：PLY→meta.json 映射，supersplat-viewer 原生加载 `.webp` GPU 纹理
- 两种 meta.json：**A**（SOG 渲染，可从 PLY 重生成）/ **B**（OpenSplat 精修 sidecar，不可反推）

### 静态挂载（后端 main.py:260-318）
| URL | 磁盘 |
|:---|:---|
| `/static-models/**` | 项目根 `models/` |
| `/supersplat-models/**` | `models/supersplat/` |
| `/app/**` | `backend/static/` |
| `/generation-models/**` | `backend/uploads/generation/` |

> ⚠️ `/static-models` 白名单：.ply/.splat/.spz/.glb，meta.json 必须走专用 API

---

## 八、核心技术能力清单（开发认知底座）

### 后端 API 路由（21 个模块）
```
auth / users / tenants / models / model_convert / model_pipeline
generation / experimental(OpenSplat) / preview / quota / render_engines
settings / supersplat / system / templates / website / pages / media / official_repos
```

### 前端核心模块
```
showcase/（6引擎） + components/3d/（UniversalGaussianCardV3/SAM3DCard 等）
admin/（后台管理） + editor/（零代码设计器）
core/template/resolveViewer.ts（引擎绑定）
utils/apiConfig.ts（动态地址解析）
```

### 后端核心服务
```
model_versions（多厂商版本）/ sog_service / splat_client / storage_service
preview_service / quota_service / page_service / tenant_service
model_pipeline（4阶段）/ generation（多厂商）/ llm/llm_client（LLM）
```

---

## 九、技术认知维护原则

1. **本文档 = 项目技术底座**，随项目演进更新（新技术栈/新模块加入时补全）
2. **过时认知及时修正**（例：backend-node→splat-convert-service 改名，代码已变但记忆未跟上是「认知落后」典型）
3. **配合 `web3d-tech-radar` Skill**：新版本/新技术/对标开源
4. **配合 `web3d-code-quality` Skill**：审查代码是否用对技术栈 API

---

## 十、维护记录

| 版本 | 日期 | 变更 |
|:---:|:---|:---|
| v1.0 | 2026-08-12 | 初版：梳理实际技术栈 + 核心功能 + 技术认知 |

---

*本文档为开发认知底座，配合技术雷达/质量审查/领域 Skill 使用。*
