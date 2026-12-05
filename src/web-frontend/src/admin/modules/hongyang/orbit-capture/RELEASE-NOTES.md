# 发布说明 / 官方变更规范 · 3D / 4D 录制棚（orbit-capture）

> 2026-11-20 · 分支 `dev-one`
> 基线：`8d3e6d1`（官方上一版） → 本文档提交（dev-one HEAD）
> 期间关键提交：`c671caa…0500324`，其中 `6b0e9fb` 引入服务端持久化、`0500324` 完成删除墓碑/UTC/偏好同步闭环。

## 0. 结论（官方先看这里）

本次更新**不只是前端模块**，包含：

1. 前端：录制界面、自动参数、导出契约、操作规范、跨设备同步；
2. 后端：2 张新表 + 7 个接口 + 模型/Schema/Service/路由注册；
3. 数据库：启动时由现有 `schema_sync` **自动建表/补列**；不改既有表，不需要 Alembic，不需要新环境变量。

**官方必须同时更新前后端**；只更新 `orbit-capture/` 前端目录，跨设备持久化会因接口不存在而自动降级为本地缓存。

## 0.1 2026-11-22 增量：训练作品绑定 + 知天下预览

- 模型档案详情新增「训练作品」：支持作品 URL / 知天下作品 ID，知天下 iframe 预览、素材侧诊断、复查结论
- **仅前端改动**：作品信息存现有 `snapshot.work` JSON，复用 `/orbit-capture/profiles`，无新表/新列/新接口/迁移
- 兼容：旧档案无 `work` 视为未绑定；旧客户端忽略该字段；回滚仅回退前端
- 明细见 [DB-CHANGES.md](./DB-CHANGES.md) §0.1 与 [CHANGELOG.md](./CHANGELOG.md) 2026-11-22

## 0.2 2026-11-22 规划：数字舞台路线图（未实施）

- 新增 [DIGITAL-STAGE-ROADMAP.md](./DIGITAL-STAGE-ROADMAP.md)，规划舞台/演员/时间线、视频驱动角色、真实多机位、后端任务队列
- **当前没有新增表或接口**；roadmap §5.2 的 `stage_jobs`、`trained_works` 仅为设计草案，未迁移
- P1 只复用 `scenes.data.stage` JSON；P2/P3 的新表/接口必须另行走评审、迁移、回滚与测试

## 0.3 2026-11-22 增量：P1a 舞台演员导入与送录（进行中）

- 数字舞台新增「AI 图片 → 3D 演员」：复用既有 Generation 接口，生成任务 ID 派生模型引用，**不注册模型库、不新增表**
- 演员行新增「录制」：一键送入 `/admin/media/orbit-capture`，录制棚消费 `from=stage&model=…&name=…` 后清 query 并跳过旧会话模型
- 仪表盘计划本地库升到 v3：旧计划自动补齐缺失内置任务；仅同步从未被编辑过的内置任务状态
- 新增舞台 URL 演员（http(s) + 格式白名单，source=url_import），可把带骨骼 clip 的 GLB 直接加入舞台
- 录制棚模型中心新增「AI 生成」页签：图片 → 云生成 → 自动载入视口（复用 generation 接口，5 分钟超时，失败可读；关闭弹窗即取消后续载入）
- 实测：舞台 GLB 演员 24 机位/480 帧/1080p/2s，质检 100%、T0（程序化）；舞台 URL 演员 RobotExpressive 经交接达 **T1**（480 帧、1080p、QC 100%、无阻断）
- 修复：交接加载校验 `hasModel()` 并对 StrictMode 重建后的视口重试，消除“显示已加载但画面空白”
- 后端修复：`experimental.py` 的 dotenv 不再覆盖显式环境变量；生成接口移除 Model3D 非法参数并把 `created_by` 回退到管理员
- AI 云生成端到端：completed 83s、download 200 / 7.7MB
- 模型中心新增「多演员」页签（P1b 预览）：RobotExpressive + 展品同场渲染，支持单机位 PNG、24 机位采样与 24×20=480 帧序列（首末帧变化 24/24 机位）；目前仅 GLB/OBJ、无 QC/ZIP/T1 判定
- 多演员页签支持粘贴专用测试场景 ID，按 SceneDocument 读取演员（不再只吃示例常量）；实测场景 `16906c1e-19c8-41cd-b8e5-e4fa499bcfe9`：2 演员/覆盖 2/2/480 帧/时间维度 24/24/4.0s/343MB；仍无 QC/ZIP/T1
- 多演员页签新增「1080p 质检单帧」：离屏 RT 出帧 + analyzeBitmap；实测 1920×1080、覆盖 4%、触边 0、质检通过
- P1b 采集闭环：专用测试场景 2 演员 → 24 机位×20 时刻 1920×1080、QC 100%、ZIP 47MB、T1（142.8s，独立审计 16/16）；仍缺 3D 环境组与 3 演员验证
- P1b 最小舞台环境：studio/stage/outdoor 地面 + training/showcase/dramatic 灯光；仅预览可见，出帧隐藏以保持既有 QC/T1 口径（480 帧包字节不变）
- P1b 3 演员验收：专用场景 3 演员（2×RobotExpressive + 展品）→ 480 帧/1920×1080/QC 100%/覆盖 4.0~6.5%/T1/159.2s/ZIP 51MB，独立审计 16/16
- StageCaptureAdapter 归位：SceneDocument→演员槽/环境/阵列位姿/覆盖校验收进独立适配器（含 4 项单测）；模型中心只做 UI 调用
- G1b Gate 草案：3 演员 480 帧 1080p T1（159.2s）证据归档，pending-signoff，不伪造签核
- P1b 演员资产校正：模型库 modelTransform（position/rotation/scale）在入舞台时生效；缺省恒等，不影响现有资产
- P1b 坏演员容错：单个资产 404/解析失败只跳过该演员并提示原因，其余演员照常取景；覆盖/采集只按已加载演员判定
- 多演员动作控制：每演员可切换 clip/起始秒/倍速；按场景本地持久化（刷新恢复，不写场景/DB）；480 预览仍 24/24
- 动作驱动 T1 样片两组：Dance+Walking、Wave+Idle → 480 帧/1080p/QC100%/T1；ZIP metadata 新增 actors[] 记录逐演员 clip/起始/倍速
- 多演员动作预设：Dance/Walking/Wave/Idle/Jump 一键批量套到所有骨骼演员并本地持久化
- 多演员入舞台尺度预检：实际网格高度与声明 heightM 偏差 >2× 时告警（不改变换）；专用测试场景声明已修正为 5.18m
- V1 glTF-native：新增 `inspect-rigged-glb.py` 验收带骨骼/动画的 GLB；Xbot 正例 14 clips，无骨骼资产负例拒绝；FBX 转换降为可选
- P1b 逻辑修整：包围盒按脚底高度计算；采集异常恢复 RT/相机/地面；未加载完演员禁用采集；ZIP actors 含全部已加载演员
- 多演员覆盖校验由“中心点”升级为“全身”（脚底/中心/头顶同机位可见），覆盖不足时禁用采集
- 部署注意：进程环境 `NO_PROXY` 含 `[::1]` 时，httpx 初始化会报 `Invalid port: ':1]'`；需移除该项或清空代理变量后再启动后端
- 2026-11-23 修复：4D 推荐卡去掉每个芯片重复「手动」，改为卡片级一次提示
- 2026-11-23 修复：AI 生成客户端抽到 `utils/generationClient` 共用；上传携带登录令牌，模型归属当前用户（无登录仍回退管理员）
- 2026-11-23 修复：多演员预览去 localhost 硬编码、去调试属性、按网格白名单对齐、覆盖不足禁用采样、释放纹理
- **未完成**：作品绑定复跑与 Gate 签核。详见 [stage-gates/p1a-progress-2026-11-22.json](./stage-gates/p1a-progress-2026-11-22.json)
- 回滚：仅回退前端文件，无迁移

## 0.4 2026-11-22 签核：G0/G1a 通过，进入 P1b

- Owner 于 2026-11-22 签核 G1a 并授权 P1b；Gate 报告标记 `signed-owner`，前端/后端/QA 书面签核待补
- 旧功能回归：3D 138 帧/1080p/ZIP 导出成功（测试档案已删除）
- P1b 开工范围：StageCaptureAdapter 多实例；仍不改用户现有场景

## 0.5 2026-11-23 Owner 签核 G1b + P2 任务队列

- Owner 签核 G1b（条件通过），授权进入 P2；前端/后端/QA 书面签核待补
- 新增 `stage_jobs` 表与 4 个 `/api/v1/stage-jobs` 接口：按用户隔离、queued/running 可取消
- **新增 1 张表**，由 schema_sync 自动建；不改既有表/列；DDL/回滚见 DB-CHANGES §0.4
- GPU 训练 Worker 未接入（本机无 ≥16GB 显存）；任务表先作为状态与失败码真源

## 0.6 2026-12-05 · 4D 交付包导出（前后端）

- 按官方 4DGS 执行单 v1.1：供应商只交 `ModelName/ModelName_Action_12fps/time_00000.ply…`，固定 12fps，1s=13 / 2s=25 / 4s=49 / 8s=97 帧，动作文件夹内不写 meta、海报、清单。
- 后端 `GET /api/v1/generation/opensplat/models/export?official=1&version=<版本>`：按档案模型名 + 版本 + 动作生成官方目录；拒绝 4 帧原型和非单版本/单动作；不新增表/列/迁移。
- 前端只保留「4D包」入口；档案模型与动作时刻、采样外标记、动态案例海报网格一并更新。
- 已验证 `RobotExpressive-S07/RobotExpressive-S07_Dance_12fps` 25 文件 ZIP（429MB，无 meta）；本机 1s/13 帧样片另存于交付目录。
- 边界：web4D Mode C 上传未接通，当前只本地备货；S07 点数 66k–72k 低于建议 100k–160k；其余动作多数仍只有 3–4 帧原型。

## 0.7 2026-12-05 · 配置审计 CPU/GPU 镜像引导

- 审计弹框新增「CPU / GPU 镜像」页签：Docker、NVIDIA 驱动、NVIDIA runtime、本地训练镜像逐项红绿状态。
- 后端 `GET /generation/opensplat/hardware-audit` 增加 `toolchain`：原生 CPU 训练器、四类镜像 `colmap:cpu|opensplat:cpu|colmap:cuda|opensplat:cuda`、GPU 未就绪原因、官方下载/构建链接。
- 缺镜像时直接给官方 OpenSplat/COLMAP、NVIDIA 驱动/CUDA WSL/Container Toolkit、Docker Desktop、LibTorch 链接；镜像需按仓库 Dockerfile 本地构建。
- 无数据库/接口 schema 变更；现有 audit 字段保持兼容。

## 0.8 2026-12-05 · 训练日志索引与列表性能

- 日志列表不再依赖磁盘扫描：`GET /experimental/tasks?fast=1` 只读 `opensplat_tasks`；全量扫描保留为回退/修复路径。
- `opensplat_tasks` 增量列：`log_path`、`log_size`、`log_mtime`、`metrics_json`（启动 `schema_sync` 自动补列，无需迁移）。
- 新增运维任务 `training_log_index`：每小时扫描 `backend/logs/opensplat`，补 DB 索引、历史任务与最终 metrics；手动可在任务管理执行。
- 原始日志仍是文件，日志抽屉按需读取；列表、详情、清理互不阻塞。
- 实测 fast 列表 0.16s；任务单次 21–830ms，幂等；已回填 291 条任务。
- 回滚：回退前端 fast 参数、后端快路径和该定时任务即可；日志文件无需动。

## 1. 官方升级操作清单

1. 拉取 `dev-one`（或 cherry-pick `8d3e6d1..HEAD`）。
2. 后端确认：
   - `app/models/__init__.py` 已 import `orbit_capture`（否则不建表）；
   - `app/main.py` 已注册 `orbit_capture` 路由到 `/api/v1`；
   - 重启后端，日志出现 `Database schema synced (tables + columns)`。
3. 数据库：
   - 默认无需手工操作；启动会自动建/补表。
   - 若生产禁止应用建表，DBA 按 [DB-CHANGES.md](./DB-CHANGES.md) 的 DDL 手工创建 2 张新表（含 `deleted_at` 与索引）。
   - **不需要 Alembic 迁移**。
4. 前端：整体更新 `orbit-capture/` 目录（含新增 `core/remoteProfiles.ts`、`remoteState.ts`、`userScope.ts`）。
5. 验证：
   - 未登录 `GET /api/v1/orbit-capture/profiles` → **401**
   - 登录录制一次 → DB 出现档案行
   - 全新浏览器登录同一账号 → 参数与档案恢复
   - 另一账号登录 → 看不到前一账号数据

完整字段/索引/权限/回滚见 [DB-CHANGES.md](./DB-CHANGES.md)；分步对接见 [INTEGRATION.md](./INTEGRATION.md)。

## 2. 数据库变更

新增两张表（详情与完整 DDL 见 DB-CHANGES）：

| 表 | 用途 | 关键约束 |
|:--|:--|:--|
| `orbit_capture_profiles` | 每用户每模型的录制参数档案、摘要、标星、最新海报/网格 | 唯一 `(created_by, model_key)`；`version` 乐观锁；`deleted_at` 软删墓碑 |
| `orbit_capture_user_state` | 每用户的会话参数、字段锁、可视化/偏好 | 唯一 `created_by`；`client_saved_at` 新旧比较；`version` 乐观锁 |

- 无既有表/列修改。
- 数据表由 `Base.metadata.create_all` 创建；生产 PostgreSQL 也可直接执行 DB-CHANGES 的 DDL。
- 软删不物理删除；需要归档/清理由运维按 `deleted_at` 处理。

## 3. 接口变更（均需登录）

| 方法 | 路径 | 说明 |
|:--|:--|:--|
| GET | `/api/v1/orbit-capture/profiles` | 我的档案列表（不含已删） |
| PUT | `/api/v1/orbit-capture/profiles` | upsert，带 `version` 时 CAS；软删行可复活 |
| DELETE | `/api/v1/orbit-capture/profiles/{id}` | 软删并生成墓碑 |
| POST | `/api/v1/orbit-capture/profiles/{id}/star` | 标星/取消 |
| GET | `/api/v1/orbit-capture/profiles/tombstones` | 已删墓碑（跨设备删本地副本） |
| GET | `/api/v1/orbit-capture/state` | 我的会话参数/锁/偏好 |
| PUT | `/api/v1/orbit-capture/state` | 保存，带 `version` 时 CAS |

- 全部 `get_current_user`；强制 `created_by == 当前用户`；越权 404。
- 体积上限：snapshot 512k、summary 64k、poster 500k、gallery 8×300k、session 768k、locks 128k（字符数）。
- 服务端时间统一 UTC ISO（带 `Z`），避免 SQLite naive 时间造成新旧判断偏移。

## 4. 前端功能与规范

### 4.1 录制界面
- 全屏进入整个工作台（`.oc-root`），顶部胶囊/左栏/底栏保持可见可操作；设置/模型中心/抽帧抽屉/下拉在全屏内正常打开；3D/4D 切换会明确恢复动态来源（有 clip 播放骨骼，无 clip 回静态）。
- 4D 参数采用“方案卡 + 四折叠组（动态来源/阵列覆盖/时间轴/机位微调）+ 导出条”；
- 4D「全包裹」为多层预设：24 台 / 4 层 / 底层 −15°~顶层 60°，并按 480 帧收紧时长；层数/顶层/机位数/半径合并为单卡（摘要 + 2 列参数）；
- 方案卡常驻显示 `台数×时刻=帧数`、实际上时长、480 上限占用、层重叠；clip 短于时间轴时提示后段保持末姿态；
- 手改机位后“采用推荐”需两段确认；4D 至少 4 台启用机位才允许开拍；
- 机位增删同步机位数；结构重建清除手改提示。

### 4.2 持久化与用户隔离
- 用户相关数据（档案、会话、锁、可视化/自修复/训练灯光偏好）：**DB 为跨设备真源**，本地 localStorage/IndexedDB 仅作离线缓存；
- 本地键按用户隔离：`oc.session.v1:<uid>`、`oc.framingLocks.v1:<uid>`、`oc.profiles.v1:<uid>`、`oc.viz.v1:<uid>`；
- 登录后合并远端档案/状态；本地较新则回写；旧本地档案首次登录自动迁移；
- 删除先写墓碑，旧设备同步时删除本地副本，不复活；
- 离线/接口失败自动降级本地，不阻塞录制。

### 4.3 导出契约
- `camera_angle_x` = 水平 FOV，`camera_angle_y` = 垂直 FOV，补 `fl_x/fl_y/cx/cy/w/h`；
- `radius_m` 以实际首帧位姿反推（4D 先除机位 distanceScale）；
- 骨骼 clip 超时间轴：`clip_playback=hold_last_pose` + `clip_loop` 按实际采集时长；
- 3D/4D 合并包与每机位包目录契约一致；4D 整段视频改为提示按机位导出。

### 4.4 图像与帧上限
- 默认 1080p / PNG / 不透明 / 纯黑背景；≤2.5MP 启用 SSAA 2× 线性光 + 预乘 alpha；
- 3D 600 帧、4D 480 帧；超限开拍前提示，4D 截断时刻数。

## 5. UI 操作 → 接口 → 表 对应关系

| UI 操作 | 接口 | 数据表 |
|:--|:--|:--|
| 录制完成建档 | `PUT /profiles` | `orbit_capture_profiles` |
| 打开档案库/跨设备恢复 | `GET /profiles` + `GET /state` | profiles + user_state |
| 标星 | `POST /profiles/{id}/star` | profiles |
| 删除档案 | `DELETE /profiles/{id}` | profiles（`deleted_at`） |
| 其他设备同步删除 | `GET /profiles/tombstones` | profiles（墓碑） |
| 保存参数/锁/偏好 | `PUT /state` | user_state |
| 新设备恢复参数 | `GET /state` | user_state |

## 6. 验证记录

- 后端接口测试 **5/5**：CRUD/CAS、用户隔离、状态读写、401、墓碑/复活。
- 前端模块单测 **93/93**；`tsc` 本模块 0 错。
- 按钮级实测：
  - 外壳/面板 **64 项**控件，`pageerror=0`；
  - 3D/4D 录制弹框 **49 项**控件，`pageerror=0`。
- 真实 3D 录制：36 帧、ZIP、MP4（1.2s）、档案入库、标星、删除墓碑。
- 真实 4D 录制：4 机位 × 20 时刻、暂停/继续/停止、再次完整录制、按机位 ZIP/视频。
- 帧图放大预览、模型中心上传、批量链接导入、工作区套用、自动修复通知、一键修正重录：均实际触发。
- 跨设备恢复 7/7；同浏览器换账号 7/7；跨用户隔离 6/6；删除墓碑 7/7。

## 7. 已知边界（不阻塞本次升级）

- 多设备并发保存为“最后写入优先”，CAS 冲突后取最新版本重试覆盖，不做字段级合并；
- 档案图片只同步最新海报/最新网格；历史 run 图片仅本机可见；
- 模型字节不跨设备同步（URL 模型可重新加载，本地文件需重新选择）；
- 无头环境未断言语义上的全屏画面；滑杆/颜色选择器未穷举每个数值位置；
- 下游 3DGS/4DGS 真训练效果仍待实际训练环境实证。

## 8. 回滚

1. 前端回退到上一版本（本地缓存仍可用）；
2. 后端移除 `orbit_capture` 路由注册与模型 import；
3. 如确认不再需要远端档案，备份后执行：
   `DROP TABLE IF EXISTS orbit_capture_profiles; DROP TABLE IF EXISTS orbit_capture_user_state;`

## 9. 文件清单

后端：
`app/models/orbit_capture.py`、`app/schemas/orbit_capture.py`、`app/services/orbit_capture_service.py`、`app/api/v1/orbit_capture.py`、`app/models/__init__.py`、`app/main.py`、`tests/test_orbit_capture.py`

前端（模块内）：
`core/remoteProfiles.ts`、`core/remoteState.ts`、`core/userScope.ts`、`core/persistValidation.ts`、
`core/session.ts`、`core/locks.ts`、`core/profiles.ts`、`core/vizSettings.ts`、
`OrbitCapturePage.tsx`、`AssetLibrary.tsx`、`i18n.ts`、`OrbitCapturePage.css`、测试与文档。

---

维护约定：后续若新增数据库字段/接口/路由，必须同步更新本文件、`DB-CHANGES.md`、`INTEGRATION.md`，并在 `CHANGELOG.md` 写明迁移与回滚步骤；不允许只提交模块代码而不声明后端变更。
