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
