# 官方对接说明 · HONGYANG 3D / 4D 录制棚

> 更新范围：`dev-one` 分支 `8d3e6d1..586435e`（2026-11-20）
> 适用对象：官方主线维护者 / 后端 / 数据库 / 前端平台

## 一、结论（先看这里）

本次更新**没有新增数据库字段、没有数据库迁移、没有新增后端接口、没有改动路由注册**。

- 改动文件共 **34 个**，全部位于：
  `src/web-frontend/src/admin/modules/hongyang/orbit-capture/`
- 模块目录之外的改动：**0 个**。
- 因此不存在“官方只更新 Hongyang 代码、却漏掉数据库/接口”的风险：**只更新该模块目录即可完成升级**。

## 二、官方需要执行的操作

1. 从 `dev-one` 拉取到 `586435e`，或 cherry-pick `8d3e6d1..586435e`。
2. **整体更新 `orbit-capture/` 目录**，不要只挑 `.tsx`：
   - 新增 `core/datasetIntrinsics.ts`、`core/framingPreset.ts`、`core/locks.ts`、`core/supersample.ts`、`core/coverage.ts`
   - 新增对应 `*.test.ts`
   - 新增 `CHANGELOG.md`、本 `INTEGRATION.md`
3. **无需**执行 Alembic/SQL 迁移，**无需**新增环境变量，**无需**注册新接口。
4. 校验模块入口仍然存在（本次未改动，官方主线原本已有）：
   - `src/web-frontend/src/admin/core/menu/registry.ts`：`OrbitCapture: '/admin/media/orbit-capture'`
   - `src/web-frontend/src/admin/layout/components/AdminLayout.tsx`：`FLUSH_ROUTES` 含 `/admin/media/orbit-capture`
   若官方主线与 `8d3e6d1` 一致，这两处无需任何操作。

## 三、模块依赖的既有能力（均未改动）

| 能力 | 用途 | 归属 |
|:--|:--|:--|
| `GET /api/v1/models/`（分页/名称搜索） | 模型库、动态模型列表 | 官方既有 API，只读 |
| 官方登录令牌与 axios 拦截器 | 鉴权、错误提示 | 官方既有 |
| `POST /api/v1/system/errors/report` | 运行时异常上报（经官方 `errorReporter`） | 官方既有，模块只调用 |
| React / Ant Design / three.js / JSZip | 页面、渲染、打包 | 既有前端依赖 |

本模块**不新增**任何服务端写入、不建表、不注册路由、不改官方文件。

## 四、浏览器端持久化（不是数据库）

以下数据只存在用户浏览器，升级/清缓存不会影响服务端；如需跨设备同步，属于**新增需求**，必须单独设计表与接口，本版未实现。

| 存储 | 键名 / 库名 | 内容 | 兼容策略 |
|:--|:--|:--|:--|
| localStorage | `oc.session.v1` | 上次模型与录制参数快照 | `v:1` 校验，非法字段丢弃 |
| localStorage | `oc.framingLocks.v1` | 3D 轨迹 / 4D 阵列 / 输出字段锁 | 版本校验 + 字符串去重 |
| localStorage | `oc.profiles.v1` | 模型档案索引（参数快照、摘要、海报 key） | 版本/结构容错 |
| localStorage | `oc.viz.v1` | 画布可视化设置 | 归一化后写回 |
| localStorage | `oc.autoFixParams`、`oc.trainingLighting`、`oc.drawer.width` | 用户偏好 | 缺失走默认 |
| IndexedDB | `oc-cache-v1 / models` | 模型字节缓存（≤400MB，按最旧淘汰） | 可随时清空，仅影响断网恢复 |
| IndexedDB | `oc-profiles-v1 / assets` | 档案海报/网格图 Blob | 与 `oc.profiles.v1` 成对清理 |

## 五、可选的“服务端档案”需求（未实现）

如果官方要求模型档案跨设备/多人共享，需要新增：

- 数据库表（建议字段）：`model_key`、`name`、`kind`、`snapshot`(JSON)、`summary`(JSON)、`frames`、`pass_rate`、`poster_url`、`created_at`、`updated_at`；
- 接口：`GET/PUT /api/v1/orbit-capture/profiles`（按 `model_key` upsert）；
- 迁移脚本与权限点。

**这些都不在本次提交中**。当前版本完全不依赖它们；在未完成上述后端改造前，只更新 Hongyang 模块目录即可正常使用。

## 六、验证方式

```bash
# 模块单测
cd src/web-frontend
npx vitest run src/admin/modules/hongyang/orbit-capture/core

# 类型检查（仓库其他模块存在既有无关报错，本模块应为 0）
npx tsc -b 2>&1 | grep -i "orbit-capture"
```

验收基线：单测 76/76；真实 4D 实录 17/17；每机位独立包 4/4；UI/操作探针全绿。

---

维护约定：后续若新增数据库字段、接口或路由，必须在本文件“结论/官方操作”两节显式标注，并在 `CHANGELOG.md` 写明迁移步骤；不允许只提交模块代码而不声明后端变更。
