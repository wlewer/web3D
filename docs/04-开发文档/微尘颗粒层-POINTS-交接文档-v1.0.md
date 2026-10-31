# 微尘颗粒层（POINTS）交接文档 v1.0

> 创建：2026-10-20 ｜ 交接对象：后续接手的 agent
> 定位：**唯一交接入口**。读完本文件即可接手，不必重读历史对话。
> 配套权威规范：`docs/04-开发文档/showcase-模型加载与四层渲染闭环规范-v1.0.md` §6.1（本层的契约表，改代码前必读）

---

> **★ 设计契约的权威位置：`docs/04-开发文档/showcase-模型加载与四层渲染闭环规范-v1.0.md` §6.5
> 「L1–L4 分层设计契约」**（四层语义、三条数学不变量、单一真源、禁止清单、可调旋钮、
> 代码锚点、验收命令）。**改动 POINTS 层 / 图案序 / 交接逻辑前，必须先读 §6.5**，
> 改完必须跑 §6.5.7 的验收命令。本文件只做交接索引，细节以 §6.5 为准。

## 0. 一句话现状

**已放量**（2026-10-20）：`MODE` 缺省 **1 = 开启**——刷新页面即见「1.3px 彩色细颗粒」微尘期；逃生口 URL `?wbpts=0`。
非 LOD 三格式（streaming/sog/spz）+ 换模型 + dead 复活 + L4 逐位（`0.9999/152.3/0.091`）全部实测通过；
彩色颗粒已实现（sh0 真色，见 §6-7）；LOD 路线 fail-soft 停用（无 CPU centers + 超显存，见 §6-8）。

**⚠ 头号教训（已写进规范 §6.1）**：`isFinite(null) === true`（JS 隐式转换陷阱）曾让「缺省开启」守卫从未生效——
这就是用户多轮反馈「画面没变化」的直接原因。**判空/判数一律用 `Number.isFinite`，禁用全局 `isFinite`**。

**2026-10-20 追加：已完成独立质量审查（web3d-quality-reviewer）并修复全部发现**
（2 P0 + 6 P1，详见规范 §6.1「独立质量审查修复」条目）；同步完成**计划 vs 实现的偏差审计**（§0.1）。

### 0.1 计划 vs 实现 偏差审计（供接手者对齐预期，避免按旧计划找代码）

| 原计划项 | 原计划做法 | 实际实现 | 判定 |
|:--|:--|:--|:--|
| m15 补 `growth` 广播 | `__wbPhase` 增 growth 字段 | **未加字段**：直接消费现有 `revealK / skelScale`（语义已覆盖） | ✅ 等效实现（少改一个共享模块，其它消费者零影响） |
| m14 增 `uWbPointsOn` 下发 | shader uniform 方式让位 | **未加 uniform**：用 `overrideRevealK()` 在 CPU 侧改写 `uRevealK`（同一让位效果，且天然带 `revealed>0` 与新鲜度双保险） | ✅ 等效实现 |
| m27 瓦片 centers 追加入池 | LOD 路线本层接管 | **未做**（有据）：octree 无 CPU centers + 1897 万点 304MB 超预算 ⇒ fail-soft 停用 | ⚠️ 计划状态标 completed 有误，实际为「有据不做」，见 §6-P8 |
| 质量审查 | web3d-quality-reviewer | ✅ 已补跑并修复全部发现（2 P0 + 6 P1 + 5 P2 中 11 项，详见规范 §6.1） | ✅ 已闭环 |

---

## 1. 交付清单（本轮改了什么、在哪）

| 文件 | 改了什么 | 缓存戳 |
|:---|:---|:---|
| `backend/static/supersplat-viewer26/mods/m31-wb-points.js` | 新层 + 本轮修复（P0-4~P0-18）+ **审查修复 8 项** + **彩色颗粒**（sh0/codebook shader 直采，interleaved 顶点 16B/点，删 IndexBuffer 改非索引 draw，colorMode 0/1/2）+ **点径对齐 demo 1.3px** | `?_cb=20261020l` |
| `mods/m10-renderer.js` | `__wbCenters` 补透传 `gsplatData`（sh0/codebookTexture/meta，供 m31 彩色采样） | `?_cb=20261020a` |
| `mods/m14-wb-reveal.js` | ① 只用 `__wbPhase` 驱动本层（禁 octree state 污染）② `phase` 无效一律不推 | `?_cb=20261020b` |
| `mods/m19-wb-path.js` | 假红 `⛔ no-patch` → `⏳` + 1.5s/3s/6s 渐进复检 + **回写 `__wbDiag`**；`dataReady` 告警补影响范围 | `?_cb=20261020e` |
| `mods/m27-wb-octree-fx.js` | 诊断降噪（非 LOD 连续空闲 15s 一行即停，**防误停慢启动 LOD**）；`streamT` 未开始显示 `未开始`；硬顶 30s→45s | `?_cb=20261020h` |
| `src/web-frontend/src/showcase/pages/ShowcasePage.tsx` | `VIEWER_VERSION = '20261020w'`（**改任意 mod 必须同步此值**） | — |
| `tests/_diag_dust.mjs` | 取证脚本扩容：`[pts]` 状态采样、`--switch=模型名`（换模型）、`--dotsweep=1.3,1.9,2.5`（点径扫描）、`oct` 取证、`.app-main` 滚动修正、warns 打印上限 12→24、收集 `octree-fx` | — |
| `tests/_diag_bound.mjs` | `.app-main` 滚动修正；`resKeys` 扩到 color/sh；新增 `gsplatKeys/gsplatProps/sh0Shape/cbType` 取证 | — |
| `src/web-frontend/scripts/verify-dust-quality.mjs` | `--img=` 新增「全图均亮（固定公式）」列 + `⚠ 低信号帧` 标注（`cov<2%` 或 `全图均亮<12`） | — |
| 规范 `showcase-…-v1.0.md` | §6.1 新增 10+ 条契约；§7.2 LOD 缓存定论；§8.3/8.4 日志判读表 | — |

---

## 2. 关键数字基线（回归对比用，别记错）

### 2.1 引擎侧（狮子山「苏州狮子山广场公园」，streaming，300 万点，`MODE=1`）

| 帧 | 判据 | 值 |
|:---|:---|:---|
| L1 | `revealed` | **279,000**（= `DUST_MIN_RATIO 9.3%`） |
| L1 | 裁 canvas meanLuma / innerCov / grain / sat | 18.7 / 25.5 / 0.467 / 9.9 |
| L2dust | 裁 canvas meanLuma / innerCov / grain / sat | **39.9** / 46.7 / 0.43 / 9.9 |
| L2mid（交接段） | grain（verify 口径） | **0.472** |
| L4 终态 | `litRatio / meanLuma / grain` | **0.9999 / 152.3 / 0.091（逐位红线，不许变）** |

### 2.2 demo 侧真值（同一模型，`/test/spark-lod-demo` 实跑）

| 指标 | 值 |
|:---|:---|
| 裁 canvas meanLuma / litRatio | **34.5 / 0.4852** |
| innerCov / uniCV / sat / grain | 31.3 / 0.623 / 9.6 / 0.320 |
| 薄膜点数 `drawnPts` | 280,395（占 9.3%） |
| 点径读数 | 面板 2.5px（世界换算 4.94px） |

### 2.3 其它模型实测

| 模型 | 格式/点数 | 结果 |
|:---|:---|:---|
| 上海贵州路「好八连」 | sog / 500 万 | `reason=too-large(5000000>4000000)` 按设计拦下 |
| Butterfly | spz / 17.7 万 | `revealed 50,000`（受 m15 `skelK` 封顶）；MODE 0 vs 1 的 **L4 逐位一致** |
| 叁月陶艺工作室 | LOD / **1897 万** | `reason=no-centers(giveup)`（octree 无 CPU centers，按设计停用） |

---

## 3. 已修缺陷清单（P0-4 ~ P0-18，别再"修"一遍）

| 编号 | 缺陷 | 修法要点 |
|:---|:---|:---|
| P0-4 | `buildLayer` 写 `primitive[0]`、`sync` 读 `primitive[2]` ⇒ 恒 0 点 | 保存 `_layer.prim` 引用，禁按槽位号回读 |
| P0-5 | centers 可能非 Float32/容量不足 ⇒ 错位鬼影 | 建 Buffer 前验 `instanceof Float32Array && length ≥ count*3` |
| P0-6 | `shaderDesc` 缺 `attributes` ⇒ attribute 恒 0 全挤原点 | `attributes: { vertex_position: SEMANTIC_POSITION }`（范式 `m09-pick.js:1809`） |
| P0-7 | VS 缺 `matrix_model` ⇒ 丢实体变换 | `matrix_viewProjection * matrix_model * vec4(pos,1)` |
| P0-8 | 首帧 `readSources` 空即永久 `dead` | 空只计次（≤240），`buildLayer` 真失败才 dead |
| P0-9 | 让位闸只看 `active()` ⇒ 0 点 + splat 被隐藏 = 全黑 | 必须 `revealed > 0` 才让位 |
| P0-10 | 把 **0~1 比例**当点数用 | `点 = ratio × 顶点数`（m15 `revealK` / m27 `progress` 都是比例） |
| P0-11/16 | m14 无条件优先 `__wbOctreeFx.state()`（`progress` 初值 1）⇒ 全量点墙；且 `phase` 无效也推 | 只用 `__wbPhase` 且 `phase !== 'off'` |
| P0-12 | 交接淡化只算内部变量，`uAlpha` 从未下发 | 每帧 `setParameter('uAlpha', alpha × DUST_OPACITY)` |
| P0-13 | `alpha=0` 仍 `depthWrite` ⇒ **隐形遮挡板**（L4 lit 0.9999→0.8676） | `alpha≤0.001 ⇒ prim.count=0`（不提交绘制） |
| P0-14 | L1 点数被 m15 `SKEL_MAX=5万` 钉死（300 万点模型只占 1.67%） | 本层 `ratio = max(水位, 0.093)`；**不动 m15** |
| P0-15 | `dispose()` 全库 0 处调用；换模型引用悬空 | 抽 `disposeLayer(keepCenters)` + 宿主 entity 变化检测 |
| P0-17 | `tune()` 只改内部 `TUNING`，不写材质 = 死 API | 写回 `setParameter`；删除从未消费的 `rate`/`edgeLead` |
| P0-18 | 线性淡出 ⇒ 交接窗双层叠影（grain 0.153） | `alpha = (1-e)²`（grain → 0.472） |

---

## 4. 铁律（改之前必读，违反会返工）

1. **改任意 mod ⇒ 必 bump `index.html` 的 `?_cb=` + 同步 `ShowcasePage.tsx` 的 `VIEWER_VERSION`**（漏 b 则 iframe 吃旧文档，改了等于没改）。当前四个值见 §1。
2. **L4 终态逐位红线**：`litRatio 0.9999 / meanLuma 152.3 / grain 0.091`（狮子山）。任何改动后必须复跑对比。
3. **颜色不可跨管线直抄**：demo（three.js，输出走 sRGB）与引擎（PlayCanvas 直出线性）**色彩空间不同**。
   demo 线性值 `[0.0685…]` 搬到引擎 ⇒ meanLuma 6.6（全黑）；必须用 demo 的 **sRGB 归一值** `[0.290,0.302,0.325]` + `DUST_OPACITY=0.5`。
4. **判据禁用 `window.__wbLodRoute`**（2026-10-20 grep：全库 **0 处赋值**，死判据）。判 LOD 用 `__wbOctreeFx.state()` 的 `coarseReady / count / materials`。
5. **headless 定时器被节流**（30s 内 `setInterval(1000)` 只跑 1 次）⇒ 依赖"多次轮询"的判定在 headless 会静默失败；真机行为必须单独确认。
6. **暗帧指标会失效**：`verify-dust-quality` 的自适应阈值会把过暗点云判成背景（输出 `sat 80 / 彩 53%` 这种 UI 污染值）⇒ 只看新增的「全图均亮（固定公式）」列 / 裁 canvas meanLuma。
7. **禁另写 ad-hoc 探针**（规则 230）：扩 `tests/probe.mjs` / `_diag_dust.mjs` / `_diag_bound.mjs`，不新建脚本。

---

## 5. 接手后怎么验（全部为现成脚本，单次运行）

```bash
# ① 类型闸门（改前端必跑）
cd src/web-frontend && node ../../node_modules/typescript/bin/tsc -b --pretty false    # EXIT=0

# ② 双路线标准探针（规则 230 唯一入口；默认跑 非LOD + LOD 各一个）
node tests/probe.mjs                     # 期望两条 verdict 全 ✅

# ③ 本层取证（MODE=1 强制开启 + 三点采样 + [pts] 状态）
node tests/_diag_dust.mjs 苏州狮子山广场公 45 --pts

# ④ 同 demo 口径量化（含低信号帧标注）
cd src/web-frontend && node scripts/verify-dust-quality.mjs \
  --img=../../tests/out/dust/苏州狮子山广场公-L2dust.png \
  --img=../../tests/out/dust/苏州狮子山广场公-L4full.png

# ⑤ 换模型 / 点径扫描（可选）
node tests/_diag_dust.mjs 苏州狮子山广场公 45 --pts --switch=上海贵州路
node tests/_diag_dust.mjs 苏州狮子山广场公 45 --pts --dotsweep=1.3,1.9,2.5

# ⑥ 取景/数据源取证（可选）
node tests/_diag_bound.mjs 叁月陶艺        # LOD：centers=null、resKeys 只有 aabb/centersVersion
```

**demo 真值复现**（要重新取参照时必须用**绝对 URL**，否则会静默失败产出无效帧）：

```bash
cd src/web-frontend
node scripts/verify-dust-quality.mjs \
  --url="http://127.0.0.1:5173/static-models/converted/%E8%8B%8F%E5%B7%9E%E7%8B%AE%E5%AD%90%E5%B1%B1%E5%B9%BF%E5%9C%BA%E5%85%AC%E5%9B%AD/meta.json"
# 判真：日志出现 [FIT] 起点取景（meta 包围盒） + kind: sog + console 无 error
# 判假：四帧指标完全相同（= URL 解析成 file:/// 后静默加载失败）
```

---

## 6. 剩余工作（按收益排序，逐条给判据）

### P0 · 放量前置（做完即可把 `MODE` 改 1）

| # | 任务 | 判据 | 备注 |
|:--|:---|:---|:---|
| 1 | **真机观感确认**（只能人工） | ① L1 有暗灰颗粒剪影（非白霜/非全黑）② L2 颗粒变密并自然让位，无「半大不小团块」③ L4 与关闭时无差别 | 开启：`sessionStorage.setItem('__wbPointsOn','1')` 后刷新 |
| 2 | **真机确认构建耗时** | console 找 `已挂载（点数=… 构建 XXms）`，**>200ms 需优化** | 优化方向：XOR-shift 洗牌 或 分片构建（当前 300 万次 Fisher-Yates 在主线程） |
| 3 | **真机确认 m27 降噪** | 非 LOD 模型 8s 后只出现**一行** `ℹ️ 非 LOD/octree 模型（… 已 8s）⇒ …停止诊断` | headless 验不到（定时器节流）；若仍连刷 15 次，查 `STATE._t0` |
| 4 | **改默认开关** | `MODE` 默认 0 → 1；保留 `?wbpts=0` 作逃生口 | 只影响非 LOD；LOD/超大模型自动 fail-soft |

### P1 · 观感收尾（都有数据，低风险）

| # | 任务 | 现状 | 下一步 |
|:--|:---|:---|:---|
| 5 | L1 亮度 18.7 vs demo 34.5 | 点数已对齐（27.9 万 vs 28 万），差异在点径/视角 | 若要再压近，只能调 `maxPx`——但扫描已证 **2.5 是最优**（1.3/1.9/2.5 = 19.1/23.6/39.4），故**建议保持** |
| 6 | 小点数模型下限 | Butterfly 17.7 万 ⇒ 由 m15 `skelK` 5 万兜住，未过稀 | 无需处理；若将来遇到 <5 万点的模型，再评估绝对下限 |

### P2 · 需产品/工程决策（**不要自行开工**）

| # | 任务 | 为什么停在这里 |
|:--|:---|:---|
| 7 | **彩色颗粒 ✅ 已实现（2026-10-20 选项 B）** | shader 直采引擎 `sh0` 纹理 + `sogCodebook`（复用权威解码 `vendor:63821-63833`，三通道各自查表 = 真彩色，demo 的"三通道同表"是灰度简化）；顶点改 interleaved（pos3+aIndex1）按洗牌序重排、删 IndexBuffer 改非索引 draw、总显存不变（16B/点）。实测狮子山 L2dust：暖黄地面/绿植/灰白建筑与场景内容空间一致 ⇒ 解码与布局正确；`colorMode=1`；L4 逐位不变。灰白回退：colorMode=0 自动（元数据缺失时 fail-soft） |
| 7b | **密度自适应收细（2026-10-20 新增，点径比对实证）** | demo 有效点径 **1.3px**（密度收细 `√(n₀/N)` 把 2.5 压到下限）vs 引擎恒定 **2.5px** ⇒ 颗粒粗 **1.9×（面积 3.7×）**——用户对比图（引擎狮子山偏亮偏连 vs demo 蝴蝶细疏分明）的直接成因。修法：本层 `uMaxPtPx = max(minPx, maxPx·√(n₀/revealed))`（~15 行，`revealed` 现成，收益高） |
| 8 | **LOD 接入** | octree 的 gsplat resource **无 CPU centers**（`resKeys=['aabb','centersVersion']`）；叁月陶艺 1897 万点 = VB 304MB，超预算 3.5M。必须先定分块/增量方案 |
| 9 | **序纹理通道（m22）** | `dataReady=false / reordered=0 / skipped=0` = 序通道**默认关闭**（非故障）。若要"从轮廓长起"的显形序再立项 |
| 10 | `sceneBound` 虚胖（314m vs 内容 16m） | 已证**不影响占屏**（`bboxFrac 0.9959`），只影响深度精度/远景。独立数据面任务 |
| 11 | LOD 瓦片缓存 | 已定论：`lod-meta.json` 与瓦片均 `no-cache, must-revalidate` ⇒ 预热杠杆作废，**无后续** |
| 12 | 网格卡片 stale 保存镜头 | 198/213 有 `camera_params`，属数据清洗（用户重存即修），未开工 |

---

## 7. 已知噪音（不是 bug，别去"修"）

| 日志 | 含义 |
|:---|:---|
| `⛔ unknown(no-patch)` | boot 早期时序（现为 `⏳` + 渐进复检，1.5s 内通常转 ✅） |
| `[wb:fit] LOD 紧凑化跳过: 无 nodeBoundsMinMax` | 当前模型不是 LOD，正常 |
| `⚠️ 字节重排未生效（dataReady=false）` | m22 序通道默认关闭，只影响"哪些点先显形"，**不影响本层与 L4 画质** |
| `[wb:octree-fx] [诊断] …` 刷屏 | 已降噪（8s 后一行即停） |
| `m19 → m13~m15 注入…` / `⚠️ gsplatVS 缺锚 aU(vertexMain)` | 既有告警，WGSL 侧不影响 GLSL 回落 |

---

## 8. 一句话给下一位

**先把 §6 的 P0-1~3 在真机上验掉（三步、各 30 秒），全绿后只改一个默认值（`MODE` 0→1）就算完成放量；
P2 的三项都有取证结论，未拿到产品/工程决策前不要动手。**
