# web3D 项目长期笔记（精简版；逐日细节见 memory/2026-*.md）
# 压缩纪律：只留「结论 + 铁律 + 识别信号 + 修法」，叙事铺陈删除。所有修复取证在当日日志。

## 0. 红线（改代码前先背）
1. 终态画质必须 `numSplats=count` 全量原画质，禁以「平滑/提速」降像素或降步数。
2. 库机位一律原样权威采用，禁比值校验/重拟合（机位不对去展厅重拍=数据修复）。
3. 骨架剪影/填充观感必须用近景截图验收——「机制生效 ≠ 体验达标」。
4. 字段契约：响应 camelCase / 请求 snake_case（pageSize 静默只回 10 条须 `page_size`）；JSON 权威载荷 camel 存；禁同物异名。
5. 方案动笔前先盘点既有文档（`find docs -iname "*关键词*"`）：已有 7 份并行管线文档 + 8 个 e2e 脚本 + 5 套命名，不盘点就重造轮子。
6. 命名/真源裁决：四层名统一用**代码口径**（L1 骨架容器 / L2 微尘剪影 / L3 写实加密 / L4 色彩高斯填充）；真源＝`03-技术文档/3DGS四层渐进渲染管线-设计定稿`(实现层) / `04-开发文档/四层渐进渲染管线总设计方案`(体验层)；**裁决序：代码 ＞ 实现层 ＞ 体验层**。**层 ≠ 步骤**（可见 3 / 实现 4 / 执行 4，须显式声明）。
7. ★★★★ shader 补丁只认「编译产物」（钩 `WebGL*RenderingContext.prototype.shaderSource` 的真实 GLSL）。注入日志/`shaderPatched` 标志/`getParameter` 读回值在此场景下全绿是假象。已机器化为 `scripts/lib/shader-guard.mjs`。

## 1. 后端 / 领域模块
- 场景编排器：三表 scenes/scene_instances/scene_annotations（新模型补 `__init__.py`）；PUT 整集 CAS 409；wrapper=纯摆放 / content=资产基准+枢轴。
- 模型库：`isSpaceBaseModel` 唯一定义在 format.ts；`streaming=ext json||format streaming`；SOG=ZIP 直连 model_url；`/static-models/`→根 models/。

## 2. 相机
- 唯一解析入口 `parseCameraConfig`；选底模采纳自带机位 `room.defaultCamera`。
- 倒立定案：three.js 照抄 `DEFAULT_GAUSSIAN_FLIP=[0,0,π]`（真源 viewer26 `m12-entry.js`）；取景盒必须 `applyMatrix4(matrixWorld)`。
- fov 语义：viewer26 横屏存的 fov 是**水平**视场；three.js 垂直需 `vfov=2·atan(tan(hfov/2)/aspect)`。
- 欧拉反算注视点 `forward=(−sinY, cosY·sinP, −cosY·cosP)`（旧 `Ry·Rx` 序错）。
- 离群点/取景/点径定标一律用 `getDenseBBox()`（逐轴 2%/98% 分位）；**禁 `Box3().setFromObject` 取点云盒**（SplatMesh 无标准几何体→空盒提前 return，zoom 实验踩过）。
- 巡航：环绕中心=商品锚点禁底模包围盒；兜底 target=锚点均值禁 `resetCamera()`。

## 3. Spark+3DGS 渐进（真源 pointCloudSkeleton.ts；桌面红线：`src/components/3d/utils/` 零改动 ✅）
### 3.1 定案
- 管线：A 抽样剪影骨架 → B 全量解码打包 → C 真高斯渐现 ramp（`SOG_RAMP_MS`：≥400万 9s / ≥150万 6s / 其余 3.8s）→ D 骨架退场。
- 渐现写入序：`SIZE_BUCKET_ORDER` 中位扩散（中位桶最先、两端交替、桶内 Morton 均匀），卫兵按桶秩单调校验。
- ★★ 填充期结构上无真高斯：`ensureSplats()` 仅按 index 扩容、`numSplats` 只是渲染门控 ⇒ 填充期画面必然只有骨架。
- ★★「轮廓不动」=像素饱和（非 bug）：骨架密度≫分辨率，判 GPU 用 version/updateRanges 或 `scripts/px-diff.mjs`，`skRevealed` 累加是虚涨值。
- ★★「最开始卡着没轮廓」=首帧预热缺失（drawRange=0）：`onSkeleton` 下移到 `decodePosColor` 后预热块；`setHoldSequence`/hold 独占逻辑只存在于 `loadGaussianProgressive`，SOG 没有。
- ★ L4 渐现曲线 `e = k^0.9`（PLY `:301` / SOG `:1886`）；每 10% 时间片密度增量 ≥7%。
- ★ HUD 计数唯一真源 = `onWatermark` 水位广播；终态以 `__wbRamp.done===true` 为准（done 后等 400ms 再读 HUD 防 React 竞态）。
- ★ 点径 `calibrateSkeletonPointSize`（密集盒对角线×0.0058）；`dotTuning`，demo 滑块存 `wb:skel-dot-tuning`。
- SOG 公式权威=PlayCanvas `gsplat-sog-data.js`；准入 `VoxelSet.tryAdmitTiered` + `SILH_MIN_OUTLINE=15万`；`SK_CAP=150万` 仅 SOG。
- AbortSignal 全链贯穿；reveal 走 `buildBitReversePerm`；ramp 需 rAF+setInterval 双通道。
- ★★★★★ SOG 两条入口，`meta.json` 走 switch 前「提前 return」两处 ⇒ 改 SOG 参数透传必须改那两处。

### 3.2 已修缺陷索引（详证见当日日志）
- L3 瓶颈：点径钳 `minPx` + 像素饱和双通道失效 ⇒ 加第三条「色调通道」`mat.color.setScalar` 由暗转亮（L4 兜底 `finishTone` + `toneLocked` 防被冲掉）。
- 密度上限两条自锁：`cellCap` 覆盖写 + `effectiveCap=Min(全局锚,cellCap)`；逐格 pass 移出 `if(audit)`。
- 缓存命中「骨架槽位空洞」：命中路径按 `k=floor(si/skStride)` 补齐 `[sn2, skCount)`，`zeroAfter=0`。
- 跨加载标定不对称：持久化 `localStorage['wb:capv1:<silKey>']` 下次先播种再闭环（只作 `Math.max` 下限）。
- drawCap 覆盖死代码：`flush()` 末尾 `setDrawRange` 无条件覆盖 → 删（铁律：setDrawRange 后写者胜）。
- stripedIndex 非双射（「无缝衔接」真根因）：段长取实际 k 数前缀和偏移分段，offsets 按 n 缓存，双射入单测锁死；配套 L4 预构建并行化。
- 分格式剪影预算口径不一致：PLY/`.splat`=`min(count×0.35,100万)` vs SOG=`min(count,100万)`（差 2.33×）；改 `OUTLINE_RATIO` 须同升 `SIL_CACHE_VER`。

### 3.3 设计章（未实施）
- 方案第八节「中心核心点散射序」：以 `defaultCamera.target` 为核心，等点分层壳-位反转（必须按分位非等半径），实施前先 A/B 视觉验证。

## 4. 画质渲染（2026-09-29 新增，对标 viewer26）
- ★ 两栈观感差距根因：图1 showcase(PlayCanvas+ACES+bloom+OutputPass) vs 我们栈(NoToneMapping 直渲、零后处理)。
- ★ Spark 按当前渲染目标 colorSpace 自动切编码（spark.module.js:13828）：直渲屏幕写 sRGB（泛灰根因），渲染进 composer RT 写 linear ⇒ **EffectComposer+OutputPass 无二次编码风险**。
- ★ three 的 `renderer.toneMapping` 对 Spark ShaderMaterial **无效**（Spark 自带 encodeLinear）→ ACES 须走 EffectComposer+OutputPass，不能只设 renderer.toneMapping。
- ★ A/B 实测（同 harness 相对增量）：blur 0.3→0.12 拿 +17% 清晰度；后处理 none→aces 饱和度+51%/灰雾消失；aces→sharp 清晰度+67%。**跨 harness 绝对梯度不可比**（AA 开关+viewer26 自带 sharpen 污染），「差 4×」是测量假象。
- 落码：两栈 SparkRenderer `blurAmount:0.12`、`maxStdDev √5`、`minAlpha 0.008`（Base3DViewer + SparkLodDemo 已对齐）。
- 后处理方案（待实施）：RenderPass→OutputPass(ACES)→unsharp(amount≈0.6)，跳过 UnrealBloom（负清晰度）。集成点 Base3DViewer :1775 主循环/.1818 resize、SparkLodDemo :484/:500；:2768 深度预读保留直渲；**WebGL 上下文丢失恢复须重建 composer**；DPR 沿用 `min(dpr,maxDpr)` 钳制。

## 5. 工具链（必记，否则反复误判）
- npm workspaces，依赖 hoist 根 `node_modules`；TS 版本必须 6.0.x（TS7 无 JS API，typescript-eslint peer <6.1.0）。
- 工具入口 `node ../../node_modules/typescript/bin/tsc -b`、`node ../../node_modules/vitest/vitest.mjs run`、`node ../../node_modules/eslint/bin/eslint.js`。
- ★ PSS 唯一真源 `scripts/lib/pss-sampler.mjs`；三维度并集 d/dm/dr；SwiftShader 下窗口被拉宽 ⇒ 判据改「hit 率 + 无 STALL」。
- ★ 读 WebGL canvas 必须在 rAF 内；抓帧走页面内 rAF+drawImage→toDataURL（GPU 满载时 screenshot 必超时）；`shader-guard` 钩可放 addInitScript（纯文本收集，须在编译前）。
- ★ 改完 TS 代码必须重启 Vite（实例持续服务旧模块）；浏览器「首个页面必黑」须 warmup 页。
- 验收判据输出即产物：STALL 打逐窗口明细；新断言在常态路径刷噪音=盖真信号（键不存在要静默）。
- 稳定基线 `.backups/20260928-progressive-stable/`（MD5SUMS+BASELINE.md），改动前读。

## 6. 手机端（安卓）融合（详情见 §6 当日日志；此处只留结论）
- 手机端=PlayCanvas SuperSplat fork(viewer26)，桌面=Base3DViewer(three+Spark)。
- 显形序与排序解耦：per-splat `revealRank` + shader 注入 `if(revealRank>=uRevealK) 剔除`；CPU 排序 front-to-back 直接取前缀=重蹈 L4 空间分期 P0 ⇒ 必须解耦。
- 正确覆写时机=包装 `GSplatQuadRenderer.prototype.update`；不可用 `splatBudget/minContribution/alphaClip/minPixelSize`。
- `applyInject` 禁重复定义（函数提升后定义赢→死代码）；m15 用自己 st.t0；m14.tick manual 锁放最前会冻 m15 driver。
- 验收 `verify-pc-pss.mjs` 全绿（shader-guard 守卫、hit 1.00、无 STALL、亮度比 2.01）。
