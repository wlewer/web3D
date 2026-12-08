# Web3D 平台 - 3D 模型生成与管理平台（含离线部署与数据库规范手册）

> [English](README.en.md) | 中文
>
> 适用版本：v0.3+ ｜ 最后更新：2026-11-15
> 本文档含：项目简介与商业概览（对外部分）+ **开发库 / 生产库的关系、"同步"语义、数据完整性保障、一键部署闭环、数据库规范**（对内部分），
> 避免以后再出现"找错库 / 表遗漏 / 数据缺失"的问题。

> ## 🏆 里程碑（2026-10-11）：LOD 转换 GPU 通道稳定化闭环打通
> 房子结构图（264MB/117万高斯）GPU 组装 4 连挂（DEVICE_HUNG）后一次通过：
> `13m13s · 10/10 分块 · 48.64MB · 4 档流式 LOD`。根因 = Windows TDR 掐死 k-means GPU 长计算，
> 修正 = `TdrDelay/TdrDdiDelay=20` + 重启；配套修复：sqlite 幂等记账、morton 预排序、粗档失败复用、
> 残缺产物清理、GPU 遥测。**完整闭环逻辑见
> [docs/03-技术文档/LOD转换GPU通道稳定化-闭环复盘-v1.0.md](docs/03-技术文档/LOD转换GPU通道稳定化-闭环复盘-v1.0.md)**。

---

## 📋 项目简介

Web3D 是一个全栈 3D 模型生成与管理平台，集成多种 AI 3D 生成引擎，提供从模型生成、展示、管理到官网模板引擎的一站式解决方案。支持 **图生 3D 模型**、**3D 模型画廊展示**、**后台统一管控** 等核心功能。

---

## 🎯 商业概览（价值主张）

**一句话定位**：让「任何一张图片 → 一个可交互的 3D 模型 → 一个企业 3D 官网」全链路零代码落地。

### 我们解决什么问题

| 痛点 | Web3D 方案 |
|:---|:---|
| 企业想上 3D 展示但不懂建模 | 图生 3D 一键生成，多引擎自动路由 |
| 3D 模型格式混乱无法兼容 | 多格式互转 + 流式格式渐进加载，一次上传处处可用 |
| 3D 官网开发成本高、周期长 | 官网模板引擎 + 导航菜单管理，后台拖拽配置即发布 |
| C 端用户想要沉浸式浏览 | 自适应相机 + 多种环绕模式 + 全屏预览，打开即用 |

### 目标用户（B2B2C 双轮驱动）

- **B 端**：电商平台（商品 3D 展示）、家居建材、汽车、文旅展馆、教育机构、3D 打印服务商 —— 需要「3D 内容生产 + 3D 官网搭建」的企业
- **C 端**：设计师、建模爱好者、3D 内容创作者 —— 需要「图生 3D + 在线编辑」的个人用户

### 商业价值主张

- **降本**：图生 3D 替代人工建模，成本降低 90%+
- **增效**：一键流式导出 + 自动化流水线，交付周期从天级 → 分钟级
- **差异化**：原生支持 3DGS / SOG / SPZ 等下一代格式，超前于传统 3D 平台
- **可规模化**：零代码模板引擎让「每个企业都能有自己的 3D 官网」

> 📌 完整商业路线（C 端 / B 端分阶段规划）见文末「🚀 商业路线」章节。

---

## 📸 后台界面预览（每个可见菜单一张真实截图）

> **35 个菜单页 / 11 个分组**，1440×900 实拍（admin 登录），每页配中文 + 英文功能说明，方便直接在 Gitee 上浏览功能。
> **完整目录：[后台菜单界面预览 v1.0](docs/04-开发文档/后台菜单界面预览-v1.0.md)** ｜ [English Preview](docs/04-开发文档/Admin-Menu-Preview-v1.0.md)
> 最后刷新：2026-12-08（新增 4D 模型 / 模型环绕录制 / 骨骼动态体系 / 开发经验与规范，重截全部 35 页）

| 分组 | 菜单（截图见上方文档） |
|:--|:--|
| 总览 / 模型管理 | 仪表盘、3D模型、4D模型、官网模型属性、展厅场景编排、标注编辑器、3D空间编辑 |
| 引擎 / 生成 | 引擎中心、模板库、3D生成、3D官方模型、ThreepipeEdit、SuperSplatEdit、img2threejs |
| 高斯 / 模型工具 | 本地高斯生成、视频抽帧图、模型环绕录制、骨骼动态体系、SuperSplat 抓取、模型转换格式、流式加载测试 |
| 手机端 / AI | 手机端管理、AI智能助手、API模型、执行日志、会话记忆、AI 工具 |
| 任务 / 运维 / 系统 | 定时任务、开发经验与规范、一键打包、数据库字典、平台健康、临时产物清理、导航菜单、API 密钥 |

<img src="docs/04-开发文档/assets/menu-preview/01-dashboard.png" alt="仪表盘" width="49%" /> <img src="docs/04-开发文档/assets/menu-preview/02-models.png" alt="3D 模型" width="49%" />
<img src="docs/04-开发文档/assets/menu-preview/03-web4d-assets.png" alt="4D 模型" width="49%" /> <img src="docs/04-开发文档/assets/menu-preview/30-ops.png" alt="运维管理" width="49%" />

> 界面改动后刷新截图：`node scripts/capture-menu-preview.mjs && node scripts/build-menu-preview-md.mjs`
> （逐页检查"Vite 覆盖层 / 404 / 空白 / 错误 Toast / pageerror"并标异常；表格里的业务状态文字不算故障；隐藏菜单不收录）


---

## 一、核心概念：开发库 ≠ 生产库，是「同步」不是「迁移替换」

| 环境 | 数据库 | 路径 | 用途 |
|------|--------|------|------|
| **开发环境** | SQLite | `backend/web3d.db` | 本地快速开发、写代码、改表结构。**这是最全的开发库**（35 张表）。 |
| **生产环境** | PostgreSQL | 容器 `web3d-postgres`（库名 `web3d`） | 客户部署后实际运行、持久化、高性能读写。 |

**关键认知（务必遵守，避免语义混淆）：**

1. **不是"把 SQLite 迁移走、以后不用了"**。SQLite 是「开发态」数据源，PostgreSQL 是「运行态」数据库，二者长期并存。
2. 我们把开发库里的**初始化种子数据**（账号、模型、模板、配置等）**同步（sync）**到生产库，让客户拿到的系统「开箱即用」。
3. 生产库运行后产生的**业务数据**（用户上传、训练任务、操作日志等）**只存在 PostgreSQL**，不会回写 SQLite。
4. 用户升级后端镜像后，生产库数据保留（数据卷持久化），不会被覆盖。

> ⚠️ **历史坑**：曾误用 `backend/database/web3d.db`（68KB 空壳）作为开发库，已删除。
> 唯一正确的开发库是 **`backend/web3d.db`**。

---

## 二、数据库规范（硬性要求，避免遗漏）

### 2.1 ORM 表：必须在 `models/__init__.py` 显式导入

**根因教训**：`app/models/template.py`（`scene_templates`/`template_versions`）和
`app/models/llm_model.py`（`llm_model_configs`）的类**从未被 import 到 `Base.metadata`**，
导致这些表没注册进 ORM → PostgreSQL 启动不建表 → 数据缺失。

**规则：**
- 新增模型文件后，**必须**在 `app/models/__init__.py` 加一行 `from app.models.xxx import ...`。
- 该文件顶部已写明此要求。CI / 启动脚本都应能感知遗漏（见 2.4）。
- 启动时的 `schema_sync` 会 `create_all()`，自动把注册过的 ORM 表建齐。

### 2.2 非 ORM 表：必须写建表脚本放 `database/migrations/`

有些表（如 `opensplat_tasks`、`schema_dict`、`nav_menu_settings`、`nav_menu_versions`）
由**独立 raw-DDL 脚本**创建，不走 ORM。

**规则：**
- 这类表必须在 `database/migrations/*.py` 里写 `CREATE TABLE IF NOT EXISTS ...`。
- `schema_sync` 会**自动扫描** `database/migrations/*.py` 提取建表语句并 `CREATE TABLE IF NOT EXISTS`，
  **无需手工登记清单**——新增表只要写了脚本就会被自动发现。
- 绝对不要把非 ORM 表的手工清单写死在代码里（这是上一个版本遗漏 `llm_model_configs` 等表的原因）。

### 2.3 枚举值变更：约束会自动对齐，无需手动改 PG

ORM 模型的 `SQLEnum` 列若新增取值（如 `models_3d.format` 新增 `streaming`/`sog`），
旧 PostgreSQL 的 `CHECK` 约束会过期 → 插入新值报 `CheckViolation` → **整表同步静默失败**。

**保障：** `schema_sync` 第 4 步会从 ORM 的 `SQLEnum` 取值**自动推导并重建 CHECK 约束**，
缺值自动补齐，彻底消除此问题。

### 2.4 防遗漏三道防线

| 防线 | 机制 | 覆盖 |
|------|------|------|
| 编译期 | `models/__init__.py` 全量导入 | ORM 表注册 |
| 启动期 | `schema_sync`（create_all + 加列 + 自动发现非 ORM 表 + 约束对齐） | 表/列/约束结构 |
| 启动期 | `AutoSeed`（后台同步 `seed/web3d.db` 种子数据） | 初始数据行 |

---

## 📁 项目结构

```
web3D/
├── backend/                          # Python 后端
│   ├── app/
│   │   ├── api/v1/                   # API 路由
│   │   │   ├── auth.py               # 认证接口
│   │   │   ├── users.py              # 用户管理
│   │   │   ├── models.py             # 3D 模型 CRUD + 导入
│   │   │   ├── model_convert.py      # 模型格式转换 + 流式导出
│   │   │   ├── website.py            # 官网模板系统
│   │   │   ├── generation.py         # AI 3D 生成（多引擎）
│   │   │   ├── templates.py          # 渲染模板
│   │   │   ├── experimental.py       # 实验性功能
│   │   │   ├── settings.py           # 系统设置 + 端点配置
│   │   │   └── quota.py              # 额度管理
│   │   ├── models/                   # SQLAlchemy 模型
│   │   │   ├── model.py              # Model3D（含流式格式字段）
│   │   │   ├── convert_task.py       # 转换任务模型
│   │   │   └── template.py           # 模板模型
│   │   ├── schemas/                  # Pydantic 数据模式
│   │   ├── services/                 # 业务逻辑层
│   │   │   ├── generation/           # AI 生成服务
│   │   │   │   ├── hunyuan3d_service.py     # 腾讯混元 3D
│   │   │   │   ├── trellis2_service.py      # TRELLIS.2
│   │   │   │   ├── gamba_service.py         # Gamba
│   │   │   │   ├── tongyi3d_cloud_service.py # 阿里通义 3D
│   │   │   │   └── triposr_service.py       # TripoSR
│   │   │   └── model_convert/        # 格式转换服务
│   │   ├── core/                     # 核心工具
│   │   │   └── security.py           # JWT + 密码
│   │   ├── config.py                 # 双厂商配置管理
│   │   ├── database.py               # 数据库连接
│   │   ├── dependencies.py           # 依赖注入
│   │   └── main.py                   # 应用入口
│   ├── database/                     # 数据库迁移
│   ├── uploads/                      # 上传文件
│   ├── static/                       # 静态页面
│   ├── .env                          # 环境配置
│   └── requirements.txt              # Python 依赖
│
├── services/
│   └── splat-convert-service/           # Node.js 高斯 Splat 格式转换微服务（独立服务，非后端）
│       └── src/services/
│           └── splat-service.js          # 3DGS PLY→SPZ/SOG/GLB/LOD 格式处理
│
├── src/
│   ├── supersplat/                   # SuperSplat 编辑器 (submodule)
│   ├── supersplat-viewer/            # SuperSplat 查看器 (submodule)
│   └── web-frontend/                 # React 前端
│       ├── src/
│       │   ├── admin/                # 后台管理系统
│       │   │   ├── modules/
│       │   │   │   ├── dashboard/    # 仪表盘
│       │   │   │   ├── model/        # 模型管理（含预览弹窗）
│       │   │   │   ├── professional/ # AI 专业生成页面
│       │   │   │   ├── settings/     # 系统设置
│       │   │   │   │   ├── SettingsPage           # 运行模式配置
│       │   │   │   │   ├── EndpointSettingsPage   # 生成端点配置
│       │   │   │   │   ├── ModelConvertPage       # 模型格式转换
│       │   │   │   │   └── StreamingTestPage      # 流式格式测试
│       │   │   │   ├── template/     # 模板管理
│       │   │   │   ├── auth/         # 登录
│       │   │   │   └── experimental/ # 实验功能
│       │   │   ├── components/       # 通用组件
│       │   │   ├── layout/           # 布局
│       │   │   └── core/             # 后台核心
│       │   ├── core/template/        # 模板引擎
│       │   │   ├── ComponentRegistry # 组件注册表
│       │   │   ├── TemplateRenderer  # 模板渲染器
│       │   │   ├── TemplateProvider  # 模板上下文
│       │   │   └── builtin/          # 内置组件
│       │   ├── components/3d/        # 3D 组件
│       │   │   ├── UniversalGaussianCardV2  # 高斯泼溅卡片（自适应相机）
│       │   │   ├── UnifiedSplatPreview       # 统一 3DGS 预览
│       │   │   ├── ModelLoader              # 模型加载器
│       │   │   └── Base3DViewer            # 基础 3D 查看器
│       │   ├── pages/                # 前台页面
│       │   │   ├── Home/             # 首页
│       │   │   ├── Gallery/          # 模型画廊
│       │   │   ├── Workshop3D/       # 3D 车间
│       │   │   ├── Upload/           # 模型上传
│       │   │   ├── Auth/             # 登录
│       │   │   ├── BookViewer/       # 图书查看器
│       │   │   ├── BookGallery/      # 图书画廊
│       │   │   ├── Editor/           # 3D 编辑器
│       │   │   └── SuperSplat/       # SuperSplat
│       │   ├── types/               # TypeScript 类型
│       │   ├── i18n/                 # 国际化
│       │   ├── stores/               # 状态管理
│       │   └── utils/                # 工具函数（API配置等）
│       ├── vite.config.ts
│       ├── tsconfig.json
│       └── package.json
│
├── miniprogram/                      # 微信小程序
├── scripts/                          # 脚本工具
├── previews/                         # 预览缩略图
├── docs/                             # 项目文档
└── artifacts/                        # 构建产物
```

---

## 三、数据完整性验证（交付前必做）

SQLite 源（`backend/web3d.db`）与 PostgreSQL 目标对比：

```bash
# 表数
sqlite3 backend/web3d.db "SELECT count(*) FROM sqlite_master WHERE type='table';"
docker exec web3d-postgres psql -U web3d_user -d web3d -c \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';"

# 行数（逐表）
# SQLite
python -c "import sqlite3; c=sqlite3.connect('backend/web3d.db'); ..."
# PostgreSQL
docker exec web3d-postgres psql -U web3d_user -d web3d -c \
  "SELECT table_name, (xpath(...)) FROM ...;"
```

**验收标准：**
- PG 表数 = SQLite 表数 − 1（减去 `alembic_version`，该表仅开发态用，生产不需要）
- PG 总行数 ≈ SQLite 总行数（差值为 `users` 重复键跳过的几条，正常）
- 重点表必须有数据：`models_3d`(132)、`opensplat_tasks`(51)、`schema_dict`(34)、`llm_model_configs`(≥2)

---

## 四、一键部署闭环（客户操作）

### 4.1 交付包结构（`release-offline/`）

```
release-offline/
├── deploy.bat                    # 客户一键部署脚本（Windows）
├── backend/
│   ├── docker-compose.offline.yml
│   ├── images/                  # 离线镜像 tar（已导出，含全部修复）
│   │   ├── web3d-backend.offline.tar
│   │   ├── web3d-nginx.offline.tar
│   │   ├── postgres-16-alpine.tar
│   │   ├── redis-7-alpine.tar
│   │   ├── minio-latest.tar
│   │   ├── node-current-alpine.tar   # web3d-convert 构建用
│   │   └── web3d-convert.offline.tar
│   └── seed/web3d.db            # 开发种子数据（同步到 PG 的源）
└── src/web-frontend/dist/       # 前端静态产物（nginx 挂载）
```

### 4.2 客户部署步骤

```bat
cd release-offline\backend
deploy.bat --reload      # 加载镜像 + 启动全部容器 + 自检
```

- `--reload`：检测到已加载镜像有指纹变化则跳过 `docker load`，直接重启。
- 自检：自动 `curl http://localhost:8000/health` 与 `http://localhost/` 验证前后端。
- 等待 ≤ 90 秒，看到「全部就绪」即部署成功。

### 4.3 访问地址

- 前端首页：`http://<服务器IP>/`
- 登录页：`http://<服务器IP>/login.html`
- 后端 API：`http://<服务器IP>/api/v1/...`（nginx 已正确代理，不再剥离 `/api` 前缀）

### 4.4 手动备用部署（deploy.bat 异常时）

若 `deploy.bat` 启动后仅打印几行 `[DEBUG]` 就停在 `Press any key to continue`（无 `[ERROR]`、无 `loading offline images`），说明该 bat 在本机被写入了隐藏字符/BOM，batch 解析器跳过了中间逻辑。此时**不要反复重试 bat**，直接用等价手动命令：

```bat
cd /d release-offline\backend
for %f in (images\*.tar) do docker load -i "%f"
docker compose -f docker-compose.offline.yml up -d
```

- 第 1 行加载 `images/` 下全部镜像 tar，等价于 deploy.bat 的镜像加载段。
- 第 2 行 `docker compose up -d` 启动全部容器，等价于 deploy.bat 的启动段。

**镜像变成 `<none>:<none>` 的补救**：`docker load` 后某镜像在 Docker Desktop 显示为 `<none>:<none>`（如 `web3d-backend` 变悬空），`docker compose` 会因找不到 `image: web3d-backend:offline` 这个 tag 而失败。手动补回 tag：

```bat
docker tag 8801dc348400 web3d-backend:offline   # 把 <镜像ID> 换成实际 Image ID
```

全部跑通后清理悬空/旧镜像释放空间：`docker image prune -f`。

> 排查前提：先确认 `release-offline\backend\images\*.tar` 已完整解压（应 10 个 tar）。手动命令绕过一切 bat 判断逻辑，是最终兜底方案。

---

## 五、排错速查

| 现象 | 原因 | 处理 |
|------|------|------|
| 前端所有 `/api/*` 报 404 | nginx `proxy_pass` 末尾多写 `/` 剥离了前缀 | 确认 `location /api/ { proxy_pass http://backend_api; }`（无尾斜杠） |
| 登录/查询 500 `column X does not exist` | 表结构漂移，旧表缺列 | `schema_sync` 自动加列；如仍缺，查是否漏导入 ORM |
| 整表数据为 0 但 SQLite 有 | CHECK 约束过期 / 非 ORM 表未建 | 启动日志有 `[SchemaSync]` 行；确认 `database/migrations` 有建表脚本 |
| 某张表"relation does not exist" | 非 ORM 表漏写建表脚本 | 在 `database/migrations/` 补 `CREATE TABLE IF NOT EXISTS` |
| 升级镜像后旧数据没了 | 误删了 postgres 数据卷 | 不要删 `web3d-postgres` 的数据卷；`docker compose down` 不删卷 |
| `deploy.bat` 卡在 `Press any key`、无 `[ERROR]` 无 `loading` | bat 文件隐藏字符/BOM 致解析异常 | 改用 4.4 手动命令；或 `findstr /n pause deploy.bat` 确认是否仅 1 个 pause |

---

## 🚀 商业路线（B2B2C 分阶段）

### 阶段一：B 端工具化（0 → 1，当前）
**目标**：把「图生 3D + 3D 官网」打磨成可交付的 B 端产品。

| 里程碑 | 说明 |
|:---|:---|
| 企业级模型库 | 私有模型库 + 审核流 + 权限控制 |
| 3D 商品展示 | 电商 SKU 3D 化，替换传统图片 |
| 3D 官网模板 | 预置行业模板（家具/汽车/珠宝/文旅），客户拖拽即上线 |
| 交付闭环 | 模型生成 → 审核 → 部署 → 官网发布 全流程管理 |

**商业验证**：3-5 家种子客户（电商 + 展馆），验证「3D 商品展示 + 官网」付费意愿。

### 阶段二：C 端创作者经济（0 → N）
**目标**：向 C 端开放「图生 3D + 在线编辑」，形成 UGC 内容生态。

| 里程碑 | 说明 |
|:---|:---|
| C 端自助服务 | 免费额度 + 订阅制（月/年），按生成次数计费 |
| 3D 内容交易 | 用户生成的 3D 模型上架市场，平台抽佣 |
| 社区沉淀 | 模型分享 + 收藏 + 二次创作，形成内容飞轮 |
| 移动端 | 微信小程序 / App，图生 3D 随手可用 |

**商业验证**：订阅转化率 + 模型交易 GMV + 社区 DAU。

### 阶段三：平台化生态（规模化）
**目标**：从「工具」升级为「3D 内容平台」。

| 里程碑 | 说明 |
|:---|:---|
| 开放 API / SDK | 第三方集成图生 3D 能力 |
| 企业解决方案 | 行业定制（教育/医疗/工业数字孪生） |
| AI 深化 | 文生 3D、3D 场景自动布置、AI 标注辅助 |
| 国际化 | 多语言 + 多币种 + 海外云部署 |

### 商业模式概览

| 模式 | 对象 | 计费 |
|:---|:---|:---|
| SaaS 订阅 | B 端企业 | 按席位/模型数/存储 |
| 生成额度包 | B/C 通用 | 按生成次数/格式导出 |
| 模板/市场分成 | C 端创作者 | 上架抽佣 |
| 私有化部署 | 大企业/政企 | 一次性 + 年维护 |

---

## 六、给开发的 checklist（每次改表/加表后）

- [ ] 新模型在 `models/__init__.py` 已导入
- [ ] 非 ORM 表已在 `database/migrations/*.py` 写 `CREATE TABLE IF NOT EXISTS`
- [ ] 本地 `docker compose up` 启动无 `[SchemaSync] skip` 报错
- [ ] 改了枚举值无需手动动 PG（约束自动对齐）
- [ ] 交付前跑一遍「三、数据完整性验证」
- [ ] 重新 `docker save` 镜像并替换 `release-offline/backend/images/` 下的 tar

---

## 七、后端增量打包与本地替换（只改后端代码时）

> 只改了后端代码（如修客户崩溃 / 加接口），**不要重新打前端 / nginx / convert / 7 个基础镜像**，
> 用下面的增量流程只更新后端镜像，避免重复打包。

### 7.1 `build-backend-only.bat`（只打后端，互不干扰）

该脚本独立运行，**不调用** `build-offline.bat`，只做 4 件事：

1. 确保底座镜像已加载（训练版 `web3d-opensplat:cpu`，否则 `python:3.12-slim`）—— 本地已存在则跳过（幂等）。
2. 构建 `web3d-backend:offline`（与完整打包同一份 Dockerfile）。
3. **仅导出 `web3d-backend.offline.tar`，整体覆盖** `release-offline\backend\images\` 下的同名文件。
4. 顺手复制最新交付配置（`docker-compose.offline.yml` / `database/` / `nginx/` / `deploy.bat` / `deploy.sh`），便宜无重建。

其余 7 个基础镜像 tar（`minio` / `nginx-1.25` / `node` / `postgres-16` / `python-3.12` / `redis` / `opensplat`）+ `web3d-nginx` / `web3d-convert` 两个业务 tar **完全不重建、不覆盖**。

### 7.2 本地把 docker 的 backend 镜像换成新的（两步）

`deploy.bat` 本身**不构建**镜像，只 `docker load` tar + `docker compose up -d`。要本地替换运行中的 backend 容器，顺序是：

```bat
build-backend-only.bat            # 1) 从源码构建后端镜像 → 覆盖 web3d-backend.offline.tar
cd release-offline\backend
deploy.bat                        # 2) load 新 tar（指纹变化自动 reload）+ 重建 backend 容器
```

- 只跑 `deploy.bat`（没先 build）会 load **旧 tar**，backend 不变。
- `deploy.bat` 对未变化的 tar 按 `manifest.json` 的 SHA256 指纹跳过 `docker load`，重跑**不重复加载**那 7 个基础镜像。
- 客户侧同理：拿到新 `web3d-backend.offline.tar` → 覆盖同名文件 → `deploy.bat --stop` → `deploy.bat`。

### 7.3 铁律

- 离线镜像 tar 文件名固定，`docker save -o` 整体覆盖，不会生成带序号的副本（如 `web3d-backend (1).tar`）。
- 改后端代码后：**本地先 `build-backend-only` + `deploy` 验证跑通，再发给客户**（客户零配置，只需覆盖 tar + `deploy.bat`）。
- 升级后端镜像后生产数据卷保留，不会被覆盖（`docker compose down` 不删卷）。

---

## 🤝 社区与支持

我们暂时没有公开的 GitHub Discussions 社区，但仍欢迎你通过以下渠道获取帮助、反馈问题或了解项目最新进展。

### 反馈问题

- 遇到 bug 或功能建议？请通过 [GitHub Issues](https://github.com/wlewer/web3D/issues) 提交，附上复现步骤和环境信息。
- 商务合作或私有化部署咨询，请通过企业微信小助手联系。

### 联系我们

| 企业微信小助手 | 微信公众号 |
|:---|:---|
| 扫码添加小助手，加入技术交流群 | 扫码关注公众号，获取产品动态与教程 |
| ![企业微信小助手](docs/mobile-ui-designs/企业微信.png) | ![微信公众号](docs/mobile-ui-designs/企业公众号.jpg) |

> 💡 **提示**：企业微信小助手工作时间会定期处理入群申请，请备注“Web3D 技术交流”。

---

## 📜 License

MIT License

---

*最后更新：2026-11-15*
