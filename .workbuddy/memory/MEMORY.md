# web3D 项目长期笔记（精简版；逐日细节见 memory/2026-*.md）

## 0. 红线
1. 终态画质必须 `numSplats=count` 全量原画质，禁以「平滑/提速」降像素或降步数。
2. 库机位一律原样权威采用，禁比值校验/重拟合（机位不对去展厅重拍=数据修复）。
3. 骨架剪影/填充观感必须用近景截图验收——「机制生效 ≠ 体验达标」。
4. 字段契约：响应 camelCase / 请求 snake_case（pageSize 静默只回 10 条须 `page_size`）；JSON 权威载荷 camel 存；禁同物异名。
5. ★ **方案动笔前先盘点既有文档**（`find docs -iname "*关键词*"`）：已有 7 份并行管线文档 + 8 个 e2e 脚本 + **5 套命名**，不盘点就重造轮子＝加剧碎片化（v1.0~v2.1 已犯）。
6. ★ **命名/真源裁决**：四层名统一用**代码口径**（L1 骨架容器 / L2 微尘剪影 / L3 写实加密 / L4 色彩高斯填充）；真源边界＝`03-技术文档/3DGS四层渐进渲染管线-设计定稿`(实现层) / `04-开发文档/四层渐进渲染管线总设计方案`(体验层) / `…内核组件化…`(组件化)；**冲突裁决序：代码 ＞ 实现层 ＞ 体验层**。**层 ≠ 步骤**（可见层级 3 / 实现层级 4 / 执行步骤 4，须显式声明用哪套）。

## 1. 后端 / 领域模块
- AI Agent 编辑器：权威文档 v0.2 不新建；`resource.exec/apiCall/sdkCall` 走后端 resource.py（前端禁直连）；删除弹确认。
- 场景编排器：三表 scenes/scene_instances/scene_annotations（新模型补 `__init__.py`）；PUT 整集 CAS 409；wrapper=纯摆放 / content=资产基准+枢轴。
- 工具栏五工具互斥，`tool` 唯一真源；EditorPrefs=偏好真源不进文档。
- 模型库：`isSpaceBaseModel` 唯一定义在 format.ts；`streaming=ext json||format streaming`；SOG=ZIP 直连 model_url；`/static-models/`→根 models/。

## 2. 相机
- 唯一解析入口 `parseCameraConfig`；选底模采纳自带机位 `room.defaultCamera`。
- **倒立定案**：朝向真源=viewer26 `m12-entry.js`（有 `config.modelTransform` 按库配置、无则硬编码 `setLocalEulerAngles(0,0,180)`）；three.js 侧照抄 `DEFAULT_GAUSSIAN_FLIP=[0,0,π]`；取景盒必须 `applyMatrix4(matrixWorld)`。
- **fov 语义**：viewer26 `horizontalFov = width>height` ⇒ 横屏存的 fov 是**水平**视场；three.js 垂直需 `vfov=2·atan(tan(hfov/2)/aspect)`。
- 欧拉反算注视点 `forward=(−sinY, cosY·sinP, −cosY·cosP)`（旧 `Ry·Rx` 序是错的）。
- 离群点：取景/机位校验/点径定标一律用 `getDenseBBox()`（逐轴 2%/98% 分位）。
- 巡航：环绕中心=商品锚点（worldAnchor??position）禁底模包围盒；兜底 target=锚点均值禁 `resetCamera()`；`autoRotate={false}` 别删。

## 3. ★★ Spark+3DGS 渐进（真源 pointCloudSkeleton.ts）
- 管线：A 抽样剪影骨架 → B 全量解码打包 → C 真高斯渐现 ramp（`SOG_RAMP_MS`：≥400万 9s / ≥150万 6s / 其余 3.8s）→ D 骨架退场。
- ★渐现写入序：v1 尺寸升序被否决（8× 点数画面 0% 涨）；**v2 `SIZE_BUCKET_ORDER` 中位扩散**（中位桶最先、向两端交替、桶内 Morton 均匀）→ 同档覆盖 16.9%→56.9%；卫兵按桶秩单调校验。
- ★★**填充期结构上就没有真高斯（09-26 定案）**：`ensureSplats()` 仅按 setSplat index 扩容、纹理按 maxSplats 一次性上传，`DynoPackedSplats.numSplats` 只是**渲染门控** ⇒ 填充期画面必然只有骨架。「80 多万没效果」= 架构约束非参数问题。
- 修复：填充完成设 `FILL_WATER_HEAD=0.7` 预载水位；`RAMP_W0` 接住水位后补到 count；`FILL_THIN_START=0.2` 后骨架 hold 倍率与 `uMinPtPx` 随进度收回（点径 0.064→0.035）；stepRamp 的 holdK 与填充期末曲线接成连续（否则首帧弹回抖动）。sofa 实测泼溅接管 18%→**62.4%**。
- ★★**「轮廓一直不动」=像素饱和（09-26 定案，非 bug）**：骨架密度≫屏幕分辨率，+12 万点全图新增亮点仅 464 px（全叠在已亮区）。GPU 链正常（posV/idxV/零位置=0）；「索引/位置未上传」均证伪。**方法论**：探针读 `attr.array` 是 CPU 侧≠GPU 实采，判 GPU 用 version/updateRanges 或 `scripts/px-diff.mjs`；`skRevealed` 是盲目累加的虚涨值，真实绘制看 `viz.drawn`。覆盖率>0 ≠ 新内容（切换瞬间旧画面残留会污染判据）。
- ★★**「最开始卡着没轮廓」=首帧预热缺失（09-26 修复）**：骨架 new 后立刻 `onSkeleton`→调用方立即 `scene.add`，但 drawRange=0 ⇒ **0.80s 纯黑**。修：`onSkeleton` 下移到 `decodePosColor` 后的预热块，抢在 add 前解 65536 点并 reveal（seen 去重幂等）。**★混淆点**：`setHoldSequence`/「剪影独占 2s」的 hold 逻辑**只存在于** `loadGaussianProgressive`(PLY/SPZ)，SOG 路径没有。
- ★**性能铁律**：诊断探针 `probeSkelState` 禁止按批调用（已收敛到 `localStorage['wb:diag']='1'` 总闸）。
- ★**HUD 计数唯一真源**=`onWatermark` 水位广播；`packed.getNumSplats()` 被排序器回写污染；骨架交接须 `if(!splatRef.current)` 守卫 + 单调锁存。
- 中段截图触发：骨架期 HUD=解码进度（画面早完）；「泼溅接管」在 ramp 开始前不能当结束条件；终态以 `__wbRamp.done===true` 为准。
- 点径真源 `calibrateSkeletonPointSize`（密集盒对角线×0.0058）；`dotTuning{sizeCoef/holdScale/maxPx/minPx 1.25/gain}`，demo 滑块存 `wb:skel-dot-tuning`——**用户报「跟之前不一样」先查面板记忆值**；安全域最小值组合也必须可见。
- ★巨盘 v4：minPx 钳制必须注入在 `gl_PointSize *= (scale/-mvPosition.z)` **之后**（SIZE_ATTEN_LINE 锚点），cache key `wb-struct-silhouette-v4`。
- ★**L4 渐现曲线 = `e = k^0.9`（准线性）**，09-27 由 `1-(1-k)²` 改（原曲线末 20% 时间仅 4% 密度增量 = 末 760ms 静止）。两路径同步：PLY `:301` / SOG `:1886`。验收门：每 10% 时间片密度增量 ≥7%。
- ★★**L3 瓶颈已解决（09-27）**：原 L3 有 **7.0s 无可见变化**（PSS·L3=0.50），机制＝点径已钳到 `minPx` 下限 + 点数被像素饱和吃掉 ⇒ 两通道同时失效。修复＝新增**第三条「色调通道」**：`mat.color.setScalar` 随填充展示期由暗转亮（`FILL_TONE_MIN=0.4`、span 自适应 `max(8s,min(30s,4s+count/25))`、曲线 `p=(el/span)^1.5` 后段发力）。**成效：PSS 全局 0.86→1.78、L3 0.50→1.00、L4 1.00、最长静止 7.0s→0，四层管线全绿**。只在 `!silhouetting && !hold` 生效 ⇒ 薄膜标定不受影响。**另有 L4 接管兜底 `SkeletonLike.finishTone?(ms)`**（PLY `startColorRamp` 内 / SOG ramp 启动前调用，400ms 短过渡把 tone 推 1.0）——防「填充期短于 span 时残留暗色调造成亮度断层」。**双模型实测（小猫 PLY 20.6万 / SOG 596.7万）双双全绿**。**用户面板参数（maxPx 8）压力测试同样全绿**（PSS 1.71）。**★ 剪影缓存经实测无损**：首次(miss) vs 二次(hit) 的剪影点数/字节/终态点数完全一致、终态截图几乎逐像素相同（唯一差异是相机位置 3-4%，疑为密集盒采样输入差异，低优先）。
- 轮廓=屏幕空间深度边缘（与列高判定取并集）；格数 `G=√(n/4)`；**SpzSkeleton 仍缺 `refreshDepthEdges`**。
- SOG 公式权威=PlayCanvas `gsplat-sog-data.js`（quat byte-252 四置换、scales 必须 exp、`sh0=0.5+SH_C0·cb[b]`）；准入 `VoxelSet.tryAdmitTiered` + `SILH_MIN_OUTLINE=15万`；剪影屏幕钳制 `SILHOUETTE_MAX_PX=20`。
- 其他：AbortSignal 全链贯穿、abort 不回退直接 rethrow；reveal 走 `buildBitReversePerm`；`SK_CAP=150万` 仅 SOG 分支；ramp 需 rAF+setInterval 双通道（纯 rAF 后台标签冻结）。
- 性能（西红柿首富 596.7万）：Phase B 墙钟 21~31s 中 CPU 仅 8.4~9.9s，等待占 60%，提速优先砍空转。

## 4. 工具链（必记，否则反复误判）
- npm workspaces monorepo，依赖 hoist 到根 `node_modules`；在 `src/web-frontend/node_modules` 查包会误判「依赖缺失」。
- 工具入口（在子目录内，`..` 只到 `src/`）：`node ../../node_modules/typescript/bin/tsc -b`、`node ../../node_modules/vitest/vitest.mjs run`、`node ../../node_modules/eslint/bin/eslint.js`。
- ★**09-26 版本布局定案**：`typescript-eslint` peer 是 `>=4.8.4 <6.1.0`，**TS 7 无 JS API（只有原生 tsc.js，`createProgram===undefined`）⇒ 必须 6.0.x**。根 `package.json` 已显式声明 `devDependencies.typescript = 6.0.3`，npm 自动把 capacitor-app 的 `^7.0.2` 下沉到 `mobile-apps/capacitor-app/node_modules`。此前「老提示版本问题」= 根未声明 + capacitor-app 的 7.x 被 hoist 到根，而 typescript-eslint 也从根解析 ⇒ 必然报错。
- ★★**PSS 观赏性指标**＝`scripts/verify-four-layer.mjs --pss`（每 500ms 窗口帧差）。**读 WebGL canvas 必须在 rAF 内**——`drawImage` 在 `setInterval`/task 里只能抓到空白（drawing buffer 合成后失效）；Playwright `canvas.screenshot()` 则 ~1.5s/次会把主轮询从 200ms 拖到 1.8s，反而采不到档位。
- ★e2e 读 HUD 须防**竞态**：`__wbRamp.done` 同步置位而 HUD 由 React 下一帧更新 ⇒ 立刻读会拿到中途值（实测 19.2万 vs 真值 20.6万）。done 后等 400ms。
- ★★**改完 TS 代码必须重启 Vite**（换端口起新实例最简）：实例会**持续服务旧模块**，实测导致「改了 5 轮每轮都跑旧代码」（探针字段、曲线、参数全不生效）；`--force` 被沙箱安全删除保护拦截（>50 文件报 SAFE_DELETE_BULK）。**判定方法：看探针字段是否更新。**
- ★PSS 实施铁律（详见方案 ★.9）：采样器用 `page.evaluate(fn)` 装（**别用 addInitScript**，它只序列化一次）；样本回传必须展开 `{...x}`（否则新增字段静默丢弃）；色调维度用**相对变化率**（绝对差对暗模型不公平）；`dm` 只统计非背景格；色调进度**走时间轴**（点数进度会提前锁死）。
- **lint 基线（09-26 打通）**：`npm run lint` 可用；全量 ≈1912 problems（1748 error /164 warning），增量集中在 `no-explicit-any`(1153) / `react-hooks/refs`(207) / `exhaustive-deps`(153) / `set-state-in-effect`(109)；`eslint.config.js` 已 ignore `dist`、`tmp`。tsc 基线用 6.0.3 为 **0 error**。
- 跑 e2e 前先验后端：`/static-models/**` 走 Vite proxy→8000，后端没起时浏览器静默卡死，脚本会误报「无 __wbFill」。
- ★★★**SOG 有两条入口，`meta.json` 走的是「提前 return」那条**：`ModelLoader.load` 在 `switch` **之前**有两处早返回 —— `options.isStreaming` 与 `url.includes('/meta.json')`。meta.json 模型**永远到不了** `case 'sog'`（那里 `isSogBundle` 只认 `.sog` 扩展名）。⇒ 改 SOG 参数透传必须改**那两处**（09-27 曾在 `case 'sog'` 里改对逻辑却打在死代码上，白跑 5 轮 e2e；靠逐环探针 `typeof fn` 才定位）。
- ★★★**密度上限的两条自锁（09-27 修「第二次加载变立方体框架、固定不动」）**：① 逐格上限 `lo` 曾被 `Math.min` 写回全局锚 `filmCap/drawCap` ⇒ 取景未落定时算出的极小值**永久钉死**（缓存命中使剪影 400~660ms 上屏，必然早于取景落定）。正解＝独立 `cellCap` **覆盖写** + `effectiveCap` 单点求值 `Min(全局锚, cellCap)`。② 逐格 pass 曾被关在 `if (audit)` 内，而 `auditOutlineCoverage` 在**点过稀时返回 null** ⇒ 自锁「截断→点稀→audit 失败→上限不更新→继续截断」。正解＝移出 `if (audit)` 无条件执行。
- ★**「效果变了」用像素定量判定**：亮点数/占比/亮度上限直方图，比肉眼可靠 —— 「2508 vs 35312 亮点」才把主观观感变成可测事实；配合对比度增强看结构（均匀截断后只剩最密的边缘线＝「框架」）。
- ★★★★**缓存命中路径的「骨架槽位位置空洞」（09-27 真根因：第二次加载变立方体框架/固定不动）**：`skPositions` 有 `skCount` 个槽位 —— **首访**用 `decodePosColor` 遍历全池写入；**缓存命中**只写缓存携带的 `sn2` 个（其域沙发 69.6 万 vs 池 179.5 万 ⇒ **61% 槽位恒为 `Float32Array` 初值 (0,0,0)**），而填充期 `advanceBitRevReveal` 按 `bitRevPerm` 覆盖**全部** skCount 槽位 ⇒ **61% 的点被画在原点** ⇒ 骨架 bbox / `refreshDepthEdges` / `applyScreenDensityCap` 全被这团伪影污染。**识别信号**：日志「骨架已显示」> 总点数（`skRevealed += newly.length` 盲目累加虚涨，但同一处失配即是征兆）。**修法**＝命中路径在 means 解码后按**同一映射** `k=floor(si/skStride)` 补齐 `[sn2, skCount)`；探针 `__wbFillSlots.zeroAfter` 必须为 0。
- ★★**分格式剪影预算口径不一致（09-27 实测）**：PLY/`.splat` = `min(count×0.35, 100万)`（实测 **29.8 万**，仅达目标 47%，**47% 的成因未定位**）vs SOG = `min(count, 100万)`（实测 **69.6 万**）⇒ **同模型密度差 2.33 倍**（`probe-sil-cache.mjs` 读缓存 `n` 可复现）；仅 count>286 万时两边封顶而一致。**⚠ 改 `OUTLINE_RATIO` 属剪影语义变更，必须同升 `SIL_CACHE_VER`**（否则命中旧密度缓存＝「改了参数纹丝不动」）。另：填充期结束判据 **PLY=覆盖率≥80%**（日志有「实测完整度 X%」）/ **SOG=按步数** —— 观感一致但**日志口径不同**，易被误读成「SOG 没做门控」。
- ★★★★**「L4 全程偏暗」= 色调锁缺失（09-27 修）**：L3 色调块判据是 `!silhouetting && !hold`，而 **L4 期这两个恰好都是 false** ⇒ 该块在 L4 期照跑，每帧 `mat.color.setScalar()` 把 `finishTone()` 的 1s 补满**冲掉**（L4 期它仍被 `registerDotRefresher → applyTextureBoost → applyDensityThin` 调到）⇒ 实测 L4 全程 tone 只 0.52~0.74、**从未到 1.0** = 用户「到第四层等于等 6 秒」。**修法**＝`toneLocked` 字段（`finishTone` 先置锁 + L3 块判据加 `!toneLocked`）；探针 `__wbTone.locked` 必须为 1。**SOG 无需此锁**：其色调块在填充循环内（必然早于 L4 的 finishTone 结束），且位于**模块级函数作用域**（`this` 不是实例，加锁会 TS2683）。
- ★★★**「假方框」的数学本质（09-27 取证澄清，别再当 bug 追）**：房间类模型在**稀疏均匀采样**下，同一 2D 密度落在 **1D 边缘**（源点密度约内部 10 倍）会连成**连续线**、落在 **2D 面**只是**散点** ⇒ 「线 vs 面」对比天然被放大成「立体方框」。**已排除**：几何转换/坐标塌缩（`zeroAfter=0`）、边缘强调（仅 `SILH_EDGE_SIZE 1.15` / `FILL_EDGE_SIZE 1.3`）。**唯一可软化手段**＝对 edge 点用更严的逐格上限（观感取舍，待拍板）。相关已修项：`cellCap` 覆盖写的**瞬时掉档**（第二次加载实测 `40431→14610→50406→57793` 的 2.7× 低谷）⇒ `SogSkeleton.CELL_CAP_HOLD_MS=1500` 保持窗取最大值。
- ★★**环境噪音铁律**：本机一度堆 **21 个 Vite 实例**（先后起的 5174~5191）⇒ GPU/CPU 争用使 500ms 采样出现**假静止帧**（同一次 SOG 跑出 L4 PSS 0.58；清理后复测 **0.92**）。**验证前先清理多余实例**，否则会把环境抖动误判成回归。
- ★★**抓帧铁律（Playwright + WebGL）**：GPU 满载时 `page.screenshot` / `locator.screenshot` **必然超时**（等元素稳定性 / 等字体合成）⇒ 必须走**页面内 rAF + drawImage → toDataURL**；且抓帧器**必须在页面加载后注册**（`page.evaluate`）—— 放 `addInitScript` 会让 rAF 排在 three.js 渲染**之前**、读到已清空的绘制缓冲 ⇒ **全黑帧**（特征：多帧字节数完全相同且很小）。多轮加载取证须**每轮结束立即导出该轮帧**（reload 清空页面状态）。
- ★★★★**「第二次加载被立体方框框住」= 跨加载标定不对称（09-27 定量定案 + 已修）**：`SogSkeleton` 的**全局密度锚**与**点径标定**都「由当前 reveal 状态测出」⇒ 两次加载测量时刻的进度不同（首次剪影 100 万 / 缓存 69.6 万），实测 `eff` **63974 vs 37958（0.59×）**、`dotPx` **2.5 vs 1.76（闭环不动点依赖初值：`filmScale=clamp(target/audit.dotPx,0.3,2)` 与 `baseDiag` 都取自当前状态）**。`dotPx` 小 30% ⇒ 内部面显稀、1D 边缘仍连线 ⇒ **方框**。修法：**把「模型+库机位」下的稳定标定值持久化** `localStorage['wb:capv1:<silKey>']={c 全局锚, d baseDiag, f filmScale}`，下次加载 `seedDensityAnchor` 先播种再闭环（只作 `Math.max` 下限 / `calibrated` 标记；**不播种最终 size** 以保面板滑块生效；**不动 `filmCap`**；首次加载天然 no-op）。成效：两轮 `eff/drawn` **64300 vs 64300 相同**、`dotPx` 2.5 vs 2.5、`skelCov` 0.8655 vs 0.8664（0.1%）。★**方法论**：任何「测量当前显示状态 → 反馈成上限/标定」的量，跨加载都会继承**不稳定不动点**；要么持久化播种，要么改用与 reveal 进度无关的输入。
- ★★★**边缘强调不是「假框」主因（09-27 常量实测更正）**：`SILH_INTERIOR_SIZE=1.0` / `SILH_INTERIOR_SHADE=0.9` / `SILH_EDGE_SIZE=1.15` / `FILL_EDGE_SIZE=1.3` ⇒ 填充期边缘仅大 30% 线性尺寸，**不可能**把点组变成实心粗框。框 = **1D 边缘 vs 2D 面的均匀削薄对比**（数学必然）× **两轮标定不对称**（上一条）。
- ★★★★★**剪影缓存总开关（09-27 用户定调「不让它走分支」）**：`loadSogs.ts` 的 **`SIL_CACHE_ENABLED=false`** ⇒ 关闭缓存命中分支，第二次也走首次路径（扫描+配额加密）⇒ **两次完全同源**。原因：命中路径 vs 首次路径在**点集（去重 69.6 万 vs 预算 100 万）/ 边缘位（回放 `edgeBits` vs `struct` 实时分类）/ reveal 序（恒等 `[0..sn2)` vs 体素准入序）**三处结构性不同，实测两轮实拍观感不等价（第二次填充期「地板只剩一条连续边框、墙面成空心矩形」= 用户反复报的**立体方框**），**且调参无法收敛**（已试：密度锚/点径/轮廓面积跨加载播种 + 边缘点专项逐格上限，均只改善不消除）。**代价（知情）**：第二次轮廓从 ~400ms 回到扫描+配额 ~2-4s；e2e 的「二次加载更快」断言已按新语义改为「**同源 + 上屏耗时同量级**」。**恢复旧行为：把 false 改回 true**。若将来要"两全"⇒ 填充期后台用首次算法重算剪影并替换点集（待办 1.15，需先量清替换跳变）。
- ★★**教训：逐格上限只在「局部超限」时生效** —— 为打散 1D 边缘线而加的 `EDGE_CELL_FACTOR=0.5`（边缘点独立计数栅格 `screenCapEdgeCounts`）**对"已被全局削薄到每格不超限"的连续线无效**（门槛不触发）。⇒ 想消除「1D 线 vs 2D 面」的对比，必须用与局部密度无关的手段（限制边缘点**占比** / 改**点集来源**），而不是收紧逐格阈值。
- Vite 随前台命令结束被回收 → 常驻启动；`localhost` 与 `--host 127.0.0.1` 需一致。HMR 不可靠 → 重启+硬刷新。
- 深度边缘检测成本随点数线性（150万 61ms），O(n) 段无法增量叠加 → 收缩靠调用侧降频。
- ★★★**稳定版基线（2026-09-28 固化）**：`.backups/20260928-progressive-stable/`（13 份核心源码 + 3 个验证脚本 + 方案快照 + `MD5SUMS` + `BASELINE.md`，18 文件 / 692K，遵循既有 `.backups/<日期>-<名称>/` 约定）。**改动前先读 `BASELINE.md`**（16 项修复清单 / 关键参数快照含行号 / 验证数据基线 / 6 条改动纪律 / 回退方法）；判断**核心代码是否被动过** ⇒ `cd .backups/20260928-progressive-stable && md5sum -c MD5SUMS`。基线验证值：猫 PLY PSS 1.56~1.80 · SOG 沙发 1.72~1.81 · 两轮 `eff`/`silPx`/`pixCov` 完全相同 · 骨架槽位 `zeroAfter=0` · tsc 0 error · 单测 457/457。
- ★★★**方案第八节「中心核心点散射序」= 显形序设计（09-28 用户提出，设计章未实施）**：以**模型库机位注视点** `defaultCamera.target` 为核心（三级取法：注视点 → 骨架投影密度峰 → 密集盒中心；全败回退均匀序），微尘**自核心向外扩散**。排序器 = **等点分层的壳-位反转**（必须按**分位**而非等半径分层——点密度沿半径极不均匀，等半径会让内层壳点过多 ⇒ 内层「唰一下」走完、外层慢慢磨 = 节奏崩坏；壳内仍用位反转，否则出现「旋转扇形边界」而非「绽放」）。**对既有契约的修订（必须同步）**：§一 契约 5 的「均匀」口径从「全模型同步」→「**同壳内均匀（无块状/无扇形）+ 壳间自核心有序推进**」——禁的是**无意图**的空间分裂（文件序），允许**有意图**的径向有序。待办 3.6/3.7；**实施前必须先 A/B 视觉验证**（径向 vs 均匀同刻对照）；阶段三与待办 2.2（PLY L4 重排）合并做。

## 5. React / UI
- StrictMode effect 双执行 → ref 守卫清理不重置；新增开关缺省=历史行为；面板只留读数、长说明收 Tooltip。
- demo 只挂 window resize → 面板收缩不跟随画布，须 `ResizeObserver(mount)`。
