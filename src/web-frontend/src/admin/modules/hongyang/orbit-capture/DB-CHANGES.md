# 数据库改动明细 · 3D/4D 录制棚（orbit-capture）

> 2026-11-20 · dev-one
> 给官方 DBA / 后端 / 运维的**逐项改动清单**。本模块首次引入服务端持久化。

## 0. 一句话结论

- 新增 **2 张表**：`orbit_capture_profiles`、`orbit_capture_user_state`
- 新增 **7 个接口**：`/api/v1/orbit-capture/profiles*`（含墓碑）、`/api/v1/orbit-capture/state`
- **不改任何既有表/列**，**不需要 Alembic 迁移**：由现有启动 `schema_sync` 的 `Base.metadata.create_all` 自动建表
- 不需要新增环境变量；沿用现有 `get_current_user` 鉴权

## 0.1 2026-11-22 增量：训练作品绑定（无表结构变更）

- 作品绑定写入现有 `orbit_capture_profiles.snapshot` JSON 的 `work` 子字段：
  `{ platform, url, workId, title?, boundAt, note? }`
- **不新增表、不新增列、不新增索引、不新增接口**；沿用 `PUT/GET /api/v1/orbit-capture/profiles`
- **不需要 Alembic/手工迁移**；旧行没有 `work` 时前端视为“未绑定”
- 旧客户端忽略未知 `snapshot.work`；回滚只需回退前端，数据库无需处理
- snapshot 体积上限仍为 512k 字符，作品绑定只占几百字节

## 0.2 规划中（尚未实施，勿按此迁移）

- [DIGITAL-STAGE-ROADMAP.md](./DIGITAL-STAGE-ROADMAP.md) §5.2 设计了 `stage_jobs`、`trained_works` 两张**未来**表，用于长任务与跨模型作品分析
- 当前代码**没有**创建这两张表，也没有对应迁移；P1 数字舞台复用 `scenes.data.stage` JSON，同样零迁移
- 只有当 P2/P3 评审通过后才实施；实施时必须补 DDL、迁移、回滚与权限测试

## 0.3 2026-11-22 P1a 增量（无 schema 变更）

- **无新表 / 新列 / 新迁移 / 新环境变量**
- 后端修复（仅代码）：生成接口 `created_by` 回退首个管理员；移除 `Model3D` 非法参数 `generation_engine`；`experimental.py` 的 dotenv 改为 `override=False`

## 0.4 2026-11-23 P2 增量：stage_jobs 任务队列表

- **新增 1 张表**：`stage_jobs`（视频角色等长任务状态机；queued/running/succeeded/failed/cancelled）
- **新增 4 个接口**：`POST/GET /api/v1/stage-jobs`、`GET /api/v1/stage-jobs/{id}`、`POST /api/v1/stage-jobs/{id}/cancel`
- 按 `user_id` 隔离；queued/running 可取消，其余状态取消返回 409
- 由启动 `schema_sync` 自动建表；**不改既有表/列，不需要 Alembic**
- GPU 训练 Worker 不在本仓库；本表先作为任务与失败码真源

```sql
CREATE TABLE stage_jobs (
    id VARCHAR(36) PRIMARY KEY,
    user_id VARCHAR(36) NOT NULL REFERENCES users(id),
    kind VARCHAR(24) NOT NULL DEFAULT 'avatar',
    status VARCHAR(16) NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    stage VARCHAR(32),
    input_url VARCHAR(1024),
    output_url VARCHAR(1024),
    error_code VARCHAR(64),
    message TEXT,
    params_json TEXT,
    result_json TEXT,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX ix_stage_jobs_user_id ON stage_jobs(user_id);
CREATE INDEX ix_stage_jobs_status ON stage_jobs(status);
CREATE INDEX ix_stage_jobs_user_status ON stage_jobs(user_id, status);
```

回滚：`DROP TABLE stage_jobs;`；不影响既有表与 P1 数据。

## 1. 表结构（PostgreSQL DDL）

> 与 ORM `backend/app/models/orbit_capture.py` 一致；实际部署无需手工执行，启动自动建。

```sql
CREATE TABLE orbit_capture_profiles (
    id VARCHAR(36) NOT NULL,
    tenant_id VARCHAR(36),
    created_by VARCHAR(36) NOT NULL,
    model_key VARCHAR(512) NOT NULL,
    model_name VARCHAR(255),
    kind VARCHAR(16),
    hint VARCHAR(255),
    url TEXT,
    snapshot JSON NOT NULL,
    snapshot_v INTEGER NOT NULL,
    summary JSON,
    runs JSON,
    frames INTEGER NOT NULL,
    pass_rate FLOAT NOT NULL,
    poster_data TEXT,
    gallery_data JSON,
    starred BOOLEAN NOT NULL,
    starred_at TIMESTAMP WITH TIME ZONE,
    version INTEGER NOT NULL,
    deleted_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE,
    updated_at TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id)
);
CREATE UNIQUE INDEX ix_orbit_capture_profile_owner_model
    ON orbit_capture_profiles (created_by, model_key);
CREATE INDEX ix_orbit_capture_profiles_created_by ON orbit_capture_profiles (created_by);
CREATE INDEX ix_orbit_capture_profiles_tenant_id ON orbit_capture_profiles (tenant_id);
CREATE INDEX ix_orbit_capture_profile_tenant ON orbit_capture_profiles (tenant_id, created_by);
CREATE INDEX ix_orbit_capture_profiles_deleted_at ON orbit_capture_profiles (deleted_at);

CREATE TABLE orbit_capture_user_state (
    id VARCHAR(36) NOT NULL,
    tenant_id VARCHAR(36),
    created_by VARCHAR(36) NOT NULL,
    session JSON,
    locks JSON,
    client_saved_at BIGINT,
    version INTEGER NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE,
    updated_at TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id)
);
CREATE UNIQUE INDEX ix_orbit_capture_user_state_created_by
    ON orbit_capture_user_state (created_by);
CREATE INDEX ix_orbit_capture_user_state_tenant_id ON orbit_capture_user_state (tenant_id);
```

### 字段语义

| 表 | 字段 | 说明 |
|:--|:--|:--|
| profiles | `created_by` | 用户 id（users.id），**唯一隔离键** |
| profiles | `model_key` | 跨设备稳定身份：URL = `origin+pathname`；本地上传 = `file:sha256:<hash>` |
| profiles | `snapshot/summary/runs` | 录制参数快照 / 决策摘要 / 历次采集摘要 |
| profiles | `poster_data/gallery_data` | 最新海报/网格 dataURL（最多 8 张），不存历史图片 |
| profiles | `starred/starred_at` | 优质参数标记，服务端不因数量淘汰 |
| profiles | `version` | 乐观锁；PUT 带旧 version → 409 |
| profiles | `deleted_at` | 软删墓碑：删除后保留一行供其他设备同步删除；upsert 自动复活 |
| user_state | `session` | options/traj/rec/recMode/gridOn（**不含模型字节**） |
| user_state | `locks` | 3D/4D/输出字段锁数组 |
| user_state | `client_saved_at` | 客户端保存毫秒时间，用于本地/远端新旧比较 |
| user_state | `created_by` | 每用户唯一一条 |

## 2. 接口

| 方法 | 路径 | 说明 |
|:--|:--|:--|
| GET | `/api/v1/orbit-capture/profiles` | 当前用户档案列表（按 updated_at 倒序） |
| GET | `/api/v1/orbit-capture/profiles/tombstones` | 当前用户已删档案墓碑（model_key + deleted_at） |
| PUT | `/api/v1/orbit-capture/profiles` | upsert（按 created_by + model_key）；body 带 `version` 时 CAS |
| DELETE | `/api/v1/orbit-capture/profiles/{id}` | 删除自己的档案；他人的返回 404 |
| POST | `/api/v1/orbit-capture/profiles/{id}/star` | body `{"starred": true/false}` |
| GET | `/api/v1/orbit-capture/state` | 当前用户会话参数；无记录返回 version=0 |
| PUT | `/api/v1/orbit-capture/state` | 保存会话/锁；带 `version` 时 CAS |

- 全部要求登录（`get_current_user`）；未登录 401
- 归属隔离：所有查询强制 `created_by == 当前用户`，**管理员也不跨用户改写**
- 体积上限（Pydantic 校验）：snapshot 512k 字符、summary 64k、poster 500k、gallery 8×300k、session 768k、locks 128k
- 响应/请求均为 snake_case；前端 axios 自动生成 camelCase

## 3. 代码改动位置（官方合并清单）

后端：
- `backend/app/models/orbit_capture.py`（新）
- `backend/app/models/__init__.py`（补 import，否则 schema_sync 不建表）
- `backend/app/schemas/orbit_capture.py`（新）
- `backend/app/services/orbit_capture_service.py`（新）
- `backend/app/api/v1/orbit_capture.py`（新）
- `backend/app/main.py`（注册 `/api/v1` 路由）
- `backend/tests/test_orbit_capture.py`（新，5 项）

前端（模块内）：
- `core/remoteProfiles.ts`（新）：档案拉取/合并/上传/删除/标星
- `core/remoteState.ts`（新）：会话/锁拉取与保存
- `core/userScope.ts`（新）：本地键按用户隔离 + 旧数据认领
- `core/session.ts / locks.ts / profiles.ts`：本地键改为用户作用域；档案增加 remoteId/version/dataURL
- `OrbitCapturePage.tsx / AssetLibrary.tsx`：登录后同步、远端图片兜底、远端删除/标星

## 4. 启动与建表

现有 `app/main.py` 启动流程会调用 `app.database.schema_sync.sync_schema(engine)`：
1. `Base.metadata.create_all` 自动建缺失表；
2. 对已存在表自动补缺失列（本次无新列加到旧表）；
3. 不需要手工执行 Alembic。

**部署步骤**：更新后端代码 → 重启后端 → 检查日志 `Database schema synced` → 验证接口 401/200。

## 5. 上线验证

```bash
# 表已创建（PostgreSQL）
psql -c "\d orbit_capture_profiles"
psql -c "\d orbit_capture_user_state"

# 未登录必须 401
curl -i http://<host>/api/v1/orbit-capture/profiles

# 登录后（替换 TOKEN）
curl -H "Authorization: Bearer $TOKEN" http://<host>/api/v1/orbit-capture/profiles
```

前端验收：登录后录一次素材 → 服务端出现档案行 → 全新浏览器登录同一账号 → 抽屉「模型档案」出现该模型（含海报），打开 4D 弹框参数与上次一致。

## 6. 权限与安全

- 不存密码/令牌/模型字节；只存参数、摘要、缩略图 dataURL
- 所有接口按 `created_by` 隔离；越权统一 404
- 图片体积有上限，避免超大 payload
- `model_key` 为内容哈希/规范 URL，不含本地路径

## 7. 回滚

1. 前端回退到无同步版本（本地缓存仍可用）
2. 后端移除 `orbit_capture` 路由注册与模型 import
3. 如确认不再需要服务端档案，再执行：
   `DROP TABLE IF EXISTS orbit_capture_profiles; DROP TABLE IF EXISTS orbit_capture_user_state;`
   （会删除所有用户远端档案，执行前先备份）

## 8. 已知边界

- 同一用户多设备/多标签并发保存为“最后一次写入优先”；状态接口带 CAS，冲突会重试并覆盖，不做自动合并
- 删除为软删墓碑（`deleted_at`），记录保留供跨设备同步；如需物理清理请由运维定期归档
- 服务端时间统一输出 UTC ISO（带 Z），避免 SQLite naive 时间导致新旧比较偏移
- 模型字节缓存仍只在浏览器 IndexedDB；跨设备只同步参数与图片，不传模型文件
- 旧 localStorage 档案在首次登录时自动上传（含最新海报/网格）；如上传失败会保留本地，下次登录重试

## 9. 2026-11-25 后台通用增量：开发经验与规范闭环

> 属于后台通用模块，不写 orbit_capture 业务表；列在此处供官方同批交接。

### 9.1 数据表与字段

当前共 **10 张物理表**（9 张实体表 + 1 张标签关联表），不改既有业务表/列；由现有 `schema_sync` 的 `Base.metadata.create_all` 自动创建。ORM 真源：`backend/app/models/dev_knowledge.py`；已在 `backend/app/models/__init__.py` 注册。

| 表 | 主键/唯一键 | 关键字段 | 用途 |
|:--|:--|:--|:--|
| `dev_projects` | `id`；`key` unique | `name/description/status/created_by/created_at/updated_at` | 闭环项目 |
| `dev_tags` | `id`；`(project_id,name)` unique | `project_id/name/color/created_at` | 项目内标签 |
| `dev_items` | `number` autoincrement；`id` unique；`feature_key` unique nullable | `project_id/title/summary/kind/priority/stage/owner/due_date`；`context/acceptance_criteria/failure_facts/root_cause/decision/consequences/verification_plan/prevention_rule/prevention_check`；`feature_key/reuse_count/version/created_by/created_at/updated_at` | 经验任务、公开编号 `KB-xxxx`；一个内置功能最多绑定一条自动闭环任务 |
| `dev_item_tags` | `(item_id,tag_id)` | 两个外键 | 多对多标签 |
| `dev_attempts` | `id` | `item_id/sequence/approach/outcome/observation/evidence_uri/created_by/created_at` | 试错历史 |
| `dev_evidence` | `id` | `item_id/title/kind/location/summary/result/created_by/created_at` | passed/failed/inconclusive 证据 |
| `dev_relations` | `id` | `item_id/target_item_id/relation_type/target_type/title/url/metadata/created_at` | 代码/仓库/插件/文档/测试/Issue/经验互链 |
| `dev_comments` | `id` | `item_id/content/created_by/created_at` | 补充说明 |
| `dev_activities` | `id` | `item_id/event_type/from_stage/to_stage/detail/actor/created_at` | 阶段与操作轨迹 |
| `dev_model_runs` | `id`；`uid` unique | `family_key/capture_session_id/import_uid/parent_run_uid/config_hash/artifact_sha256/gate_status/gate_json/promotion_stage/is_baseline/snapshot_json/memory/defects/correction/next_step/verdict/evidence_uri/version` | 训练版本履历、质量门禁、晋级与模型卡 |

- `dev_items.id` 是稳定 UUID 外键，**主键是自增 `number`**；UUID 查询用 `DevItem.id`，`KB-0025` 查询用 `DevItem.number == 25`。
- `dev_items.feature_key VARCHAR(80) NULL` 与唯一索引 `ix_dev_items_feature_key` 用于自动功能闭环；人工经验保持 NULL，多条 NULL 在 PostgreSQL/SQLite 均合法。旧库启动 `schema_sync` 只补列、不补索引，必须执行 §9.3 的索引迁移。
- `dev_relations.metadata` 是数据库 JSON 列，ORM 属性为 `metadata_json`；代码路径、行号、分支/版本存这里。
- 子表外键级联删除；`version` 为乐观锁版本，`expected_version` 冲突返回 409。

### 9.2 接口（25 个 OpenAPI 路径模板 / 31 个操作）

| 方法 | 路径 | 权限/说明 |
|:--|:--|:--|
| GET | `/api/v1/dev-knowledge/features` | 登录；版本化功能清单、资产关联状态、闭环任务与入口 |
| POST | `/api/v1/dev-knowledge/features/sync` | admin；按 `feature_keys` 幂等 provision，空数组=全部内置功能 |
| GET/POST | `/api/v1/dev-knowledge/projects` | 登录可读；admin 可建 |
| PATCH | `/api/v1/dev-knowledge/projects/{project_id}` | admin；改名/说明/归档 |
| GET/POST | `/api/v1/dev-knowledge/projects/{project_id}/tags` | 登录可读；admin 可建 |
| DELETE | `/api/v1/dev-knowledge/tags/{tag_id}` | admin |
| GET/POST | `/api/v1/dev-knowledge/items` | 登录可读/筛选（含 `feature_key`）；admin 可建 |
| GET/PATCH/DELETE | `/api/v1/dev-knowledge/items/{item_id}` | 登录可读；admin 可改/删 |
| POST | `/api/v1/dev-knowledge/items/{item_id}/stage` | admin；服务端阶段门禁 |
| POST | `/api/v1/dev-knowledge/items/{item_id}/attempts` | admin |
| POST | `/api/v1/dev-knowledge/items/{item_id}/evidence` | admin |
| POST | `/api/v1/dev-knowledge/items/{item_id}/relations` | admin |
| POST | `/api/v1/dev-knowledge/items/{item_id}/comments` | admin |
| GET | `/api/v1/dev-knowledge/stats` | 登录；汇总统计 |

模型训练履历新增 11 个路径模板/12 个操作：

| 方法 | 路径 | 权限/说明 |
|:--|:--|:--|
| GET | `/api/v1/dev-knowledge/model-runs` | 登录；版本列表/家族汇总/搜索 |
| POST | `/api/v1/dev-knowledge/model-runs/sync` | admin；从真实产物同步 |
| GET | `/api/v1/dev-knowledge/model-runs/compare` | 登录；版本对比 |
| GET/PATCH | `/api/v1/dev-knowledge/model-runs/{run_id}` | 登录可读；admin 补记人工结论 |
| GET | `/api/v1/dev-knowledge/model-runs/{run_id}/model-card` | 登录；模型卡 bundle/markdown/json |
| GET | `/api/v1/dev-knowledge/model-runs/{run_id}/provenance` | 登录；溯源 JSON-LD |
| GET | `/api/v1/dev-knowledge/model-runs/{run_id}/manifest` | 登录；版本 manifest |
| POST | `/api/v1/dev-knowledge/model-runs/{run_id}/export/gltf` | 登录；导出并校验 GLB |
| POST | `/api/v1/dev-knowledge/model-runs/{run_id}/baseline` | admin；家族基线 |
| POST | `/api/v1/dev-knowledge/model-runs/{run_id}/evaluate` | admin；质量门禁 |
| POST | `/api/v1/dev-knowledge/model-runs/{run_id}/promotion` | admin；晋级/拒绝/发布，override 留痕 |

写操作与 `AuditLog` 同事务；未登录 401，非 admin 写操作拒绝。`scope→decision→verify→reuse` 由 `stage_errors()` 检查；回退必须填 note。功能任务离开 `scope` 前，六类必需资产（frontend/backend_api/data_model/test/doc/repo）必须全部关联；`verify/reuse` 阶段修改已填写的 `decision` 必须同时提交 `change_note`，服务端保留 `decision_revised` 前后决策审计。

### 9.3 菜单、种子与部署

1. 更新前后端并重启，确认 `Database schema synced`。
2. 执行 `backend/database/migrations/seed_ops_menus.py`：`/admin/dev-knowledge` 与 `/admin/tasks` 同属 `/admin/tasks-group`，按 `route + scope='admin'` 幂等。
3. **功能闭环自动接入**：先执行 `backend/database/migrations/add_dev_item_feature_key.py`（旧库补 `feature_key` 唯一索引），再执行 `backend/database/migrations/seed_dev_knowledge_features.py`。首次为 `orbit-capture` 与 `gaussian-generation` 创建 1 个项目、5 个标签、2 条 scope 任务和 22 条资产关联；复跑必须 `created=0/relations_added=0`。也可在后台「功能闭环接入」中由 admin 手动同步，GET 不会隐式写库。
4. 执行 `backend/database/migrations/seed_dev_knowledge_gaussian.py`：要求上一步已创建 `key=orbit-gaussian` 项目和 `orbit-capture` 功能任务；44 条历史使用 UUID5，复跑不重复。脚本还会把已核验录制历史汇总到 KB-0047，仅对未人工修订的 scope 任务推进到 verify，4D 真机项保持 inconclusive。
5. 执行 `backend/database/migrations/seed_dev_knowledge_module.py`：首次创建 `key=dev-knowledge-module` 项目并写 4 条模块自身留档（架构、交付回滚、最终验收与重复犯错、自动功能闭环接入）；UUID5 复跑不重复。已有记录**只追加缺失试错/证据，不覆盖历史字段**，确定性 ID 去重，追加时写 `module_history_supplemented` 活动并递增版本。
6. 核对 `/health`、运行中 `/openapi.json` 的 25 个路径/31 个操作、`nav_menus` 同级关系和 `dev_*` 十张物理表。`feature_key` 列/索引就绪后，两个业务页徽章与 `/admin/dev-knowledge?feature=...&item=...` 深链才可用；功能详情中的「查看项目全部历史经验」使用 `/admin/dev-knowledge?project=<project_uuid>`，清除功能过滤但保留项目归属。

### 9.4 回滚

1. **先备份数据库**。本机导入前备份 `.workbuddy/web3d-before-dev-knowledge-history-v2-20261125.db` 与追加同步前备份 `.workbuddy/web3d-before-dev-knowledge-module-sync-v2-20261125.db` 均通过 `integrity_check=ok`。
2. 回退前端 `registry.ts` 与 `dev-knowledge/`；删除或隐藏 `route='/admin/dev-knowledge'` 的菜单行。
3. 回退后端路由与模型 import；旧表可保留不读。自动功能接入回退时先移除前端徽标/清单入口，再回退 catalog/feature service；`feature_key` 列与索引可保留，避免删除历史任务外键数据。
4. 仅在确认永久删除经验且已备份后，按子表到父表执行：

```sql
DROP TABLE IF EXISTS dev_item_tags;
DROP TABLE IF EXISTS dev_activities;
DROP TABLE IF EXISTS dev_comments;
DROP TABLE IF EXISTS dev_relations;
DROP TABLE IF EXISTS dev_evidence;
DROP TABLE IF EXISTS dev_attempts;
DROP TABLE IF EXISTS dev_items;
DROP TABLE IF EXISTS dev_tags;
DROP TABLE IF EXISTS dev_projects;
```

5. 删表不可逆，生产必须先在副本演练。

### 9.5 2026-11-25 自动功能闭环增量验证

| 检查 | 结果 | 证据 |
|---|---|---|
| 后端 manifest/幂等/六类资产门禁/权限/决策修订 | 11 passed | `backend/tests/test_dev_knowledge_features.py` |
| 迁移、种子、API 闭环组合 | 2026-11-26 史册补充后 22 passed | `.workbuddy/dev-knowledge-history-supplement-pytest-v2-20261126.log` |
| 前端清单、深链、徽标、项目历史直达、决策修订 | 2026-11-26 推送后 16 passed | `.workbuddy/dev-knowledge-postpush-vitest-20261126.log` |
| 类型检查与生产构建 | 2026-11-26 推送后通过；构建 13.53s | `.workbuddy/dev-knowledge-postpush-build-20261126.log` |
| 真实旧库迁移 | 首次补列/索引；复跑无变更 | 本地数据库 |
| 真实库功能种子 | 首次 2 任务/22 关联；二次零新增 | `.workbuddy/dev-knowledge-feature-closure-audit-20261125.json` |
| 历史保留 | 46 条人工任务仍存在 | 本地数据库 |
| 菜单与完整性 | 两个菜单同父级且可见；integrity=ok | 本地数据库 |
| 真实浏览器完整验收 | final25 passed：徽标/资产/项目历史/清单幂等/决策取消不改库，API/异常 0 | `.workbuddy/dev-knowledge-feature-closure-browser-audit-final25-20261125.json` |
| 需求逐项审计 | 2026-11-26：22 项通过，未满足项为空 | `.workbuddy/dev-knowledge-prompt-artifact-audit-20261126.json` |
| 模块自身史册追加 | 备份 integrity=ok；首轮 synced=1、次轮 synced=0；试错/证据无重复 | `.workbuddy/dev-knowledge-module-history-seed-idempotency-20261126.json` |

自动化测试不等同于真实功能验收，未覆盖项不得标记 passed。长验收脚本必须落盘并保留原始输出，不能把命令发出当成实际执行。此前全量前端仍有 1 个既有双射测试超时，全量后端收集仍有 known_poses 与 _rank_provider 两个既有错误，不宣称全量通过。完整规范见 [开发经验与功能闭环管控规范](../../../../../../../docs/04-开发文档/官方规范/开发经验与功能闭环管控规范-v1.0.md)。

## 10. 2026-11-29 录制反馈与 1080p 硬下限（零数据库变更）

- **不新增表、字段、索引、迁移、接口或环境变量**。
- 1080p 下限在前端统一执行：`core/resolution.ts` 为唯一真源；横屏最低 1920×1080、方图 1080×1080、竖屏 1080×1920。
- 旧 `orbit_capture_user_state.session` 中的 `captureHeight/height` 在读取时自动钳制，不写回破坏原记录；旧档案套用与正式出帧同样执行下限，不需要数据清洗。
- 回滚仅回退前端；数据库无需回滚。若回退前端，低分辨率输入能力会恢复，因此正式训练环境不建议回退到旧版本。

## 11. 2026-11-29 录制质量复审与经验史册增量（业务零 schema 变更）

- **业务数据库**：不新增表、字段、索引、迁移、接口或环境变量；`orbit_capture_profiles` / `orbit_capture_user_state` 结构不变。
- **经验库数据**：`seed_dev_knowledge_gaussian.py` 新增三条确定性 UUID 历史记录，不修改既有 41 条录制/高斯经验：
  - `capture-preflight-1080p`：预检 320px/SSAA 关闭/采样硬上限与正式帧 1080p 下限；3 次试错、4 条证据。
  - `capture-quality-audit-five-fixes`：首轮 Fibonacci 采样、4D 距离真源、跨机位自校、暂停取消、输出参数同步五项复盘；5 次试错、4 条证据。该记录保留历史，不被后续复审覆写。
  - `capture-quality-audit-lifecycle`：第二/三轮在途取消、generation token、RT 延迟释放、真实半径、输出 ref、同步锁、极小尺度、4D 距离、缩略图编码取消及历史种子增量保护；14 次试错、8 条证据、8 类关联。
- **阶段口径**：三条均为 `verify`；核心测试/类型检查/构建记 passed，本轮 4D 浏览器复验因视口不可用记 inconclusive，不提前进入 reuse。
- **本地导入证据**：导入前 SQLite backup `integrity_check=ok`；前两条首次 `records=43, created=2, skipped=41`、复跑 `created=0, skipped=43`；第三条首次 `records=44, created=1, skipped=43`、复跑 `created=0, skipped=44`。后续增量只追加缺失子记录：首次 `created=0, updated=1, skipped=43`、复跑 `created=0, updated=0, skipped=44`；导入后 `integrity_check=ok`，三条记录、22 次试错、16 条证据、18 条关联已逐项核对，人工标题/摘要/背景/验收/决策/失败事实/根因/阶段均保持不变。
- **自动功能任务补闭环**：`orbit-capture` KB-0047 新增 5 次试错、5 条证据（4 passed/1 inconclusive）和 3 条质量历史关联，阶段由 `scope` 进入 `verify`。真实库备份对比确认除该任务 `decision/consequences/stage` 外所有人工字段零变化；首轮 `feature_closure_updated=true`、复跑 false，`integrity_check=ok`。该增量只写经验库，不修改 orbit_capture 业务表。
- **模块自身纠错留档**：KB-0049「内置功能通过版本化 manifest 自动接入闭环」追加 4 次试错和 4 条证据，记录“有资产但无决策/证据”、幂等汇总、`replace_all` 通用锚点误插入、全新库部署顺序与浏览器未覆盖边界；首轮 `synced=1`、复跑 `synced=0`，原有人工字段与阶段不变，`integrity_check=ok`。证据见 `.workbuddy/dev-knowledge-module-closure-history-state-20261129.json`。
- **回滚**：业务库无需回滚。经验记录如需移除，按种子稳定 UUID 单条备份并删除其 `dev_attempts/dev_evidence/dev_relations/dev_comments/dev_activities/dev_item_tags` 后再删 `dev_items`；禁止删除整个项目或既有历史。

## 12. 2026-12-04 训练治理与录制→训练闭环（schema v1）

- 迁移脚本：`backend/database/migrations/add_training_governance_v1.py`（幂等；SQLite / PostgreSQL 均可执行）。
- 执行：`cd backend && python -m database.migrations.add_training_governance_v1`。
- 设计口径：全部为**增量列/新增表**，旧行使用列默认值，回退旧代码不会读坏；不删列、不改既有列类型。

### 12.1 新增表 `orbit_capture_sessions`（录制→训练不可变护照）

| 字段 | 类型 | 注解 |
|---|---|---|
| `id` | VARCHAR(36) PK | 会话主键 |
| `capture_token` | VARCHAR(80) | 客户端幂等令牌；唯一索引 |
| `import_uid` | VARCHAR(40) | `orbit_<8hex>`；唯一索引，训练 run 以它回关联 |
| `profile_id` | VARCHAR(36) | 录制档案；不设级联删除 |
| `created_by` | VARCHAR(36) | 归属用户 |
| `family_key` | VARCHAR(120) | 动作族（如 `brainstem-animation_0`） |
| `model_key` | VARCHAR(512) | 跨设备稳定模型身份 |
| `work_ref` / `scene_ref` | VARCHAR(160) | 作品/场景引用 |
| `status` | VARCHAR(24) | imported/training/... |
| `grade` / `grade_reason` | VARCHAR(8) / JSON | 训练素材等级与原因 |
| `frame_count` | INTEGER | 出帧数 |
| `manifest_json` | JSON | 机位、时刻、fps、分辨率、mask 等清单 |
| `artifact_uri` / `artifact_sha256` | TEXT / VARCHAR(64) | 素材包位置与哈希 |
| `manifest_sha256` | VARCHAR(64) | 清单哈希 |
| `created_at` / `finished_at` / `updated_at` | TIMESTAMP | 时间轴 |

### 12.2 `dev_model_runs` 新增治理字段

| 字段 | 类型 | 注解 |
|---|---|---|
| `capture_session_id` | VARCHAR(36) | 关联 `orbit_capture_sessions.id` |
| `import_uid` | VARCHAR(40) | 关联录制导入 UID |
| `parent_run_uid` | VARCHAR(120) | 重训/派生父 run |
| `config_hash` | VARCHAR(64) | 训练配置指纹，默认 `''` |
| `artifact_sha256` | VARCHAR(64) | 输入素材包哈希，默认 `''` |
| `model_sha256` | VARCHAR(64) | 产物模型哈希，默认 `''` |
| `gate_status` | VARCHAR(20) | 门禁状态；默认 `not_evaluated` |
| `gate_json` | JSON | 门禁明细（PSNR/SSIM/holdout/检查项） |
| `promotion_stage` | VARCHAR(20) | 晋级阶段；默认 `experimental` |
| `is_baseline` | BOOLEAN | 固定基线标记 |
| `promoted_by` / `promoted_at` | VARCHAR(100) / TIMESTAMP | 晋级人与时间 |
| `model_id` | VARCHAR(36) | 发布后的 `models.id` |

- 既有 `duration_sec`、`version_label`、`verdict`、`next_step` 本轮**不改结构**；`verdict` 由 API 按状态/机位/PSNR/门禁实时计算，库内 `unrated` 不是最终结论。

### 12.3 `opensplat_tasks` 新增血缘字段

| 字段 | 类型 | 注解 |
|---|---|---|
| `capture_session_id` | VARCHAR(36) | 录制会话 ID |
| `import_uid` | VARCHAR(40) | 录制导入 UID |
| `input_kind` | VARCHAR(24) | known_poses / colmap 等 |

### 12.4 新增索引

- `orbit_capture_sessions`：`capture_token`（唯一）、`import_uid`（唯一）、`(created_by, created_at)`、`(profile_id, created_at)`
- `dev_model_runs`：`capture_session_id`、`import_uid`、`gate_status`、`promotion_stage`、`model_id`
- `opensplat_tasks`：`capture_session_id`、`import_uid`

### 12.5 注解与数据

- ORM 侧：`orbit_capture.py` 主要字段带 `comment=`；`dev_knowledge.py::DevModelRun` 与迁移脚本头部逐项说明用途。SQLite 不支持列注释，以本表和迁移脚本为准。
- 数据回填：`scripts/backfill_training_duration.py` 从 `snapshot_json.telemetry` 回填 `duration_sec`，本地 129 条（`--apply` 已执行）；该脚本只补空值，不覆盖已有值。
- 闭环快照：`data/closedloop/2026-12-04/`（profiles 12 / sessions 111 / runs 126 / tasks 137）随分支提交，包含上述字段的真实数据。

### 12.6 回滚

- 推荐只回退代码，保留增量列/表；旧代码忽略未知列。
- 若必须清理：先备份并确认无引用，再删索引/新表；**禁止**在仍有训练数据时直接 `DROP TABLE orbit_capture_sessions`。
