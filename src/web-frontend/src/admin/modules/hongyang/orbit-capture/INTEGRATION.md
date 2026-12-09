# 官方对接说明 · HONGYANG 3D / 4D 录制棚

> 2026-11-20 · dev-one
> 本次更新**首次引入服务端持久化**，官方需要同步后端表与接口，不能只更新前端模块。
> 完整逐项变更清单见 [RELEASE-NOTES.md](./RELEASE-NOTES.md)。

## 一、结论

本次新增：

- **2 张表**：`orbit_capture_profiles`（模型参数档案）、`orbit_capture_user_state`（用户会话/字段锁）
- **7 个接口**：`/api/v1/orbit-capture/profiles*`（含墓碑）、`/api/v1/orbit-capture/state`
- 后端模型/Schema/Service/API/路由注册/测试各一处
- **不改既有表/列，不需要 Alembic**：由启动 `schema_sync` 自动建表；不需要新环境变量

用途：不同用户登录后拥有自己的录制参数与档案，跨设备/跨浏览器恢复。

## 二、官方升级步骤

1. 拉取 `dev-one`（含本次前后端改动）。
2. 后端：
   - 确认 `app/models/__init__.py` 已 import `orbit_capture`（否则不会建表）
   - 确认 `app/main.py` 注册了 `orbit_capture` 路由
   - 重启后端，检查日志 `Database schema synced (tables + columns)`
3. 数据库：
   - 无需执行 SQL/Alembic；启动会自动 `CREATE TABLE`
   - 若生产库禁止应用建表，请 DBA 按 [DB-CHANGES.md](./DB-CHANGES.md) 的 DDL 手工建表（仅 2 张新表，无既有表变更）
4. 前端：整体更新 `orbit-capture/` 模块（含新增 `core/remoteProfiles.ts`、`core/remoteState.ts`、`core/userScope.ts`）。
5. 验证：
   - 未登录 `GET /api/v1/orbit-capture/profiles` → 401
   - 登录后录一次 → 服务端出现档案行
   - 全新浏览器登录同一账号 → 参数与档案自动恢复

**详细字段/索引/接口/权限/回滚见 [DB-CHANGES.md](./DB-CHANGES.md)。**

## 三、接口概览

| 方法 | 路径 | 说明 |
|:--|:--|:--|
| GET | `/api/v1/orbit-capture/profiles` | 我的档案列表（不含已删） |
| GET | `/api/v1/orbit-capture/profiles/tombstones` | 已删墓碑（其他设备据此删本地副本） |
| PUT | `/api/v1/orbit-capture/profiles` | upsert（按 created_by + model_key；带 version 走 CAS） |
| DELETE | `/api/v1/orbit-capture/profiles/{id}` | 删除（越权 404） |
| POST | `/api/v1/orbit-capture/profiles/{id}/star` | 标星 |
| GET | `/api/v1/orbit-capture/state` | 我的会话参数/字段锁 |
| PUT | `/api/v1/orbit-capture/state` | 保存（带 version 走 CAS） |

全部要求登录；归属隔离按 `created_by`，管理员也不跨用户改写。

## 四、前端持久化变化

- 本地键按用户隔离：`oc.session.v1:<uid>`、`oc.framingLocks.v1:<uid>`、`oc.profiles.v1:<uid>`；首次启用时旧无作用域数据认领给第一个登录用户。
- 登录后：拉取远端档案/状态并与本地合并；远端更新则恢复参数与锁。
- 录制完成：本地先落盘，再后台推服务端；失败自动降级为本地档案，不阻塞录制。
- 旧本地档案首次登录自动上传（含最新海报/网格），失败下次重试。
- 删除：服务端软删墓碑；其他设备同步时删除本地副本，不会复活。
- 会话状态同时同步可视化设置、自修复开关、训练灯光偏好（按用户隔离）。
- 模型字节缓存仍在浏览器 IndexedDB，不跨设备传输。

## 五、既有依赖（未改动）

- 官方登录令牌 / `get_current_user`
- `schema_sync`（本次新增表由它自动创建）
- axios 响应拦截器（snake→camel）
- React / Ant Design / three.js / JSZip

## 六、验证基线

- 后端新增测试 **5/5**：档案 CRUD/CAS、用户隔离、状态读写、401、软删墓碑/复活
- 前端模块单测 **93/93**；`tsc` 本模块 0 错
- 真实链路：4D 实录 17/17；跨设备全新浏览器恢复 **7/7**（参数 4×20、档案 X Bot 80 帧、海报来自服务端）
- 同浏览器换账号 **7/7**：B 不继承 A 的参数/档案，切回 A 恢复
- 跨用户接口隔离 **6/6**；删除墓碑闭环 **7/7**（旧设备不复活）
- 服务端落库验证：profiles 含 80 帧/pass_rate=1/图片；user_state 含 `viz/prefs`

## 七、已知边界

- 多设备并发保存为“最后写入优先”；带 CAS 但冲突会自动取最新版本重试覆盖，不做字段级合并。
- 海报/网格只同步最新一份；历史 runs 只同步元数据，不同步历史图片。
- 回滚方式见 DB-CHANGES 第 7 节（删表前先备份）。

## 八、数字舞台（P1a）对接

- **零迁移**：舞台配置存 `scenes.data.stage`；演员标记存 `scene_instances.data.stageActor`，后端不新增表/列/接口。
- 演员来源：`model_library` / `ai_generated` / `video_avatar` / `url_import`（未知值归一为 `model_library`）。
- 录制交接：`/admin/media/orbit-capture?from=stage&model=<url>&name=<alias>`；录制棚消费后清理 query，加载后校验 `hasModel()` 并对 StrictMode 重建视口重试。
- AI 演员复用 `POST /api/v1/generation/upload`、`GET /status/{uid}`、`GET /download/{uid}`；生成成功后的模型引用为 `ai_<uid>`。
- **已知风险**：AI 演员 URL 指向生成下载接口，生成目录被清理后场景会失效；正式发布前应把采用的角色转存模型库（P1b/P2）。
- 交接后仅在录制棚产出 4D 包；多演员同场仍属 P1b，未开工。

## 九、数字舞台任务队列（P2）

| 方法 | 路径 | 说明 |
|:--|:--|:--|
| POST | `/api/v1/stage-jobs` | 创建任务（kind=avatar），body：`input_url?`、`params?` |
| GET | `/api/v1/stage-jobs?status=&limit=&offset=` | 当前用户任务列表（分页） |
| GET | `/api/v1/stage-jobs/{id}` | 任务详情（非本人 404） |
| POST | `/api/v1/stage-jobs/{id}/cancel` | 取消 queued/running；其余状态 409 |

- 鉴权：`get_current_user`；严格按 `user_id` 隔离。
- 状态机：queued → running → succeeded/failed；queued/running → cancelled。
- 错误码：在后端写入稳定 `error_code`，前端与告警按码聚合。
- GPU Worker 不在本仓库；任务表先作为进度/失败码真源，Worker 后续按表消费。

## 十、开发经验与规范闭环（后台通用，2026-11-25）

- 入口：后台「任务管理 → 开发经验与规范」，路由 `/admin/dev-knowledge`，与「任务管理」菜单同级。
- 能力：项目→标签→经验任务；四阶段 `scope/decision/verify/reuse`；试错、决策、验证证据、防范规范、代码/官方仓库/插件/测试/文档/经验互链；看板拖拽、列表、详情抽屉、乐观锁和审计。
- 后端：新增 9 张 `dev_*` 实体表与 1 张标签关联表、25 个 `/api/v1/dev-knowledge/*` 路径模板/31 个操作；写操作要求 admin，阶段门禁在服务端强制执行。
- 自动功能闭环：`dev_items.feature_key` 唯一绑定内置功能；版本化清单自动 provision 项目、标签、scope 任务和六类资产，业务页徽标双向深链；功能详情可直达所属项目全部历史经验，不被自动任务过滤割裂；同步只补缺失关联，不覆盖人工决策/试错/证据。
- 决策保护：进入 verify/reuse 后修改已填写决策必须提交变更原因；活动轨迹保留修订前后内容。功能任务离开 scope 前六类资产必须齐全。
- 历史：`seed_dev_knowledge_gaussian.py` 导入 44 条录制与生成高斯系列经验，并把已核验的录制历史汇总到 `orbit-capture` 自动任务 KB-0047（5 次试错、5 条证据、3 条历史关联，阶段 `verify`）；`seed_dev_knowledge_module.py` 在独立项目写入 4 条模块自身留档（架构、交付回滚、最终验收与重复犯错、自动功能闭环接入）；均为 UUID5 幂等，已有记录只追加缺失试错/证据，不覆盖人工决策或阶段；本次自动闭环修复与 `replace_all` 误插入测试的教训也追加到模块自身记录，真实库首轮 `synced=1`、复跑 `synced=0`。
- 设计参考：Plane 的任务流动、Backstage 软件资产目录/TechDocs、ADR 决策历史；只借鉴设计模式，未整套引入外部平台。
- 完整表/字段/接口/部署/回滚见 [DB-CHANGES.md](./DB-CHANGES.md) §9；新增功能如何接入清单、开发阶段如何留痕见 [开发经验与功能闭环管控规范](../../../../../../../docs/04-开发文档/官方规范/开发经验与功能闭环管控规范-v1.0.md)。
- 当前验证：2026-11-26 推送后聚焦后端 API+种子+功能闭环组合 22 passed（含六类 `asset_kind` 门禁逐项负对照）、开发经验界面 16 passed、类型检查通过、生产构建 13.53s 通过；真实 Edge final25 完整验收通过（两个徽标真实点击、各 11 条资产、项目历史 43 卡片/四列、清单幂等同步、取消决策修订不改库、API/运行时错误 0）；22 项需求逐项审计通过。完整前端 1313 passed、11 skipped、1 failed（既有 pointCloudSkeleton 双射测试 120 秒超时，2 个 worker RPC 超时）；全量后端收集有 known_poses 与 _rank_provider 两个既有错误。上述全量缺口未修复，不宣称全量通过。

## 十一、录制反馈与 1080p 硬下限（2026-11-29）

- **问题与修复**：3DGS 开拍后先执行全分辨率 SSAA 自动取景预检，蓝色采集相机十余秒不动。现预检长边限制为 320px、关闭 SSAA，并在预检阶段驱动采集相机；底栏明确显示“自动取景预检”，支持暂停/取消。正式出帧仍保持目标分辨率与 SSAA。
- **硬门槛**：训练素材短边不得低于 1080px；横屏最低 1920×1080、方图 1080×1080、竖屏 1080×1920。`core/resolution.ts` 是唯一真源，UI 预设、输出面板、旧会话/档案恢复、3DGS/4DGS 直接出帧入口统一钳制；SD720 预设已移除。
- **数据库/接口**：无表、字段、迁移或接口变更；旧会话恢复时自动提升 `captureHeight/height`，不需要数据清洗。
- **验证**：orbit-capture core 29 files / 198 tests passed；TypeScript、ESLint、Vite production build 通过；真实浏览器确认横竖屏仅提供 1080p 及以上档位，3DGS 开拍约 1 秒显示预检并推进，约 9 秒进入正式帧，最终完成 138/138 帧。
- **回滚**：回退本次前端模块即可；数据库无变更。回滚后会恢复旧的预检行为与低分辨率输入能力，不建议用于正式训练。

## 十二、录制核心质量复审与三轮闭环（2026-11-29）

- **问题全集**：首轮修复 Fibonacci 预检采样失控、4D 误继承 3D `traj.radiusScale`、4D 自校只看首台相机、自校绕过暂停/取消、输出面板与正式开拍快照不同源。第二/三轮继续发现高瘦资产预检字段丢失、在途帧无法取消、3D 实际半径未回写、4D 距离公式与旧闭包、输出 ref 不同步、延迟重录竞态、永不返回的 GPU/编码等待、0.02m 极小模型截断、4D 距离回归覆盖不足、正式帧后的缩略图 `toBlob` 不可取消，以及历史种子整条跳过导致后续试错无法补录。
- **最终决策**：`pickProbeIndices` 按俯仰分位数选层并限制总预检数；`rigBaseDistance` 作为 3D/4D 距离边界纯函数；4D 跨机位 320px 低分辨率预检并按最坏触边/覆盖率决策，高瘦资产保留完整质量样本；`withOutputOptions` 统一输出真源，`setOptions` 同步 `recSettingsRef`；`captureBusyRef` 同步锁覆盖全部开拍入口；`onRetarget` 同步冻结轨迹、实际 `rigRadiusM` 与档案。
- **取消与 WebGL 生命周期**：所有 `captureFrame` 调用传入 `signal`；新增 `waitForCaptureTask` 可取消竞速，取消后立即返回 `null`，正常 void 完成仍返回 `undefined`；正式帧后的缩略图 `canvas.toBlob` 也使用同一竞速，返回后复查 signal，关闭 bitmap 且不创建半成品 objectURL；viewport 使用 generation token 和每帧克隆相机，迟到 Spark 渲染、像素后续处理与观察重绘失效；尺寸变化的 RT 等串行队列真正空闲后再释放，避免释放仍在途的资源。该方案取消的是外层等待与产物写入，不假称能物理中止已经进入 GPU/浏览器的任务。
- **元数据一致性**：3D 正式轨迹、`captureTrajRef`、`captureConfigRef.traj/rigRadiusM` 与档案使用自动取景后的实际值；4D ZIP `radiusM` 与档案 `autoFixed.rigRadiusM` 使用冻结实际半径；`retargetPoses` 移除 0.02m 硬下限，极小模型也按真实倍率缩放。
- **代码范围**：前端 `core/extractor.ts`、`CaptureViewport.tsx`、`core/trajectory.ts`、`OrbitCapturePage.tsx`、`core/trajectory.test.ts`；史册 `backend/database/migrations/seed_dev_knowledge_gaussian.py`、`backend/tests/test_dev_knowledge_seed.py`；无后端 API、表、字段、迁移或环境变量变更。
- **自动回归**：新增 Fibonacci 200 点预检上限、4D 侧视触边、4D 预检暂停取消、高瘦资产豁免、3D/4D 在途取消、永不返回等待取消、正常 void 完成、极小半径、4D 距离真源、4D 低覆盖平方根缩放、缩略图编码永不返回取消等测试；orbit-capture **30 files / 214 tests passed**。
- **质量门禁**：`tsc -b` 通过；本次 5 个修改文件 ESLint **0 error**（15 条既有 React Hook warning）；Vite production build 46.30s 通过。最终无并发负载完整前端 **145 files passed / 2 skipped，1364 tests passed / 11 skipped**，耗时 112.64s，原始日志已留存，未调整测试阈值。此前并发运行中 `App` 导入测试曾触发 120s 超时，单文件正对照 68.14s 通过，空载复跑通过；不把负载超时写成源码通过证据。全量 Lint 的 2 个 error 位于既有 `_patch-scenejson.mjs` 与 `answerCache.ts`，不在本次修改范围。
- **浏览器边界**：当前会话 Browser 面板未提供可交互视口，本轮 4D 按钮级复验（预检文案、侧视触边、暂停取消、输出参数实帧）未执行，记 **inconclusive**；前轮 3DGS 138/138 浏览器结果仅作为上一版证据，不冒充本轮 4D 证据。
- **经验史册**：保留首轮 `capture-quality-audit-five-fixes` 历史不覆写，`capture-quality-audit-lifecycle` 记录第二/三轮及种子增量修复共 14 次试错、8 条证据与 8 类关联；三条质量记录合计 22 次试错、16 条证据、18 条关联。种子只按稳定 UUID 追加缺失子记录，真实库人工字段核对不变、首次 `updated=1/skipped=43`、复跑 `updated=0/skipped=44`、`integrity_check=ok`；三条阶段均为 `verify`，真实浏览器项明确为 inconclusive。
- **自动功能任务补闭环**：KB-0047 汇总 5 次试错、5 条证据（4 passed/1 inconclusive）与 3 条质量历史关联，进入 `verify`；仅原本未人工修订的 `scope` 任务自动推进，真实库除该任务 decision/consequences/stage 外零人工字段变化。首轮 `feature_closure_updated=true`、复跑 false；证据见 `.workbuddy/dev-knowledge-orbit-feature-closure-state-20261129.json`。
- **回滚**：回退上述前端文件与种子脚本即可；业务数据库无 schema 变更。若要移除本地新增经验记录，先按稳定 UUID 备份对应 `dev_items` 及子表，不得直接删除整项目或既有历史。

## 十三、4D 交付包导出（2026-12-05）

- **目标**：训练完成后直接产出官方可接收的逐帧静态 3DGS 包，不再把内部训练包当交付。
- **接口**：`GET /api/v1/generation/opensplat/models/export?official=1&version=S07&profile_id=…`；返回 ZIP，目录固定 `ModelName/ModelName_Action_12fps/time_00000.ply…`。
- **命名**：ModelName 含版本（如 `RobotExpressive-S07`），Action 来自录制 manifest（如 `Dance`）；只保留字母/数字/`_`/`-`；版本后缀 `-12fps` 自动归一。
- **校验**：仅接受 13/25/49/97 帧；4 帧原型直接 400；单版本、单动作；动作文件夹无 meta/海报/清单。
- **前端**：动作区只保留「4D包」按钮；内部训练包不再出现在 UI。
- **数据库**：无新增表/列、无迁移；使用既有 `orbit_capture_sessions`、`dev_model_runs`、`opensplat_tasks`。
- **边界**：Mode C 上传未接通；S07 点数 66k–72k 低于官方建议 100k–160k；点数为建议项，不伪造门禁通过。

## 十四、训练环境审计与 CPU/GPU 镜像引导（2026-12-05）

- 入口：录制棚左栏「配置审计」图标；弹框两个页签：**硬件配置** / **CPU / GPU 镜像**。
- 后端：`GET /api/v1/generation/opensplat/hardware-audit` 的 `toolchain` 字段：
  - `docker`：是否安装、服务是否运行、runtime 列表；
  - `images`：`colmap:cpu`、`opensplat:cpu`、`colmap:cuda`、`opensplat:cuda` 是否本地存在；
  - `native_cpu`：`scripts/train_cpu_from_import.py` 是否内置；
  - `gpu`：NVIDIA 驱动/runtime/显存/未就绪原因；
  - `links`：官方 Docker、WSL、NVIDIA 驱动、CUDA WSL、Container Toolkit、OpenSplat、COLMAP、LibTorch 下载页。
- 镜像标签是**本地构建标签**，不是 Docker Hub 现成镜像；构建文件在 `vendors/openSplat/Dockerfile.cpu`、`Dockerfile.cuda-local`、`Dockerfile.base`、`validation/Dockerfile.colmap.cpu`。
- 红绿口径：原生 CPU 训练器存在即绿；Docker/GPU 镜像缺失、Docker 未运行、NVIDIA runtime 未配置均为红并给下载/构建链接。
- **无数据库变更**；接口只读本机状态，不写训练记录。

## 十五、训练日志索引与列表快路径（2026-12-05）

- **数据边界**：`opensplat_tasks` 存状态/进度/结果/日志指针/最终 metrics；原始日志留在 `backend/logs/opensplat/*.log`。
- **列表接口**：`GET /api/v1/experimental/tasks?engine=opensplat&fast=1&limit=&offset=` 只读 DB；`fast=0` 保留全量磁盘兜底，不属于前台热路径。
- **新增列**：`log_path`、`log_size`、`log_mtime`、`metrics_json`；`schema_sync` 启动自动补列，无新表。
- **运维任务**：任务管理中的 `training_log_index`（每小时）；只白名单扫描日志并回填 DB，不删日志、不执行自定义代码。
- **效果**：291 条任务 fast 查询约 0.16s；日志页首次约 1.6s、二次会话缓存约 0.4s；S07 25 条日志已入索引。
- **回滚**：前端改回非 fast、后端回退快路径/列/任务；原始日志不受影响。
