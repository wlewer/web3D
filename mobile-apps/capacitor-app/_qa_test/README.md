# 阶段2 手机端同步引擎 — 测试与防混乱说明

本目录是 `www/db-sqlite.js` 的**隔离验证套件**，不污染工程 `node_modules`（项目仅依赖 @capacitor-*，无测试框架）。

## 防混乱铁律（已落地于 db-sqlite.js）
1. **真实 schema 版本** 由 `PRAGMA user_version` 管理（非连接 version 参数），迁移幂等：探测列存在才 `ALTER ADD COLUMN`，旧库升级零丢数据。
2. **字段对齐远程**：`posters` 补 `sync_uuid/sync_version/deleted_at`；`models` 补 `updated_at`；与后端 `backend/app/api/v1/sync.py` 契约一致。
3. **统一写入口**：`posters.set/remove`、`models.cache` 自动追加 `change_log`，禁止散落裸写。
4. **游标防丢失**：`sync_meta` 维护 `last_pull_time`，pull 增量不重复、不漏。
5. **完整性校验**：`init()` 后 `validateSchema()` 检查关键列；缺列则 `schemaValid=false`，写方法安全降级（回退 localStorage），绝不静默写脏。
6. **零侵入**：`posters`/`models` 现有方法签名与返回结构不变，对 `index.html`/`viewer.html`/`me.html` 现有调用方完全兼容。

## 运行测试
```bash
cd mobile-apps/capacitor-app/_qa_test
node run-tests.mjs
```
使用内存版 SQLite 模拟器（sqlite-mock.mjs）注入 `CapacitorSQLite` 插件，覆盖 7 组 27 个断言：
- T1 迁移幂等 + 字段齐全
- T2 旧库 v1 升级（存量不丢）
- T3 schemaValid 校验
- T4 change_log 自动写入（upsert/delete）
- T5 push 回放 + 冲突标记（冲突保留待重试）
- T6 pull 落本地 + last_pull_time 游标
- T7 init 失败时写入安全降级

## 后续
- 阶段3：双设备联调（手机A改→push→手机B pull 验证增量/软删/冲突）
- 阶段4：切 PostgreSQL（后端零改业务代码，仅换引擎+迁移）
