# 资源路径规范（v1.1）

> 创建日期：2026-08-10 | 更新：2026-08-11（v1.1 修正章节编号冲突 + 补充第九节闭坑点 + 第十节跨项目迁移指引；三页签设计规范顺延为第十一节；v1.2 新增第九节规则引用契约锚点 9.7）
> 背景：多次因「目录不统一 / 映射混乱 / 新旧版本各写各的」导致 OpenSplat 续训、模型读写报错。
> 目标：明确唯一权威目录，列出并存历史目录，给出兼容策略，**不改变现有运行逻辑**。
> 扩展：2026-08-10 晚追加「地址/IP 动态化规范」（见第七节）。
> 定位：本文件只管「磁盘目录 / 静态映射 / 地址 IP 的单一真源」；任务标识命名见 `OpenSplat任务标识命名规范-v1.0.md`，两文档职责不重叠。

---

## 一、问题诊断（为什么会反复出错）

| 痛点 | 根因 |
|:---|:---|
| OpenSplat 产物时而在 `backend/models/opensplat/`、时而在 `models/opensplat/` | 老版 `train_pipeline.py` 用相对路径 `./models/opensplat`（相对 backend 运行目录）；新版 v2.5 用 `OPENSLAT_DIR = parents[4]/models/opensplat`（项目根）。两套输出并存。 |
| `config.py` 里 `UPLOAD_DIR=./uploads` 与代码里 `parents[4]/models/...` 不一致 | 配置用相对路径，service 层却手工上溯到项目根，没有统一入口。 |
| 静态映射 `/static-models` 指向根 `models/`，但有人误读成 `backend/models/` | 没有单一常量，散落 8+ 处 `parents[4]`/`parents[3]` 硬编码。 |
| 上传目录 `backend/uploads/` 与最终库 `models/generated/`、`models/converted/` 职能重叠 | 中间产物与终态产物未分层。 |

**结论**：不是"映射导致"，而是**没有单一真源 + 新旧版本各自维护 + 相对路径 vs 绝对路径混用**。

---

## 二、唯一权威目录（规范后只认这些）

```
web3D/                              ← 项目根（PROJECT_ROOT）
├── models/                        ← 【模型终态库 · 唯一真源】
│   ├── opensplat/                 ← OpenSplat 训练/续训最终 PLY + _work_* 工作区 + _logs
│   ├── generated/                 ← AI 生成最终模型（glb 等）
│   ├── converted/                 ← 转换后模型（webp/sog/ply + meta.json）
│   ├── supersplat/                ← SuperSplat 下载模型
│   └── ...（场景/动物/食物等分类资源）
├── backend/
│   ├── uploads/                   ← 【临时上传 / 中间产物 · 非终态】
│   │   ├── generation/            ← 生成任务原始上传图 + 中间帧
│   │   ├── media/                 ← 视频/图片编辑中间产物
│   │   └── experimental/          ← 实验上传
│   ├── static/                    ← 前端构建产物 + viewer 引擎（/app 映射）
│   ├── models/                    ← 【AI 推理权重 · 非模型资源终态库 · 见 3.1】
│   │   └── segment-anything-2/     ← SAM2 抠图模型权重（真实被调用，不可删）
│   └── database/                  ← 【测试/运行数据库 · 见第六节测试归一口径】
└── vendors/openSplat/train_pipeline.py
└── tests/                         ← 【所有测试数据/脚本唯一入口 · 见第六节】
```

**铁律**：
1. 任何「读模型给用户」的路径 = `PROJECT_ROOT/models/...`
2. 任何「OpenSplat 输出」= `PROJECT_ROOT/models/opensplat/`（`OPENSLAT_DIR`）
3. `backend/uploads/` 只放临时/中间文件，**不对外作为模型终态库**
4. 禁止再用相对路径 `./models`、`/data` 暗示项目根

---

## 三、历史并存目录处理（兼容、不破坏）

### 3.1 `backend/models/`（AI 推理权重目录 · 非模型资源终态库）
> ⚠️ 重要区分：`backend/models/` 与 `web3D/models/` 是**两个完全不同职能**的目录，绝不可混用。

| 子目录 | 真实调用情况 | 处置 |
|:---|:---|:---|
| `backend/models/segment-anything-2/` | **真实被调用**：SAM2 抠图（`segment_anything_2` 导入），含 `sam2_hiera_*.pt` 权重 + `configs/`。是推理依赖，**不可删、不可移**。 | 保留，标注为「AI 权重真源」 |
| `backend/models/opensplat/` | **残留/废弃**：仅 `_work_*` / `_logs/`，无有效 PLY（19 个 ply 为旧版误写残留）。所有 OpenSplat 代码现已指向 `PROJECT_ROOT/models/opensplat/`（`OPENSLAT_DIR`，parents[4]）。 | 保留 `DEPRECATED.txt`，新代码绝不写入 |

- **铁律**：`backend/models/` 只放「AI 推理权重/检查点」（如 SAM2），不放业务模型资源；业务模型资源一律在 `web3D/models/`。

### 3.2 `backend/models/opensplat/` 与 `web3D/models/opensplat/`（两个 opensplat 目录）
- **查询结论**：
  - `web3D/models/opensplat/`：**唯一真源**。被 `generation.py:47`（`OPENSLAT_DIR = parents[4]/models/opensplat`）、`experimental.py`（training/work_dir/_logs/检查点 PLY）真实调用；静态映射 `/static-models/opensplat/`（main.py:309）也指向它。含 82 个 PLY + 39 个 log + `_work_*`。
  - `backend/models/opensplat/`：**仅废弃残留**。无任何代码在 parents[3] 层级写它（所有 OpenSplat 代码用 parents[4] 避开它）。
- **规范决策**：**不合并**。保持现状——`web3D/models/opensplat/` 为权威，删除/归档 `backend/models/opensplat/`（仅留 DEPRECATED.txt 提示）。禁止两个目录同时存在有效产物。

### 3.2 `backend/uploads/generation/` vs `models/generated/`
- `backend/uploads/generation/`：原始上传图 + 生成中间帧（临时）。
- `models/generated/`：AI 生成最终 glb（终态）。
- **两者职能不同，并存合理**，但需在代码注释标明边界。

### 3.3 `config.py` 相对路径（审查修正：2026-08-10）
- `UPLOAD_DIR=./uploads`、`GENERATION_OUTPUT_DIR=./uploads/generation`、`MODEL_CACHE_DIR=./cache/models` 是相对路径（相对 backend 运行目录）。
- `DATABASE_URL = sqlite:///./web3d.db` 也是相对路径（依赖 backend 启动目录）。
- **现状（审查后修正原误判）**：相对路径**仍在局部使用**——`generation.py:33` 定义了局部 `UPLOAD_DIR = Path("uploads/generation")`（相对）；`config.py` 的 `UPLOAD_DIR` 字段也存在。service 层另有 `parents[4]/models/...` 写法（experimental.py）、链式 `parent×5`（model_convert.py）、`parent×4`（media.py）——三种写法**等价但形式混乱**，是数错层级的隐患。
- **处理**：保留现有字段值不变（零风险），新增集中绝对路径常量（`PROJECT_ROOT`/`MODELS_DIR`/`OPENSLAT_DIR` 等），逐步将散落写法替换为 `settings.MODELS_DIR`。

---

## 四、统一路径入口（已落地，2026-08-10）

为避免散落 `parent.parent...`/`parents[N]` 硬编码（数错层级会指错目录），已在 `backend/app/config.py` 新增集中常量：

```python
# backend/app/config.py 顶部（config.py 在 app/ 下）
_PROJECT_ROOT = Path(__file__).resolve().parents[2]  # → web3D/（注意：api/v1/*.py 需 parents[4]）
class Settings(BaseSettings):
    PROJECT_ROOT: str = str(_PROJECT_ROOT)
    MODELS_DIR: str = str(_PROJECT_ROOT / "models")                  # 模型终态库唯一真源
    OPENSLAT_DIR: str = str(MODELS_DIR / "opensplat")                # OpenSplat 专属
    CONVERTED_DIR: str = str(MODELS_DIR / "converted")               # 转换后模型
    SUPERSPLAT_DIR: str = str(MODELS_DIR / "supersplat")             # SuperSplat 下载
    GENERATED_DIR: str = str(MODELS_DIR / "generated")               # AI 生成最终模型
    UPLOAD_DIR: str = str(_PROJECT_ROOT / "backend" / "uploads")    # 临时上传（绝对化）
    GENERATION_OUTPUT_DIR / MODEL_CACHE_DIR / DATABASE_URL 也已改为基于 PROJECT_ROOT 的绝对路径
```

**验证结果**（实际导入）：
```
PROJECT_ROOT = D:\HBuilderProjects\web3D
MODELS_DIR   = D:\HBuilderProjects\web3D\models
OPENSLAT_DIR = D:\HBuilderProjects\web3D\models\opensplat
DATABASE_URL = sqlite+aiosqlite:///D:\HBuilderProjects\web3D\backend\web3d.db
```
行为与原相对路径完全一致（uvicorn 从 backend/ 启动），零风险。

**渐进替换策略**：现有 `experimental.py`(`parents[4]`)、`model_convert.py`(链式 parent×5)、`media.py`(parent×4) 暂不批量改（等价且运行正常），新代码一律用 `settings.MODELS_DIR` 等。后续清理时统一替换。

---

## 五、自检清单（每次涉及路径时）

- [ ] 读模型 → 用的是 `PROJECT_ROOT/models/...` 还是 `backend/models/...`？（必须前者）
- [ ] OpenSplat 输出 → 是否 `OPENSLAT_DIR`（根 `models/opensplat`）？（必须）
- [ ] 是否出现 `./models`、`/data/nerf_project` 等相对/容器暗示路径？（禁止）
- [ ] 静态映射 `/static-models` 是否指向根 `models/`？（是）
- [ ] `backend/models/` 下是否有新写入？（仅允许 `segment-anything-2/` 权重；`opensplat/` 子目录禁止写入）

---

## 六、测试数据 / 脚本归一口径（2026-08-10 用户强约束）

> **根目录红线**：所有测试数据、测试脚本、验证脚本、临时 JSON 一律**不得**写在项目根 `web3D/` 或 `backend/` 根；统一入口如下。

### 6.1 统一落点
| 类型 | 唯一目录 | 说明 |
|:---|:---|:---|
| 测试/冒烟脚本（.py/.bat） | `tests/` | 验证脚本放此，用完保留也行，但禁止抛到根目录 |
| 测试数据（.db/.json/.ply 样本） | `tests/data/` | 新建前先建此目录 |
| 运行数据库（web3d.db / 测试库） | `backend/database/` | 已把 `web3d_test-2026-8-7-22.db` 移入 |
| 运行日志 | `backend/logs/` | `backend_run.log`/`uvicorn.log` 等应归位 |
| 临时验证产物（_*.mjs/_*.py/_tmp.json） | `tests/` 或删除 | 禁止根目录 `_*.mjs`/`nul` |

### 6.2 历史清理（本次已做）
- 删除根/backend 误写空文件 `backend/nul`（`>nul` 无空格所致）
- `web3d_test-2026-8-7-22.db` → `backend/database/`

### 6.3 铁律
- 任何人/AI **不得**在根目录创建 `.db`/`nul`/`$null`/`*_test.db`/`run_*_smoke.bat`/`_*.mjs`/`_*.py`/`*.log`
- 临时验证脚本必须放 `tests/`，结束对话前扫描根目录并清理违规文件
- 数据库只用 `backend/database/`（或 `web3d.db` 在 backend 根由 config 管理），禁止 `backend/web3d_test-*.db` 散落

### 6.4 已执行清理（2026-08-10）
- `backend/nul` → 删除；`web3d_test-2026-8-7-22.db` → `backend/database/`
- `backend/`: `backend_run.log`/`uvicorn.log`/`token.txt` → `backend/logs/`；根 `backend.log`（与 logs/backend.log 重复）→ 删除
- `models/` 根残留归档：`场景/` `动物/` `pipeline_output/` `splat-transform-source/` `test-meta-*/` `new/` → `models/_archived/`（见 `_archived/README.txt`）
- **保留在 models/ 根的有效引用资源**（被 `/static-models/` 或 `/models/` 引用，禁止移动）：`butterfly.spz` `cat.spz` `burger-from-amboy.spz` `robot-head.spz` `penguin.spz` `dessert.spz` `1.glb` `sample-dragon2.ply` `example.glb` `butterfly-ai.spz` `cat-2.spz`
- `models/` 中文分类库（`食物/` `实例模型/` `可爱玩偶/` `车间/`）保守保留未动

### 6.5 日志目录规范（2026-08-10 最终设计）
> 统一为**单一日志真源 `backend/logs/`**，删除根 `web3D/logs/`（空壳，无脚本写入）。

| 日志 | 落点 | 写入方 |
|:---|:---|:---|
| 后端 uvicorn | `backend/logs/uvicorn.log` | `启动本地开发.bat:137`（已改） |
| Node 转换服务 | `backend/logs/node-service.log` | `启动本地开发.bat:171`（已改） |
| OpenSplat 训练 | `backend/logs/opensplat/{uid}.log` | experimental.py/generation.py（**2026-08-10 迁移自 `models/opensplat/_logs/`**） |
| OpenSplat 运行时快照 | `backend/logs/opensplat/{uid}.runtime.json` | task_store.py（任务进度兜底恢复，重启不丢） |
| OpenSplat 历史任务 | `backend/logs/opensplat/tasks_meta.json` | task_store.py（日志列表持久化，重启不丢） |
| token 等运行态 | `backend/logs/` | 脚本 |

- `config.py` 新增 `LOGS_DIR = BACKEND_DIR / "logs"`（常量 + Settings 字段），新代码引用 `settings.LOGS_DIR`
- `config.py` 新增 `OPENSLAT_LOGS_DIR = LOGS_DIR / "opensplat"`（常量 + Settings 字段 `settings.OPENSLAT_LOGS_DIR`），**所有 OpenSplat 日志/快照/历史统一引用此常量**
- `web3D/logs/` 已删除；`backend/logs/` 仅承接活动日志，**禁止**再写 `backend\uvicorn.log`（根）或 `services\splat-convert-service\service.log`（子目录）。Node 转换服务日志已由 `启动本地开发.bat` 重定向到 `backend\logs\node-service.log`
- 根目录红线：`web3D/*.log`、`backend/*.log` 均为违规
- **2026-08-10 OpenSplat 日志迁移（稳妥方案：先复制后切换）**：
  - 原 `models/opensplat/_logs/`（内含 `.log` + `.runtime.json` + `tasks_meta.json`）已**复制**到 `backend/logs/opensplat/`（物理副本，旧目录暂保留作核对期安全网）
  - 代码全部改走 `settings.OPENSLAT_LOGS_DIR`：`config.py`/`task_store.py`/`generation.py`/`experimental.py` 读写一致，列表读取/写入均指向新目录，无查不到/写不进问题（已 py_compile + 运行时导入验证）
  - `experimental.py` 读日志保留对旧目录 `models/opensplat/_logs/` 的 `alt` 回退；删除操作（metrics/batch-delete）同时清理新旧两目录日志，过渡期无遗漏
  - **核对期**：运行一两天确认 `backend/logs/opensplat/` 正常收录新日志后，再废弃 `models/opensplat/_logs/`（届时加 `DEPRECATED.txt`，新代码绝不写入旧目录）

### 6.6 测试相关目录规范（2026-08-10）
- `tests/` = 唯一测试入口：含 `scan_hardcoded_urls*.py`（审计）+ `tests/artifacts/`（Playwright 截图/探测脚本+产物，原根 `artifacts/` 已并入并修正 `__dirname` 路径）
- `backend/tests/` = pytest 单元测试（`test_auth/test_health/test_models_api` 等），**与 `scripts/` 不同源，不合并**（pytest 需贴近 backend 源码）
- `scripts/` = 手工运维/验证脚本大杂烩（build-lod/check-/verify-/screenshot-），保留根 `scripts/`，内部已自解释分类
- `backend-node-bak/`、`uploads/`（根空壳）已迁 `oldFile/`（待手动删除）
- `previews/`（根）= `/static/previews/` 真源，前端实时引用，**保留**

---

## 七、地址 / IP 动态化规范（2026-08-10 晚，审查落地）

### 审查结论：本系统地址已全部 env 可配，无需大改
对前后端全量扫描（`tests/scan_hardcoded_urls.py` / `scan_hardcoded_urls_backend.py`）后分类：

| 类别 | 示例 | 处置 |
|:---|:---|:---|
| 第三方 SaaS / 文档 | AI 服务（阿里云/DeepSeek）、github、arxiv、apache license、cdn.jsdelivr、draco 解码器 | 正常，IP 变动不影响本系统 |
| 外部示例资源 | picsum / superspl.at / sparkjs / unpkg 示例模型 | 正常，非本系统地址 |
| 前端 API 地址 | `apiConfig.ts` 已动态发现（localStorage > env > 同域代理）+ 探活 + 环境感知 | ✅ 已规范 |
| 后端内部服务地址 | `TRELLIS2_DOCKER_URL`/`NODE_SERVICE_URL`/`MINIO_ENDPOINT` 等 | ✅ 均为 pydantic 字段，支持 env 覆盖，localhost 仅默认值 |
| CORS 白名单 | `CORS_ORIGINS` 默认 localhost 系列 | ✅ pydantic 字段，支持 env 覆盖 |
| 硬编码文案 | 编辑器 loadError 含 `http://localhost:8000` | ⚠️ 已改为中性提示（无 IP） |

### 本次落地修改（默认值不变，仅增加可配置性，零风险）
1. **`config.py` 新增 `FRONTEND_URL`**（默认 `http://localhost:5173`，env `FRONTEND_URL` 可配）→ 后端返回的 admin 地址不再写死。
2. **`config.py` 新增 `CORS_EXTRA_ORIGINS`**（env 逗号分隔）→ 生产在默认白名单基础上追加来源，**不破坏开发默认值**。
3. **`main.py`**：`admin_frontend` 改用 `settings.FRONTEND_URL`；CORS `allow_origins` 合并默认+追加来源。
4. **前端 `apiConfig.ts`**：兜底端口 `:8000` 改为读 `import.meta.env.VITE_API_PORT`（默认 8000）→ 后端端口也可配。
5. **前端错误文案**（en-US/zh-CN/SuperSplatPage ×3 处）：`http://localhost:8000` → 中性提示「请确保后端服务已启动且网络可达」。

### 生产环境必配 env 清单（IP/域名变动时只需改 env，不动代码）
```bash
# 后端（config.py pydantic-settings 自动读取）
FRONTEND_URL=https://app.your-domain.com
CORS_ORIGINS=https://app.your-domain.com,https://www.your-domain.com   # 或
CORS_EXTRA_ORIGINS=https://app.your-domain.com                        # 追加到默认白名单
TRELLIS2_DOCKER_URL=http://<docker-host>:7860
NODE_SERVICE_URL=http://<node-host>:3001
MINIO_ENDPOINT=http://<minio-host>:9000
# 前端（.env.production）
VITE_API_BASE_URL=https://api.your-domain.com
VITE_API_PORT=8000          # 若后端端口非 8000
VITE_WS_URL=wss://api.your-domain.com/ws
```
> 前端 `applyServerEndpoint()` 还会在启动时向后端 `/api/v1/settings/service-endpoints/public` 拉取 `api_base_url` 动态应用（带探活 + 环境感知），因此即便 env 配错，也有后端权威下发兜底。

### 自检清单（地址/IP 相关）
- [ ] 新增本系统地址 → 是否走 env 可配（pydantic 字段 / import.meta.env）？禁止写死 IP
- [ ] CORS 是否覆盖生产域名？（用 CORS_ORIGINS 或 CORS_EXTRA_ORIGINS 覆盖）
- [ ] 前端 fetch → 是否统一走 `buildApiUrl` / `getModelBase`？（禁止直接拼 `http://IP`）
- [ ] 错误提示文案 → 是否不含具体 IP？（避免生产误导）
- [ ] 内部服务（Docker/Node/MinIO）→ 是否 localhost 仅默认值、生产靠 env？


---

## 八、相关文件
- `backend/app/config.py`：路径配置源头
- `backend/app/main.py:288-329`：静态映射总表（已固化注释）
- `backend/app/api/v1/generation.py:47`：`OPENSLAT_DIR` 定义（v2.5 路径统一）
- `vendors/openSplat/train_pipeline.py`：训练脚本，输出到 `--output_dir`（由后端传 `OPENSLAT_DIR`）
- `backend/models/opensplat/DEPRECATED.txt`：废弃目录说明

---

## 九、🔴 闭坑点（本案踩过的真实雷，后续项目一律规避）

> 这些坑**不局限于本仓库**，是"多服务 + 多目录 + 静态映射"类项目的通病。其他项目直接套用本节。

### 9.1 坑 1：相对路径 vs 绝对路径混用，数错层级
- **现象**：`backend/models/opensplat/` 与 `models/opensplat/` 两套产物共存，续训读不到上轮 PLY。
- **根因**：老代码用 `./models/opensplat`（相对 backend 启动目录），新代码用 `parents[N]/models/opensplat`（相对文件），两套解析点不同。
- **铁律**：**禁止**任何形式的 `./xxx`、`parents[N]` 散落硬编码。所有路径一律走 `config.py` 集中常量（`PROJECT_ROOT`/`MODELS_DIR`/`OPENSLAT_DIR`/`LOGS_DIR` 等），`settings.xxx` 引用。

### 9.2 坑 2：终态库与中间产物/权重目录职能混淆
- **现象**：把 AI 生成的终态模型写进 `backend/models/`（权重目录），或把 SAM2 权重误删（当业务模型清理）。
- **根因**：两个 `models/` 目录职能不同却同名，无强制约束。
- **铁律**：
  - `web3D/models/` = 业务模型**终态库唯一真源**（opensplat/generated/converted/supersplat）。
  - `backend/models/` = **仅 AI 推理权重**（如 segment-anything-2），**禁止**写入业务模型资源。
  - `backend/uploads/` = **临时/中间产物**，非终态，定期可清。

### 9.3 坑 3：静态映射 URL 与磁盘目录对不上
- **现象**：前端 `<img src="/static-models/opensplat/x.ply">` 404，但文件明明在 `backend/models/opensplat/`。
- **根因**：`/static-models` 实际映射到 `web3D/models/`（项目根），不是 `backend/models/`。
- **铁律**：静态映射表（`main.py`）是唯一权威，任何"URL 前缀 → 磁盘目录"关系必须在 `main.py` 顶部固化注释 + `config.py` 常量；**禁止**在业务代码里另起一套映射推断。

### 9.4 坑 4：地址/IP 写死，部署即坏
- **现象**：前端写死 `http://192.168.x.x:8000`，换机器/上云全部连不上；错误提示含具体 IP 误导运维。
- **铁律**：本系统地址全部 env 可配（pydantic 字段 / `import.meta.env`）；前端 fetch 一律 `buildApiUrl` / `getModelBase`；错误文案中性，不含 IP。详见第七节。

### 9.5 坑 5：测试脚本/数据污染根目录或 backend 根
- **现象**：根目录出现 `nul`、`_tmp.json`、`*_test.db`，Git 提交后污染仓库。
- **根因**：临时验证脚本随手建在根目录。
- **铁律**：测试脚本 → `tests/`；测试数据 → `tests/data/`；运行库 → `backend/database/`；日志 → `backend/logs/`。根目录只放白名单文件（见根目录规范）。结束对话前扫描根目录清理违规文件。

### 9.6 坑 6：日志写进多个根目录位置
- **现象**：`backend/uvicorn.log`、`backend-node/service.log`、根 `web3d.log` 散落，查日志要翻多处。
- **铁律**：日志唯一真源 = `backend/logs/`（含 `uvicorn.log` / `node-service.log` / `opensplat/{uid}.log`）。新代码引用 `settings.LOGS_DIR`，禁止在模块根写 `.log`。

### 9.7 通用防错清单（粘贴到任何"涉及路径"的 PR 模板）
- [ ] 有没有 `./xxx`、`parents[N]`、`/data/xxx` 等相对/容器暗示路径？（必须改用 `settings.xxx`）
- [ ] 写业务模型 → 是否进 `web3D/models/`（非 `backend/models/`）？
- [ ] 静态资源 URL 前缀 → 是否与 `main.py` 映射表一致？（不另起映射）
- [ ] 新增本系统地址 → 是否 env 可配、前端走 `buildApiUrl`？（无写死 IP）
- [ ] 测试脚本/数据 → 是否在 `tests/`（非根目录）？
- [ ] 日志 → 是否写 `backend/logs/`（非模块根 `.log`）？
- [ ] 三页签等任何 UI 路径展示 → 是否引用本规范常量真源（非硬编码）？

---

## 十、跨项目迁移指引（让规范能被复用，而非一次性记录）

本规范抽象为 3 条可在任意项目落地的"路径治理铁律"：

1. **单一真源 + 集中常量**：每个资源类别（模型/上传/日志/权重）只有**一个**权威目录；所有路径从配置中心常量派生，禁止散落相对路径或 `parents[N]`。
2. **职能分层**：终态库 / 中间产物 / 推理权重 / 运行日志 四类目录严格分开，同名目录（如两个 `models/`）必须靠"所在位置 + 注释 + 常量名"明确区分职能。
3. **映射即契约**：URL 前缀 ↔ 磁盘目录 的映射关系集中在网关/启动文件一处固化，业务代码不得自行推断。

> 其他项目可直接复制本文件，将目录名替换为自身结构，铁律框架不变。配套审计脚本：`tests/scan_hardcoded_urls.py`（前端）、`tests/scan_hardcoded_urls_backend.py`（后端）。

---

## 十一、项目目录管理三页签设计规范（衍生模块，2026-08-10 补充）

> **位置**：后台「模板管理」(`/admin/templates/nav-menus`) → 项目目录管理页签 → 三个子页签
> ⚠️ **本模块是"资源路径规范"的衍生消费方**，其内部所有路径展示必须引用本规范前八节（第二/三/四/六节）定义的常量真源，禁止散落相对路径。路径本身的正确性以本规范前八节为准。
> **借鉴文档**：
> - `项目目录管理功能设计方案-v1.0.md`（模块一/二/三总体框架、DirectoryNode 元数据、重要性分级）
> - `组件依赖管理功能设计方案-v1.0.md`（`component_dependencies` 字段：module_code/menu_route/importance/source_url；详情抽屉；整合入模块二）
> **目标**：三个页签必须丰富体现——菜单模块、项目目录、前后端实现功能、技术、引擎、组件、封装技术。

### 7.1 统一字段体系（三页签共享 · 数据字典）

所有页签的数据对象均包含以下维度，**禁止只显示「名称+路径」**。每个维度都定义了「字段名 / 类型 / 含义 / 来源 / 取值示例」，作为后续实现的强契约。

#### 7.1.1 维度总表

| 维度 | 字段 | 类型 | 说明 | 借鉴来源 | 取值示例 |
|:---|:---|:---|:---|:---|:---|
| 项目目录 | `path` | string | 相对项目根的目录路径 | 目录管理方案 | `backend/app/` |
| 项目目录 | `size` | string | 人类可读体积 | 目录管理方案 | `180 MB` |
| 项目目录 | `sizeMB` | number | 机器可读体积（打包计算用） | 目录管理方案 | `184.3` |
| 项目目录 | `fileCount` | number | 文件数（含子目录） | 目录管理方案 | `4273` |
| 项目目录 | `containsModels` | boolean | 是否含大模型文件 | 目录管理方案 | `true` |
| 重要性 | `importance` | enum | 四色分级，**打包排除唯一依据** | 目录管理方案 | `must`/`should`/`optional`/`danger` |
| 重要性 | `importanceScore` | number(0-100) | 重要性评分（详情面板进度条） | 目录管理方案 | `90`/`70`/`40`/`0` |
| 菜单模块 | `menuRoute` | string | 关联前端路由 | 组件依赖方案 | `/admin/opensplat` |
| 菜单模块 | `moduleName` | string | 功能模块中文名 | 组件依赖方案 | `OpenSplat 训练管理` |
| 菜单模块 | `moduleCode` | string | 模块唯一码（联动定位键） | 组件依赖方案 | `opensplat_training` |
| 前端功能 | `componentFile` | string | 实现该目录的核心组件文件 | registry | `OpenSplatManagePage.tsx` |
| 前端功能 | `componentKey` | string | 组件注册表 Key（react.lazy） | registry | `OpenSplatManage` |
| 前端功能 | `lazyLoaded` | boolean | 是否懒加载 | registry | `true` |
| 前端功能 | `subComponents` | string[] | 子组件清单 | 组件依赖方案 | `[OpenSplatPage, OpenSplatModels, OpenSplatLogs]` |
| 后端功能 | `apiEndpoint` | string[] | 后端 REST API 路径 | 组件依赖方案 | `[/api/v1/experimental/task/{uid}/resume]` |
| 后端功能 | `apiCount` | number | 后端 API 数量 | 组件依赖方案 | `18` |
| 技术栈 | `techStack` | string[] | 前后端技术标签 | 目录管理方案 | `[Python, FastAPI, React, TypeScript]` |
| 引擎 | `engine` | string | 渲染/训练引擎 | 组件依赖方案 | `OpenSplat (C++/CUDA)` |
| 引擎 | `engineVersion` | string | 引擎版本 | 组件依赖方案 | `cpu` |
| 组件 | `dependencies` | string[] | 外部依赖包（npm+python+docker） | 组件依赖方案 | `[three, @react-three/fiber, torch]` |
| 封装技术 | `packaging` | string[] | 封装/运行技术 | 目录管理方案 | `[Docker, subprocess, Popen重定向, WebSocket]` |
| 来源 | `sourceUrl` | string | 开源来源/原仓库 | 组件依赖方案 | `https://github.com/...` |
| 来源 | `mirrorUrl` | string | 国内镜像（见 china-mirrors.mdc） | 目录依赖方案 | `https://mirrors.tuna.edu.cn/...` |
| 描述 | `description` | string | 作用描述 | 目录管理方案 | `Python 后端服务，提供 18 个 REST API` |

#### 7.1.2 重要性四色语义（铁律，打包唯一依据）

| 级别 | 颜色 | 含义 | 打包动作 | 典型目录 |
|:---|:---|:---|:---|:---|
| `must` | 绿 `#16a34a` | 必须备份/必须打包 | **纳入** | `backend/app/`、`src/web-frontend/src/`、`configs/`、`docs/` |
| `should` | 蓝 `#2563eb` | 建议备份 | **纳入**（除非自定义排除） | `scripts/`、`backend/tests/`、`miniprogram/` |
| `optional` | 黄 `#ca8a04` | 可重建/缓存 | **默认排除**（可勾选纳入） | `previews/`、`uploads/`、`oldfile/` |
| `danger` | 红 `#dc2626` | 必须排除（大体积/可重建） | **永远排除** | `.venv312/`、`node_modules/`、`models/`、`vendors/` |

> ⚠️ 任何目录必须且只能落在一个级别；打包引擎以 `importance` 字段为准，不读取目录名猜测。

#### 7.1.3 三页签字段分工（避免重复、各司其职）

| 页签 | 主展示字段 | 联动目标 |
|:---|:---|:---|
| 目录明细 | path/size/fileCount/importance/techStack/engine/packaging/description + 关联 menuRoute/moduleName | → 路由组件、→ 打包规则 |
| 路由组件映射 | menuRoute/componentFile/componentKey/lazyLoaded/apiEndpoint/apiCount/subComponents/dependencies/sourceUrl | → 目录明细（按 path 定位） |
| 打包管理 | importance 分级（must/should/optional/danger）+ 规则预览 + 打包历史 + 依赖清单导出 | → 目录明细（按 path 高亮） |

### 7.2 页签一：目录明细（DirectoryDetailPanel）

**布局**（左侧树 + 右侧详情面板，沿用现有 DirectoryManagementPanel 结构）：

```
┌──────────────────────────────────────────────────────────────┐
│  [🔄 扫描磁盘] [搜索目录...]                         统计卡片行  │
├──────────────┬───────────────────────────────────────────────┤
│ 📂 目录树    │  📁 backend/app/                  [必须备份] ✅  │
│ [搜索...]    │  ───────────────────────────────────────────  │
│ ▼ backend/   │  大小:     180 MB    文件数: 4273              │
│   🟢 app/    │  占比:     4.3%  ████████░░░░░░░               │
│   🔴 models/ │  重要性:   88/100 ██████████████████░          │
│   🟢 logs/   │                                              │
│ ▼ src/       │  ── 菜单模块 ──                                │
│   🟢 web-... │  关联路由: /admin/opensplat                    │
│   🟢 supers..│  功能模块: OpenSplat 训练管理                  │
│              │  ── 技术栈 ──                                  │
│              │  [Python] [FastAPI] [React] [TypeScript]      │
│              │  ── 引擎/封装 ──                                │
│              │  引擎: OpenSplat (C++/CUDA)                   │
│              │  封装: [Docker] [subprocess] [Popen重定向]     │
│              │  ── 功能描述 ──                                │
│              │  Python 后端服务，提供 18 个 REST API          │
│              │  [📋 复制路径] [🔗 看路由组件] [📦 看打包规则] │
└──────────────┴───────────────────────────────────────────────┘
```

**展示字段明细（强契约，缺字段即不达标）**：

| 区块 | 展示字段 | 数据源字段 | 说明 |
|:---|:---|:---|:---|
| 基础 | 目录路径 / 体积 / 文件数 / 占比条 | `path`/`size`/`fileCount`/`sizeMB` | 占比相对项目根总体积 |
| 基础 | 重要性评分条（四色） | `importance`/`importanceScore` | 88/100 式进度条，颜色按 7.1.2 |
| 菜单模块 | 关联路由 / 功能模块名 | `menuRoute`/`moduleName` | 点跳转页签二 |
| 前端实现 | 核心组件文件 / 子组件清单 | `componentFile`/`subComponents` | 列出 .tsx 文件名 |
| 后端实现 | 后端 API 路径（前 3 条预览 + 展开全部） | `apiEndpoint`/`apiCount` | 显示数量徽标 `18` |
| 技术 | 技术栈标签组 | `techStack` | `[Python][FastAPI][React][TS]` |
| 引擎 | 渲染/训练引擎 + 版本 | `engine`/`engineVersion` | `OpenSplat (C++/CUDA) / cpu` |
| 组件 | 外部依赖包（npm+python+docker） | `dependencies` | 可展开 `torch, three...` |
| 封装技术 | 封装/运行技术标签 | `packaging` | `[Docker][subprocess][WebSocket]` |
| 描述 | 作用描述 | `description` | 一句话说明 |
| 来源 | 开源来源 / 国内镜像 | `sourceUrl`/`mirrorUrl` | 外链按钮 |

**字段要求**：
- 树节点：名称 + 重要性色条 + 大小标签
- 详情面板：必须覆盖上表全部区块（菜单模块 / 前端实现 / 后端实现 / 技术 / 引擎 / 组件 / 封装技术 七类信息缺一不可）
- 联动：点「看路由组件」跳页签二并定位该目录关联的组件；点「看打包规则」跳页签三

### 7.3 页签二：路由组件映射（RouteMappingPanel）

**整合组件依赖方案**：表格 + 详情抽屉，字段全部丰富化。

**主表格列**：
```
| 路由路径 | 组件名 | 功能模块 | 技术栈 | 引擎 | 懒加载 | 关联目录 | 操作 |
```

**详情抽屉字段**（借鉴组件依赖方案 `component_dependencies` 表）：
```
┌─ 路由组件详情: /admin/opensplat ──────────────────┐ ✕
│                                                  │
│ 基础信息                                         │
│ ├── 路由: /admin/opensplat                       │
│ ├── 组件: OpenSplatManagePage.tsx                │
│ ├── 组件Key: OpenSplatManage                     │
│ ├── 懒加载: ✅ React.lazy                         │
│ └── 功能模块: OpenSplat 3D高斯生成训练            │
│                                                  │
│ 菜单模块关联                                     │
│ ├── moduleCode: opensplat_training               │
│ ├── moduleName: OpenSplat 训练管理               │
│ └── 菜单路由: /admin/opensplat                   │
│                                                  │
│ 技术栈                                           │
│ ├── 前端: React 18 + TypeScript + Vite + AntD    │
│ ├── 后端: Python + FastAPI + GORM(可选)          │
│ └── 状态: Zustand                               │
│                                                  │
│ 引擎与封装技术                                   │
│ ├── 渲染引擎: Three.js / WebGL                   │
│ ├── 训练引擎: OpenSplat (Docker CPU)             │
│ ├── 封装技术: [Docker] [subprocess] [Popen重定向]│
│ └── 通信: WebSocket (进度轮询)                   │
│                                                  │
│ 后端 API 依赖                                    │
│ ├── POST /api/v1/experimental/task/{uid}/resume │
│ ├── GET  /api/v1/experimental/tasks             │
│ └── GET  /api/v1/experimental/task/{uid}/log    │
│                                                  │
│ 子组件清单                                       │
│ ├── OpenSplatPage.tsx (3D高斯生成)               │
│ ├── OpenSplatModels.tsx (模型列表)               │
│ └── OpenSplatLogs.tsx (模型日志)                 │
│                                                  │
│ 外部依赖包                                       │
│ ├── python: torch, colmap, pillow               │
│ ├── npm: three, @react-three/fiber, antd        │
│ └── docker: opensplat:cpu                        │
│                                                  │
│ 项目目录关联                                     │
│ ├── 源码: src/web-frontend/src/admin/modules/opensplat/ │
│ ├── 后端: backend/app/api/v1/experimental.py    │
│ ├── 产物: models/opensplat/                      │
│ └── 日志: backend/logs/opensplat/ ← OPENSLAT_LOGS_DIR │
│                                                  │
│ 来源/镜像                                        │
│ ├── source_url: https://github.com/...          │
│ └── mirror_url: 国内镜像 (见 china-mirrors.mdc)  │
└──────────────────────────────────────────────────┘
```

**数据来源**：`src/web-frontend/src/core/menu/registry.ts`（componentKeyToRoute 映射）+ 后端 API 扫描。

### 7.4 页签三：打包管理（PackManagerPanel）· 一键打包完整设计

#### 7.4.1 布局（快捷操作 + 打包历史 + 规则预览）

```
┌──────────────────────────────────────────────────────────────┐
│  [🚀 一键打包(默认规则)] [⚙️ 自定义打包] [📋 导出依赖清单]     │
├──────────────┬───────────────────────────────────────────────┤
│ 打包历史      │ 规则预览（包含/排除）                          │
│ ┌──────────┐ │  ── 必包含（must）──                           │
│ │ 时间     │ │  backend/app/  [Python][FastAPI]              │
│ │ 名称     │ │  src/web-frontend/src/ [React][TS]            │
│ │ 大小     │ │  configs/ [配置]                              │
│ │ 状态     │ │  docs/ [文档]                                │
│ │ 操作     │ │  ── 必排除（danger）──                        │
│ └──────────┘ │  .venv312/ [虚拟环境-可重建]                  │
│              │  node_modules/ [依赖包-可重建]                │
│              │  models/ [大模型-超体积]                      │
│              │  vendors/ [源码学习-纯参考]                   │
│              │  ── 引擎/封装技术标注 ──                       │
│              │  打包脚本: PowerShell + 7z                    │
│              │  封装: [compress] [exclude-rules] [manifest]  │
│              │  依赖清单: 整合 component_dependencies 导出    │
└──────────────┴───────────────────────────────────────────────┘
```

#### 7.4.2 一键打包规则引擎（铁律，后端执行）

**默认规则（"🚀 一键打包(默认规则)"按钮直接触发，无需配置）**：

| 动作 | 依据 | 具体清单 |
|:---|:---|:---|
| **必包含** `must` | `importance == must` | `backend/app/`、`backend/app.py`、`backend/config.py`、`src/web-frontend/src/`、`src/web-frontend/package.json`、`configs/`、`docs/`、`scripts/`、`README*.md`、`LICENSE`、`.gitignore`、`.env.example` |
| **包含** `should` | `importance == should` | `backend/tests/`、`scripts/`、`miniprogram/`、`backend-node/`（如存在） |
| **默认排除** `optional` | `importance == optional` | `previews/`、`uploads/`、`backend/uploads/generation/`、`oldfile/`（可勾选纳入） |
| **永远排除** `danger` | `importance == danger` | `.venv312/`、`node_modules/`、`models/`（含 `models/opensplat/` 等超大产物）、`vendors/`（纯参考）、`backend/database/*.db`（运行库）、`backend/logs/`（运行日志）、`.codebuddy/` 内的临时产物、`.git/`、`__pycache__/`、`*.pyc`、`dist/`、`coverage/` |

> ⚠️ 排除 `models/` 是因为其含 OpenSplat 产物（82 PLY+39 log，GB 级）；客户部署时模型资源单独传输或云端拉取，不进打包。
> ⚠️ 排除 `backend/database/*.db` 与 `backend/logs/` 是运行态数据，非源码；如需交付演示库由「自定义打包」单独勾选。

#### 7.4.3 后端 API 契约（实现页签三必须提供）

| 方法 | 路径 | 入参 | 出参 | 说明 |
|:---|:---|:---|:---|:---|
| `POST` | `/api/v1/project/pack` | `{ mode: "default"\|"custom", includePaths?: string[], excludePaths?: string[], withManifest?: boolean }` | `{ jobId, status: "running" }` | 触发打包，异步任务 |
| `GET` | `/api/v1/project/pack/{jobId}/status` | — | `{ jobId, status: "running"\|"done"\|"failed", progress, outputFile?, sizeMB?, error? }` | 轮询进度 |
| `GET` | `/api/v1/project/pack/history` | `?limit=20` | `{ items: [{ id, createdAt, name, sizeMB, status, fileUrl }] }` | 打包历史列表 |
| `GET` | `/api/v1/project/pack/rules` | — | `{ must: string[], should: string[], optional: string[], danger: string[] }` | 规则预览数据源（前端按分级渲染） |
| `GET` | `/api/v1/project/pack/{jobId}/download` | — | `application/zip` 流 | 下载打包产物 |
| `GET` | `/api/v1/project/pack/manifest/{jobId}` | — | `application/json` | 导出部署依赖清单（manifest.json） |
| `POST` | `/api/v1/project/pack/export-deps` | — | `application/json` 流 | 直接导出 `component_dependencies` 全量依赖清单 |

**状态机**：`pending → running → (done \| failed)`，前端轮询 `status` 接口刷新进度条；完成后「下载」按钮激活。

#### 7.4.4 打包产物格式（manifest.json 结构）

每个一键打包产物根目录附带 `manifest.json`，供客户服务器校验与依赖复装：

```json
{
  "project": "web3D",
  "version": "2.1.0",
  "packedAt": "2026-08-10T14:30:00+08:00",
  "mode": "default",
  "totalSizeMB": 184.3,
  "rules": { "must": [...], "should": [...], "optional": [...], "danger": [...] },
  "dependencies": {
    "python": ["fastapi==0.110", "torch==2.2", "colmap"],
    "npm": ["react@18", "three", "@react-three/fiber", "antd@5"],
    "docker": ["opensplat:cpu"],
    "mirror": "见 china-mirrors.mdc（国内源）"
  },
  "modules": [
    {
      "moduleCode": "opensplat_training",
      "moduleName": "OpenSplat 训练管理",
      "menuRoute": "/admin/opensplat",
      "paths": ["src/web-frontend/src/admin/modules/opensplat/", "backend/app/api/v1/experimental.py"],
      "techStack": ["Python", "FastAPI", "React", "TypeScript"],
      "engine": "OpenSplat (C++/CUDA)",
      "packaging": ["Docker", "subprocess", "Popen重定向"]
    }
  ],
  "rebuildNotes": "node_modules/.venv312/models 已排除，目标机执行 npm i / pip install -r requirements.txt / 拉取模型资源"
}
```

#### 7.4.5 自定义打包（⚙️ 自定义打包）

- 打开抽屉：展示 `importance` 分级勾选树（默认 must/should 勾选、optional/danger 不勾）
- 允许手动追加 `includePaths` / `excludePaths`（覆盖默认分级）
- 提交 → `POST /project/pack` 带 `mode: "custom"`
- 导出依赖清单：调 `POST /project/pack/export-deps`，生成供客户迁移的 `dependencies.json`

#### 7.4.6 字段要求（实现验收标准）

- **一键打包按钮**：点即触发默认规则，无需二次配置；触发后显示进度条 + 历史新增一条
- **打包历史表格**：时间/名称/大小/状态/下载/依赖清单导出（六列齐全）
- **规则预览**：按 `importance` 四色分级展示包含/排除目录，每目录标注技术栈标签
- **状态轮询**：`running` 期间禁用重复触发，`done` 后激活下载
- **依赖清单导出**：联动组件依赖方案 `component_dependencies`，一键导出 `manifest.json` / `dependencies.json`

### 7.5 三页签联动规范

```
目录明细 → 点「看路由组件」→ 路由组件映射（按 moduleCode 定位）
目录明细 → 点「看打包规则」→ 打包管理（按 path 高亮）
路由组件映射 → 点「项目目录」→ 目录明细（按 path 定位）
打包管理 → 点「目录明细」→ 目录明细（按 path 定位）
```

### 7.6 与资源路径规范的关系（铁律）

三个页签中**所有路径展示**必须引用本规范定义的常量真源，禁止散落相对路径：

| 页签展示路径 | 真源常量 | 本规范章节 |
|:---|:---|:---|
| 模型产物目录 | `OPENSLAT_DIR` = `models/opensplat/` | 二/三 |
| 日志目录 | `OPENSLAT_LOGS_DIR` = `backend/logs/opensplat/` | 六.5 |
| AI 权重 | `backend/models/segment-anything-2/` | 三.1 |
| 上传临时 | `UPLOAD_DIR` = `backend/uploads/` | 二/三.3 |
| 前端源码 | `src/web-frontend/src/` | 二（树节点） |
| 静态映射 | `/static-models` → `models/` | 四/五 |

**自检**：三页签任何路径文本若硬编码 `./models`、`backend/models/opensplat/`、`/data` 等，均为违规（见第五节清单）。

### 7.7 借鉴点落地清单

| 来源文档 | 借鉴内容 | 落地页签 |
|:---|:---|:---|
| 目录管理方案 | DirectoryNode.techStack / importance 四色 | 页签一（树色条+技术栈）、页签三（规则分级） |
| 目录管理方案 | 目录元数据（source/description/tags） | 页签一详情面板 |
| 组件依赖方案 | component_dependencies 全字段（module_code/menu_route/importance/source_url/size_mb） | 页签二详情抽屉 |
| 组件依赖方案 | 详情抽屉（基本信息/安装信息/模块归属/健康状态） | 页签二统一布局 |
| 组件依赖方案 | 统计卡片（总计/已装/核心/总大小） | 三页签顶部统计 |
| 目录管理方案 | 一键打包规则（must/should/optional/danger 分级排除） | 页签三规则引擎（7.4.2） |
| 目录管理方案 | 打包脚本 PowerShell+7z / 依赖清单导出 | 页签三封装技术标注 |
| 资源路径规范 | OPENSLAT_LOGS_DIR / OPENSLAT_DIR 单一真源 | 三页签路径展示铁律 |

### 7.8 实现就绪度检查表（填充信息时的验收基线）

后续把相应信息填充完善时，逐项对照勾选：

**页签一 · 展示信息达标线**
- [ ] 目录树节点显示「名称 + 重要性色条 + 大小标签」
- [ ] 详情面板含 7 类信息：菜单模块 / 前端实现 / 后端实现 / 技术 / 引擎 / 组件 / 封装技术
- [ ] 详情面板含 `importanceScore` 四色评分条
- [ ] 点「看路由组件」→ 跳转页签二并按 `moduleCode` 定位
- [ ] 点「看打包规则」→ 跳转页签三并按 `path` 高亮

**页签二 · 展示信息达标线**
- [ ] 主表格 7 列齐全（路由/组件/模块/技术栈/引擎/懒加载/关联目录）
- [ ] 详情抽屉覆盖：基础/菜单模块/技术栈/引擎封装/后端API/子组件/外部依赖/目录关联/来源镜像
- [ ] 数据源来自 `registry.ts` + 后端扫描（非硬编码）

**页签三 · 一键打包达标线**
- [ ] `🚀 一键打包(默认规则)` 按钮可直接触发，无需二次配置
- [ ] 后端 `POST /api/v1/project/pack` 实现默认规则引擎（7.4.2 四级清单）
- [ ] 打包历史表格六列齐全（时间/名称/大小/状态/下载/依赖清单导出）
- [ ] 规则预览按 `importance` 四色分级渲染
- [ ] 产物附带 `manifest.json`（7.4.4 结构）
- [ ] 状态轮询 `running → done`，完成后激活下载
- [ ] `📋 导出依赖清单` 联动 `component_dependencies` 导出

---

## 八、实施参考（三页签前端 + 后端文件）

### 8.1 前端文件
- `src/web-frontend/src/admin/modules/template/AdminMenuManagement.tsx`
  - `DirectoryManagementPanel`（现有）→ 升级为三页签 Tabs 容器
  - 页签一 `DirectoryDetailPanel`：增强现有目录树+详情（按 7.2 字段明细）
  - 页签二 `RouteMappingPanel`：新建（整合组件依赖方案）
  - 页签三 `PackManagerPanel`：新建（按 7.4 一键打包设计）
- `src/web-frontend/src/core/menu/registry.ts`：路由→组件映射数据源（页签二）

### 8.2 后端文件（待建）
- `backend/app/api/v1/project.py`：提供 7.4.3 全部端点
  - `POST /project/pack`（一键打包，调用 `scripts/backup-project.ps1` 或内置 7z 规则）
  - `GET /project/pack/{jobId}/status`（轮询）
  - `GET /project/pack/history`
  - `GET /project/pack/rules`（返回四级清单供预览）
  - `GET /project/pack/{jobId}/download`
  - `GET /project/pack/manifest/{jobId}`
  - `POST /project/pack/export-deps`
- `backend/app/services/project_packer.py`（待建）：规则引擎实现（读 `importance` 分级 + 7z 压缩 + manifest 生成）

### 8.3 现有可复用资产
- `scripts/backup-project.bat` / `backup-project.ps1`：已有排除规则（models/logs/node_modules 等），一键打包可复用其排除逻辑
- 资源路径常量（`config.py` 的 `OPENSLAT_DIR` 等）：页签路径展示真源

---

## 九、🔧 规则引用契约（供 `.codebuddy/rules/` / PR 模板自动触发对照）

> 本节定义**机器/规则可引用的固定锚点**，让"涉及路径的改动"自动触发对照检查。
> 本文档防错清单的权威锚点 = **`## 九、🔴 闭坑点` 的 `### 9.7 通用防错清单`**（9.7.1 ~ 9.7.7）。

### 9.1 触发条件（满足任一即触发本规范对照）
- 改动涉及：`config.py` / `main.py` / `generation.py` / `experimental.py` / `model_convert.py` / `media.py` 中的路径常量或 `parents[N]` 上溯；
- 改动涉及：`web3D/models/` / `backend/models/` / `backend/uploads/` / `backend/logs/` / `previews/` 任一目录的读写；
- 改动涉及：静态映射（`main.py` 的 `/static-models` / `/supersplat-models` / `/app` / `/generation-models`）新增或调整；
- 改动涉及：前端 `buildApiUrl` / `getModelBase` 之外的地址拼接，或新增本系统 IP/域名；
- 改动涉及：测试脚本/数据落点（根目录 / `tests/` / `tests/data/`）；
- PR 描述含关键词：`路径` `目录` `models/` `uploads/` `logs/` `映射` `IP` `config.py`。

### 9.2 对照检查入口（规则文件直接引用此清单）
规则文件应要求 Agent 在改动前/后逐项核对 **9.7 通用防错清单**：
- 9.7.1 有没有 `./xxx`、`parents[N]`、`/data/xxx` 等相对/容器暗示路径？（必须改用 `settings.xxx`）
- 9.7.2 写业务模型 → 是否进 `web3D/models/`（非 `backend/models/`）？
- 9.7.3 静态资源 URL 前缀 → 是否与 `main.py` 映射表一致？（不另起映射）
- 9.7.4 新增本系统地址 → 是否 env 可配、前端走 `buildApiUrl`？（无写死 IP）
- 9.7.5 测试脚本/数据 → 是否在 `tests/`（非根目录）？
- 9.7.6 日志 → 是否写 `backend/logs/`（非模块根 `.log`）？
- 9.7.7 三页签等任何 UI 路径展示 → 是否引用本规范常量真源（非硬编码）？

### 9.3 引用格式约定（后续建规则文件时照此写）
```markdown
# .codebuddy/rules/xxx.mdc 中应包含的引用块
涉及"路径"改动时，先读 `docs/04-开发文档/OK-资源路径规范-v1.0.md`
第九节 → 锚点 `### 9.7 通用防错清单`，逐项核对 9.7.1~9.7.7，
未全部勾选不得提交/收尾。
```

### 9.4 防错清单版本戳
- 当前清单版本：v1.1（含 9.7.1~9.7.7）
- 任何对清单条目的增删，必须同步更新本锚点编号与 9.2 列项，保持"文档清单 = 规则引用源"单一真源。
- 配套审计脚本（规则文件应触发运行）：`tests/scan_hardcoded_urls.py`（前端）、`tests/scan_hardcoded_urls_backend.py`（后端）。

