# VRLab · 按需可视范围渲染实验台

> 入口 `/vr-lab`（**由后台菜单决定是否出现在导航**）｜方案真源：`docs/03-技术文档/3DGS按需可视范围渲染-技术方案-v1.0.md`
> 定位：**只做实验，不进业务链路**。产品页默认行为一行不改；本页坏了也不影响任何线上入口。

## 入口怎么来（不硬编码）

前端只做**注册**，入口由后台 `nav_menus` 一行控制：

```
后台 nav_menus：route=/vr-lab   page_component=vr-lab   scope=website   menu_type=1
前端 labs/registry.ts：{ id: 'vr-lab', routes: ['/vr-lab', ...], component: lazy(...) }
```

`App.tsx` 里只有**一处**注册表拦截（`findLabPage(currentPage) ?? findLabPage(page_component)`），
新增实验台 = 注册表加一条 + 后台加一条菜单，不再改路由。

落地/下线：

```bash
cd backend && ..\.venv312\Scripts\python.exe scripts\seed_nav_menu_vr_lab.py            # 注册（幂等）
cd backend && ..\.venv312\Scripts\python.exe scripts\seed_nav_menu_vr_lab.py --hidden   # 隐藏但可直达
cd backend && ..\.venv312\Scripts\python.exe scripts\seed_nav_menu_vr_lab.py --remove   # 下线
# 或在 /admin → 模板管理 → 导航菜单 里手填（无需发版）
```

> ⚠️ route 用 `/vr-lab`，不要用 `/app/*`（该前缀被反代到后端静态目录，刷新会 404）。

## 为什么是独立页

| 需求 | 为什么不放生产页 |
|---|---|
| 同资产、同视角、同会话内做「开/关」对照 | 生产页有业务状态（相机记忆、标注、播放器），一改就不可比 |
| 预算/节流/锥参数逐项可调 | 生产页只应读最终预设；逐项调参会污染 `deviceBudget` 单一真源 |
| 探针包裹 Spark 私有方法 | 只允许出现在 lab；产品代码禁止 |
| 拖本地文件直测 | 生产页不应出现本地文件入口 |

## 路由与文件

```
/vr-lab                       ← 注册表路由（后台菜单可挂/可隐藏）
src/labs/registry.ts          实验台注册表（page_component → 组件，唯一识别处）
src/vrlab/VrLabPage.tsx       页面（画布 + HUD + 开关；接收后台 config）
src/vrlab/deviceBudget.ts     预算/参数**单一真源**（URL > 后台 config > 设备预设）
src/vrlab/runtimeFlag.ts      生产链路闸门（默认关；?vr=1 开，?vr=0 熔断）
src/vrlab/vrProbe.ts          帧时间分解探针（Stage 0）
src/vrlab/tileCulling.ts      实例级视锥剔除 + 空盒 fail-open（Stage 2）
src/vrlab/camera.ts           模型自带镜头解析 + 取景度量（"缩成一团/怼进点云"判据）
src/vrlab/governor.ts         自动降档（Stage 3）：滞回 + 冻结窗 + 熔断（纯函数）
src/vrlab/modelLibrary.ts     模型库数据层（同源 /api/v1/models/public）
src/vrlab/ModelLibraryPanel.tsx  模型库抽屉
scripts/gen-vrlab-tiles.mjs   生成真瓦片（对每个空间块产出 .spz + tiles-manifest.json）
scripts/verify-vr-lab*.mjs    五道 e2e 门禁（主/瓦片/镜头/Governor/模型库）
```

## 用法

```bash
npm run dev -w src/web-frontend          # 起前端（5173）
# 打开
http://localhost:5173/vr-lab                       # 优化档（按设备自动选预设）
http://localhost:5173/vr-lab?vr=0                  # 基线（全部优化关闭，阴性对照）
http://localhost:5173/vr-lab?preset=mobileMid&budget=0.8&sortMs=33
http://localhost:5173/vr-lab?grid=3                # 3×3 实例格阵（剔除压力测试）
http://localhost:5173/vr-lab?tiles=/vrlab-tiles/butterfly8/tiles-manifest.json   # 真瓦片模式
http://localhost:5173/vr-lab?auto=1&target=16.7    # 自动降档（也可 ?fps=30）
http://localhost:5173/vr-lab?model=<url>&pose=…&fov=75   # 套用模型自带镜头（模型库点击自动带上）
http://localhost:5173/vr-lab?probe=0               # 关探针（测探针自身开销）
```

**生成真瓦片**（Stage 2，离线一次性；产物进 `public/vrlab-tiles/`）：

```bash
node scripts/gen-vrlab-tiles.mjs --in=../../models/butterfly-ai.spz --name=butterfly8 \
     --chunk=20 --extent=1 --min=5
# 注意：脚本会强制 SPZ v3 + gzip 包裹（Spark 2.2 只认这个组合）
```

参数全表见 `deviceBudget.ts` 的 `parseVrLabConfig`。`vr=0` 是**唯一**全局熔断开关。

> ⚠️ **默认不建 LoD 树**（`lod=false`）。2026-10-30 实测：Spark runtime LoD 在 `butterfly-ai.spz` 上把
> 画质从 SSIM 0.987 拉到 0.63，且对 `budget` / `renderScale` / Tiny|quality **都不敏感**——
> 它是"按屏幕尺度跳合并层"，不是"按预算均匀减点"。要用 LoD 必须显式 `?lod=1` 并按资产核准
> （`?lodq=1` 切 Bhatt 构建）。细节见方案 §13.5（F1/F2 隔离实验）。

## 模型库（换模型测）

实验台自带模型库面板（左上有「模型库」按钮），数据源与 `/app/supersplat` 的模型库**同源**：
`GET /api/v1/models/public`（当前 263 条公开模型 + 3 条内置）。

- 点选即换模型：只改 URL 的 `model` 参数（其它实验参数原样保留），无整页跳转；
- 内置 3 条兜底（butterfly / robot-head / opensplat PLY），**后端挂了也能测**；
- 每条显示格式、体积、"有 LoD"标记；**不可用的条目禁用并显示原因**（不允许"点了没反应"）。

**格式可加载矩阵（Spark 2.2 实测，2026-10-30）**：

| 格式 | 可用 | 说明 |
|---|---|---|
| `.sog`（PCSOGSZIP） | ✅ | 实测 106 万高斯正常渲染 |
| `.spz` | ✅ | 实测 12.8 万 |
| `.splat` | ✅ | 实测 179 万 |
| `.ply` / `.ksplat` / `.rad` | ✅（按 Spark 支持） | |
| `meta.json`（PcSogs 解包目录） | ❌ | Spark 2.2 解码器报 `Invalid file type: pcsogs`；**会自动回退到同记录的 `.sog` 打包版** |
| `lod-meta.json`（Streamed SOG 空间树） | ❌ | PlayCanvas 格式，Spark 不读（方案 §14.4） |

> 因此官网库里 218/266 条可直接加载（其余是纯 meta.json 且无 `.sog` 回退）。
> e2e：`node scripts/verify-vr-lab-library.mjs`（面板可开 / 接口有数据 / 搜索生效 / 内置与库模型都能渲 / 无 console 错误）。

## 镜头（点模型自动套用模型自带机位）

模型库每条记录带 `camera_params`（生产里 4 种历史形状混存）。点选时页面会：
①用**生产唯一解析器** `src/utils/cameraParams.ts` 还原成 `{position,target,fov}`（欧拉角约定已在那边对齐 viewer26）；
②写进 URL 的 `pose=` / `fov=`（可分享复现）；③HUD 显示**取景覆盖率 / 偏心 / 穿模角点数**；
④解析失败则清掉 pose/fov、回退自动取景（宁可自动，也不套错镜头）。

判据分形态：**内部视角**（包厢/室内，人站房间里）只看"有内容"；**贴脸**（≤1.2×对角线）同上；
**物体视角**才用"覆盖率 ∈ [3%,95%] + 偏心 ≤0.6 + 穿模=0"；另有灰度 std / 非背景占比兜黑屏与糊屏。
e2e：`node scripts/verify-vr-lab-camera.mjs`（实测包厢模型：position 与 DB 偏差 <1e-3、fov=75 生效、std 12.4、非背景 99.8%）。

## 生产页也能开（P1 闸门，默认关）

`runtimeFlag.ts` 让**现有生产页**临时套用同一套预算，用于 A/B：

```
/showcase?vr=1            给该页的 SparkRenderer 套 deviceBudget 预设 + 加载期建 LoD 树
/showcase?vr=0            强制关闭（压过一切，用于对照）
window.__wbVr = 1         控制台开关（真机排查用）
```

默认（不带参数）= **不套用，行为与改造前逐字段一致**。已接线的位置：
`SparkEngineAdapter`（SparkRenderer 预算参数）、`sparkLoader`（`SplatMesh({url, lod:true})`）。
**未接**：`ModelLoader` / `progressiveSplat`（与四层渐进 `numSplats` 门控存在冲突风险，须先在 VRLab 做 A/B）。

## 后台 config 参数（nav_menus.config，snake_case）

| 键 | 例 | 含义 |
|---|---|---|
| `enabled` | `true` | 后台一键关实验（等价 `?vr=0`） |
| `model` | `/models/butterfly-ai.spz` | 默认加载资产 |
| `preset` | `mobileMid` | `desktop`/`mobileHigh`/`mobileMid`/`mobileLow` |
| `budget_m` | `0.8` | 目标基元数（百万），钳制 0.05–8 |
| `splat_scale` / `render_scale` | `0.6` / `1.2` | 预算倍率 / 最小屏幕像素 |
| `sort_ms` | `33` | 排序节流 |
| `clip_xy` | `1.2` | 顶点阶段视锥外剔除 |
| `cone0` / `cone1` / `cone_f` / `behind_f` | `80`/`100`/`0.5`/`0.25` | 注视点锥 |
| `grid` / `lod` / `cull` / `orbit` / `probe` | `1`/`true`/… | 格阵与各通路开关 |

## 探针读数怎么看（Stage 0 三表）

1. **fps / frame p50·p90·p99** —— 帧率与抖动（p99 才反映卡顿尖峰）。
2. **sort 次数/s** —— 相机运动时应该 ≈ 60（未节流）；`?vr=1` 后应降到 ≈30 或更低；**画面静止时应为 0**。
3. **activeSplats vs maxSplats** —— 预算是否真的生效（`activeSplats ≤ maxSplats × 1.05`）。
4. **sortAll / read / sort / lod 分位** —— 定位瓶颈段：`read` 大 = 回读重；`sort` 大 = Worker 排序重；`lod` 大 = 遍历重。
5. **排序带宽估算** —— `activeSplats × 8B × 次数/s`，用于对照方案 §2.3 的 240 MB/s 推算。

> 所有数字都能一键导出 JSON（HUD「导出报告」），带 UA / DPR / 完整 query，便于回归对比。

## 门禁跑法

```bash
node src/web-frontend/scripts/verify-vr-lab.mjs            # 三段式，默认各跑 6s
node src/web-frontend/scripts/verify-vr-lab.mjs --grid=3   # 剔除压力
node src/web-frontend/scripts/verify-vr-lab.mjs --lod-budget-m=0.12
```

三段式（2026-10-30 定稿，**因为 LoD 会真实降画质，不能和"零损失优化"混在一个门里**）：

| 段 | 配置 | 门禁 |
|---|---|---|
| 基线 | `?vr=0` | 必须确实在排序（否则对比无意义） |
| **Q1 严** | `?vr=1&lod=0`（预算/剔除/节流，不建 LoD 树） | **SSIM ≥ 0.985、MAD ≤ 4**（实测 0.9998 / 0.14）＋ activeSplats ≤ 预算×1.05 |
| **Q2 记录** | `?vr=1&lod=1&budget=<M>` | 不空屏（SSIM ≥ 0.55）、activeSplats ≤ 预算×1.05；SSIM < 0.9 只**告警**（LoD 合并代价） |

另有断言防"假绿灯"：配置要开 LoD ⇒ 引擎实测 `enableLod===true`，否则直接失败。

## 取证脚本（可复现证据，`_` 前缀=临时工具）

| 脚本 | 作用 |
|---|---|
| `_probe-vrlab-shots.mjs` | 三档同机位截图（基线/Q1/Q2） |
| `_diff-vrlab-shots.mjs` | 截图差异热力图（判"全局色差"还是"局部空洞"） |
| `_probe-vrlab-curve.mjs` | **预算 × 画质/成本曲线**（`--combos=标签:query;…` 扫参） |
| `_probe-vrlab-onepath.mjs` | **判定实验**：降质来自 LoD 数据还是 `enableLod` 代码路径（A/B 隔离） |
| `validate-lod-bundle.mjs` | Streamed SOG 产物门禁（结构/文件/点数守恒/切分/bbox/体积） |

## 已知边界（诚实）

- **不是真实瓦片**：`?grid=N` 是同一资产的 N×N 实例，只验证"实例级剔除"这条通路；
  真实空间分块要用 `node_modules/@playcanvas/splat-transform`（v3.10.3，`--lod-chunk-count/-extent`）
  或 `vendors/vid2scene/ply-to-sog` 离线产物（见方案 §9 / §Stage 2）。
  ⚠️ `vendors/splat-transform` 是 v3.2.0 的**对照副本**，不是运行版本，别按它读参数语义。
- **`paged` 需 `enableLod`**：无 pager 时 Spark 直接抛 `PagedSplats.pager not set`，所以本页默认不走 `.RAD`。
- **软件光栅（headless）**：CI 里跑的是 SwiftShader，绝对帧率无意义，只看**相对差**与**结构性事实**（排序次数、activeSplats、是否超预算）。


## 界面与朝向（本页怎么读）

**左上默认只显示 7 行核心参数**（模型/预算/剔除/镜头/朝向/取景/自动降档），点「参数说明」再展开
逐项旋钮与「模型信息」（格式/体积/来源/库记录是否带镜头与朝向）。**每个参数名后都有 ⓘ**，悬停看用途。
右上默认 5 个核心指标（fps、帧时间 p50/p90、排序次数/s、参与高斯、保留实例），展开才是 16 项细分。

**朝向（避免模型翻转）**：加载顺序铁律 = **先套模型朝向，再套镜头**（库里的 camera_params 是在套过
`modelTransform` 的显示空间里保存的）。优先级：模型库记录 `renderConfig.modelTransform` >
URL `?tf=rx,ry,rz,px,py,pz,s` > **默认 Z 轴 180° 兜底**（与生产 `SparkEngineAdapter.DEFAULT_GAUSSIAN_FLIP` 同源）
> 都不适用则不套。不想要兜底翻转：`?flip=0`。HUD「朝向」行会显示实际来源与实际角度。

## 剔除率怎么量（对象尺度 vs 场景尺度）

`verify-vr-lab-tiles-sweep.mjs` 会按 `manifest.synthetic` 自动选门禁：

```bash
# 对象尺度（单物体）：剔除率≈0% 属物理正确，只查"不误杀 + 接缝"
node scripts/verify-vr-lab-tiles-sweep.mjs

# 场景尺度（物体分布 ≫ 视锥）：查 kept ≤0.6
node scripts/gen-vrlab-scene.mjs --in=/vrlab-tiles/butterfly16/tiles-manifest.json --grid=4 --spacing=1.5 --name=city-4x4
node scripts/verify-vr-lab-tiles-sweep.mjs --manifest=/vrlab-tiles/city-4x4/tiles-manifest.json --max-poses=2
```

实测（2026-10-30）：对象尺度 16 块 → 剔除 0%（正确）；场景尺度 256 块实例 → **kept 46% / 39%**，
可见高斯同步降到 46%/39%，**接缝 SSIM 1.0000**。⇒ 剔除红利只属于"城市级/展厅级"场景，
单个产品模型靠的是预算/节流/降分辨率。

## 移动档（资产侧减量）：最有效的流畅手段

运行时 LoD 在 Spark 2.2 上砍点会把 SSIM 打到 0.53；**离线抽稀**同比例只掉到 0.997。所以在入库时产档位：

```bash
# 产 100% / 50% / 25% 三档 + manifest（SPZ v3 + gzip）
node scripts/gen-vrlab-mobile-assets.mjs --in=<asset.sog|ply|spz> --name=pusa --ratios=100,50,25
# A/B 证据包（6× CPU 降频复现手机档，锁同机位）
node scripts/verify-vr-lab-decimate-ab.mjs --name=pusa --cpu=6
```

实测（868k 高斯，6× 降频）：50% 档 SSIM **0.9985** / p90 −25%；25% 档 SSIM **0.9971** / **p90 −51%** / p99 −41% / 体积 1/4。
⇒ 设备档建议：桌面 100%、`mobileMid` 50%、`mobileLow` 25%（资产档位由 manifest + 后台 config 下发）。

## 加载耗时（毫秒级、分四段）

帧内探针只测"渲染每帧"，**加载期采不到**，所以单独打点（`loadTiming.ts`）：

| 段 | 含义 |
|---|---|
| 下载 `dl` | 首字节 → 末字节 |
| 解码 `dec` | `mesh.initialized`（Worker 解码 + GPU 上传） |
| 包围盒 `bd` | `computeSplatBounds`（O(N)，已按点数自适应采样） |
| 首帧 `ff` | 加入场景 → 真实上屏（rAF×2） |

界面：左上「加载」行显示最近一次（`1283.4ms（下载 420 · 解码 610 · 首帧 190）`），
「参数说明」展开最近 5 条明细 + 分位；「导出报告」JSON 含 `loadSummary` 与 `loadEvents`（逐条）。
接口：`__vrLab.loadStats()` / `__vrLab.loadEvents()`；门禁：`node scripts/verify-vr-lab-loadtiming.mjs`。

实测（868k→217k 三档，桌面原速）：`1106.9ms`（dl 663 + dec 29 + bd 124 + ff 238）→ `533.8ms`（dl 219 + dec 150 + bd 73 + ff 115）。
其中包围盒一段曾占 ~350ms，已按点数自适应采样（>20 万步长 8、>5 万步长 4，并用"最大尺度×1.5"补边防漏边）。

## 同屏 A/B（看效果最快的方式）

```bash
# 左 A（?vr 控）/ 右 B（?abVr 控）共用同一台相机，顶部实时 SSIM / MAD
http://localhost:5173/vr-lab?ab=1&model=/vrlab-assets/pusa/pusa-d100.spz&abModel=/vrlab-assets/pusa/pusa-d25.spz&abVr=1
```

- **同资产对照必须 SSIM = 1.000**（这证明两屏差异只可能来自资产档位或运行时参数，不是渲染随机性）；
- 实测 100% vs 25% 档：SSIM **0.994**、MAD **0.38** —— 即"减量四分之三、画质几乎无损"；
- 测量方式：`createImageBitmap(canvas)` 取当前画面 → 缩到 240px 宽 → 灰度 → 8×8 窗口 SSIM。
  （**不要用 `gl.readPixels`**：双上下文 + Spark 自绑 FBO 时读到的是偏黑数据，会让 SSIM 假性暴跌。）
- 门禁：`node scripts/verify-vr-lab-ab.mjs`

## 底部状态细条（别让它挡画布）

底部那条（模型名 · 参与高斯 · 提示 · `返回官网`）曾是一块满宽毛玻璃面板，会压住模型下缘。现在：

- **高度写死 20px**、背景 42% 透明，只占画布最底部一条；
- 容器 `pointer-events: none` ⇒ **拖拽/缩放穿透它**（只有「详情」按钮和「返回官网」可点）；
- 默认单行省略，点「详情」展开完整 `query / model`（可复制）；
- `?footer=0` 完全隐藏；
- 文件名自动 `decodeURIComponent`（`%E5%BB%B6…` → 延积胤好9号包厢.sog）。

验收：`node scripts/verify-vr-lab-footer.mjs`（高度 ≤26px + 鼠标穿透命中 canvas + 按钮可点 + 可收起 + `footer=0` 消失）。

## 流式按需加载（视锥外不下载）

```bash
# 默认就开：首屏只载 8 块，其余按视锥 250ms 巡检补载（并行 2 块）
http://localhost:5173/vr-lab?tiles=/vrlab-tiles/city-4x4/tiles-manifest.json&streamInit=8
# 对照：全量预载（旧行为）
…&stream=0
```

实测（256 块 / 2.68M 高斯）：**首屏 2304 ms（只载 8 块）vs 全量 5994 ms（−62%）**；转动 6s 后按视野补到 82/256。
HUD「加载策略」行显示 `按需 已加载/总 · 待 N`；接口 `__vrLab.stream()` → `{enabled, atReady, loaded, total, pending}`；
门禁 `node scripts/verify-vr-lab-stream.mjs`（首屏少加载 + 画面有内容 + 转动补载 + 就绪快于全量）。

> 静态门禁（接缝 SSIM / 加载打点）请显式加 `&stream=0`：部分加载会让"接缝比较"失去意义。
> `__vrLab.ready` 的语义是**首屏已出画面**（由 `finalizeLoad` 置位），不是"引擎对象建好了"。

## 一条命令产"可上手机"的资产包

```bash
node scripts/build-vrlab-asset.mjs \
  --in=../../models/ztx/10-29/延积胤好9号包厢.sog --name=baoxiang \
  --ratios=100,50,25 --tileRatios=100,25 --chunk=32 --extent=2
```

产出：`<name>-d100/50/25.spz`（单模型档位）+ `<name>-d100/d25/tiles-manifest.json`（分块，供流式+剔除）
+ `pipeline.json`（总清单：块数/点数/体积/耗时）。实测包厢（1,064,693 高斯）：

| 场景 | 首屏 | 参与高斯 | p90 |
|---|---|---|---|
| 100% 分块·全量预载 | 4008 ms | 1,064,693 | 17.1 ms |
| **100% 分块·流式** | **1172 ms（−71%）** | 299,445 | 17.0 ms |
| 100% 分块·剔除（包厢内） | 2065 ms | 299,445 | 17.1 ms |
| **25% 分块·流式+剔除** | 1372 ms | **133,087** | 17.0 ms |

剔除率：包厢内 **9/32 = 28%**（省 72% 实例）。门禁：`node scripts/verify-vr-lab-baoxiang.mjs`。

## 运行期旋钮（可视范围局部控制点，可热改）

所有"可视范围"的局部控制点收在 `src/vrlab/knobs.ts` 一处：**URL 短键 > 后台 config(snake_case) > 默认值**，
并支持**运行期热改**（改完立即生效，无需重载）：

```js
__vrLab.knobs()                                          // 读当前全部旋钮
__vrLab.setParams({ streamConcurrency: 4 })              // 流式并发
__vrLab.setParams({ streamPumpMs: 120 })                 // 巡检间隔
__vrLab.setParams({ cullPadRatio: 0.05, cullPadMin: 0.01 }) // 剔除外扩
__vrLab.setParams({ govTargetMs: 33.3 })                 // 目标帧时间（30fps）
```

| URL | 后台键 | 默认 | 作用 |
|---|---|---|---|
| `si` / `streamInit` | `stream_init` | 8 | 首屏加载块数 |
| `sc` | `stream_concurrency` | 2 | 流式并发块数 |
| `sp` | `stream_pump_ms` | 250 | 巡检间隔 ms |
| `spp` | `stream_preload_pad` | 1.15 | 视锥预取外扩倍率 |
| `smr` | `stream_max_resident` | 64 | **常驻块数上限**（超出按最久未可见卸载；0=不限） |
| `sma` | `stream_min_area` | 0.0002 | **屏幕占比阈值**（占比更小的碎块先不加载） |
| `lah` / `lal` | `lod_area_hi` / `lod_area_lo` | 420 / 140 px | 每块金字塔选层的屏幕像素阈值 |
| `occ` / `ocm` / `oce` / `ocn` | `occlusion*` | **0** / 0.05 / 300 / 16 | **遮挡剔除（默认关）**：盒子级射线判定，只在分离几何安全（室内重叠会过度剔除） |
| `cpr` | `cull_pad_ratio` | 0.02 | 剔除外扩比例（×对角线） |
| `cpm` / `cmd` | `cull_pad_min` / `cull_max_distance` | 0.001 / 0 | 外扩下限 / 距离上限 |
| `gt`/`gd`/`gr`/`gf`/`gh`/`ge` | `gov_*` | 16.7/1.15/0.8/300/1500/3 | Governor 目标帧与滞回熔断 |
| `bbn`/`bsb`/`bmn`/`bsm` | `bounds_*` | 20万→8、5万→4 | 包围盒采样阈值/步长 |
| `hm` / `as` / `aw` | `hud_ms`/`ab_sample_ms`/`ab_thumb_w` | 250 / 1000 / 240 | HUD 与 A/B 采样开销 |

规则（都有单测）：越界自动夹紧、未知键/非数忽略、外扩**在剔除时计算**（所以 setPad 能热改）。
门禁：`node scripts/verify-vr-lab-knobs.mjs`。

## 距离分档（远近清晰度，地图/变焦的雏形）

```bash
# 同机位加载 3 个清晰度档，按"相机到模型中心距离"自动换档（15% 迟滞，防来回跳）
/vr-lab?tiers=/vrlab-assets/baoxiang/baoxiang-d100.spz,/vrlab-assets/baoxiang/baoxiang-d50.spz,/vrlab-assets/baoxiang/baoxiang-d25.spz&tierBands=1.5,3
```

实测（包厢）：1.0m→第1档 1,064,693 高斯 · 2.2m→第2档 532,347 · 6.0m→第3档 266,173，回推可逆。
接口：`__vrLab.tiers()`、`__vrLab.setCameraDistance(m)`；门禁 `node scripts/verify-vr-lab-tiers.mjs`。

> 这还不是"地图级"：瓦片仍是单分辨率、没有屏幕空间误差选层、没有卸载预算。补齐路径见方案 §15.1l。


## 每块金字塔 + SSE 选层（地图 z/x/y 落地）

```bash
# 离线：每块额外产 50%/25% 档（同一块的多档，才能逐块选层）
node scripts/gen-vrlab-tiles.mjs --in=<asset> --name=xxx --chunk=6 --extent=1 --min=2 --levels=50,25
```

运行时按**屏幕像素高度**选层（`lah`/`lal`，默认 420/140 px）：

| 距离 | 各档装载 | 加权档位 | 参与高斯 |
|---|---|---|---|
| 0.7 m | 100%×9 + 50%×7 | 78% | 131,103 |
| 5.0 m | 25%×16 | 25% | 41,952（−68%） |

接口：`__vrLab.levelStats()`（各档装载块数）；门禁 `node scripts/verify-vr-lab-pyramid.mjs`。
`__vrLab.setCameraDistance(m)` 可直接"变焦"观察逐块换档。

> 仍未做：遮挡剔除、行走/飞行模式、按显存字节的驻留预算、跨档交叉淡入（见方案 §15.1n 末尾）。

## 按设备能力下发（设备档 → 资产档 + 旋钮预设）

```bash
# 三档资产 + 只下发"设备合适的那一档"（不是三档全载）
/vr-lab?tiers=<d100>,<d50>,<d25>&tier=auto
```

判定依据（`deviceProfile.ts`，纯函数可测）：UA/触屏、逻辑核数、`deviceMemory`、DPR；拿不到就保守回落。
本机实测：`desktop · 16 核 · 16GB · WebGPU 可用(intel) ⇒ 加载 100% 档（1 个 mesh / 1,064,693 高斯）`。

| 设备档 | 条件 | 资产档 | 关键旋钮 |
|---|---|---|---|
| desktop | 非移动 & ≥8 核 | 100% | si=12, sc=4, 常驻 128 |
| mobileHigh | 手机 & ≥6 核 & ≥3GB | 100% | si=8, sc=3, 常驻 64 |
| mobileMid | 手机 & ≥4 核 | **50%** | si=6, sc=2, 常驻 48 |
| mobileLow | 其余手机 | **25%** | si=4, sc=1, 常驻 32 |

HUD 新增「设备档」行（tier · 资产档 · WebGPU 探测结论，ⓘ 里是判定依据）；
接口 `__vrLab.device()`；门禁 `node scripts/verify-vr-lab-device.mjs`。
（只覆盖 URL 未显式指定的旋钮 —— 人工/A-B 设置不会被设备预设偷偷改掉。）


## 相机三模式（环绕 / 行走 / 飞行）——移植自上游

```bash
/vr-lab?cam=walk     # 定高 WASD（拖拽转视角）
/vr-lab?cam=fly      # WASD + Q/E 升降、Shift 加速
/vr-lab?cam=orbit    # 默认，OrbitControls
```

也可以用 HUD 按钮（环绕/行走/飞行）或数字键 `1/2/3` 切换；接口 `__vrLab.setCameraMode('fly')`。

- 语义来源：`vendors/editor/src/editor/viewport/camera/{camera-fly,camera-look-around,camera-orbit}.ts`
  （WASD/方向键、Q/E 升降、Shift 加速、pitch 限位 ±89.99°、灵敏度 0.2）——**照抄手感，不自研**；
- 我们只加了一处增量：**速度按模型对角线缩放**（walk 0.8×diag/s、fly 2.2×diag/s），1m 摆件与 50m 街区手感一致。

实测（`node scripts/verify-vr-lab-cameras.mjs`）：walk 按 W 水平 7.409/高度 0.0000；fly 按 E 高度 +16.823；orbit 按键位移 0.0004。

## 遮挡剔除（Hi-Z，实验性，默认关）

```bash
/vr-lab?occ=1&occm=hiz     # GPU 深度金字塔（160×90 回读 + max-mip + 保守判定）
/vr-lab?occ=1&occm=ray     # v1 盒子射线（只在"分离几何"可靠）
```

- 默认 `occlusion: 0`（关）：v1 在室内过度剔除（SSIM 0.28），Hi-Z 尚未在硬件 GPU 上验证；
- **两道熔断**：能力探针（32×18 回读 >80ms 或读不到 ⇒ 永久关）、连续 2 次 >300ms ⇒ 关；
- 失败安全门禁：`node scripts/verify-vr-lab-hiz-failsafe.mjs`（熔断后不许剔任何块、可见数与高斯数必须不变）；
- 正向收益门禁（需硬件 GPU）：`node scripts/verify-vr-lab-hiz.mjs`。

> 本机 headless Chrome 用 SwiftShader 软件渲染，**深度回读不可用 ⇒ Hi-Z 自动熔断**。
> 这条已在方案 §15.1r 记录：算法就位，但"能否生产"必须真机复核。

## 渐进首屏（先粗后细）

```bash
/vr-lab?tiles=<pyramid-manifest>&fpr=25   # 首屏用 25% 档点亮，随后自动细化到 100%
/vr-lab?…&fpr=100                          # 对照：直接拉高清
```

实测（butterfly16-py，16 块金字塔）：`fpr=25` 首屏 **25%×12 块**（加权 25%）→ 细化后 **100%×12 + 50%×4**，
稳定后与直接高清 **SSIM 0.9945**。接口：`__vrLab.levelStats()`、`__vrLab.stream().dbg.firstPaintDist`；
门禁：`node scripts/verify-vr-lab-firstpaint.mjs`（断言"首屏更轻 + 自动细化 + 稳定后画质达标"）。

## 换档防抖（滞回 + 驻留）

```bash
/vr-lab?tiles=<pyramid>&lodh=0.2&lodd=600   # 默认即开；lodh=0&lodd=0 为对照
```

相机在档位边界反复微动（实测 0.60m↔0.70m 抖 8 轮）时：换档次数 **53 → 21（−60%）**，
最终档位与画质**完全不变**（{50:7,100:9}，与直接高清 SSIM 0.9931）。
接口 `__vrLab.levelStats().switches`；门禁 `node scripts/verify-vr-lab-lodhyst.mjs`。

## 按 MB 的驻留预算

```bash
/vr-lab?tiles=<manifest>&smb=8&smr=512   # 常驻上限 8 MB（块数上限放开，避免干扰）
/vr-lab?tiles=<manifest>&smb=0           # 对照：只按块数（默认）
```

实测（city-4x4 = 256 块 / 100% 档合计 34.9 MB）：`smb=8` 常驻 **8.3 MB / 61 块**；
关掉 MB 预算则直接 **34.9 MB / 256 块（全量）** ⇒ 常驻 −76%。
记账来源是 manifest 每块的 `bytes`（金字塔逐档记账）；接口 `__vrLab.stream().mb / limitMB`；
门禁 `node scripts/verify-vr-lab-membudget.mjs`。

## 移动端仿真门禁（手机能不能跑）

```bash
node scripts/verify-vr-lab-mobile.mjs
```

用 CDP 真实逼近：iPhone UA + 390×844 + DPR 3 + 触屏 + **CPU 4× 降速**，两组对照：

| 配置 | 资产档 | 参与高斯 | 帧 p50 / fps |
|---|---|---|---|
| `?tier=auto&devtier=mobileMid` | 50% | 532,347 | **17.9 ms / 55.9 fps** |
| `?model=…d100`（强拉全高清） | 100% | 1,064,693 | **30.1 ms / 33.2 fps** |

⇒ 限速下 fps **+68%**、帧时间 **−41%**。`?devtier=desktop|mobileHigh|mobileMid|mobileLow` 可强制锁档
（对照实验或产品手动选档）；`__vrLab.device()` 返回档位与判定依据。
> 绝对数值受 SwiftShader 影响不代表真机，但"移动档 vs 全高清"的相对差距可信。

## Governor 自动降档（降高斯数优先，不是降分辨率）

```
?auto=1            # 开启自动降档（按帧时间反馈）
?gt=16.7 / ?gd=1.15  # 目标帧时间 / 降档阈值倍率
```

| 档位 | pixelRatio | sortMs | tileLevelCap | residentScale |
|---|---|---|---|---|
| L0 | 1.0 | 0 | 100 | 1.0 |
| L1 | 0.9 | 33 | 50 | 0.75 |
| L2 | 0.8 | 50 | 25 | 0.5 |
| L3 | 0.65 | 66 | 25 | 0.35 |

**为什么这样排**：2026-11-01 实测（city-4x4 2.68M 高斯 + CPU 6× 限速）——
旧梯子（只降 pixelRatio + 排序节流）稳定帧时间 **24.9ms，比 L0 的 23.3ms 更差**；
改成"先砍高斯（档位上限/驻留预算）"后 **48.1ms → 39.5ms（−18%）**。
3DGS 的开销随高斯数走，不随像素数走。

门禁：`node scripts/verify-vr-lab-governor-mobile.mjs`；单测锁死"梯子单调 / L0 不降 / 最重档必须砍高斯"。

## 操控（鼠标 / 触摸 / 无键盘）

| 操作 | 桌面 | 手机 |
|---|---|---|
| 环绕 | 拖动 | 单指拖动 |
| 远近 | 滚轮 | 双指捏合 |
| 行走/飞行转视角 | 拖拽（Pointer Events） | **单指拖动（已支持触摸）** |
| 移动 | WASD / 方向键 / `1` `2` `3` 切模式 | HUD「移动」方向键（前/后/左/右，飞行另有升/降） |

带 `?pose=` 只表示"**初始**机位来自模型相机参数"，**不锁相机**（旧文案误写"固定机位"，已修正）。
接口：`__vrLab.setCameraMode('fly')`、`__vrLab.pressCamera('forward', true|false)`；
门禁：`node scripts/verify-vr-lab-controls.mjs`（鼠标拖拽 / 触摸拖拽 / 方向键 / 文案）。

## 后台可配（不写死）

后台「导航菜单」条目的 `config`（`nav_menus.config`）可填下列键，**优先级：URL > 后台 config > 设备预设 > 默认值**。

```bash
node scripts/gen-vrlab-config-template.mjs --out=../../docs/03-技术文档/vrlab-后台配置模板.json
```

生成的模板含 **30 个运行时旋钮**（`stream_init` / `stream_max_resident_mb` / `lod_hysteresis` /
`first_paint_ratio` / `lod_area_hi` …，每个带中文说明与取值范围）与 **12 个实验台开关**
（`cam_mode` / `occlusion_mode` / `tier_auto` / `tiers` / `tier_bands` / `pose` / `fov` / `preset` …）。

**约束被测试锁住**：`src/vrlab/__tests__/serverConfig.test.ts` 会遍历全部旋钮，逐个断言
"后台键回填生效 + URL 优先 + 非法值回落"，以后新增旋钮忘接后台键会直接测试失败。

## 遮挡剔除（真机 GPU 实测结论，2026-11-01）

| 场景 | 剔除 | 画面 SSIM | 结论 |
|---|---|---|---|
| 二层对照（后层被完全挡住） | **8 / 32** | **0.999** | ✅ 机制正确 |
| 室内包厢（32 块重叠） | 25 / 27 | **0.262** | ❌ 过度剔除（盒子互遮挡） |

- 实现：`occlusionGpu.ts` —— **occlusion query + 屏空间覆盖**（WebGL2 `ANY_SAMPLES_PASSED`）。
- 为什么不用深度回读：真机 GPU（ANGLE/D3D11）`readPixels(DEPTH_COMPONENT)` **不可用**；而且 splat 不写深度，"撞场景深度"也不成立。
- 默认 **关闭**（`occlusion: 0`）：只在"块之间分离且有前后遮挡"的场景开 `?occ=1&occm=hiz`。
- 室内要可用 ⇒ 需要**代理几何（墙/地板低模）**或**引擎级深度**，两者都是新增产物。
- 门禁：`HEADFUL=1 node scripts/verify-vr-lab-hiz.mjs`（正样本必须剔；室内只记录不宣称可用）。

## 代理几何（occluders.json）——室内遮挡剔除的正确做法

```bash
# 生成代理：包围盒 6 面（墙/地/顶）
node scripts/gen-vrlab-occluders.mjs --manifest=/vrlab-tiles/<scene>/tiles-manifest.json --shell
# 或一块隔断：axis,pos,thickness
node scripts/gen-vrlab-occluders.mjs --manifest=/vrlab-tiles/layers2/tiles-manifest.json --slab=z,-2,0.12
```

生成后与 `tiles-manifest.json` 同目录（`occluders.json`），运行时自动加载并**自动开启**遮挡剔除
（URL 写 `?occ=0` 可关）。没有该文件时退回"块盒子互遮挡"（室内会过度剔除，故默认关闭）。

真机实测（Intel Iris Xe / headful）：

| 场景 | 代理 | 剔除 | 可见块 | 画面差异 |
|---|---|---|---|---|
| 二层对照 | 1 块隔板 | **16/32（整个后层）** | 32→16 | **相对误差 0.0000** |
| 室内包厢 | 6 面包围盒壳 | 1/27 | 27→26 | **SSIM 1.0** |

界面/接口：`__vrLab.occlusion().proxyBoxes`（代理数量）。
门禁：`HEADFUL=1 node scripts/verify-vr-lab-hiz.mjs`。

## 真实资产：欧式客厅房（11 块 / 750K 高斯）

```bash
# 1) 抽稀（3M → 750K）
npx splat-transform ../../models/supersplat/4d243600/meta.json .work/src.ply --max-workers=0
npx splat-transform .work/src.ply -d 25% %TEMP%\euro-small.ply --max-workers=0
# 2) 空间分块（extent 必须是整数！否则报 "Invalid integer value"）
node scripts/gen-vrlab-tiles.mjs --in=%TEMP%\euro-small.ply --name=euro-living --chunk=60 --extent=2 --min=15
# 3) 代理几何
node scripts/gen-vrlab-occluders.mjs --manifest=/vrlab-tiles/euro-living/tiles-manifest.json --shell
# 4) 真机验收
HEADFUL=1 node scripts/verify-vr-lab-euro-occlusion.mjs
```

产物：`public/vrlab-tiles/euro-living/`（11 块 / 750,000 高斯 / 11.6MB，房间 10.5×4.3×11.5m）
+ `occluders.json`（6 面：地板/天花板/四面墙）。

**两个坑**：
- `--extent` 只接受**整数**；
- 代理盒材质必须 **`DoubleSide`**：房间壳从内部看到的是背面，`FrontSide` 会被背面剔除 ⇒ 深度为空 ⇒ 判定失效。
- 门禁守卫：对照画面 `std < 10` 视为"机位无效、结论不可信"。

## 给老瓦片补金字塔（没有 levels 就没法渐进首屏/SSE/防抖）

```bash
node scripts/gen-vrlab-tile-levels.mjs --name=euro-living --levels=50,25
```

逐块 spz→ply→抽稀→spz 并写回 `levels`（1 分钟/11 块，比从源资产重切快一个量级）。
实测客厅：`fpr=25` 首屏 25%×8 档 → 稳定 100%×9+50%×1（668K 高斯）；`smb=8` 会**自动降档**把常驻压到 8.8MB。

## 换档交叉淡入（`lodf`，默认 250ms）

换档时旧档淡出、新档淡入（`SplatMesh.opacity`），淡入结束才释放旧档；`?lodf=0` 退回直接切。
**实测结论**：门禁显示峰值 `0.021 → 0.000`，但同一配置多次测量差异极大（3.6~60）——
真实原因是**选层阈值让换档发生在块很小的时候**，此时画质差异人眼几乎看不出。
所以它按"极端情况的保险"保留，**不作为画质提升宣传**。
门禁：`HEADFUL=1 node scripts/verify-vr-lab-lodfade.mjs`。

## WebGPU 排序微基准（判断"该不该上 GPU"）

```bash
# 打开 http://localhost:5173/webgpu-sort-bench.html
HEADFUL=1 node scripts/verify-vr-lab-gpusort.mjs
```

真机 GPU（Intel Iris Xe）实测：

| N | CPU 排序 | WebGPU 排序 | 提速 |
|---|---|---|---|
| 500K | 11.6ms | 3.6ms | 3.2× |
| **1M** | **20.7ms** | **3.5ms** | **5.9×** |
| 2M | 43.4ms | 3.3ms | 13.2× |

结论：CPU 排序线性增长、GPU 几乎与规模无关；1M 高斯可省 **~17ms/帧**（60fps 预算 16.7ms 整块释放）。
口径：只测排序本身，不搬载荷、不回读；键值预上传；GPU 侧是 11-bit 键的吞吐代理。

## WebGPU 最小 demo（排序 + 按序绘制，无回读）

```bash
# http://localhost:5173/webgpu-splat-demo.html?n=150000
HEADFUL=1 node scripts/verify-vr-lab-gpudemo.mjs
```

| N | fps | 排序链路提交 |
|---|---|---|
| 150K | **59.9** | 0.17ms |
| 1M | 15.3 | **0.19ms** |

结论：GPU 排序达标（1M 仅 0.19ms，对比 CPU 20.7ms）；**瓶颈随之转到填充率**
（朴素方片 overdraw 太高）⇒ 下一步是 splat 光栅化质量（EWA/椭圆投影 + 尺寸钳制），不是排序。

## splat 光栅化修正（1M 高斯 15 → 40~55fps）

顶点着色器三项改动（`public/webgpu-splat-demo.html`）：

| 改动 | 效果 |
|---|---|
| 透视正确尺寸 `sizePx = r·focal/depth` | 远处不再"巨大方块" |
| `sizePx < 1 → 剔除` | 亚像素 splat 不产生任何填充 |
| `sizePx` 截断 96px + 椭圆（0.62 各向异性） | 近处不糊满屏、形状更接近 splat |

实测（Iris Xe）：1M 高斯 **15.3 → 40.5~54.9 fps**，排序仍是 0.17ms（瓶颈确实在填充率）。
下一步（真正顶尖）：**EWA / 3×3 协方差投影**，而不是"屏幕空间圆"。

## 一次性长会话验证（推荐做法，别反复开关浏览器）

```bash
HEADFUL=1 node scripts/verify-vr-lab-session.mjs
```

单浏览器、单次运行：vr-lab 停留 30s 连续采样（fps/帧 p50/排序/常驻/档位/画面稳定性）
+ 交互全套（拖拽/滚轮/行走/飞行/方向键/数字键）+ 参数变体（fpr/smb/遮挡）→ 然后同页测 WebGPU demo。
产物：`test-artifacts/session-<ts>.json`（结构化）+ `session-<ts>.log`（原始 console）。

**实测（欧式客厅 11 块 / 750K 高斯）**：fps 59.9（p50 16.70ms）、排序 21–23ms、常驻 10.3MB、
30s 画面稳定 `mean 108 / 暗 3%`；`smb=8` 自动降档到 7.6MB；遮挡剔 1/10。

> 顺带修掉：室内场景（`scene.json`）默认**不再自动环绕**（否则 30s 后相机会转向墙外，画面变暗 81%）。

## 真实资产 × WebGPU（含保存机位）

```bash
# 1) PLY → bundle（一次即可）
node scripts/gen-vrlab-webgpu-bundle.mjs --in=%TEMP%\euro-small.ply --out=public/vrlab-assets/euro-living/webgpu-bundle.bin
# 2) 打开 demo（内置该资产保存的镜头，避免"缩成一团"）
#    http://localhost:5173/webgpu-splat-demo.html?bundle=/vrlab-assets/euro-living/webgpu-bundle.bin
# 3) 门禁
HEADFUL=1 node scripts/verify-vr-lab-gpuasset.mjs
```

实测（Intel Iris Xe）：**750,000 颗 · 59.5fps（稳态） · GPU 排序 0.17ms · 非清屏 97.3% · 载入 692ms**。
机位可覆盖：`?cam=px,py,pz,tx,ty,tz&fov=75`；门禁会拒绝"非清屏 <35%"（模型过小）与 ">99.5%"（贴进几何内部）。

## 合流：按需加载 ∧ GPU 排序（真实资产）

```bash
# 1) 每块每档转 WebGPU bundle（33 个文件 / 70MB）
node scripts/gen-vrlab-webgpu-tiles.mjs --name=euro-living
# 2) 打开（内置该资产保存的镜头）
#    http://localhost:5173/webgpu-splat-demo.html?wgTiles=/vrlab-tiles/euro-living/webgpu-tiles.json
# 3) 门禁
HEADFUL=1 node scripts/verify-vr-lab-wgtiles.mjs
```

实测（Iris Xe，真实客厅 750K）：

| 机位 | 档位 | 参与高斯 | 数据量 | 非清屏 | fps |
|---|---|---|---|---|---|
| 近距（保存机位） | 11 块 × 100% | **750,000** | 40.1MB | 94.4% | 56.5 |
| 远距（3.5×） | 25%×8 + 50%×3 | **240,236（−68%）** | 12.8MB | 83.4% | 59.2 |

接口：`__wgApply({eye,right,up,fwd,focal})` 热切换机位并重选块/档；`__wgStats` 返回选中块数/档位分布/高斯数/数据量。

## EWA 协方差投影（默认开启，画质 +45%）

```bash
# 默认 EWA 2σ / 64px 上限；?ewa=0 回退到"最大轴 + 固定各向异性"近似
http://localhost:5173/webgpu-splat-demo.html?wgTiles=/vrlab-tiles/euro-living/webgpu-tiles.json
HEADFUL=1 node scripts/verify-vr-lab-ewa.mjs
```

| 路径 | 锐利度（梯度能量） | fps |
|---|---|---|
| 近似（ewa=0） | 0.0240 | 34.2 |
| **EWA 2σ（默认）** | **0.0348（+45%）** | 30.2 |

为什么 2σ 比 3σ 更好：3σ 的 quad 面积是 1σ 的 9 倍 ⇒ 过度绘制 + 互相糊；2σ 已覆盖 ~95% 能量，更小更锐更快。
指标：`__splatSharpness()`（GPU 侧梯度能量）、`__splatCountPixels()`（绘制率）。

## 抗锯齿（默认开）+ 下一个缺口：SH 视角颜色

`?aa=1`（默认）用 3DGS 的 **2D 滤波**（协方差 + 0.3px²）把亚像素 splat 膨胀到 ~1px，而不是丢弃；
片元用正确衰减 `exp(-0.5·(σ·r)²)`，`alpha<1/255` 丢弃。

实测（真实客厅 750K）：平均亮度 **0.3228 → 0.3370（+4.4%）**、锐利度 +2%、fps 37.6 → 45.5（都更好）。

> **下一个真正的画质缺口**：目前只用 SH 的 DC 项（基色），3 阶 SH 的 45 个系数被丢弃 ⇒
> 金属/玻璃/漆面的**视角相关高光完全丢失**（画面"平、塑料感"）。改造方案见方案 §15.1z-14。

## GPU 渲染路径（研发界面内，实验）

```bash
# 同一个研发界面，切到 WebGPU 渲染：GPU 排序 + EWA 椭圆 + 2D 滤波抗锯齿 + 按需选层
http://localhost:5173/vr-lab?tiles=/vrlab-tiles/euro-living/tiles-manifest.json&gpu=1
# HUD「渲染路径」行可一键在 WebGL2 / GPU 之间切换
HEADFUL=1 node scripts/verify-vr-lab-gpupath.mjs
```

实测：iframe 就绪 · **11 块 / 750,000 高斯 / 100% 档** · 绘制率 98.1% · fps 56.2 · GPU 排序 0.3ms。
GPU 模式下 WebGL 引擎会**早退**（不会同时跑两套渲染）。

## 两个入口的分工（研发界面为准）

| 入口 | 用途 |
|---|---|
| `/vr-lab` | 唯一产品入口（按需加载/相机/预算/后台配置，WebGL2+Spark） |
| `/vr-lab?tiles=…&gpu=1` | 研发界面内 GPU 路径（分块 + 按需选层） |
| `/vr-lab?model=…webgpu-bundle.bin&gpu=1` | 研发界面内 GPU 路径（单文件全量，做渲染内核 A/B） |
| `/webgpu-splat-demo.html` | 内核验证台（内部，被上面两入口 iframe 嵌入） |

所有用例都能在研发界面打开，例如：
`/vr-lab?model=/vrlab-assets/euro-living/webgpu-bundle.bin&gpu=1`

## SH 视角相关颜色（默认开启）

生成器现在输出 stride 23（含 SH1 的 9 个系数），并**默认按系数优先**（本资产 PLY 来自 SOG 转换）：

```bash
node scripts/gen-vrlab-webgpu-bundle.mjs --in=%TEMP%\euro-small.ply \
  --out=public/vrlab-assets/euro-living/webgpu-bundle.bin --shmap=cm
```

实测（真实客厅 750K）：亮度 0.4431（关）→ 0.4439（开），锐利度 0.0864 → 0.0872，绘制率 100%。
`?sh=0` 可关闭；`?shdbg=1` 出 SH 系数可视化；`__splatReadSh1(n)` 回读 GPU 侧系数用于比对。

> 踩坑记录：SH 曾表现为"整片黑"，根因是生成器属性索引表缺键导致 bundle 里 SH 槽位为 **NaN**（不是 GPU 问题）。

## 顶点侧减负（EWA 搬到 compute）

每颗高斯**只算一次** EWA 椭圆与 SH 颜色（`project` compute → `clipOut/ellOut/colOut`），
顶点着色器只展开四边形。实测（Iris Xe / 真实客厅 / 492,187 可见高斯 / dpr=1）：

| 分辨率 | 前 | 后 |
|---|---|---|
| 800×500 | 37.0 | **49.0** fps |
| 1000×640 | 32.0 | **44.0** fps |
| 1280×760 | 24.5 | **42.0** fps（+71%） |

GPU 排序仍 0.26–0.33ms；画质无回归（EWA 锐利度 +53.3%、抗锯齿能量 +1.67%）。

## 设备档位预设 + 严格基准

`?devtier=desktop|mobileHigh|mobileMid|mobileLow`（低档降 dpr 与 σ/半径，按 §15.1z-24 的填充归因）。

```bash
HEADFUL=1 node scripts/bench-vr-lab-gputiers.mjs   # 每档 3 次全新上下文、预热 8s、取中位
```

实测中位 fps（1000×640，欧式客厅 492,187 可见高斯）：desktop 30.3 / mobileHigh 26.3 / mobileMid 33.0 / **mobileLow 42.0**。

> ⚠ 本机集显频率抖动大，**同配置样本跨度 22–44fps**：跨会话只看趋势，不要比绝对值。

## Overdraw 与 σ 最优值

`__splatOverdraw()` 返回 overdraw（splat 覆盖面积 / 屏幕像素）。实测室内直视 **45×**（dpr=1）/ 72×（dpr=0.6）。

σ 截断扫描（同机位 / dpr=1 / 32px 上限）：

| σ | fps | overdraw | 绘制 ms | 锐利度 |
|---|---|---|---|---|
| 1.75 | 50.4 | 45.3× | 16.95 | 0.0783 |
| **1.4（默认）** | **58.8** | **34.6×** | **12.85** | **0.0967** |
| 1.2 | 48.0 | 28.8× | 11.25 | 0.1142 |

⇒ 默认改为 **1.4σ**（移动档 1.3 / 1.2）：更快、更锐、亮度不变。
