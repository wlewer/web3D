# LOD 转换 GPU 通道稳定化 — 闭环复盘与实现 v1.0

> 日期：2026-10-11 ｜ 状态：**已验证稳定（生产实录）**
> 里程碑：房子结构图（264MB / 117 万高斯）GPU 通道 4 档流式 LOD 建造成功
> `exit=0 · 13m13s · 10/10 分块 · 48.64MB · 通道:GPU(auto)`

---

## 一、结论速览

| 项 | 内容 |
|---|---|
| 症状 | LOD 组装步（tag-lod）反复 `DXGI_ERROR_DEVICE_HUNG (0x887A0006)`，当天 4 连挂 |
| 表象误导 | UI 显示「建造异常: sqlite3.IntegrityError UNIQUE」——**报错记账本身又报错，掩盖真因** |
| 真因 | **Windows TDR（超时检测恢复）**：官方 splat-transform 3.10.0 的 tag-lod 组装核心是纯 GPU compute 的 k-means Lloyd 循环（`dist/lib/gpu/gpu-kmeans.d.ts`，官方注释 "k-means mostly waits on the GPU"），单次命令队列占用超过 Windows 默认 ~2 秒 → 系统强拆 GPU 设备 |
| 解法 | 注册表 `TdrDelay=20` + `TdrDdiDelay=20`（管理员）+ 重启电脑；软件层配套 5 项修复 |
| 验证 | 修正前：~2m07s 必死；修正后：**13m13s 一次通过，10 个 k-means 阶段全绿** |

---

## 二、时间线实录

```
上午        石头绿植园 / 7b095e08 / sample-dragon2 —— 同一条 GPU 组装链路全部成功
下午        房子结构图 5ad1c623：抽稀三档全成功(53.5s+81.8s+108.2s) → 组装 19:17 DEVICE_HUNG
            驱动更新至 32.0.101.7088（未重启整机）
晚间 4 连挂 20:22 / 20:26（塞尔维亚展览馆）、21:03 / 21:04（房子结构图重试）
            —— 两轮均在 k-means 阶段死，第二轮连 create command queue 都 DEVICE_REMOVED
21:19:50    TdrDelay=20 + 重启后重试（复用粗档，跳过全部抽稀）
21:33:05    exit=0，10/10 分块落盘，原子发布完成 ✅
```

关键判据：驱动更新**没有**解决问题（更新后仍 2 连挂），TDR 修正**立即**解决——根因在系统层不在驱动版本层。

---

## 三、双层问题剖析

### 3.1 表层：sqlite UNIQUE 掩盖真因（已修）

- 当天上午新加的「任务启动即写 DB 记录」与失败/成功路径的**裸 INSERT** 撞 `task_id` UNIQUE；
- 异常被外层捕获后 status.json 被覆盖成「建造异常: sqlite...」，**GPU 真实死因完全不可见**；
- 成功路径同款 bug：即使转换成功也会被误报成异常（产物其实在盘上）。

**修复**：失败/成功两路径统一改用幂等 `_upsert_db_record()`（`model_convert.py:738`），更新分支补齐 `file_size/source_format/target_format` 字段同步。此后 UI/status.json 永远显示真实原因（本次实录即证据：失败时准确显示 DEVICE_HUNG 全文）。

### 3.2 深层：GPU 组装被 TDR 掐死（已修，本次里程碑）

源码对照（本地 `node_modules/@playcanvas/splat-transform`）：

- `GpuKmeans.run`：完整 Lloyd 迭代跑在 GPU（iterations × assign→update compute dispatch）；
- CLI 无 `--gpu-backend` 切换参数（仅 `-g <n|cpu>` 整体切 WARP，大模型小时级不可用）；
- 组装命令 `-g 0` = WebGPU/Dawn/D3D12 通道。

失败模式：`k-means [####] (failed) 21.125s` + `GetDeviceRemovedReason: DEVICE_HUNG` —— 长计算流触发 TDR。注册表修正：

```cmd
reg add "HKLM\SYSTEM\CurrentControlSet\Control\GraphicsDrivers" /v TdrDelay    /t REG_DWORD /d 20 /f
reg add "HKLM\SYSTEM\CurrentControlSet\Control\GraphicsDrivers" /v TdrDdiDelay /t REG_DWORD /d 20 /f
:: 生效需重启电脑；验证：reg query 同键，值 0x14
```

---

## 四、闭环代码逻辑详解（`backend/app/api/v1/model_convert.py`）

整条链路七个机制模块，环环相扣：

```
提交任务 → _upsert_db_record(启动记录)
        → morton 预排序(复用检测) ──┐
        → 抽稀三档(逐档复用检测) ──┤ _lod_tmp 缓存区（失败保留）
        → 组装 tag-lod ────────────┘
        → 产物校验(lodLevels/分块落盘/叶子数)
        → 原子发布(_publish_lod_product)
        → _upsert_db_record(completed) + Model3D 回写
```

1. **统一 CLI 执行器 `_run_cli_capture()`（:2070）**：所有官方 CLI 调用唯一入口。线程池执行不冻事件循环；stdout 活动泵 `_pump` + 双看门狗（stall 仅 GPU 路径 / timeout 通用）；GPU 失败自动等 ~30s 适配器自恢复后重试一轮（`cpu_fallback=False` 组装禁用 WARP 兜底）。

2. **GPU 遥测（:2131-2216）**：GPU 步骤运行期每 5s 采样 3D 利用率+显存（PowerShell Get-Counter），起步/每 30s/结束汇总落 run.log，为 hang 归因提供负载画像。fail-soft：计数器不可读只记一次提示。*遗留：本机 Get-Counter 读不到，待换 typeperf 实现（不影响主流程）。*

3. **Morton 预排序（:2405-2422）**：转换前一次性 `--morton-order`（`-g cpu`，264MB 实测 2.0s），消除 "spatially incoherent" 警告、改善抽稀 IO 局部性；**带复用检测**（`output_morton.ply` 存在即跳过）。注：264MB 模型抽稀总耗时基本持平（瓶颈是 merge priorities 纯计算），对 967MB 级大模型收益才显著。

4. **粗档复用（失败不报废）**：`_coarse_0/1/2.ply` 逐档检测存在即复用。实录：重试时 1 秒内全部复用、跳过 4 分钟抽稀直进组装。此设计的前提是抽稀走 CPU 确定性计算、结果可安全复用。

5. **残缺产物清理**：组装失败时自动清除半截分块目录（`1_0/` 等）与未完成的 lod-meta.json——GPU hang 中断写出的分块是残缺数据（官方亦 "aborting, a corrupted GPU result must not be written"），绝不复用；只保留确定性的 ply 缓存。

6. **产物校验 + 原子发布（:2031/:2036）**：发布前校验 `lodLevels` 与声明的分块全部落盘、叶子节点数对齐（实录 "lodLevels=4, 10 个声明分块全部落盘, 16 个叶子节点"），然后 `_publish_lod_product` 原子搬移到模型目录——杜绝半成品被前端消费。

7. **幂等记账 `_upsert_db_record()`（:738）**：启动/进度/完成/失败四条路径统一 upsert，`task_id` UNIQUE 冲突从机制上消除；完成路径同步回写 Model3D（stream_format 信号 + LOD URL 双保险）。

---

## 五、验证对比（同一模型、同一命令、同一机器）

| 轮次 | 环境 | 结果 |
|---|---|---|
| 19:17 / 21:03 / 21:04 | TDR 默认 2s | 组装 ~2m07s 处 k-means DEVICE_HUNG，两轮全灭 |
| **21:19 重试** | **TdrDelay/TdrDdiDelay=20 + 重启** | **13m13s exit=0，10/10 分块，48.64MB，4 档 LOD** |
| **22:11 第二例**（batch-lod-ff5b829d-1 → supersplat/30269d18） | 同上 | **22m32s exit=0，13/13 分块，16 叶子，GPU(auto)** |

分块落盘节奏全程平稳（~1.7min/块：1_0→1_1→1_2→0_0..0_3→2_0..3_0），无一次设备复位——TDR 判定实锤闭环。

**第二例的额外意义（源选择策略生效实证）**：该模型入库展示格式为 SOG，但转换日志显示
`源:原始PLY直转`——"LOD 建源优先原始 PLY"策略自动规避了 SOG→PLY 二次量化，且批量 LOD
入口（batch-lod）与单条转换走的是同一条稳定 GPU 通道。当日两例（264MB/13m13s 与
22m32s/13 分块）全绿，GPU 通道稳定性从"单例"升级为"可复现"。

---

## 六、稳定运行守则（铁律）

1. **DB 记账只准走 `_upsert_db_record`**，任何路径不得对 convert_tasks 裸 INSERT（UNIQUE 教训已写进代码注释）。
2. **组装失败后的 `_lod_tmp`**：ply 缓存（morton+粗档）保留复用；分块目录/半截 meta 必须清除。
3. **改注册表/驱动后必须重启整机**，服务重启不重置 D3D12 内核态。
4. **TdrDelay=20 是本机 GPU 组装的生命线**，重装系统/换机后需重新设置并验证。
5. 组装期间避免并发重度 WebGPU 页面（viewer 预览等），降低设备竞争。
6. run.log 是唯一事实源：失败先看 run.log 尾部 CLI 输出，UI 报错仅是记账投影。

---

## 七、遗留与后续

- [ ] GPU 遥测改用 typeperf/PDH 实现（本机 Get-Counter 计数器读不到）；
- [ ] 回写 stream_url 观察项：第二例回写落了单级 `meta.json`（非 lod-meta.json），当前靠 models API
      的 has_lod 动态改写与前端 stream_format 路由双兜底，无实际影响；后续统一回写 lod-meta 优先；
- [ ] 967MB 级大模型上量化 morton 预排序的抽稀提速收益（预期分钟级→秒级 IO）；
- [ ] 批量转换存量 STREAMING 模型时按「有原始 PLY 优先」原则走本闭环（方案见《模型加载提速-StreamedSOG技术方案-v1.0》）；
- [ ] 若未来换独立显卡机器，TDR 修正可保留（无害），组装耗时应大幅缩短。

---

## 八、防破坏指南（变更守则：每个环节的不变量）

> 本节是给未来改代码的人（包括 AI）看的：**改之前先对照"破坏方式"，改完必须跑"验证方法"**。
> 任何一环被破坏，症状都会是"转换失败"或"真因被掩盖"——届时回到本表逐项排查。

| # | 环节 | 关键位置 | 不变量（破坏即出事） | 典型破坏方式 | 改完如何验证 |
|---|---|---|---|---|---|
| 1 | DB 记账 | `_upsert_db_record()`（:738） | 启动/进度/完成/失败**四条路径全部 upsert**，`convert_tasks` 对同 `task_id` 只允许一行 | 新增任何路径时顺手写 `ConvertTask(...)` + `db.add()` 裸 INSERT → UNIQUE 撞车 → 真因被「建造异常: sqlite」掩盖（本次事故起点） | 转一次模型，查表无重复 task_id；故意失败一次，status.json 显示真实 GPU 原因而非 sqlite |
| 2 | CLI 执行器 | `_run_cli_capture()`（:2070） | ① 阻塞执行必须在 `run_in_executor` 线程池；② stdout 泵持续喂 `_last_act`；③ stall 看门狗只对 GPU 路径生效；④ 组装 `cpu_fallback=False` | 有人图省事改回 `subprocess.run` 同步等待 → 事件循环冻结、状态轮询 8s 超时；或给 CPU 步骤开 stall → 合法长抽稀被误杀 | run.log 出现 "CLI 启动/CLI 结束" 成对行；CPU 抽稀 >600s 不被 kill |
| 3 | morton 预排序 | `:2405-2422` | ① 复用检测在先（存在即跳过）；② `-g cpu`（纯 CPU 确定性）；③ 产物固定落 `_lod_tmp` | 把 morton 产物写到共享目录/被任务清理逻辑误删 → 复用失效，大模型每次多花预排序+抽稀时间 | 连跑两次，第二次日志出现 "morton 预排序: 复用已存在 output_morton.ply" |
| 4 | 粗档复用 | `_lod_tmp/_coarse_*.ply` | **只复用 CPU 确定性产物**（morton+粗档）；GPU 中断产物（分块目录/半截 lod-meta.json）必须清除且永不复用 | "好心"把分块目录也纳入复用 → 半成品被发布，前端加载坏数据；或失败清理误删 ply 缓存 → 重试白跑 4 分钟抽稀 | 制造一次失败后 `ls _lod_tmp/`：只有 ply 文件，无 `数字_数字` 目录；重试日志出现三行 "粗档复用已存在" |
| 5 | 校验+原子发布 | `_publish_lod_product()`（:2036） | 校验（lodLevels/声明分块全落盘/叶子数）**先于**发布；发布是原子搬移非渐进写入 | 跳过校验直接发布 / 改成边转边写目标目录 → 半成品可被前端消费 | 成功日志必须同时有 "产物校验通过" 和 "原子发布完成" 两行 |
| 6 | GPU 遥测 | `:2131-2216` | 纯观察者：fail-soft，任何异常只记提示、**绝不影响主流程**；CPU 步骤跳过 | 遥测异常向上抛 / 采样阻塞主线程 → 转换被观测代码搞挂 | Get-Counter 不可用时日志出现一行 "GPU 遥测不可用" 且转换照常完成 |
| 7 | TDR 注册表（系统级） | `HKLM\...\GraphicsDrivers` | `TdrDelay=0x14`、`TdrDdiDelay=0x14`，**改后必须重启整机** | 重装系统/换机后遗忘 → 组装回到 ~2min 必死；误以为要回滚驱动（无效方向） | `reg query` 两值均为 0x14；跑一次 GPU 组装活过 2m07s 历史死亡窗口 |
| 8 | 引擎消费契约 | lod-meta.json + stream_format | 引擎按 `GSplatOctreeParser` 对 basename=lod-meta.json 自动路由；models 接口 has_lod/stream_format 动态改写 stream_url | 改产物目录结构/改名 meta 文件/动 `_getParser` 路由 → 前端静默回退慢速 SOG 通道 | showcase 打开该模型，Network 面板确认加载的是 lod-meta.json + 分块瓦片而非整包 SOG |

**总原则：这条链路的每个"看起来多余的检测/校验/清理"都是用真实事故换来的——删除前先在本文档找到它对应的那次事故。**

---

## 九、快速恢复手册（3 步回到今天的成功状态）

适用场景：后续代码更迭把转换搞坏了、换了新机器、或重装系统后要重建稳定转换能力。

### 第 1 步：代码回到锚点

```bash
git tag lod-gpu-stable-20261011        # = 提交 5d5b388，本里程碑全部代码
git diff lod-gpu-stable-20261011 -- backend/app/api/v1/model_convert.py   # 审查后续改动动了哪些环节
git checkout lod-gpu-stable-20261011   # 需要时整体回退（或按上表只修破坏点）
```

### 第 2 步：系统层核对（新机/重装必做）

```cmd
reg query "HKLM\SYSTEM\CurrentControlSet\Control\GraphicsDrivers" /v TdrDelay
reg query "HKLM\SYSTEM\CurrentControlSet\Control\GraphicsDrivers" /v TdrDdiDelay
:: 两值均须 0x14（20）。不对就按本文第三章命令重打，然后重启电脑。
```

### 第 3 步：重跑转换并按"日志核对清单"验收

转换记录点重试（有 `_lod_tmp` 缓存则 1 秒复用粗档），run.log 依次核对：

```
[✓] morton 预排序: 复用已存在 output_morton.ply     （或首次: exit=0 预排序完成）
[✓] 抽稀 LOD1/2/3 粗档复用已存在（或首次 exit=0 ×3）
[✓] 45% 组装官方 lod-meta（流式分块）... → CLI 启动 -g 0
[✓] 活过 2m07s（历史死亡窗口）且分块目录持续增长
[✓] CLI 结束: exit=0
[✓] 产物校验通过: lodLevels=4, N 个声明分块全部落盘
[✓] 原子发布完成
[✓] completed 100% 建造完成！4 档流式 LOD
```

八行全绿 = 与 2026-10-11 里程碑等效的稳定转换。任何一行缺失，回到第八章对照表定位被破坏的环节。
