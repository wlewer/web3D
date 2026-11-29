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
- 后端：新增 9 张 `dev_*` 表、14 个 `/api/v1/dev-knowledge/*` 路径；写操作要求 admin，阶段门禁在服务端强制执行。
- 自动功能闭环：`dev_items.feature_key` 唯一绑定内置功能；版本化清单自动 provision 项目、标签、scope 任务和六类资产，业务页徽标双向深链；功能详情可直达所属项目全部历史经验，不被自动任务过滤割裂；同步只补缺失关联，不覆盖人工决策/试错/证据。
- 决策保护：进入 verify/reuse 后修改已填写决策必须提交变更原因；活动轨迹保留修订前后内容。功能任务离开 scope 前六类资产必须齐全。
- 历史：`seed_dev_knowledge_gaussian.py` 导入 41 条录制与生成高斯系列经验；`seed_dev_knowledge_module.py` 在独立项目写入 4 条模块自身留档（架构、交付回滚、最终验收与重复犯错、自动功能闭环接入）；均为 UUID5 幂等，已有记录只追加缺失试错/证据，不覆盖历史。
- 设计参考：Plane 的任务流动、Backstage 软件资产目录/TechDocs、ADR 决策历史；只借鉴设计模式，未整套引入外部平台。
- 完整表/字段/接口/部署/回滚见 [DB-CHANGES.md](./DB-CHANGES.md) §9；新增功能如何接入清单、开发阶段如何留痕见 [开发经验与功能闭环管控规范](../../../../../../../docs/04-开发文档/官方规范/开发经验与功能闭环管控规范-v1.0.md)。
- 当前验证：2026-11-26 推送后聚焦后端 API+种子+功能闭环组合 22 passed（含六类 `asset_kind` 门禁逐项负对照）、开发经验界面 16 passed、类型检查通过、生产构建 13.53s 通过；真实 Edge final25 完整验收通过（两个徽标真实点击、各 11 条资产、项目历史 43 卡片/四列、清单幂等同步、取消决策修订不改库、API/运行时错误 0）；22 项需求逐项审计通过。完整前端 1313 passed、11 skipped、1 failed（既有 pointCloudSkeleton 双射测试 120 秒超时，2 个 worker RPC 超时）；全量后端收集有 known_poses 与 _rank_provider 两个既有错误。上述全量缺口未修复，不宣称全量通过。

## 十一、录制反馈与 1080p 硬下限（2026-11-29）

- **问题与修复**：3DGS 开拍后先执行全分辨率 SSAA 自动取景预检，蓝色采集相机十余秒不动。现预检长边限制为 320px、关闭 SSAA，并在预检阶段驱动采集相机；底栏明确显示“自动取景预检”，支持暂停/取消。正式出帧仍保持目标分辨率与 SSAA。
- **硬门槛**：训练素材短边不得低于 1080px；横屏最低 1920×1080、方图 1080×1080、竖屏 1080×1920。`core/resolution.ts` 是唯一真源，UI 预设、输出面板、旧会话/档案恢复、3DGS/4DGS 直接出帧入口统一钳制；SD720 预设已移除。
- **数据库/接口**：无表、字段、迁移或接口变更；旧会话恢复时自动提升 `captureHeight/height`，不需要数据清洗。
- **验证**：orbit-capture core 29 files / 198 tests passed；TypeScript、ESLint、Vite production build 通过；真实浏览器确认横竖屏仅提供 1080p 及以上档位，3DGS 开拍约 1 秒显示预检并推进，约 9 秒进入正式帧，最终完成 138/138 帧。
- **回滚**：回退本次前端模块即可；数据库无变更。回滚后会恢复旧的预检行为与低分辨率输入能力，不建议用于正式训练。
