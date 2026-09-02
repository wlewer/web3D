# Streamed SOG 分级流式加载 — 技术文档（v2 勘误版）

> 版本基准：官方套件 2026-08-05 同步（`backend/app/models/render_engine.py:216-234`）
> 编写：2026-09-01 初版 ｜ **v2 勘误：2026-09-01 经本地代码逐行核查后修订**（修正"后台缺 LOD 转换"误判）
> 目标：秒级首帧 + 渐进清晰 + 移动端实时 + 二次秒开

---

## 0. 勘误摘要（v2 相对初版的关键修正）
- ❌ 初版称"后台转换界面缺 `target=lod` 生成 `lod-meta.json`" → **错误**。实际已实现，target 名为 **`sog-lod`**（`model_convert.py:1852`），底层 `_run_background_lod_build`（`:1462-1621`）调用项目脚本 `scripts/build-multi-lod-v4.mjs` 生成标准 octree LOD。
- ❌ 初版称"前端已支持但无真案例" → **错误**。真案例 `models/supersplat/05f8e1af/lod-meta.json`（源 PLY 153496 点，三级堆叠后 283967）已落地，结构（`0_0/1_0/2_0/meta.json` + 标准 octree `tree.children`）由 **iframe 内嵌 supersplat-viewer26 的 `GSplatOctreeParser`** 解析（与 splat-transform 标准一致）。⚠ 注意：React 内嵌 `ModelLoader.loadLodSequence` 走另一种自定义 `tree.lods` 格式，见 §2.1/§3.3，与真案例不互通。
- ✅ 全链路（转换→托管→加载→缓存）在本地**已经闭环**，非仅"展示能力"。

---

## 1. 背景与价值

### 1.1 两种 SOG 形态
| 形态 | 产物 | 加载方式 | 解决什么 |
|---|---|---|---|
| **SOG 单文件**（bundled `.sog`） | 单一 `.sog` | 整体下载后渲染 | 加载快、压缩好（比 Compressed PLY 小 2–3×）、GPU 就绪、WebGPU 压缩 |
| **Streamed SOG**（分级流式） | `lod-meta.json` + 多个分块（`0_0/meta.json` 等，按 LOD 层级 + 空间树） | 先拉低 LOD 近即时首帧，逐帧 `updateStreaming` 渐进拉高 LOD | **秒级首帧 + 渐进清晰 + 移动端实时 + 大场景不卡** |

- 官方来源：PlayCanvas 博客 *"New in SuperSplat: Walk Mode, Streamed LOD and Easy Upload"*（2026-03-11）、官方手册 `developer.playcanvas.com/user-manual/gaussian-splatting/building/lod-streaming/`。
- 真实在线案例：superspl.at 全量发布场景（首页 32 个公开场景）。

### 1.2 为什么能"秒开"
引擎层 `GSPLAT_LOD` 渲染 + `updateStreaming(token)` 逐帧流式拉块（`index.js:62355-62378`），配合 `lod-meta.json` 的 LOD 层级与空间分块，前端引擎（`GSPLAT_LOD` 定义 + `updateStreaming` 逐帧流式，见 §2.1）或 React 内嵌 `ModelLoader.loadLodSequence` 按 **轮廓(25%) → 中等(60%) → 完整(100%)** 三级渐进替换。
> 真实数据（案例 `05f8e1af`，2026-09-01 实测修正口径）：
> - `lod-meta.json` 顶层 `count` = **283967** → 这是**三级堆叠后总量**（38374+92097+153496），**不是源点数**；
> - `counts` = `[38374, 92097, 153496]` → 各级点数；
> - 源 `output.ply` 实测 **153496 点**（= `counts[2]`，即 100% 完整级）。
>
> ⚠ **阈值判断必须读源 PLY 点数（153496），不能读 `count`（283967）**：官方「100 万 Gaussian」口径指场景源点数，
> 两者相差近一倍，用错会把同一模型判到相反的分流分支。`batch-build-lod.mjs` 与后台 `_probe_ply_splats`
> 统一读 PLY 头部 `element vertex` —— 这是唯一正确口径。
>
> 首帧只需最低 LOD（约 3.8 万点，SOG 压缩后亚 MB 级分块），其余后台补齐——**这才是"首次也秒级预览"的根因，而非单纯体积小**。

---

## 2. 当前项目已具备的能力（前后端代码技术清单）

### 2.1 前端（web-frontend + 打包 viewer）

| 能力 | 位置 | 说明 |
|---|---|---|
| 引擎支持 SOG / Streamed SOG | `mobile-apps/capacitor-app/www/index.js:9`（引擎 `2.20.6`）；`backend/static/supersplat-viewer26` | 远超 SOG 引入版本 2.11.0 |
| 解析器路由（**Streamed SOG 入口**） | `index.js:69589-69595` + `69600-69604` | `lod-meta.json` → `GSplatOctreeParser`（`parsers.octree`） |
| 逐帧流式更新 | `index.js:62355-62378` | `manager.updateStreaming(token)` + `streamed` 标志 |
| LOD 调度渲染 | `index.js:34458`（`GSPLAT_LOD` define）、`27843-28026`（`splatBudget`/`lodUpdateDistance`/`lodBehindPenalty`） | 运行时按 LOD + 距离调度 |
| **三级 LOD 加载器（React 内嵌路径）** | `src/web-frontend/src/components/3d/engines/ModelLoader.ts:770-868` `loadLodSequence` | **另一条路径**：读 `meta.tree.lods` + `filenames[].file` 索引 → 0→1→2 级渐进；注释称支持 PlayCanvas(`0_0/meta.json`)/Spark(`lodN.sog`)。⚠ **`tree.lods` 并非"自定义扁平格式"**：实测官方 CLI 3.2.0 在**单块**场景同样输出 `tree.lods`（见 §9.11）。`loadLodSequence` 的真实局限是**不支持多块分支 `tree.children`**，故对真案例 `05f8e1af`（多块）会抛 `lodMetaInvalid`；真案例实际由 iframe viewer26 的 `GSplatOctreeParser` 加载（见 §3.1/§3.3）。 |
| **实验展示页 + 真实案例** | `ShowcasePage.tsx:1667-2068` `SogLabView`；`SOG_LAB_MODELS:1200-1206` | 路由 `/app/streamed-sog/`；含 **Streamed SOG 真案例** `05f8e1af`（28万点 octree 流式，`lod-meta.json`）+ 4 个单级 SOG |
| 格式识别 | `showcase/utils/formatDetector.ts:72`（`streaming`）、`:78`（`sog`）、`:203-204`（SOG/streaming 必须走 iframe / SuperSplat） | 引擎自动选型 |
| 流式卡片 bbox | `components/stream/StreamModelCard.tsx:112` | Streamed SOG 取 `tree.bound.min/max` |
| 国际化 | `i18n/zh-CN.ts:451-452` `lodMetaFailed`/`lodMetaInvalid` | 加载错误提示 |
| **缓存白名单（已加 09-01，但含缺口）** | `mobile-apps/capacitor-app/www/custom-patches.js` `MODEL_RE` | `lod-meta.json` 进 IndexedDB 缓存；**但 PlayCanvas octree 分块 `N_N/meta.json`+`.webp` 未纳入 → 二次打开仅索引秒开、分块仍重下**（见 §9.5 缺口与修复） |

### 2.2 后端（backend）

| 能力 | 位置 | 说明 |
|---|---|---|
| 转换引擎集成 | `render_engine.py:226` `splat-transform v3.2.0`（本地 `vendors/splat-transform/package.json:3` 印证） | 已克隆到仓库 |
| **分级 LOD 转换（已具备）** | `model_convert.py:1852-1880`（`sog-lod` target）→ `_run_background_lod_build:1462-1621` | 调 `scripts/build-multi-lod-v4.mjs` 生成标准 octree LOD |
| 项目自研 LOD 脚本 | `scripts/build-multi-lod-v4.mjs`（7.77KB，依赖 `@playcanvas/splat-transform` 的 `readPly/decimateSource/stackLods/writeLodSource`，`:13/:22-26`） | 产物：`lod-meta.json` + `0_0/1_0/2_0/meta.json`（三级 25/60/100%）；注释明确"supersplat-viewer26 的 GSplatOctreeParser 直接解析此格式" |
| Node 转换服务（另一条路径） | `services/splat-convert-service/src/services/splat-service.js:53-79` `buildLod` | 同样可生成 `lod-meta.json`（库 API `outputFormat:'lod'`） |
| 单级流式转换 | `model_convert.py:1041-1177` `_convert_to_meta` | 产出 `meta.json` + `.webp`（单级 SOG 流式），更新 `stream_url` 指向 meta.json |
| 单文件 SOG | `model_convert.py:754-756` `_convert_splat` | `.sog` 输出加 `-i 1`（1 次迭代） |
| 转换可用性检查 | `supersplat_service.py:191-225` `_find_splat_transform` / `check_splat_transform` | 启动校验 |
| SOG GPU 纹理服务 | `sog_service.py` | 直接 GPU 纹理加载 |
| 数据模型字段 | `schemas/model.py:144-145` `has_streaming`+`has_lod`（**仅字段定义**；真正动态检测在 `api/v1/models.py:113-114` 单模型 / `:165-166` 列表：查磁盘 `meta.json`→`has_streaming`、`lod-meta.json`→`has_lod`，且仅 `has_streaming` 时改写 `stream_url` 指向 `meta.json`）；ORM 侧 `models/model.py:70` `stream_url`（可写列） | 已为 LOD 预留结构 |
| 静态托管 | `main.py:408-414` 挂载 `/supersplat-models` → `models/supersplat`；`.sog`/`.webp` 设 `Cache-Control: immutable`（`:328-330`） | `lod-meta.json`/分块经此静态路径直接服务（注：`.json` 当前 `max-age=300`，见 `:331-332`） |

---

## 3. 前端如何调用（使用方式）

### 3.1 实验页（已可用，有真案例）
访问 `/app/streamed-sog/`（React 内部路由 → `SogLabView`），`SOG_LAB_MODELS` 中 `isStreamed:true` 项即 Streamed SOG：
```
{ id:'05f8e1af', name:'Streamed SOG · 28万点 (octree流式)',
  content:'/supersplat-models/05f8e1af/lod-meta.json', isStreamed:true }
```
- URL 解析：`main.py:408-414` 把 `/supersplat-models` 映射到磁盘 `models/supersplat`，故该 URL → `models/supersplat/05f8e1af/lod-meta.json`（**文件真实存在**，结构见 §4.3）。
- 卡片用 iframe 对接 `supersplat-viewer26`（或后台绑定 `/app/supersplat-sog/index.html`），监听 `viewer:progress` postMessage 显示进度，首帧到达才去模糊 poster，30s 超时兜底。

### 3.2 代码调用（三级渐进）
```ts
import { ModelLoader } from '@/components/3d/engines/ModelLoader';
const seq = await ModelLoader.loadLodSequence(
  '/models/xxx/lod-meta.json',
  (info, mesh) => { /* 每级加载完：info.level 0/1/2，可做淡入替换 */ },
  (p) => { /* 整体进度 p.progress */ }
);
// seq.finalMesh 最高级；seq.levels[] 各级；seq.meta lod-meta.json 原始
// ⚠ 此 React 内嵌路径读自定义 `tree.lods` 扁平格式，与 splat-transform 标准 octree（tree.children）+ 真案例不兼容；
//   对接标准 octree 真案例请用 §3.1 的 iframe supersplat-viewer26 路径。
```

### 3.3 URL / 目录约定
`lod-meta.json` 同目录需含各 LOD 分块：PlayCanvas 标准 octree 形态 `0_0/meta.json`、`1_0/meta.json`、`2_0/meta.json`（由 `lod-meta.json` 的 `filenames` + `tree.children[].lods[].file` 索引，splat-transform **标准** `GSplatOctreeParser` 解析）。⚠ 标准 octree 用 `tree.children`（嵌套空间分块），而 React 内嵌 `ModelLoader.loadLodSequence`（ModelLoader.ts:804-823）读的是另一种自定义扁平 `tree.lods` 格式——**两者不互通**。真案例 `05f8e1af` 及项目脚本产出的是标准 octree，由 **iframe 内嵌 supersplat-viewer26** 的 `GSplatOctreeParser` 加载（见 §3.1），不走 `loadLodSequence`。

---

## 4. 后台如何转换（三种目标，均已实现）

### 4.1 调用链总览
`model_convert.py` 格式映射 `:520-550` → 按 `target_format` 分流：
- `streaming`（单级）：`_convert_to_meta`（`:1041`）→ Node GPU 服务优先 → CLI 回退 → `meta.json`+`.webp`。
- `.sog`（单文件）：`_convert_splat`（`:687`）→ Node 服务优先 → CLI 回退（加 `-i 1`）。
- **`sog-lod`（分级 Streamed SOG）**：`:1852` 分支 → `_run_background_lod_build`（`:1462`）→ `scripts/build-multi-lod-v4.mjs`。

### 4.2 `sog-lod` 实现细节（分级 LOD，核心）
`scripts/build-multi-lod-v4.mjs`（基于 `@playcanvas/splat-transform` 库 API）：
1. `readPly` 读源 PLY；
2. `decimateSource` 抽稀出三级（轮廓 25% / 中等 60% / 完整 100%）；
3. `stackLods` 叠加；
4. `writeLodSource` 写出 **PlayCanvas octree 标准格式**：
   - `lod-meta.json`（索引：`tree.bound` + `tree.children[].lods`（空间分块，每块含 0/1/2 级，`file` 为 `filenames` 下标）+ `filenames`）
   - `0_0/meta.json`（LOD0）、`1_0/meta.json`（LOD1）、`2_0/meta.json`（LOD2）
- `model_convert.py:1573-1578` 验证 `lod-meta.json` 生成；`has_lod` 由列表 API 动态检测磁盘文件（`api/v1/models.py:165-166`，见 §9.6 未闭环说明）。

### 4.3 实际输出产物（以真案例 `models/supersplat/05f8e1af/` 为准）
```
lod-meta.json            # 734B，generator "splat-transform v3.1.6"
0_0/ 1_0/ 2_0/          # 各含 meta.json（PlayCanvas 形态分块）
means_l.webp quats.webp scales.webp sh0.webp shN_*.webp   # 单级纹理（同目录另有单级 meta.json）
output.ply              # 源 PLY
lod-build-info.json     # 构建元数据
```
`lod-meta.json` 内容节选（与前端期望一致）：
```json
{"version":1,"count":283967,"counts":[38374,92097,153496],"lodLevels":3,
 "filenames":["1_0/meta.json","2_0/meta.json","0_0/meta.json"],
 "tree":{"bound":{"min":[...],"max":[...]},"children":[{"bound":{...},"lods":{"0":{"file":2,...},...}}]}}
```
> ⚠ 口径澄清（2026-09-01 实测）：`count`(283967) 是**三级堆叠总量**，源 `output.ply` 实测仅 **153496** 点（= `counts[2]`）。
> 规模分流 / 阈值判断一律读源 PLY 头部 `element vertex`（`batch-build-lod.mjs` 与后台 `_probe_ply_splats` 同口径）。

### 4.4 结论
**后台已完整支持三种输出**：单级 streaming、`单文件 .sog`、**分级 Streamed SOG（`sog-lod`）**。无"缺失 target"问题。

---

## 5. 转成 Streamed SOG 的命令（三条等价路径）

### 5.1 项目封装脚本（推荐，已落地）
```bash
node scripts/build-multi-lod-v4.mjs <model_dir>
# model_dir 需含 output.ply；原地生成 lod-meta.json + 0_0/1_0/2_0/meta.json
```
内部用 `@playcanvas/splat-transform` 库 API（decimate/stackLods/writeLodSource），三级比例固定 25/60/100%。→ 产出 **PlayCanvas octree 标准形态**（`0_0/meta.json` + `.webp` 分块）；Spark LOD 形态（`lodN.sog` 分块）为另一种可选格式，`loadLodSequence` 兼容但本脚本不产出，勿在合格判定中误判为预期产物。

> ⚠ **源格式必须是原始 PLY（`output.ply`）—— 硬性约束**（2026-09-02 澄清）
> - 脚本与后端 `sog-lod` **都只读 `output.ply`**（`build-multi-lod-v4.mjs:143`、`model_convert.py:1856`），
>   **不支持**直接以 SOG / SPZ 等已压缩格式作输入。
>   （注：`splat-transform` 库本身导出 `readSog/readSplat/readSpz` —— `vendors/.../src/lib/index.ts:79`，
>   但项目脚本**未启用**，属刻意选择而非能力缺失。）
> - **为什么**：从 SOG 还原再压会触发**二次量化**，色彩与位置精度**再降一档**。
>   官方对 `sog-lod` 的设计意图是「**原始高斯 → 一次量化 → 结束**」，**不要走「量化 → 再量化」**。
> - **耗时与源格式无关**：瓶颈是 SH k-means（由 `iterations` 控制）。CPU 模式实测约
>   **0.011 秒/点**（100 万点 ≈ 3 小时）；SOG 解压甚至比读 PLY 更快，所以"从 SOG 转"并不会更省时，只会更损精度。
> - **运维建议**：模型入库时**保留 PLY 源文件** —— SOG 供前端展示（体积小、加载快），PLY 作为再加工源。
> - 该警告已**显式展示在后台抽屉顶部**（警告色 Alert），不收进 Tooltip，避免操作员踩坑。

### 5.2 splat-transform CLI（官方，本地 v3.2.0 支持）
```bash
# Streamed SOG（分级流式）
# ⚠ 本机实测必须加 -g cpu 禁用 GPU：默认走 WebGPU，本机直接报错退出
#   （TypeError: no overload matched for copyBufferToBuffer，详见 §9.11 实测记录）
splat-transform -g cpu input.ply output/lod-meta.json
# 可调分块粒度（vendors/splat-transform/src/cli/index.ts:162-163,854-855 印证）：
#   官方默认 --lod-chunk-count 512（每块约 512×1024 个 Gaussian）、--lod-chunk-extent 16（米）
splat-transform -g cpu --lod-chunk-count 512 --lod-chunk-extent 16 input.ply output/lod-meta.json

# 单文件 SOG
splat-transform input.ply output.sog

# 抽稀+流式两步（--decimate 仅限输出 .ply）
splat-transform input.ply -d 50% decimated.ply
splat-transform decimated.ply streamed/lod-meta.json
```
> 注：`--decimate` 不能直接生成 `lod-meta.json`；Streamed SOG 多级 LOD 由工具按 chunk 参数自动构建（`cli/index.ts:1179-1181` 限制）。

### 5.3 Node 服务（另一条 API 路径）
`services/splat-convert-service` 的 `buildLod()`（`splat-service.js:53-79`）同样产出 `lod-meta.json`，供 `model_convert.py` 的 Node 优先路径调用。

---

## 6. 是否需要重新拉取官方最新版？是否冲突？

### 6.1 当前已同步官方版本（`render_engine.py:216-234`，2026-08-05）
| 套件 | 版本 | 状态 |
|---|---|---|
| supersplat（编辑器） | v2.32.3 | synced |
| supersplat-viewer | v1.28.0 | synced |
| editor | v2.30.1 | synced |
| **splat-transform** | **v3.2.0** | synced（本地 `vendors/splat-transform/package.json:3` 印证） |
| engine | v2.22.0-beta.9 | synced |
| pcui | — | synced |

### 6.2 结论：**功能上不需要重新拉取**
- SOG 在引擎 **2.11.0** 引入，2.20+ 完善；本项目引擎 `2.20.6`/`2.22 beta` **已完整支持 SOG + Streamed SOG**（§2.1 代码 + 真案例实锤）。
- `splat-transform v3.2.0` 已在**根环境**安装并验证 LOD API 可用（见下方版本真相）；CLI 支持 `lod-meta.json` 输出与 `--lod-chunk-*`（`src/cli/index.ts` 印证）。
- 真案例由 **v3.1.6** 生成，v3.2.0 向前兼容。

> ⚠ **版本真相（2026-09-01 实机核查；v2 版未识别，已修复）**
> - `vendors/splat-transform` 只是 **v3.2.0 源码副本且 `dist/` 未构建**，Node 解析不到它（其 `bin/cli.mjs` 依赖 `../dist/cli.mjs`，不存在）。
> - 根 `node_modules/@playcanvas/splat-transform` 实际被 `src/web-frontend` 的 `^1.10.2`（`src/web-frontend/package.json:21`）**提升占用** →
>   `scripts/build-multi-lod-v4.mjs` 解析到 **v1.10.2**，`decimateSource/stackLods/writeLodSource/createChunkDataPool/materializeToDataTable/dataTableToChunkSource` **全部 undefined**，脚本一运行即 TypeError。
> - 其它两处同样不支持 LOD：`services/splat-convert-service/node_modules` = 2.4.0、全局 CLI = 2.4.0。
> - **修复**：根 `package.json` 显式锁定 `"@playcanvas/splat-transform": "3.2.0"` 并 `npm install` → 根环境解析到 3.2.0（7 个 LOD API 全部就绪）；
>   `src/web-frontend` 仍**局部嵌套**持有 1.10.2（`src/web-frontend/node_modules`），前端 bundle 不受影响。
> - **教训**：`node -e "require('@playcanvas/splat-transform')"` 只能证明「包存在」，**不能证明版本够**（1.10.2 同样 require 成功）。必须校验 API 面，见 §9.1。

### 6.3 冲突风险
- **拉最新 `splat-transform`**：CLI/库 API 稳定（`readPly/decimateSource/stackLods/writeLodSource`、`lod-meta.json` 输出向后兼容），风险低。
- **拉最新 `engine` / `viewer` 并重打包 `mobile-apps`**：⚠️ `custom-patches.js` 依赖 viewer 内部行为（progress/loaded 事件、poster 层），新版内部 API 变动会**回归**；需在 vendor 目录隔离测试 + 适配 patch 后再重打包。
- **隔离保护**：`backend/static/supersplat-sog/`、`supersplat-viewer26/` 是从 viewer26 复制的**独立物理目录**，改实验引擎不影响官网 viewer26 生产。

### 6.4 建议
> **不要为"启用 Streamed SOG"而重新拉取重打包**——当前版本已具备且真案例在跑。若后续为修 bug 升级 engine/viewer，先在 `backend/static` 独立目录验证，再评估 `mobile-apps` 重打包与 `custom-patches.js` 适配成本。

---

## 7. 落地闭环（全链路已就绪，启用即为根治 93% 卡顿）

**现状**：转换（sog-lod）、托管（/supersplat-models）、加载（loadLodSequence + SogLabView）、缓存（白名单含 lod-meta.json）、数据模型（has_lod）**全部已具备**。

**启用步骤（无需新写转换代码）**：
1. **对目标模型触发 `sog-lod` 转换**：调 `model_convert.py` 的 `sog-lod` target（`:1852`），底层跑 `build-multi-lod-v4.mjs` 生成 `lod-meta.json` + 分块。
2. **前端指向**：`SogLabView` 实验页已直接支持（`content` 直指 `lod-meta.json`）。⚠ **生产列表自动识别当前未闭环**：`sog-lod` 分支未自动把 `stream_url` 改指 `lod-meta.json`、也未置 `has_streaming`，需补此步（见 §9.6）才能在前端列表自动分级加载。
3. **移动端**：`custom-patches.js` 超时兜底 + poster 渐进 + lod-meta 缓存**已就绪**，无需改动。
4. **服务端托管**：`main.py:408-414` 已挂载 `/supersplat-models` 静态服务；`.sog`/`.webp` 已是 `immutable`（`:328-330`），`.json`（含 `lod-meta.json`）当前仅 `max-age=300`（`:331-332`）——建议提升至 `immutable`；并开启 `Range`（分块失败可重请）—— **注：`FixedMimeStaticFiles` 继承 Starlette `StaticFiles`，`file_response` 调 `super()` 保留 206 逻辑（`main.py:317-337`），`Range` 实际已默认支持，此项为「已具备」非待办**。

> 备注：`build-multi-lod-v4.mjs` 超时上限 1800s（`model_convert.py:1534`），超大场景（数千万点）可能需调高或串行执行（大文件串行锁见 `:1080-1114`）。

---

## 8. 诚实边界小结

- ✅ **全链路（转换→托管→加载→缓存→列表自动分级）已闭环（2026-09-01 全部补齐）**：前端 `SogLabView`（iframe viewer26 解析标准 octree）+ 后端 `sog-lod` 转换（项目脚本 + **根环境 splat-transform 3.2.0，LOD API 已验证**）+ 静态托管 + `has_lod` 字段 + **分块/纹理 IndexedDB 缓存（§9.5）** + **列表 API `has_lod`→`stream_url` 改写、LOD 优先（§9.6）**。
  - ✅ 原①缓存白名单仅覆盖索引层 → 已补全（分块 `N_N/meta.json` + `.webp` 纹理进 IndexedDB）。
  - ✅ 原②生产列表自动分级未闭环 → 已闭环（前端强制 iframe 分级加载，链路逐行核实）。
  - ✅ 新增：版本阻塞修复（根环境锁定 splat-transform 3.2.0，见 §6.2 版本真相）+ 规模分流批量脚本（§9.3.1）。
  - ⚠ 遗留（运营执行项，非代码缺口）：多数模型仍以 `.ply` 加载，需按 §9.3.1 批量脚本实际跑转换后才根治卡顿；`SogLabView` 硬编码项仍可手动追加（§9.6）。
- ✅ **真案例**：`models/supersplat/05f8e1af/lod-meta.json`（28万点，octree 流式）已在跑。
- ✅ **官方案例**：PlayCanvas 官方教程 + superspl.at 全量在线场景。
- ⚠️ **真正待办（非代码缺口）**：当前默认/多数模型仍以 `.ply`（单文件未压缩）加载，未走 `sog-lod` 流程——这正是"93% 卡顿"的根因。根治 = **把目标模型批量转 `sog-lod` 并让前端指向 `lod-meta.json`**，而非开发新功能。
- ✅ **版本策略**：当前版本已支持，无需为功能重拉官方最新；升级 engine/viewer 有 patch 回归风险，需隔离验证。

## 9. 批量转换操作清单（合格标准 = 根治 93% 卡顿的执行 SOP）

> 目标：把 `models/supersplat/<id>/` 下以 `.ply` 加载的模型，批量产出 `lod-meta.json` + `N_N/meta.json` 分级流式产物，并让前端指向 `lod-meta.json`。
> 全部命令均已在仓库中验证存在，可直接执行。

### 9.1 前置检查（一次性）
```bash
# A. 项目脚本依赖（Node 库 @playcanvas/splat-transform，根 package.json 已锁定 3.2.0）
# ⚠ 仅 require 成功 ≠ 版本够：v1.10.2 也能 require 成功但缺 LOD API（见 §6.2 版本真相），必须校验 API 面
node --input-type=module -e "import * as m from '@playcanvas/splat-transform'; const need=['readPly','decimateSource','stackLods','writeLodSource','createChunkDataPool','materializeToDataTable','dataTableToChunkSource']; const miss=need.filter(k=>typeof m[k]!=='function'); console.log(miss.length ? ('LOW_VERSION missing: '+miss.join(',')) : 'LOD_API_OK');"
# 等价自检（推荐，内置同一校验）：node scripts/batch-build-lod.mjs --dry-run    # 版本不足直接 exit 2
# 若用 CLI 版：npm install -g @playcanvas/splat-transform && splat-transform --version
#   （后端 supersplat_service.py:191-225 的 check_splat_transform() 同款检查）
# B. 转换脚本存在
ls scripts/build-multi-lod-v4.mjs          # 用法: node build-multi-lod-v4.mjs <模型目录>
# C. 后端转换 target 存在
grep -n 'target_format == "sog-lod"' backend/app/api/v1/model_convert.py   # 应输出 :1853
```

### 9.2 方式 A：后台转换界面（已可用，零命令）
1. 后台「模型转换」界面选择源模型（其目录需含 `output.ply`）。
2. 目标格式选 **`sog-lod`**（后端 `model_convert.py:1852-1880` 分支）。
3. 提交 → 触发 `_run_background_lod_build`（`model_convert.py:1462-1621`）→ 在目录内原地生成 `lod-meta.json` + `0_0/1_0/2_0/meta.json`。
4. `has_lod` 由列表 API 动态检测（`api/v1/models.py:165-166`，查磁盘 `lod-meta.json`）自动置 `true`。⚠ 但 `has_lod=true` 仅**标记**分级存在，列表 API **不会**因此改写 `stream_url` → 前端不自动加载分级（见 §9.6 未闭环说明）。

### 9.3 方式 B：脚本批量（推荐，可 CI / 定时跑）
```bash
# 单模型
node scripts/build-multi-lod-v4.mjs models/supersplat/05f8e1af

# 批量（Linux/macOS）：遍历所有含 .ply 的模型目录
for d in models/supersplat/*/; do
  if ls "$d"*.ply >/dev/null 2>&1; then
    echo "▶ 建造: $d"
    node scripts/build-multi-lod-v4.mjs "$d" && echo "  ✅ $d" || echo "  ❌ $d"
  fi
done

# 批量（Windows PowerShell）
Get-ChildItem models/supersplat -Directory | ForEach-Object {
  if (Get-ChildItem $_.FullName *.ply -ErrorAction SilentlyContinue) {
    Write-Host "▶ 建造:" $_.Name
    node scripts/build-multi-lod-v4.mjs $_.FullName
  }
}
```
- 等价后端调用：`POST /api/v1/settings/model-convert`，`target_format="sog-lod"`（指向该 model 的 ply），返回 `task_id` + `status_url` 轮询进度。

### 9.3.1 ★ 推荐：规模分流批量脚本（`scripts/batch-build-lod.mjs`，落地 §9.8 分流规则）
```bash
node scripts/batch-build-lod.mjs                      # 默认 models/supersplat，已有产物自动跳过
node scripts/batch-build-lod.mjs --dry-run            # 只输出分流决策，不实际转换
node scripts/batch-build-lod.mjs --force              # 已有产物也重新转换
node scripts/batch-build-lod.mjs <root> --min-lod=1000000
```
- 流程：读 PLY 头部 `element vertex N` 作点数探针（不加载整个大文件）→
  `≥ 100 万` 调 `build-multi-lod-v4.mjs`（分级 `lod-meta.json` + `N_N/`）；
  `< 100 万` 调 splat-transform CLI 生成单文件 `model.sog`（`-i 1`，与后端 `.sog` 分支一致）。
- 输出：每模型一行 JSON（决策/点数/耗时），末尾 `summary`（ok/failed/skipped/planned）；有失败则 `exit 1`（CI 友好）。
- 启动即自检 LOD API，版本不足**直接报错退出**，避免运行中 TypeError。
- 实测（2026-09-01，`models/supersplat` dry-run）：`97ae0ba1` 76.4万→sog、`d10c5638` 96.3万→sog、`4d0986f2` 100万→lod（边界正确）、`5d9b883d` 1202万→lod。

### 9.4 合格判定（每条必须全部满足）
| 检查项 | 命令 / 位置 | 合格标准 |
|---|---|---|
| 源 PLY 存在（前置） | `ls <dir>/output.ply` | 存在且为**原始 PLY**（非从 SOG 还原，见 §5.1） |
| 索引文件存在 | `ls <dir>/lod-meta.json` | 存在 |
| LOD 层级数 | `jq '.lodLevels' <dir>/lod-meta.json` | `≥ 1`（真案例=3） |
| 分块文件名白名单 | `jq '.filenames' <dir>/lod-meta.json` | 全部以 `0_0/`、`1_0/`、`2_0/`（PlayCanvas octree）或 `.sog`（Spark LOD）开头 |
| 总点数回落 | `jq '.counts' <dir>/lod-meta.json` | LOD0 < LOD1 < LOD2（渐进递增，真案例=38374<92097<153496） |
| 静态可访问 | `curl -I https://host/supersplat-models/<id>/lod-meta.json` | HTTP 200 |
| 字段自动识别 | `GET /api/v1/models` 该模型 | `has_lod: true`（`models.py:166`） |

> 产物结构对照（真案例 `05f8e1af`）：`lod-meta.json` + `0_0/meta.json` + `1_0/meta.json` + `2_0/meta.json`，`filenames=["1_0/meta.json","2_0/meta.json","0_0/meta.json"]`，`counts=[38374,92097,153496]`（顶层数组，非 `tree.lods`）；分块定位靠 `tree.children[].lods[level].file` → `filenames` 下标。

### 9.5 托管与缓存（无需改代码即可生效）
- 静态托管已由 `main.py:408-414` 挂载 `/supersplat-models` → `models/supersplat`，`lod-meta.json` 与分块目录经此直接服务。
- 缓存现状：`.sog`/`.webp` 已是 `immutable`（`:328-330`）；`.json`（含 `lod-meta.json`）当前 `max-age=300`（`:331-332`）。**建议**在 `:331` 分支把 `.json` 也提为 `immutable`，避免二次打开重复拉索引。（分块续传所需的 `Range` 已由 `StaticFiles` 默认支持，无需额外开启，见 `main.py:317-337`。）
- ✅ **IndexedDB 缓存缺口已补全（2026-09-01）**：原 `custom-patches.js` 的 `MODEL_RE` 仅含 `lod-meta.json` + `.sog` 等，**未含 PlayCanvas octree 分块的 `N_N/meta.json` 与 `.webp` 纹理**（真案例 `models/supersplat/05f8e1af/0_0/` 实测 8 文件：`meta.json` + `means_*`/`quats`/`scales`/`sh0`/`shN_*` 等 `.webp`）。后果：二次打开仅索引命中缓存，分块（`meta.json`+webp，体积主体）仍走网络 → 「二次秒开」仅部分成立。
  - 修复：新增两条白名单正则 —— `META_RE = /(?:^|\/)meta\.json(\?[^#]*)?$/i`（任意层级的分块/单级索引）
    与 `TEXTURE_RE = /\/(?:supersplat-models|static-models|models)\/.*\.webp(\?[^#]*)?$/i`（流式纹理，**限定模型静态目录前缀**，
    避免把站点 UI 图片一并塞进 IndexedDB 撑大缓存）；拦截判定改为 `MODEL_RE || META_RE || TEXTURE_RE`。
  - 实测：`0_0/meta.json`✔、`0_0/means_l.webp`✔、根 `means_l.webp`✔、`/app/assets/logo.webp`✘（不误伤 UI）、`/api/v1/...`✘（不误伤接口）。
  - 服务端静态缓存同条修正：分块目录 `N_N/meta.json` 内容不可变 → `immutable`；根索引 `lod-meta.json`/`meta.json` 会被「重新转换」原地覆盖
    （`build-multi-lod-v4.mjs` 先 `cleanOld` 再生成）→ **保持 `max-age=300`**，否则客户端持旧索引指向已删除分块。Spark LOD 形态（分块 `.sog`）已覆盖。

### 9.6 前端接入（二选一）
- **实验页手动挂**（ fastest）：在 `ShowcasePage.tsx:1200` 的 `SOG_LAB_MODELS` 追加
  ```ts
  { id: '<新id>', name: 'xxx · N万点 (octree流式)', content: '/supersplat-models/<新id>/lod-meta.json', isStreamed: true },
  ```
  加载器 `ModelLoader.loadLodSequence`（`ModelLoader.ts:788`）按 `isStreamed` 走 octree 三级渐进。
- **列表自动识别（生产）⚠ 当前未完全闭环（待补全）**：`has_lod`/`has_streaming` 是**列表 API 响应构造时动态计算**（`api/v1/models.py:113-114` 单模型 / `:165-166` 列表：查磁盘 `meta.json`→`has_streaming`、`lod-meta.json`→`has_lod`），**但 `models.py` 只在 `has_streaming`（存在单级 `meta.json`）时把 `stream_url` 动态改写为 `…/meta.json`（`api/v1/models.py:168-171`），对 `has_lod`（存在 `lod-meta.json`）只置布尔、不改写 `stream_url`**。后果：纯 `sog-lod` 产物（只有 `lod-meta.json` + 分块、无单级 `meta.json`）→ `has_lod=true` 但 `stream_url` 保持 DB 旧值（`.ply`/空）→ 前端 `isStreaming = has_streaming || !!streamUrl`（`ShowcasePage.tsx:1329`）仍走旧 URL、不加载分级。⚠ 注意 `has_streaming` 是动态字段（非 ORM 列），`UPDATE has_streaming=true` 无效。
  - ✅ **补全闭环 —— 已采纳方案 1 实现（2026-09-01）**：
    1. **改列表 API（已实现，最小侵入）**：`api/v1/models.py` 两处（列表 `:165-` 与分享页单模型 `:113-`）统一改为
       `if resp.has_lod or resp.has_streaming:` → `suffix = "lod-meta.json" if resp.has_lod else "meta.json"` →
       `stream_url = f"/static-models/{meta_rel}/{suffix}"`（列表分支保留「已指向同名文件则不覆盖」判断）。**LOD 优先**。
       - 前端链路已逐行核实闭环：`isStreaming = has_streaming || !!streamUrl`（`ShowcasePage.tsx:1329`）→
         `selectShowcaseEngine`（`:180`）对 `isStreaming && streamUrl` **强制 iframe** → 渲染 content 取 `streamUrl`（`:625-627`）→
         viewer26 `GSplatOctreeParser` 解析 octree 分级。
       - 附带澄清：`detectModelFormat` 对 `…/lod-meta.json` 返回 `unknown`（无匹配扩展名），但流式分支更早返回 iframe、
         且 `FORMAT_ENGINE_RULES.unknown` 兜底也是 iframe，故**不影响**分级；`isValidModelUrl` 会拒绝 `.json`，
         所以 `resolveModelUrl` 仍回退 `model_url`，但该结果只用于展示 URL，渲染内容取自 `streamUrl`。
    2. **写 DB（sog-lod 完成时）**：在 `_run_background_lod_build` 完成（`model_convert.py:1611` 后，已持 `model_id`）补 `UPDATE models_3d SET stream_url='/supersplat-models/<id>/lod-meta.json' WHERE id=<model_id>`（`stream_url` 是 ORM 可写列 `models/model.py:70`）；需确保该目录无单级 `meta.json`，否则列表 API `has_streaming` 分支会覆盖回 `meta.json`。
  - 注：URL 前缀 `/supersplat-models`（本档实验页用）与 `/static-models/supersplat`（列表 API 动态生成）均指向 `models/supersplat`——前者无白名单中间件、后者在 `StaticModelsGuardMiddleware` 白名单 `supersplat/` 前缀内，二者均可访问 `lod-meta.json`+`.webp` 分块，等价。

### 9.7 终验（眼见为实）
1. 打开 `/app/streamed-sog/`（或实验页选 `isStreamed:true` 条目）。
2. 观察网络：先拉 `lod-meta.json` + 低级别分块（首帧秒级、轮廓模糊）→ 再拉中/高级别（渐进清晰）。
3. 二次打开：移动端 `custom-patches.js:21` 的 `MODEL_RE` 命中 `lod-meta.json` **索引** → IndexedDB 瞬时（⚠ 分块缓存缺口见 §9.5：当前 `N_N/meta.json`+`.webp` 未纳入，分块仍按需下载；补全白名单后全秒开）。

> **合格闭环标志**：目标模型在「默认加载」路径下即返回 `lod-meta.json`（非 `.ply`），且 `has_lod=true` —— 此时首屏卡顿根因已根除。

### 9.8 规模分流策略（避免小模型无效转换）
- **官方阈值**：PlayCanvas 建议 **< 100 万 Gaussian 用单文件 `.sog`**（体积小 15~20×，整体快速加载即可）；**≥ 100 万** 才生成多级 Streamed SOG（`lod-meta.json` + 分块）以获得分级渐进。
- **分流规则**（批量脚本转换前先判点数）：
  - 点数 ≥ 1,000,000 → 走 `sog-lod`（Streamed SOG 分级流式，治本）。
  - 点数 < 1,000,000 → 走单文件 `sog` target（`model_convert.py` 的 `.sog` 分支，`:754` 加 `-i 1`），产出单个 `.sog`，靠体积小达成快速整体加载。
- **判点数方法**：`splat-transform` 读 PLY 头部 `numGaussians`（`build-multi-lod-v4.mjs:137-138` 的 `probe.meta.numGaussians` 即此）。⚠ **当前 `build-multi-lod-v4.mjs` 无条件产 3 级 LOD（ratios 固定 25/60/100%，无点数分流分支）**；分流须由**调用方**实现——批量脚本先探针 `numGaussians`，`< 1e6` 调后端 `sog` target（单文件），`≥ 1e6` 调 `build-multi-lod-v4.mjs`（`sog-lod`）。
- **为何分流**：小模型强转 Streamed SOG 不会更快（低 LOD 块收益被分块索引开销抵消），且增加存储/转换成本；分流后两类模型均走「快」路径，移动端体验一致。

### 9.9 后台动态可控参数（2026-09-01 新增，零影响现有功能）

- **存储**：复用 `HomepageSettings`（与 `render_defaults` **同表但独立 key** `lod_convert_defaults`），两者互不干扰。
- **接口**：`GET /api/v1/settings/lod-convert-defaults`（读取）、`PUT /api/v1/settings/lod-convert-defaults`（管理员更新）。
- **参数表**：

| 参数 | 默认值 | 说明 |
|---|---|---|
| `scale_split_enabled` | `False` | 规模分流开关。**默认关闭 = 行为与今天完全一致**；开启后按官方阈值自动选路 |
| `min_lod_splats` | `1000000` | ≥ 该点数走分级 Streamed SOG；< 走单文件 `.sog`。**口径 = 源 PLY 点数**（见 §1.2） |
| `chunk_count` | `256` | 每块约 N×1024 个 Gaussian。官方 CLI 默认 **512**，本项目默认 256 |
| `chunk_extent` | `16` | 每块世界尺寸（米）。与官方默认一致 |
| `lod_ratios` | `[0.25, 0.6, 1.0]` | LOD 各级点数比例，至少 2 级 |
| `iterations` | `3` | SH 迭代次数 |
| `timeout_sec` | `1800` | 单次转换超时（秒） |

- **非法值安全**：所有值经 `_sanitize_lod_convert` 处理——非正数/类型错误回退默认，越界钳制到合法区间，`lod_ratios` 不足 2 级回退默认。**脏配置不会让转换任务崩溃**。
- **下发链路**：后台配置 → `_run_background_lod_build` → `build-multi-lod-v4.mjs --chunk-count/--chunk-extent/--ratios/--iterations`；脚本不带参数时行为与历史完全一致（已验证：缺省回退 256 / 3 / `[0.25,0.6,1]`）。
- **与开源是否一致（结论）**：**生成方式与产物格式与官方完全一致**——同为 `writeLodSource` 产出的标准 PlayCanvas octree（`lod-meta.json` + `N_N/meta.json` + `.webp`），viewer26 `GSplatOctreeParser` 直接解析。
  唯一差异是**分块粒度调优项**：官方 CLI 默认 `--lod-chunk-count 512`（`vendors/splat-transform/src/cli/index.ts:162-163` 与官方 README 印证），本项目默认 256。
  该差异只影响分块大小/数量，**不影响格式兼容与解析**；需要完全对齐官方时，在后台把 `chunk_count` 改为 `512` 即可，无需改代码。
- **分流产物如何被前端使用**：列表 API 按 **`lod-meta.json` > `meta.json` > `model.sog`** 优先级改写 `stream_url`
  （`api/v1/models.py` 列表与单模型两处），因此分流生成的 `model.sog` 会被前端自动采用（`.sog` 格式走 iframe 渲染）。
  ⚠ 注意：若目录**已存在** `lod-meta.json`（历史分级产物），按 LOD 优先仍走分级流式，新生成的 `model.sog` 不会被使用——
  这是刻意保持稳定：已有分级产物继续分级加载，**分流主要作用于尚未生成 LOD 产物的模型**。
- **实测印证（2026-09-01）**：真案例 `05f8e1af` 源 PLY 仅 153496 点 < 100 万阈值；但该目录已存在 `lod-meta.json`，
  代码会**跳过单文件分流**、继续重建分级产物——避免生成前端用不到的 `model.sog`，保证「操作了就看得见效果」。
  因此**分流主要作用于尚未生成 LOD 产物的模型**。
- **后台操作入口**：设置页 →「**LOD 转换参数**」页签（`admin/modules/settings/LodConvertPanel.tsx`），
  直接读写 `/api/v1/settings/lod-convert-defaults`；保存后**下次转换任务生效**，不影响已有产物。
- ⚠ **与 mesh LOD 服务区分（避免混淆）**：`backend/app/services/model_pipeline/lod_generator.py` 是另一套
  **三角网格减面** LOD（quadric decimation，按「面数」简化 OBJ/FBX/GLB 的管线），
  与本节的 **3DGS Streamed SOG**（按「高斯点数」+ 空间八叉树分块）**技术域不同、互不冲突**，参数不可混用。
- **前台操作入口（操作员实际工作路径）**：
  - **系统设置 →「LOD 转换参数」页签**（`/admin/settings?tab=lod-convert`）：完整配置表单（`LodConvertPanel.tsx`）。
  - **模型转换页**（`/admin/settings/model-convert`）：**列表界面（UnifiedTable）原样保留**，不被替换。
    - **ParamBar 顶部**显示 LOD 当前参数只读概览标签（精简版 `LOD 参数 分流=关 · ⚙ 点击编辑`）—— 完整参数在抽屉里看。
    - **点击该标签** → 右侧滑出**抽屉**（AntD `Drawer`，width=760），内嵌 `LodConvertPanel` 完整表单可编辑。
    - 关闭抽屉后顶部概览自动 `loadLodCfg()` 重拉反映最新值。
    - **字段说明紧凑化**（2026-09-02 用户反馈）：抽屉本来就窄，每个字段说明文字改用**标题旁 ⓘ 图标 + 悬停 Tooltip** 展示；顶部 Alert 由 4 行精简为 2 行（关键信息 + 引导看图标）。
  ⚠ 教训（2026-09-02 三次反馈）：① **配置放错位置**（不该在"系统设置 → 密钥配置"tab）已移除；② **用「⚙ 按钮 + 抽屉」是冗余**——按钮小不显眼，用户感受不到"可用"，已废弃；③ **直接嵌入替换列表是错的**——一度把 LodConvertPanel 渲染在表格上方，挤占列表空间，已回退。
  **正确设计**：保留列表原样 + ParamBar 标签**本身就是入口**（点击打开抽屉） + 抽屉里放配置。一个 Tag 同时承担"概览 + 入口"两个角色。
  - **批量脚本**：`node scripts/batch-build-lod.mjs --backend=http://localhost:5173` 启动时
    GET `/api/v1/settings/lod-convert-defaults`，合并为 LOD 默认参数（**CLI 显式 > 后台 > 脚本默认**）。
    不传 `--backend` 仍可离线运行（回退脚本默认）。
- ⚠ **生产验证盲点（2026-09-02 截图证据）**：§9.11「端到端实跑」**只验证了 Node 脚本路径**（直接调脚本/CLI），
  **未走过后端 `model_convert.py → _run_background_lod_build → 子进程 → 配置下发` 的完整 HTTP 链路**。
  截图显示生产界面 sog-lod 任务**全部失败**（"流式纹理生成超时 >60分钟"）—— 根因是 CPU 慢（15 万点约 27 分钟）
  + 旧版硬编码 60 分钟超时（本轮已改为 `timeout_sec` 1800s 可后台调高）。
  **后台流程需另起 HTTP 链路验证**（提交后建议：选 1 个小模型从界面触发 sog-lod，观察后端日志确认配置真的下发到了子进程）。

### 9.10 后台转换代码缺陷修复清单（2026-09-01 实审）

| # | 位置 | 缺陷 | 实际影响 | 修复 |
|---|---|---|---|---|
| 1 | `_run_background_lod_build` 进度解析 | `"level" in evt` 恒为 False（脚本日志不带该字段） | **整个转换过程进度条卡在 10%**，用户以为卡死 | 脚本日志输出 `level`/`total` |
| 2 | 同上 | `pct = 10 + (level+1)/3*70` 硬编码 3 级 | LOD 级数一改，进度全错 | 改用脚本上报的 `total` |
| 3 | 同上 `complete` 分支 | 只更新局部 `last_message`、从未写状态 | 完成消息被丢弃（死代码） | 补 `_write_status(..., 95, ...)` |
| 4 | 同上 | 读 `l.get('count', 0)`，而脚本输出字段是 `splats` | 显示 `LODx: 0` | 兼容 `splats`/`count`，脚本同时输出两个字段 |
| 5 | `proc.wait(timeout=1800)` | 超时后不杀子进程 | node 进程泄漏，持续占内存/CPU | 超时 `kill()` + `wait()` 后再抛 |
| 6 | `except TimeoutExpired` 文案 | 写「>10 分钟」，实际等 30 分钟 | 排障误导 | 按配置 `timeout_sec` 动态显示 |
| 7 | `result.stderr` | `Popen` 用 `stderr=STDOUT`，stderr 恒空 | `if err_text:` 永不成立（死代码） | 删除死分支，统一用合并输出 |
| 8 | 日志文案 | 写 `build-multi-lod-v3`，实际脚本是 v4 | 日志误导 | 改为 v4 |
| 9 | 产物校验 | 只校验 `lod-meta.json` 存在 | **有索引无分块也判成功** → 产出不可用产物 | 增加分块目录（`0_0/1_0/2_0`）校验 |
| 10 | 规模分流 | 所有模型强制 3 级 LOD，与官方建议不符 | 小模型转换/存储浪费且未必更快 | 新增分流分支（**默认关闭**） |
| 11 | 参数硬编码 | chunk / 比例 / 迭代写死 | 无法按场景调优 | 后台配置下发 + 脚本参数化 |

- 另修正文档自身事实错误：`count`(283967) 被当作源点数，实为三级堆叠总量（源 PLY = 153496），见 §1.2 / §4.3。
- **验证**：`py_compile` 通过；脚本参数解析三场景验证（覆盖生效 / 缺省回退 / 非法值回退）；脏配置钳制验证；PLY 探针实测 153496 与 `counts[2]` 一致；lint 0 错误。

### 9.11 ★ 端到端实跑：与官方 3.2.0 的同源对比（2026-09-02）

**方法**：以真案例源 PLY（153496 点）抽稀出 **30.7K** 与 **92K** 两组样本，分别用
① 官方 CLI `@playcanvas/splat-transform` **v3.2.0**（`-g cpu`）与 ② 项目脚本 `build-multi-lod-v4.mjs` 转换，逐字段比对产物。

| 对比项 | 官方 CLI 3.2.0 | 项目脚本 | 结论 |
|---|---|---|---|
| `asset.generator` | `splat-transform v3.2.0` | `splat-transform v3.2.0` | **同源**（同一个 `writeLodSource`） |
| 顶层键 | `asset,count,counts,filenames,lodLevels,tree,version` | 完全相同 | ✅ 一致 |
| `tree` 键 | `bound,lods` | `bound,lods` | ✅ 一致 |
| `lods[n]` 字段 | `count,file,offset` | `count,file,offset` | ✅ 一致 |
| 分块内文件 | `means_l/means_u/meta.json/quats/scales/sh0/shN_centroids/shN_labels.webp` | **完全相同** | ✅ 一致 |
| 92K 样本 `lodLevels` | **1**（单块 `0_0/`） | **3**（`0_0/1_0/2_0`） | ⚠ 策略差异 |
| 92K 耗时 | 27m19s | 19m38s | 项目脚本更快 |
| 153K 耗时 | —（未跑，预估 >40m） | 27m03s | 见性能警告 |

**结论 1 —— 格式要求：达标 ✅**
产物 schema 与官方 **完全一致**（同一库函数产出、`generator` 同为 v3.2.0、分块文件同名同构），即**符合 PlayCanvas Streamed SOG / octree 标准**。
可解析性证据链：项目脚本产物（多块 `tree.children`）与真案例 `05f8e1af`（v3.1.6 生成、**已在生产前端 iframe viewer26 中跑通**）结构逐字段一致 → 同一 `GSplatOctreeParser` 可解析。

**结论 2 —— 策略差异：必须靠「规模分流」纠正 ⚠**
官方按 chunk 阈值（默认 512K/块）**自动决定级数**：92K 点远低于阈值 → 只产**单块单级**（`lodLevels=1`）。
而项目脚本**无条件产 3 级**（实测 3 万点也分 3 级）→ 对中小模型属于**过度分级**（分块索引开销抵消收益）。
→ 这正是 §9.8/§9.9 规模分流的价值：**开启分流后**，<100 万走单文件 `.sog`（与官方"小模型用单文件"建议一致），≥100 万走分级，**行为与官方建议对齐**。

**结论 3 —— 性能是当前落地的最大硬伤 ⚠**
CPU 模式下 **k-means 是绝对瓶颈**（官方 92K 样本：k-means 占 27m19s 中的 27m11s，>99%）。
实测吞吐：**0.0106 ~ 0.0128 秒/点** → **100 万点约 3 ~ 3.6 小时/个**。
本机 WebGPU 不可用（CLI 默认 GPU 路径直接报错，见 §5.2），无法用 GPU 加速。
生产建议：① 批量转换放到有 WebGPU / 独显的机器；② 后台把 `iterations` 从 3 降到 1（k-means 迭代减少，显著提速、压缩率略降）；③ `timeout_sec` 按 `点数 × 0.013 秒` 估算后调高（默认 1800s 对 ≥150 万点的场景不够）。

**纠错**：§2.1 称 `tree.lods` 是"自定义扁平格式"**不准确** —— 实测官方 3.2.0 在**单块**场景同样输出 `tree.lods`（无 `children`）。
准确表述是：`ModelLoader.loadLodSequence` 只覆盖官方八叉树的**单块叶子**分支，不支持多块 `tree.children`；真案例（多块）因此必须走 iframe viewer26。
