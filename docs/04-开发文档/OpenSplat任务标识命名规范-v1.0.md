# OpenSplat 任务标识命名规范 (v1.1)

> 创建日期：2026-08-10 | 更新：2026-08-11（v1.2 runningTaskUidRef 同步 + 导入精修 source_uid；v1.3 通用化闭坑点 + 防错清单 + 跨项目迁移；v1.4 补充坑6-9 + 第八节规则引用契约锚点 6.10）| 优先级：P0（数据一致性基础）
> 定位：本文件只管「任务标识 uid 的命名 / 读写一致性 / 异步任务 id 映射」；磁盘目录与静态映射见 `OK-资源路径规范-v1.0.md`，两文档职责不重叠，各自领域维护。

## 一、唯一真源标识格式

**所有 OpenSplat 任务的唯一标识 = 带 `opensplat_` 前缀的 uid**

```
格式：opensplat_{8位十六进制}
示例：opensplat_e4f2440c、opensplat_1ca090cd
```

### 为什么用带前缀格式
- `generation.py` 初训（L451）：`uid = f"opensplat_{uuid}"` 已是系统原生格式
- checkpoint 文件命名：`opensplat_{uid}_{step}.ply`（train_pipeline.py 接收带前缀 --uid）
- Docker 容器 label：启动命令含 `--uid opensplat_xxx`
- **纯 uid 格式（如 `e4f2440c`）只允许在 API 入口参数解析时使用，不得作为存储/磁盘标识**

## 二、命名一致性矩阵（写 vs 读必须统一）

| 存储位置 | 标识格式 | 写入代码 | 读取代码 |
|:---|:---|:---|:---|
| 内存 store key | `opensplat_{uid}` | `store.set_task(store_uid, ...)` | `store.get_task(task_id)` |
| 训练日志 | `models/opensplat/opensplat_{uid}.log` | resume L1205 / generation | `_tail_opensplat_progress` glob |
| Runtime 快照 | `models/opensplat/opensplat_{uid}.runtime.json` | train_pipeline | `load_runtime_snapshot` |
| Checkpoint PLY | `models/opensplat/opensplat_{uid}_{step}.ply` | train_pipeline | `_CHECKPOINT_RE` 正则 |
| work_dir | `models/opensplat/_work_opensplat_{uid}*/` | train_pipeline | resume glob / batch_delete |
| meta.json | `models/opensplat/opensplat_{uid}.meta.json` | resume / generation | resume-resources |
| Docker 容器 | 启动命令 `--uid opensplat_{uid}` | resume | `_cleanup_opensplat_docker_containers` |

## 三、API 契约

### 前端 → 后端（PATH 必须带前缀，否则 404）
- 轮询 `GET /api/v1/experimental/task/{task_id}`：`task_id` 用后端返回的 `task_id`（带前缀）
- 续训 `POST /api/v1/experimental/task/{task_id}/resume`：`task_id` **必须带前缀**（如 `opensplat_e4f2440c`）；后端 `task_resume` 直接用该值做 STORE.get + 磁盘 glob，**不补前缀**。前端调用 `resumeTraining(item.task_uid)`，禁止传 `item.uid`（纯 uid，会查不到）
- 取消 `POST /api/v1/experimental/task/{task_id}/cancel`：`task_id` 带前缀（用 `runningTaskUidRef.current`）
- 早停 `POST /api/v1/experimental/task/{task_id}/early-stop`：`task_id` 带前缀
- 删除 `DELETE /api/v1/experimental/models/{uid}`：`uid` 可带/不带前缀，后端自动规范化

> 🔴 **URL 前缀铁律（v1.1 新增）**：`buildApiUrl(path)` 不做任何前缀补全，必须显式包含 `/api/v1`。
> 已踩坑：`/experimental/task/.../cancel` 与 `/experimental/task/.../early-stop` 缺 `/api/v1` → 404 → 取消/早停永不成功（即用户最早报的"取消未成功"根因）。所有 `/experimental/...` 调用必须写成 `/api/v1/experimental/...`。

### 后端 → 前端
- 初训成功返回：`uid`（带前缀）
- 续训成功返回：`task_id = opensplat_{uid}`（带前缀）
- `resume-resources` 列表项字段（注意两个字段含义不同）：
  - `uid` = **纯 uid**（如 `e4f2440c`，无前缀，来自 `f"{task_uid}"`）
  - `task_uid` = **带前缀**（如 `opensplat_e4f2440c`，来自 `f"opensplat_{task_uid}"`）
  - 前端列表显示用 `item.task_uid || item.uid`，**续训调用必须用 `item.task_uid`**（带前缀）

### 关键约束
- **写侧用带前缀**：resume 函数所有 `f"{uid}..."` 磁盘操作必须改用 `store_uid`
- **读侧兼容双格式**：`get_task_status` 先查原始 key，未命中自动尝试 alternate（去/加前缀）
- **续训选择器键**：前端续训入口一律传 `item.task_uid`（带前缀），禁止 `item.uid`（纯 uid）
- **URL 前缀**：所有 `/experimental/...` fetch 必须写 `/api/v1/experimental/...`（buildApiUrl 不补前缀）
- **🔴 runningTaskUidRef 同步铁律（v1.2 新增）**：任何会"启动一个后端训练进程"的入口（初训 startGeneration / 精修 startRefine / 续训 resumeTraining），在拿到实际运行 uid（带前缀）后**必须立即**写 `runningTaskUidRef.current = 该uid`。取消/早停接口用 `runningTaskUidRef.current` 发实际运行 uid，否则会发错 uid（初训 uid 或 null）导致取消/早停失败。
  - 初训：`runningTaskUidRef.current = data.uid || data.task_id`（startPolling 内已设）✅
  - 精修：`runningTaskUidRef.current = refineUid`（**v2.62 补，原缺失 = Bug#F**）
  - 续训：`runningTaskUidRef.current = resolvedTaskId`（**v2.62 补，原缺失 = Bug#G**）
- **🔴 导入精修 source_uid 铁律（v1.2 新增）**：从模型库导入精修时，必须把来源模型 uid 设为 `taskId`（即精修的 source_uid），使 `refine_{source_uid}` 与导入 PLY 来源一致、uid 复用正确。原导入只设 `resultUrl` 漏设 `taskId` → 精修 source_uid 错乱/每次生成新任务（**v2.62 补 = Bug#I**）。
- **禁止**：写用带前缀、读用纯 uid；或反之；禁止续训传纯 uid；禁止 fetch 漏写 `/api/v1`；禁止启动训练进程后不同步 runningTaskUidRef；禁止导入精修不设 taskId

## 四、历史兼容（旧任务）

磁盘上可能存在纯 uid 格式的历史任务（如 `e4f2440c.log`、`e4f2440c.runtime.json`）。

`get_task_status` 恢复分支依次尝试 `[原样, 带前缀/纯 uid]` 两种格式查找磁盘，确保旧任务也能恢复进度。

## 五、enforcement

- 新增 OpenSplat 相关代码：store key / 日志 / checkpoint / work_dir / Docker label 一律用带前缀 uid
- 禁止在写侧使用纯 uid 拼接磁盘路径
- Code Review 检查：`f"{uid}"` 出现时必须确认 `uid` 已带前缀（用 `store_uid`）
- 审计脚本：`tests/scan_opensplat_uid.py`（检查 experimental.py / generation.py 中 uid 用法）

---

## 六、🔴 闭坑点（本案踩过的真实雷，后续项目一律规避）

> 这些坑**不局限于 OpenSplat**，是「异步长任务 + 前后端 id 映射」类功能的通病。其他项目（如训练/导出/渲染任务）直接套用本节。

### 6.1 坑 1：URL 缺版本前缀 → 永远 404
- **现象**：`fetch('/experimental/task/x/cancel')` 返回 404，取消/早停"点了没反应"，用户以为功能坏了。
- **根因**：网关 `/api/v1` 前缀必须显式写，`buildApiUrl(path)` 不补前缀。
- **铁律**：所有业务 fetch 一律 `buildApiUrl('/api/v1/...')`；**禁止**裸 `/experimental/...`、`/task/...`。
- **验证**：上线前用 `tests/scan_hardcoded_urls.py` 扫前端，命中裸路径即阻断合并。

### 6.2 坑 2：取消/停止类接口用错 id（runningTaskUidRef 同步）
- **现象**：精修/续训进行中点"取消"无效，或早停发到错误进程。
- **根因**：前端用 `taskId` state 作为取消 id，但精修进程在后端注册为 `refine_{uid}`、续训为 `opensplat_{uid}`；且 `taskId` 在导入精修时可能是上轮 uid 或 null。
- **铁律（runningTaskUidRef 同步）**：
  1. 任何"启动一个后端异步进程"的入口（初训/精修/续训/导入精修），拿到**实际运行 uid** 后**立即**写 `runningTaskUidRef.current = 该uid`；
  2. 进程结束（成功/失败/取消）时 `runningTaskUidRef.current = null`；
  3. 取消/早停/查询进度**只**从 `runningTaskUidRef.current` 取值，绝不回退到 `taskId` state。
- **反面教材**：旧代码 `activeUid = runningTaskUidRef.current || taskId` —— 精修完成后 `runningTaskUidRef` 为 null 会回退到初训 uid，发出错误取消请求。

### 6.3 坑 3：导入/克隆场景 source id 未重置
- **现象**：从模型库导入一个模型做精修，结果每次都生成全新任务，无法复用历史 checkpoint。
- **根因**：导入时只设了预览 url（`resultUrl`），漏设 `taskId`（= 精修的 `source_uid`），导致精修端拿不到来源 uid。
- **铁律（导入即设源）**：任何"导入 X 作为 Y 的输入"的操作，必须同时设置「来源 id」与「预览数据」两个 state，禁止只设其一。

### 6.4 坑 4：列表项的"展示 id"与"操作 id"是两套字段
- **现象**：续训报错"任务不存在"，但列表明明显示着这个任务。
- **根因**：列表显示用 `task_uid`（带前缀），续训接口却传了 `uid`（纯 hex），后端按原值查 store/磁盘，纯 uid 查不到。
- **铁律**：列表项凡是"传给后端当 key"的字段，**一律用带前缀字段**（`task_uid`）；纯 uid 只允许在 UI 文本展示。

### 6.5 坑 5：读侧不兼容历史/双格式
- **现象**：旧任务进度恢复失败，新代码读不到老数据。
- **铁律**：读侧（`get_task_status` 等）先查原值，未命中自动尝试 alternate（去前缀 / 加前缀 / 双目录回退），保证存量数据可恢复。

### 6.6 坑 6：反复精修 → 双 `refine_` 前缀，闭环断裂
- **现象**：精修完成后再点"再次精修"，后端 uid 变成 `refine_refine_xxx`，与首次精修记录偏离，闭环（复用同一精修任务）断裂，且与模型库导入精修命名不一致。
- **根因**：精修完成后 `taskId` 已被设为 `refine_xxx`（v2.49 复用 uid），再次精修时 `source_uid` 直接传 `refine_xxx`，后端 `uid = f"refine_{source_uid}"` 不去前缀 → `refine_refine_xxx`。
- **铁律（source_uid 去前缀）**：`startRefine` 的 `source_uid` 必须 `replace(/^refine_/, '')`，保证 `source_uid` 始终是「源训练 uid」（opensplat_xxx），后端推导 `refine_opensplat_xxx` 稳定复用。

### 6.7 坑 7：failed 分支未清空"运行 id"
- **现象**：训练失败后点"取消"发到已失败 uid，返回 requested=false。
- **根因**：completed 分支清了 `runningTaskUidRef.current = null`，failed 分支漏清。
- **铁律**：所有终态（completed / failed / cancelled / reset）都必须清 `runningTaskUidRef.current = null`，否则后续取消/早停/续训取到过期 uid。

### 6.8 坑 8：续训入口传入精修产物 uid
- **现象**：从精修完成态/精修历史点"续训"，后端 `store_uid = opensplat_refine_xxx`，磁盘 `_work_opensplat_refine_xxx_*.ply` 找不到 → 续训失败。
- **根因**：精修产物（`refine_xxx`）无续训意义（无可续训 COLMAP），但续训入口未排除/去前缀。
- **铁律（续训去 refine_ 前缀）**：`resumeTraining(uid)` 入口与后端 `resume_experimental_task` 都对 `refine_` 前缀去前缀（前端去前缀 + 后端防御双保险），续训只基于源 opensplat_xxx work_dir。

### 6.9 坑 9：精修进行中刷新页面 → 轮询不恢复
- **现象**：用户精修到一半刷新页面，进度卡住、completed 不更新、闭环断裂。
- **根因**：持久化恢复轮询只判断 `processing/uploading`，漏了 `refining`。
- **铁律（恢复轮询覆盖全状态）**：缓存恢复轮询的条件必须覆盖所有"运行中"状态（processing/uploading/**refining**），且恢复时同步 `runningTaskUidRef.current`（ref 不持久化，刷新后为 null）。

### 6.10 通用防错清单（粘贴到任何"异步任务"功能 PR 模板）
- [ ] 所有 fetch 是否都走 `buildApiUrl('/api/v1/...')`？（无裸路径）
- [ ] 取消/停止/进度查询用的 id，是否来自"实际运行 id"引用（如 ref），而非可能失真的 state？
- [ ] 启动进程的 3 个入口（初训/精修/续训/导入）是否都同步了"运行 id"？
- [ ] 进程结束（completed/failed/cancelled/reset）是否都清空"运行 id"？
- [ ] 列表项的"操作 id"是否为带前缀字段，而非纯展示 id？
- [ ] 导入/克隆场景是否同时设置了"来源 id"与"预览数据"？
- [ ] 读侧是否兼容历史/双格式（前缀/无前缀/新旧目录）？
- [ ] **精修 `source_uid` 是否去 `refine_` 前缀**（避免双 refine_）？
- [ ] **续训入口是否排除/去 `refine_` 前缀**（精修产物不可续训）？
- [ ] **持久化恢复轮询是否覆盖 refining 状态 + 同步运行 id**？
- [ ] 取消/早停按钮是否仅在"运行中"状态可见/可用（非训练态隐藏，避免误点）？

---

## 七、跨项目迁移指引（让规范能被复用，而非一次性记录）

本规范抽象为 4 条可在任意项目落地的"id 映射铁律"：

1. **存储 id 单一格式**：系统内唯一标识固定一种格式（带前缀 / UUID / 雪花 id），写盘、写库、写消息队列 key 统一用该格式；展示用可裁剪，但**操作 key 绝不变换格式**。
2. **运行 id 独立引用**：长任务的实际运行实例 id，用专门的 ref/变量持有（初训 uid ≠ 精修 uid ≠ 续训 uid），取消/停止只认运行 id。
3. **导入即绑定源**：任何"以 A 为输入创建 B"的操作，必须同时落地 A 的 id 与 B 的预览数据。
4. **路由前缀显式化**：网关版本前缀（`/api/v1`）在客户端拼 URL 时显式写出，禁止依赖框架隐式补全（多数 fetch 封装不补前缀）。

> 其他项目若采用不同 id 格式（如纯 UUID），只需替换"带前缀"为"该格式"，铁律结构不变。

---

## 八、🔧 规则引用契约（供 `.codebuddy/rules/` / PR 模板自动触发对照）

> 本节定义**机器/规则可引用的固定锚点**，让"涉及异步任务 id 的改动"自动触发对照检查。
> 本文档防错清单的权威锚点 = **`## 六、🔴 闭坑点` 的 `### 6.10 通用防错清单`**（6.10.1 ~ 6.10.11）。

### 8.1 触发条件（满足任一即触发本规范对照）
- 改动涉及：任务 uid / task_id / store key / 磁盘 checkpoint / Docker label 的命名或读写；
- 改动涉及：轮询、取消、早停、续训、精修、导入精修等"异步长任务"逻辑；
- 改动涉及：前端 `runningTaskUidRef` / `resumeTraining` / `startRefine` / `startGeneration` 等入口；
- 后端 `experimental.py` / `generation.py` / `train_pipeline.py` 中增删 `f"{uid}"` / `f"opensplat_{...}"` / `f"refine_{...}"` 拼接；
- PR 描述含关键词：`续训` `精修` `任务id` `uid` `cancel` `early-stop` `resume`。

### 8.2 对照检查入口（规则文件直接引用此清单）
规则文件应要求 Agent 在改动前/后逐项核对 **6.10 通用防错清单**：
- 6.10.1 所有 fetch 是否走 `buildApiUrl('/api/v1/...')`？
- 6.10.2 取消/停止/进度查询用的 id 是否来自"实际运行 id"引用（ref）？
- 6.10.3 启动进程的 3 个入口是否都同步了"运行 id"（runningTaskUidRef）？
- 6.10.4 进程终态（completed/failed/cancelled/reset）是否都清空"运行 id"？
- 6.10.5 列表项"操作 id"是否为带前缀字段（task_uid），非纯展示 id（uid）？
- 6.10.6 导入/克隆是否同时设置"来源 id"与"预览数据"？
- 6.10.7 读侧是否兼容历史/双格式（前缀/无前缀/新旧目录）？
- 6.10.8 精修 `source_uid` 是否去 `refine_` 前缀（避免双 refine_）？
- 6.10.9 续训入口是否排除/去 `refine_` 前缀（精修产物不可续训）？
- 6.10.10 持久化恢复轮询是否覆盖 refining 状态 + 同步运行 id？
- 6.10.11 取消/早停按钮是否仅在"运行中"状态可用？

### 8.3 引用格式约定（后续建规则文件时照此写）
```markdown
# .codebuddy/rules/xxx.mdc 中应包含的引用块
涉及"异步任务 id"改动时，先读 `docs/04-开发文档/OpenSplat任务标识命名规范-v1.0.md`
第七节 → 锚点 `### 6.10 通用防错清单`，逐项核对 6.10.1~6.10.11，
未全部勾选不得提交/收尾。
```

### 8.4 防错清单版本戳
- 当前清单版本：v1.4（含 6.10.1~6.10.11）
- 任何对清单条目的增删，必须同步更新本锚点编号与 8.2 列项，保持"文档清单 = 规则引用源"单一真源。
