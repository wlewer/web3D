# 持久化设计说明 · 3D / 4D 录制棚

> 2026-11-20 · 对应模块 `orbit-capture`（dev-one）
> 结论先行：**浏览器持久化可以保证单机录制正确，但不能替代数据库档案。**
> 本版已修复会导致“参数串模型/取不到”的关键问题；数据库档案仍需要官方后端单独建设。

## 一、数据分层

| 数据 | 当前存储 | 丢失影响 | 是否需要数据库 |
|:--|:--|:--|:--|
| 模型参数档案（snapshot、合格率、标星、海报） | localStorage + IndexedDB | 换设备/清缓存全没；无法复用优质参数 | **需要（跨设备/多人时）** |
| 会话（上次模型 + 参数） | localStorage + IndexedDB 字节 | 刷新后重配；离线恢复失败 | 可选（用户级同步） |
| 字段锁 | localStorage | 自动填覆盖手动值 | 可选 |
| 用户偏好（灯光/自修复/抽屉宽/可视化） | localStorage | 体验下降 | 不需要 |
| 模型字节缓存（≤400MB） | IndexedDB | 离线恢复失败 | 不需要（对象存储另议） |
| 录制帧 / 进度 | 内存 | 刷新/崩溃即丢 | 不需要（应做断点续采） |
| ZIP / MP4 交付物 | 用户文件系统 | 丢失需重拍 | 可选（对象存储归档） |

## 二、会直接导致数据错乱的点（本版已修）

1. **本地文件身份碰撞**
   - 旧 key：`file:文件名:大小`；同名同大小的不同文件共用缓存与档案参数。
   - 现 key：`file:sha256:<内容哈希>`（[core/session.ts](./core/session.ts)）。
   - 旧会话/旧缓存仍可按旧 key 恢复；新加载不再碰撞。

2. **签名 URL 身份漂移**
   - 旧 key：完整 URL（含 token/query）。
   - 现 key：`origin + pathname`；fetch/渲染仍用完整 URL。
   - 同一模型换 token 不再变成“新模型”。

3. **持久化 JSON 未深校验**
   - 会话恢复与档案套用原先把 `rec/traj/options` 整块透传，损坏字段可带入 NaN 尺寸、非法相机、未知运动来源。
   - 现统一经过 [core/persistValidation.ts](./core/persistValidation.ts)：
     - 数值钳制、枚举白名单、相机去重/数量一致性；
     - 相机列表与机位数不一致时按机位数重建，不静默缩成 1 台；
     - 无法修复的对象整块丢弃并回退默认，损坏档案拒绝套用。

4. **标星档案被数量上限淘汰**
   - 旧规则：40 条按 `updatedAt` 截断，标星也会被删。
   - 现规则：标星不占普通配额、永不因数量淘汰；普通档案仍保留最近 40 条（[core/profiles.ts](./core/profiles.ts)）。

5. **缓存淘汰可能删掉当前模型**
   - `pruneCache` 现排除当前 `pinModelKey`；本地文件没有 URL 兜底，删掉就再也恢复不了。

## 三、仍需处理（P1/P2，未在本版实现）

1. **写入失败可见**：localStorage 满/隐私模式目前只记 soft 日志，界面仍显示“已保存”。
   - 建议：持久化状态徽标 + 档案/锁导出/导入 JSON（含图片可选）。
2. **多标签页并发**：两个标签页会互相覆盖会话/档案（last-write-wins）。
   - 建议：`revision/updatedAt` 冲突提示，或单标签页写入锁 + `storage` 事件同步。
3. **资源一致性**：档案索引先写、海报异步写；立即刷新可能缺图，失败会留孤儿图。
   - 建议：启动时扫描 IndexedDB 未被引用的 key 做 GC，不删除仍被索引引用的图。
4. **进行中的帧没有断点续采**：长录制崩溃需重来。
   - 建议：OPFS/IndexedDB 分段落盘；这属于帧缓存，不进关系库。

## 四、数据库化建议（未实现，需官方后端）

### 必上库
- 模型参数档案：跨设备、多人共享、长期保留、按模型回找最优参数。

### 可选上库
- 会话与字段锁：用户级同步；必须带 `revision` 乐观锁。
- 数据集交付记录：只存元数据与对象存储 URL，不存帧本体。

### 不建议进关系库
- 模型字节缓存、录制帧、ZIP 内容、UI 偏好。

### 建议表 / 接口

```sql
orbit_capture_profiles (
  id uuid primary key,
  owner_id varchar not null,
  model_key varchar not null,       -- 内容哈希或官方模型 ID，必须跨设备稳定
  model_name varchar,
  kind varchar,
  hint varchar,
  url text,
  snapshot jsonb not null,          -- 版本化快照
  snapshot_v int not null default 1,
  summary jsonb,
  frames int,
  pass_rate numeric,
  poster_url text,
  gallery_urls jsonb,
  starred boolean default false,
  starred_at timestamptz,
  revision int not null default 1,
  created_at timestamptz,
  updated_at timestamptz,
  unique (owner_id, model_key)
);
```

接口：`GET /api/v1/orbit-capture/profiles`、`PUT`（按 `revision` 乐观锁）、`DELETE`、`POST /star`。
海报/网格走对象存储；ZIP 仍由用户下载或另存对象存储。

### 上库前必须满足
- `model_key` 跨设备稳定：URL 用规范化 URL；本地上传用内容哈希（本版已具备）。
- 服务端同样做 snapshot 字段校验与版本迁移，不能只信前端。
- 权限：按 owner/团队隔离；删除/淘汰策略需显式。

## 五、兼容与迁移

- 旧 `file:名称:大小` 会话/缓存仍可恢复；新加载使用 `file:sha256:...`。
- 旧档案记录不会删除；但同一模型的新身份可能无法自动关联旧档案（URL 规范化后可用 `profile.url` 做人工匹配）。
- 若后续接 DB，需要一次性迁移：localStorage 档案 → `orbit_capture_profiles`，图片 → 对象存储；迁移前先导出备份。

## 六、验证

- 单测 **93/93**：内容指纹/规范化 URL、会话脏数据、轨迹/机位/Rec/Options 校验、标星淘汰保护。
- 真实模型 UI 12/12；4D 布局 16/16；本模块 `tsc` 0 错。
- 未覆盖：浏览器内“同名同大小文件上传”端到端探针受面板热更新影响未作为验收；该行为由 `fileContentKey` 单测覆盖。
