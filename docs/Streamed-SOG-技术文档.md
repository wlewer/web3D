# Streamed SOG 分级流式加载 — 技术文档（v2 勘误版）

> 版本基准：官方套件 2026-08-05 同步（`backend/app/models/render_engine.py:216-234`）
> 编写：2026-09-01 初版 ｜ **v2 勘误：2026-09-01 经本地代码逐行核查后修订**（修正"后台缺 LOD 转换"误判）
> 目标：秒级首帧 + 渐进清晰 + 移动端实时 + 二次秒开

---

## 0. 勘误摘要（v2 相对初版的关键修正）
- ❌ 初版称"后台转换界面缺 `target=lod` 生成 `lod-meta.json`" → **错误**。实际已实现，target 名为 **`sog-lod`**（`model_convert.py:1852`），底层 `_run_background_lod_build`（`:1462-1621`）调用项目脚本 `scripts/build-multi-lod-v4.mjs` 生成标准 octree LOD。
- ❌ 初版称"前端已支持但无真案例" → **错误**。真案例 `models/supersplat/05f8e1af/lod-meta.json`（283967 点）已落地，结构（`0_0/1_0/2_0/meta.json` + 标准 octree `tree.children`）由 **iframe 内嵌 supersplat-viewer26 的 `GSplatOctreeParser`** 解析（与 splat-transform 标准一致）。⚠ 注意：React 内嵌 `ModelLoader.loadLodSequence` 走另一种自定义 `tree.lods` 格式，见 §2.1/§3.3，与真案例不互通。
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
> 真实数据（案例 `05f8e1af`）：总 283967 点，LOD0=38374 / LOD1=92097 / LOD2=153496。首帧只需最低 LOD（约 3.8 万点，SOG 压缩后亚 MB 级分块），其余后台补齐——**这才是"首次也秒级预览"的根因，而非单纯体积小**。

---

## 2. 当前项目已具备的能力（前后端代码技术清单）

### 2.1 前端（web-frontend + 打包 viewer）

| 能力 | 位置 | 说明 |
|---|---|---|
| 引擎支持 SOG / Streamed SOG | `mobile-apps/capacitor-app/www/index.js:9`（引擎 `2.20.6`）；`backend/static/supersplat-viewer26` | 远超 SOG 引入版本 2.11.0 |
| 解析器路由（**Streamed SOG 入口**） | `index.js:69589-69595` + `69600-69604` | `lod-meta.json` → `GSplatOctreeParser`（`parsers.octree`） |
| 逐帧流式更新 | `index.js:62355-62378` | `manager.updateStreaming(token)` + `streamed` 标志 |
| LOD 调度渲染 | `index.js:34458`（`GSPLAT_LOD` define）、`27843-28026`（`splatBudget`/`lodUpdateDistance`/`lodBehindPenalty`） | 运行时按 LOD + 距离调度 |
| **三级 LOD 加载器（React 内嵌路径）** | `src/web-frontend/src/components/3d/engines/ModelLoader.ts:770-868` `loadLodSequence` | **另一条路径**：读 `meta.tree.lods`（自定义扁平格式）+ `filenames[].file` 索引 → 0→1→2 级渐进；注释称支持 PlayCanvas(`0_0/meta.json`)/Spark(`lodN.sog`)。⚠ **此格式与 splat-transform 标准 octree（`tree.children`）+ 真案例 `05f8e1af` 不兼容**（对真案例会抛 `lodMetaInvalid`）；真案例实际由 iframe viewer26 的 `GSplatOctreeParser` 加载（见 §3.1/§3.3）。 |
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

### 5.2 splat-transform CLI（官方，本地 v3.2.0 支持）
```bash
# Streamed SOG（分级流式）
splat-transform input.ply output/lod-meta.json
# 可调分块粒度（vendors/splat-transform/src/cli/index.ts:162-163,854-855 印证）：
splat-transform --lod-chunk-count 256 --lod-chunk-extent 32 input.ply output/lod-meta.json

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
- `splat-transform v3.2.0` 本地已装，CLI 支持 `lod-meta.json` 输出与 `--lod-chunk-*`（`src/cli/index.ts` 印证）。
- 真案例由 **v3.1.6** 生成，v3.2.0 向前兼容。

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

- ✅ **全链路（转换→托管→SogLabView 加载）已闭环**：前端 `SogLabView`（iframe viewer26 解析标准 octree）+ 后端 `sog-lod` 转换（项目脚本 + splat-transform v3.2.0）+ 静态托管 + `has_lod` 字段。⚠ 两点未闭环（非转换代码缺口）：① 缓存白名单仅覆盖 `lod-meta.json` 索引层（分块缺口见 §9.5）；② **生产列表自动分级加载未闭环**——列表 API（`api/v1/models.py:165-166`）只在 `has_streaming`（单级 `meta.json`）时改写 `stream_url`，对 `has_lod` 仅置布尔不改写，故 `sog-lod` 产物前端不会自动切到 `lod-meta.json`（仅 `SogLabView` 硬编码项能分级，见 §9.6 补全方案）。
- ✅ **真案例**：`models/supersplat/05f8e1af/lod-meta.json`（28万点，octree 流式）已在跑。
- ✅ **官方案例**：PlayCanvas 官方教程 + superspl.at 全量在线场景。
- ⚠️ **真正待办（非代码缺口）**：当前默认/多数模型仍以 `.ply`（单文件未压缩）加载，未走 `sog-lod` 流程——这正是"93% 卡顿"的根因。根治 = **把目标模型批量转 `sog-lod` 并让前端指向 `lod-meta.json`**，而非开发新功能。
- ✅ **版本策略**：当前版本已支持，无需为功能重拉官方最新；升级 engine/viewer 有 patch 回归风险，需隔离验证。

## 9. 批量转换操作清单（合格标准 = 根治 93% 卡顿的执行 SOP）

> 目标：把 `models/supersplat/<id>/` 下以 `.ply` 加载的模型，批量产出 `lod-meta.json` + `N_N/meta.json` 分级流式产物，并让前端指向 `lod-meta.json`。
> 全部命令均已在仓库中验证存在，可直接执行。

### 9.1 前置检查（一次性）
```bash
# A. 项目脚本依赖（Node 库 @playcanvas/splat-transform，已随 vendors 同步）
node -e "require('@playcanvas/splat-transform'); console.log('splat-transform OK')"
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

### 9.4 合格判定（每条必须全部满足）
| 检查项 | 命令 / 位置 | 合格标准 |
|---|---|---|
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
- ⚠ **IndexedDB 缓存缺口（真实代码验证发现）**：`custom-patches.js:21` 的 `MODEL_RE` 仅含 `lod-meta.json` + `.sog` 等，**未含 PlayCanvas octree 分块的 `N_N/meta.json` 与 `.webp` 纹理**（真案例 `models/supersplat/05f8e1af/0_0/` 实测为 `meta.json` + `means_*.webp`/`quats.webp`/`scales.webp`/`sh0.webp`/`shN_*.webp`）。后果：二次打开仅 `lod-meta.json` 索引命中缓存**瞬时**，但所有 LOD 分块（`meta.json`+webp，体积主体）仍走网络重下 → 「二次秒开」**仅部分成立**（索引秒开 + 分块按需）。修复：把 `.webp` 与子目录 `meta.json`（正则 `/\/meta\.json$/` 或扩展 `MODEL_RE` 备选）纳入白名单，使分块也进 IndexedDB → 真二次秒开。Spark LOD 形态（分块 `.sog`）已覆盖。

### 9.6 前端接入（二选一）
- **实验页手动挂**（ fastest）：在 `ShowcasePage.tsx:1200` 的 `SOG_LAB_MODELS` 追加
  ```ts
  { id: '<新id>', name: 'xxx · N万点 (octree流式)', content: '/supersplat-models/<新id>/lod-meta.json', isStreamed: true },
  ```
  加载器 `ModelLoader.loadLodSequence`（`ModelLoader.ts:788`）按 `isStreamed` 走 octree 三级渐进。
- **列表自动识别（生产）⚠ 当前未完全闭环（待补全）**：`has_lod`/`has_streaming` 是**列表 API 响应构造时动态计算**（`api/v1/models.py:113-114` 单模型 / `:165-166` 列表：查磁盘 `meta.json`→`has_streaming`、`lod-meta.json`→`has_lod`），**但 `models.py` 只在 `has_streaming`（存在单级 `meta.json`）时把 `stream_url` 动态改写为 `…/meta.json`（`api/v1/models.py:168-171`），对 `has_lod`（存在 `lod-meta.json`）只置布尔、不改写 `stream_url`**。后果：纯 `sog-lod` 产物（只有 `lod-meta.json` + 分块、无单级 `meta.json`）→ `has_lod=true` 但 `stream_url` 保持 DB 旧值（`.ply`/空）→ 前端 `isStreaming = has_streaming || !!streamUrl`（`ShowcasePage.tsx:1329`）仍走旧 URL、不加载分级。⚠ 注意 `has_streaming` 是动态字段（非 ORM 列），`UPDATE has_streaming=true` 无效。
  - **补全闭环（待开发，任选其一）**：
    1. **改列表 API（推荐，最小侵入）**：在 `api/v1/models.py:165-166` 检测处对称增加 `if resp.has_lod: resp.stream_url = f"/static-models/supersplat/{rel}/lod-meta.json"`（与现有 `has_streaming→meta.json` 分支并列，LOD 优先），前端 `isStreaming`（streamUrl 非空）→ iframe → viewer26 `GSplatOctreeParser` 解析分级。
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
