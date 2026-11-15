# 模型加载提速技术方案 — Streamed SOG（lod-meta.json）真流式 LOD

> **版本**: v1.0
> **日期**: 2026-10-07
> **目标**: showcase 点击模型后 **≤1.5 秒**出现 L1 动态效果（现状 3~19 秒），根治"海报干等"
> **范围**: showcase 引擎为主，手机端/其他终端复用同一套格式与链路
> **约束**: 最大化复用现有转换工具链（admin/settings/model-convert + splat-convert-service），改动最小化

---

## 1. 现状取证（为什么慢）

### 1.1 加载链路时间线（扎尕那 110MB「STREAMING」实测）

| 时刻 | 事件 |
|---|---|
| 1.2s | 引擎模块就绪（wb:progressive 等安装完成） |
| **4.5s** | 引擎内 L1 起跑（m15 早期播种生效，`__wbLiveSplats` 播种） |
| 4.5s → 17.5s | **主线程被独占 ~13s**：zip 解压 + 6 张 webp 纹理解码 + 797 万点 GPU 上传；期间揭幕消息/轮询/定时器全部冻结 |
| 19.6s | L1 广播穿透阻塞到达父页 → 海报开始淡出 |
| 25s+ | L2 填充（spanMs 设计时长） |

### 1.2 根因

- "STREAMING" 是**播放形态标签**，数据格式实为 **SOG zip 一次性下载**：`SogBundleParser`（vendor-engine.js:69146）`downloadArrayBuffer` 全量下载 → `parseZipArchive` → `DecompressionStream` inflate → 6 张 webp 纹理 Asset 解码 → `GSplatSogData` → GPU 上传。**数据全部就绪前无法建渲染数据**，L1 物理上不可能更早。
- 解码/上传在主线程 ⇒ 阻塞期间父页"聋"（postMessage/轮询/定时器全部排队），这是"海报早退类"方案的天花板。

### 1.3 一个此前未发现的坏味道（本次审查发现）

`model_convert.py:2765 /model-convert/build-lod`（"生成分层流式 LOD 数据"）是**一次未完成且格式不兼容的尝试**：
1. 用 `splat-transform input output.sog -i 1 -w` 生成 3 个 "LOD" 文件——但 `-i` 是 **SH 压缩迭代参数，不改变点数/精度** ⇒ 三个文件内容几乎相同，并非真 LOD；
2. 随后调用 `splat-transform build-lod ...` 合并——**v2.4.0 根本没有该子命令**（3.x 才有）⇒ 必然失败；
3. fallback 手写 `{version:1, levels:[{url,quality}]}` 自制 meta——**与引擎 `GSplatOctreeParser` 期望的八叉树格式（nodes + lods[].fileIndex + 瓦片 file）完全不匹配**，引擎无法消费。
4. 前端 `LodConvertPanel.tsx`（321 行）**未接入** build-lod/auto-optimize 路由 ⇒ 替换该实现对前端零影响、零回归。

---

## 2. 现有转换工具链盘点（复用面）

> ★★ 2026-10-07 深挖修正（重要）：admin「自动转流式」界面背后走的是 **`scripts/build-multi-lod-v4.mjs`**（model_convert.py:1641，参数 chunk_count=256/chunk_extent=16/ratios=0.25,0.6,1/iterations=3），产物 `format:"playcanvas-octree"`。
> **实测（opensplat 2562 点模型，5s 完成）**：产物 lod-meta.json + 0_0/1_0/2_0 瓦片（非打包 SOG），按 §5.0 的 12 项对照表 **全部兼容引擎 GSplatOctreeParser**；**最粗层瓦片合计仅 10.7KB**。
> ⇒ **方案 A 的转换管线在本地已经存在且可用**——不需要再引入 splat-transform 生成 lod-meta（它在本方案中的角色收敛为「SOG→PLY 还原」工具）。
> ⇒ 现状真正的问题是：① 界面/SOG 大模型转换超时失败（46 条记录中 SOG 源全败：流式纹理解压超时 ~60s CPU）；② `models/converted/` 下尚无任何 lod-meta.json 产物入库（LOD 模式从未端到端跑通到 showcase）；③ 引擎消费链（列表 API LOD 优先 → ?content=lod-meta）未端到端验证。
> ⇒ **修正后的主攻方向：端到端打通（PLY 源转换 → showcase 加载 → L1 时延实测）+ SOG 源超时治理，而不是重写转换管线。**

### 2.1 路由全景（backend/app/api/v1/model_convert.py，3463 行）

| 路由 | 功能 | 与本方案关系 |
|---|---|---|
| `POST /model-convert/upload` | 上传并转换（异步） | 入库双产物挂载点 ① |
| `POST /model-convert/from-library` | 从模型库选模型转换 | 挂载点 ② |
| `POST /model-convert/register-local` | 本地路径注册模型（免上传） | 挂载点 ③ |
| `POST /model-convert/auto-optimize` | 全格式自动优化 → SOG | **保留不动**（.sog 产物给现有管线） |
| `POST /model-convert/build-lod` | "分层流式 LOD" | **替换实现**（伪 LOD → 官方 lod-meta，接口形状不变） |
| `POST /model-convert/sort-by-contribution` | 按贡献度重排点序 | 不动 |
| `GET /model-convert/status/{task_id}` | 状态轮询 | 不动（替换实现沿用 _write_status） |
| 其他（serialize-large/anchor-compress/analyze…） | — | 不动 |

### 2.2 转换服务与 CLI 版本（三处不一致，需统一）

| 位置 | 版本 | lod-meta 写出 |
|---|---|---|
| `services/splat-convert-service/package.json` | `@playcanvas/splat-transform: ^2.4.0` | ❌ |
| 全局 CLI（`splat_client` 的 CLI 回退路径用它） | v2.4.0 | ❌ |
| `node_modules/@playcanvas/splat-transform`（web 依赖） | 3.2.0 | ❌（仅读取路由） |
| **npm latest** | **3.10.0** | ✅ **`lod-meta.json` 输出 + `--lod-chunk-count/--lod-chunk-extent/--lod-chunk-min`** |

### 2.3 引擎侧（backend/static/supersplat-viewer26）

- `GSplatOctreeParser`（basename === `lod-meta.json` 自动路由）+ `GSplatOctreeResource` + `GSplatHybridRenderer` **已内置**；
- `m16-wb-octree.js` 已实现「首帧自动预取全树最粗 LOD」（= L1 剪影）+ Morton 空间交错（消除扫掠锋面）+ 并发提升，**有 HKU streaming 模型实证**；
- 已知缺口：hybrid 材质为 WGSL，四层「微尘收细 / tone 渐变」的 GLSL 注入不覆盖 octree 路线 ⇒ 需 m17（m16 头注释已规划，fail-soft）。

### 2.4 社区参照（2026-10 检索实证）

- **PlayCanvas 官方 `splat-transform`（MIT，npm 3.10.0）**：`lod-meta.json` 输出为一等公民特性，官方文档 "Generating Streamed SOG" / "LOD Streaming"；
- **Aholo Viewer**（群核科技 2026-05 开源）：chunk-level LOD + 流式调度 + Morton Sort，自带转换工具，手机端 10 亿级；
- **Spark 2.0**（World Labs）：splat-based LOD + progressive streaming；
- **Gaussian-Splat-Lite**（WilliamLiu-1997）：three.js Streaming LOD 含 SOG/RAD。

---

## 3. 源格式 → lod-meta 转换代价对比

| 源格式 | 转换路径 | 速度 | 画质损失 | 推荐度 |
|---|---|---|---|---|
| **PLY（原始高斯）** | 分块 → SOG 编码（WebGPU 加速） | 最快 | 无（仅一次量化） | ★★★★★ **上传即转的黄金源** |
| **SPZ** | 量化解码 → 分块 → SOG 编码 | 快 | 无额外 | ★★★★★ |
| **SPLAT** | 读浮点 → 同上 | 快 | 无 | ★★★★ |
| **SOG（已压缩）** | webp 解码 → 反量化 → 分块 → **重编码** | 慢一倍以上 | **二次量化损失** | ★★ 仅存量无原始文件时 |
| **meta.json（非打包 SOG）** | 同 SOG | 慢 | 有 | ★★ |

**定稿**：主路径 = **上传/入库时从原始 PLY/SPZ 一步生成双产物**（`.sog` 现有兼容 + `lod-meta.json` 快速加载）。**绝不做"SOG → lod-meta"主路径**（慢且有二次量化损失）；存量只有 SOG 的旧模型可降级转换（可行但有损），或从留档原始 PLY 重转。

---

## 4. 三方案对比与选型

| | 方案 A：Streamed SOG 真流式 LOD（根治·推荐） | 方案 B：骨架预烘焙双通道（过渡） | 方案 C：预取 + 缓存（辅助） |
|---|---|---|---|
| 原理 | 转换时产出 `lod-meta.json` 多 LOD 分块包；引擎 octree 路线 + m16 首帧预取最粗 LOD 直接消费 | 额外烘焙 35% 抽样 `.skel.sog`（1~3MB）与主包并行下载，先到先渲 | 卡片可见即预取 meta+粗层；Cache Storage 缓存瓦片 |
| L1 时延 | **≈0.8~1.2s**（引擎启动 0.5s + lod-meta/粗层 <0.5s + 解码毫秒级） | 首次 ≈2~3s | 首次无改善；二次 ≈0.5s |
| 手机端 | ✅ 首包 ≤1MB | ✅ | ✅ 缓存命中场景 |
| 改动量 | **中偏小**：升级 CLI 3.10.0 + 替换 build-lod 实现（零回归）+ 管线挂载 + m17 | 中 | 小（纯前端） |
| 风险 | m17 WGSL 四层观感补齐 | 双份存储、切换衔接 | 仅二次访问收益 |

**选型：A 主根治 + C 同步辅助 + B 过渡**。A 的全部构件已被证实存在（官方 CLI 3.10.0、引擎 octree 路线、m16 预取、convert-service 基础设施、build-lod 路由壳子），缺的只是**依赖升级 + 实现替换 + 管线挂载**。

---

## 5. 技术方案（对齐现有代码的最小改动路径）

> ★★ 2026-10-07 PoC 实测修正（见 §5.0）——以下命令与输入格式以 §5.0 为准。

### 5.0 PoC 实测结论（已完成，产物在 .workbuddy/tmp/lod-poc/）

**✅ 核心风险结清：splat-transform 3.10.0 产出的 lod-meta 与引擎 GSplatOctreeParser 字段 12 项逐项对照全部匹配，引擎侧零适配代码。**
**✅ 体积达标：141 万点 scene.ply → 两档 LOD（全量 141 万 + 抽稀 7.5 万），最粗层合计 0.914MB（<1MB），lod-meta 本体 2.4KB。**

四个必须遵守的实施修正（第一版文档的命令/格式假设有误）：

| # | 修正项 | 说明 |
|---|---|---|
| 1 | `--lod-chunk-count` 单位是 **K** | 源码 `binSize = chunkCount * 1024`：要表达 26 万点/块写 `256`（写 262144 会变成 2.68 亿点/块 ⇒ 退化为单块单 LOD） |
| 2 | **lod-meta 输出只接受本地 .ply 输入** | `.sog`/`.spz`/非流式 `meta.json` 一律被拒（`lod-meta.json output requires a single streamed-SOG/LCC/LCC2 input, or local PLY input(s)`）⇒ 存量 SOG 模型必须先还原 PLY |
| 3 | **单个 PLY 只产出 lodLevels=1**（纯空间分块，最粗层=全量） | 真多分辨率必须：`-d <count>` 预抽稀出粗档 + `--tag-lod 0/1` 组装两份输入 |
| 4 | **`/static-models` 白名单拦截 `lod-meta.json`**（backend/app/main.py:58-102：`.json` 仅放行 basename===meta.json） | 白名单需为 lod-meta 加例外（或按前缀放行），否则产物 404 |

**实测可用命令（Run F 通过）**：
```bash
splat-transform src.ply -d 75000  out/_coarse.ply          # ① 抽稀档（7.5 万点）
splat-transform src.ply --tag-lod 0 out/_coarse.ply --tag-lod 1 \
                out/lod-meta.json --lod-chunk-count 256    # ② tag0=最细(tag1 输入排前=最粗？见下)
# 实际语义：--tag-lod <n> 标注其后输入的 lod 层级；产物 counts=[1417077, 75000]（0=最细）
```
> 注意：`-F` 在 3.10.0 已是 `--filter-floaters`；抽稀是 **`-d`** 且必须是最后一个 action、输出为 .ply。
> 转换耗时参考：141 万点 = 抽稀 15s + 组装 6s ≈ 21s（一次性离线成本）。

### 5.1 依赖升级（已完成 CLI 部分）

- ✅ `npm i -g @playcanvas/splat-transform@3.10.0`（注意装到 PATH 解析的 npm 前缀，本机为 `/c/Users/boston/AppData/Roaming/npm`）；
- ⏳ `services/splat-convert-service`：`@playcanvas/splat-transform` → `^3.10.0`（阶段 3 随端点一起）；
- 验证：`splat-transform --version` = 3.10.0 ✅。

### 5.2 替换 `/model-convert/build-lod` 实现（接口形状不变；输入收窄为 .ply）

保留路由路径、请求体（`file_path`）、响应字段（`task_id/status/lod_meta_path/lod_url/message`）与 `_write_status` 轮询协议，**仅替换内部实现**为 §5.0 实测通过的两步命令：

```bash
# ① 粗档抽稀（点数按模型规模定：目标粗层 ≤1MB）
splat-transform "<input.ply>" -d <coarseCount> "<lod_dir>/_coarse.ply"
# ② 组装两档 lod-meta（tag 0=最细全量、1=粗档；--lod-chunk-count 单位是 K）
splat-transform "<input.ply>" --tag-lod 0 "<lod_dir>/_coarse.ply" --tag-lod 1 \
                "<lod_dir>/lod-meta.json" --lod-chunk-count 256
```

- 删除旧的三次 `-i 1` 伪 LOD 循环、不存在的 `build-lod` 子命令调用与手写 meta fallback；
- **输入收窄为 `.ply`**（.sog/.spz 由管线先还原 PLY，见 §5.3）；非 PLY 输入返回明确错误提示；
- `--lod-chunk-count 256` 起步（=26 万点/块）实测调优（目标：最粗层合计 ≤1MB）；
- 产物目录沿用 `OUTPUT_DIR/<task_id>/`，`lod_url` 沿用 `/static-models/converted/<task_id>/lod-meta.json`；
- **前置适配**：`backend/app/main.py` 静态白名单放行 `lod-meta.json`（否则产物 404，见 §5.0 修正表 #4）。

### 5.3 管线挂载（上传/入库双产物）

- `upload` / `from-library` / `register-local` 成功产出 `.sog` 后，**追加** lod-meta 生成步（异步任务链，沿用现有 status 机制）；
- 原始 PLY/SPZ 优先；仅 SOG 的存量走**两步降级**：`splat-transform x.sog x.ply`（还原 PLY）→ 按 §5.2 生成 lod-meta（可行但慢、有二次量化损失）；
- **不改动** auto-optimize（SOG 产物路径）与其余路由。

### 5.4 元数据与前端路由

- models 表/模型接口增加 `stream_format = 'lod-sog'`（无该字段/值为空 = 现有 SOG 行为，完全向后兼容）；
- ShowcasePage：`stream_format==='lod-sog'` 时 iframe `?content=` 指向 lod-meta URL（引擎按 basename 自动路由 octree parser，**零引擎适配**）；其余模型走现有 SOG 链路。

### 5.5 揭幕信号（海报衔接）

- 新增信号：m16 预取完成（最粗 LOD 首帧可渲染）→ postMessage `wb:octree-ready` → 父页揭幕；
- 与现有 `startPhasePoll`（L1/L2/L4 直查）和 `wb:stage` 双通道并存，先到先揭（幂等）；
- 海报压暗过渡维持默认关（`?posterdim=1` 可选）。

### 5.6 m17-wb-octree-fx.js（四层观感补齐）

- WGSL uniform 注入：`uWbSkelK`（微尘 35% 收细）+ `uWbTone`（0.4→1.0 渐变）对齐 m13~m15 语义；
- **fail-soft**：octree 路线无注入时回退引擎原生"局部渐显"，绝不抛错断渲染；
- m15 时间轴/卡顿补偿语义沿用（count 播种对 octree 需实测适配）。

### 5.7 方案 C（预取 + 缓存）

- IntersectionObserver：卡片进入视口即预取 lod-meta + 最粗层瓦片（`fetch` + Cache Storage）；
- 二次打开毫秒级；对手机端弱网收益最大。

---

## 6. 可执行步骤（分阶段）

| 阶段 | 内容 | 验收 |
|---|---|---|
| 1 | CLI/依赖升级 3.10.0 + 替换 build-lod 实现 | 对扎尕那/纳玛象各出一份 lod-meta 包；记录最粗层体积与瓦片数 |
| 2 | 单模型 PoC：`?content=` 指向 lod-meta 端到端 | 点击 → 最粗层剪影 ≤1.5s（抽帧取证）；拖拽/滚轮/单击对焦/双击飞近全通过 |
| 3 | 管线挂载（upload/from-library/register-local 双产物）+ stream_format 元数据 + 前端路由 | 后台转换工具页一键产出双产物；showcase 按 stream_format 自动路由 |
| 4 | m17 WGSL 四层观感补齐 | octree 模型 L1 微尘收细/tone 渐变与 SOG 路线观感一致 |
| 5 | 方案 C 预取/缓存 | 卡片可见即预取；二次打开 ≤0.5s |
| 6 | 闸门 + 批量 | `verify-l1-latency.mjs`（≤1.5s 断言）入回归；存量 STREAMING 模型批量转换；手机端验收 |

**回归保障**：现有闸门 `verify-camera-fx.mjs`（交互 8 项）与 `_verify-l1l4-frames.mjs`（抽帧）每阶段必跑；SOG 旧链路零改动（未转换模型行为不变）。

---

## 7. 风险清单

| 风险 | 等级 | 缓解 |
|---|---|---|
| splat-transform 3.10.0 输出的 lod-meta 与引擎 GSplatOctreeParser 版本兼容性 | 中 | 阶段 1 PoC 先行验证（HKU 模型同为该格式实证过）；不兼容则锁版本调参 |
| octree 路线四层观感（WGSL 注入）工作量超预期 | 中 | fail-soft：先上"引擎原生局部渐显"，m17 渐进补齐 |
| m15 时间轴对 octree 路线 count 播种适配 | 中 | `__wbLiveSplats` 钩子已覆盖 GSplatWorldState（octree 同类），实测调优 |
| 批量转换耗时（110MB 级单模型数分钟） | 低 | 后台异步任务 + 现有 status 机制；优先转换 showcase 高频模型 |
| 双产物磁盘占用（+30~50%） | 低 | 转换产物目录独立，可按需清理细层瓦片 |
| 旧 build-lod 伪实现已产生的产物 | 低 | 伪格式引擎本就无法消费，替换后自然作废 |

---

## 8. 结论

1. "1 秒内毫秒级 L1"**可以根治**：把 L1 渲染数据从 110MB 主包中分离为 ≤1MB 的最粗 LOD 分片，并让它随点击即取（方案 A）；
2. 全部构件已验证存在：官方 CLI 3.10.0（lod-meta 输出）+ 引擎 octree 路线 + m16 预取 + 现有转换服务/路由壳子——**改动集中、影响面可控**（前端面板零改动、SOG 旧链路零改动）；
3. 方案 C 与 m17 是体验补齐项，可并行推进；
4. 现有 `build-lod` 伪实现正好是替换位（无回归风险），这是本方案"改动小、影响小"的关键。

---

## 9. 附录：2026-10-07 转换链路故障复盘与修复（实施记录）

### 9.1 看门狗误杀健康转换（P0，已修复）

**现象**：任务 3696fb0e（7b095e088055.ply，79.9MB）CPU 转换 40 分钟进度恒 80%、"已等待 1404 秒"，22:09:38 被判"疑似卡死 24 分钟无输出进展"终止；22:30 又被外层 `wait_for(3700)` 以">60 分钟"二次标记失败。期间 `lod-meta.json`（97KB，规范 octree 树）与 `0_0/` 瓦片 webp 实际在正常产出。

**根因（两个叠加）**：
1. `_total_output_size()` 只 `iterdir()` 顶层文件——splat-transform 把瓦片写进 `0_0/` 子目录，监控不可见 → 顶层大小恒定 → idle 计时到 STALL_TIMEOUT（79.9MB ⇒ 1497s ≈ 24min）触发误杀；
2. 外层硬编码总超时 3600/3700s，大文件 CPU 转换（30-60min）会被硬顶截杀（8/26 那批"流式纹理生成超时（>60分钟）"失败同源）。

**修复**（model_convert.py）：`_total_output_size()` 改 `os.walk` 递归；`_scan_output_files()` 改 `rglob` 递归并钳制进度 ≤100；总超时动态化（小文件 60min、大文件 120min）。

### 9.2 Node 转换服务秒级 500（已修复）

**根因**：`services/splat-convert-service` 依赖仍为 2.4.0，但 `splat-service.js` 已按 3.x API 写（且 `extname` 未导入直接 ReferenceError）——3.x 把 FS 抽象重构为 `fileSystem.createSource()/createWriter()`，2.x 的 exists/open/list 接口调用即抛。

**修复**：依赖升级 3.10.0（^3.10.0，npmmirror）；`splat-service.js` 重写为 **spawn 包内 CLI**（`node .../bin/cli.mjs -g cpu -w ...`），不再耦合库内部 FS 抽象；对外接口契约（convert/plyToSog/plyToGlb/buildLod/analyzePly/plyToMetaJson）不变，后端 `splat_client.py` 零改动。analyzePly 改为纯 JS 解析 PLY 头。已冒烟验证：PLY→meta.json+7 webp、analyze 正常，服务重启后 /api/health 与 /api/convert/analyze 实测通过。

### 9.3 源文件冗余（回答"要不要复制源文件"）

- **从模型库转换（from-library）**：点云源**零复制**，直接引用 `models/` 原路径（model_convert.py 已固化铁律）——这是推荐路径；
- **从"选择文件"上传（upload 接口）**：HTTP 上传字节必须落盘一次（`input.ply`），转换**成功后自动删除**，仅失败/续传场景保留；
- 当前任务目录的 `input.ply` 副本 = 上传接口落盘 + 模型库原件并存所致（同一文件传了两次）。**规避方法**：模型已在库中时，用"本地模型库"入口转换而非重复上传；若成功转换，input.* 会自动清理，不留永久冗余。

