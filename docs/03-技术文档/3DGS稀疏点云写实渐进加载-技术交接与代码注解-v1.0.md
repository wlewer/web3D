# 3DGS 稀疏点云「四步渐进写实」技术交接与代码注解 v1.0

> 面向第三方技术人员的交接文档。目标：拿着本文档 + 文末文件清单，能独立读懂
> 「稀疏剪影 → 骨架加密 → 全量解码 → 真高斯渐现」整个写实填充链路的每一行核心代码。
>
> 演示入口：`http://localhost:5173/test/spark-lod-demo`（源码 `src/web-frontend/src/pages/Test/SparkLodDemo.tsx`）
> 左上角「轮廓骨架 / 逐渐写实」两个按钮分别对应 `outlineFirst = true / false`。

---

## 0. 先看懂 demo 日志：四步在时间线上的样子

以「SOG 西红柿首富 68M」为例如下（各格式时间线结构一致）：

```
[0.00s] 开始加载 /static-models/xxx/meta.json        ← ModelLoader 路由 → loadStream → loadSogsFullSplat
[0.61s] ⏳ 目录文件拉取完成：means_l, means_u, quats, scales, sh0   ← 第 0 步：取数
[1.84s] ⚡ 骨架先行：总 150.0 万点（轮廓模式）        ← 第 1 步：骨架容器上屏（0 点，先占位）
[1.84s] ⏳ 开始渐进解码 2172897 点                    ← 解码主循环启动
[2.69s] ⏳ 轮廓先行：稀疏抽样 263417 点全模型剪影已上屏 ← 第 2 步：全模型剪影（瞬间铺满轮廓）
[5.18s] ⏳ 全部点解码完成，构建泼溅本体…              ← 第 3 步：全量加密写实（bit-reversal 均匀变密）
[5.18s] ⏳ 🎬 真高斯渐现：泼溅本体在骨架上逐渐填充…   ← 第 4 步：真实高斯按节奏渐现
[5.18s] ✅ 泼溅接管（全程 5.18s，骨架无缝衔接）       ← 骨架退场，全程无跳变
```

**重要认知**：`SparkLodDemo.tsx` 只是「演示壳 + 日志面板」，四步的实现本体全部在
`pointCloudSkeleton.ts`（算法）与 `ModelLoader.ts`（格式路由）。demo 通过
`onSkeleton` / `onStage` 两个回调把进度「播报」到界面。

---

## 1. 给第三方的文件清单（按阅读顺序）

| 顺序 | 文件 | 行数 | 角色 | 必读度 |
|---|---|---|---|---|
| ① | `src/web-frontend/src/components/3d/utils/pointCloudSkeleton.ts` | ~2590 | **核心算法**：四步渐进全部实现 | ★★★ |
| ② | `src/web-frontend/src/components/3d/engines/ModelLoader.ts` | ~700 | **格式路由**：ply/splat/spz/sog/meta.json 分发到统一管线 | ★★★ |
| ③ | `src/web-frontend/src/pages/Test/SparkLodDemo.tsx` | ~850 | 演示壳：调用方式 / 回调接线 / 日志面板 | ★★ |
| ④ | `src/web-frontend/src/components/3d/Base3DViewer.tsx` | ~3200 | 生产内核：showcase 与编辑器如何消费同一管线（重点看渲染三件套 L848 附近） | ★★ |
| ⑤ | `src/web-frontend/src/components/3d/utils/pointCloudSkeleton.test.ts` | — | 单测：25 个用例即「行为规格说明书」 | ★★ |
| ⑥ | `src/web-frontend/src/utils/cameraParams.ts` | ~100 | 库机位解析（与本链路配合：剪影期即用库机位取景） | ★ |

依赖：`three`、`@sparkjsdev/spark`（泼溅渲染）、`fflate`（SOG ZIP 解包）。无其他自研依赖。

---

## 2. 四步总览：每一步「做什么 / 在哪」

| 步 | 名称 | 视觉效果 | 实现位置（pointCloudSkeleton.ts） |
|---|---|---|---|
| 1 | 骨架先行 | 0 点骨架容器先挂进场景占位 | `loadSogsFullSplat` L2248-2267（SOG）；`loadGaussianProgressive` L1657-1666（PLY 系） |
| 2 | 轮廓剪影 | 毫秒级「全模型剪影」独占画面 | SOG：Phase A L2324-2383；PLY：`startOutlineSampling` L1546 + Range 24 窗 |
| 3 | 全量加密 | 剪影上「处处均匀」逐渐变密 | Phase B L2385-2497（BATCH=60000 分批 + bit-reversal 显示调度） |
| 4 | 真高斯渐现 | 真实高斯按节奏在骨架上填充 | L2507-2544（`packed.numSplats` 渐进门控，3800ms easeOut） |

PLY/splat/spz 的对应物：`loadGaussianProgressive`（L1603）——边下边解 Phase 1/2，
骨架退场用 `fadeOutAndDispose`（L1744）；SOG 系的对应物是 `loadSogsFullSplat`（L2091），
骨架退场内嵌在第 4 步渐现里（更平滑）。

---

## 3. 逐步骤代码注解

### 第 1 步：骨架先行（容器先上屏，点随后生长）

**SOG 路径 — `loadSogsFullSplat` L2248-2267：**

```ts
const packed = new spark.PackedSplats({ maxSplats: count });   // 泼溅本体缓冲，一次性预分配
const arr = packed.ensureSplats(count);
// ★ 集成显卡友好：骨架只是过渡剪影，点数封顶 SK_CAP，隔步抽样建更小的缓冲
//   （原全 count 建骨架 = 597 万点 ≈143MB 纯浪费，把集显显存峰值顶高致崩溃）
const SK_CAP = 1_500_000;
const skCount = Math.min(count, SK_CAP);
// ★ 必须 ceil：floor 会让 count<2×SK_CAP 时步长取整为 1 → 骨架只覆盖「文件前 skCount 个点」，
//   Morton 排序下尾部整片区域没有骨架点（实测体育馆/画廊轮廓缺一块即此根因）
const skStride = Math.max(1, Math.ceil(count / skCount));
const skeleton = new SogSkeleton(skCount, skPositions, skColorsArr);
opts.onSkeleton?.(skeleton);   // ← demo 的 handleSkeleton 在此被调，日志「⚡ 骨架先行」
```

注解要点：
- `PackedSplats` 是 Spark 的泼溅数据容器，**一次分配、分批填充**，这是「边解边上屏」的物理基础。
- 骨架 = 一个 `THREE.Points`（`SogSkeleton` L1820），点数封顶 150 万，`skStride` 隔步抽样。
- `ceil` 而非 `floor` 是实测踩出来的铁律：Morton 序文件如果不抽到末尾，轮廓会缺一整块。

**PLY 路径 — `loadGaussianProgressive` L1657-1666：**

```ts
if (layout && layout.count > 0 && bigEnough) {
  skeleton = new PointCloudSkeleton(layout);
  if (outlineFirst && total > 0) skeleton.setHoldSequence(true);  // 先 hold 顺序流：剪影独占
  if (headBuf.length > layout.dataStart) skeleton.pushBytes(headBuf.subarray(layout.dataStart));
  opts.onSkeleton?.(skeleton);
```

注解要点：PLY 是自描述字节流，头解析出 `layout`（点数/属性偏移）后即可**边下载边解**
（`pushBytes` 增量喂字节）；`setHoldSequence(true)` 让顺序流的点先解析不上屏——
为第 2 步「剪影独占」让路。

---

### 第 2 步：轮廓剪影（毫秒级全模型剪影）

**SOG 的独特难点**：数据压在 webp 图里，**无法 HTTP Range 采样**。解法是把
「抽样解码」当作它的 Range——只解稀疏抽样点的像素，几 MB 的 means 图解出全模型轮廓。

**Phase A — L2324-2383（关键段）：**

```ts
if (outlineFirst) {
  const sn = Math.min(skCount, 500000);              // 剪影目标 ≤50 万骨架点
  const outlineStride = Math.max(1, Math.floor(skCount / sn));
  for (let k = 0; k < skCount; k += outlineStride) {
    const si = Math.min(k * skStride, count - 1);    // ★ 尾部钳制：ceil 步长下 k×skStride 可能 ≥ count
    decodePosColor(si, true);                        // 解该点位置+颜色（同步写入骨架缓冲）
    const edge = struct.classify(cx, cy, cz);        // ★ 结构感知：列高统计判「结构顶/边缘」
    if (vox.tryAdmit(cx, cy, cz, struct.voxelCell)) {// ★ 剪影体素去重：每体素 1 代表点，表面均匀无斑块
      skeleton.markStructure(sk, edge, true);        // 边缘点亮/大，内部暗/小（双层剪影样式）
      sparseSkIdx[sn2++] = sk;
    }
    if ((sn2 & 0xffff) === 0) {
      // ★ 每 6.5 万点增量 reveal：86MB SOG 的 means 图解码要数秒，
      //   一次性 reveal 期间画布全黑——增量上屏让「黑窗」变「剪影生长过程」
      skeleton.revealIndices(sparseSkIdx.subarray(0, sn2));
      await yieldUI();                               // 让出主线程一帧：进度条/FPS 持续可读
      abortCheck();
    }
  }
  stage(`轮廓先行：稀疏抽样 ${sn2} 点全模型剪影已上屏，开始全量加密写实…`);
}
```

**PLY 的 Range 采样 — `startOutlineSampling` L1546，调度在 L1667-1697：**

```ts
// 24 个 HTTP Range 窗口均匀覆盖文件（OUTLINE_WINDOWS=24 / OUTLINE_RATIO=0.12 /
// 单窗 ≤2MB：按字节限窗——435MB 大文件若按点数采样只采得 1%，剪影看不见）
const outlineDone = startOutlineSampling(url, total, layout, skeleton, opts.signal);
const timer = setTimeout(release, 3500);             // 超时保护：Range 挂起也不能卡死写实
const scheduleRelease = () => {
  if (!skeleton || skeleton.revealedCount === 0) { release(); return; } // 无剪影→立即放行不空等
  skeleton.reclassifySilhouette();                   // 窗口全落定后重分类：屋脊/楼顶结构线此时才浮出
  const wait = Math.max(0, 2000 - (performance.now() - outlineStart));
  setTimeout(release, wait);                         // ★ 剪影最短独占 2s（太快会瞬间被顺序流淹没）
};
```

**剪影视觉增强（两类）：**
1. `liftColor`（SOG L2317 / PLY 同名）：骨架剪影轻提暗部，**只写骨架显示缓冲，
   `colors`/`PackedSplats` 恒为真实色**——这是「渐进管线零改色」的关键保证。
2. `DepthEdgeDetector`（L528-700）：每帧（240ms 节流）把骨架点按相机深度填屏幕格，
   邻域「最大落差 vs 其余方向均值 > 3.5 倍」判深度不连续 → 勾出视角无关的建筑轮廓线。
   调用方在渲染循环里调 `skeletonRef.current?.refreshDepthEdges?.(camera)`。

---

### 第 3 步：全量加密写实（bit-reversal「处处均匀」）

**核心思想**：解码必须按文件序（缓存友好、顺序 I/O），但**显示调度**可以乱序。
对 Morton 空间序数据，若按文件序 reveal，填充会呈「空间扫掠锋面」（半边密半边疏）；
改按 **bit-reversal 置换序** reveal，任意前缀在空间上均匀铺满全场 → 全模型同步均匀变密。

**`buildBitReversePerm` L2554：**

```ts
export function buildBitReversePerm(skCount: number): Int32Array {
  const bits = Math.max(1, 32 - Math.clz32(Math.max(1, skCount - 1)));
  const perm = new Int32Array(1 << bits);
  for (let j = 0; j < perm.length; j += 1) {
    let x = j, r = 0;
    for (let b = 0; b < bits; b += 1) { r = (r << 1) | (x & 1); x >>>= 1; }
    perm[j] = r < skCount ? r : -1;   // perm[j] = j 的位反转；越界记 -1
  }
  return perm;
}
```

**Phase B 主循环 L2385-2497（关键段）：**

```ts
const BATCH = 60000;                        // 每批 6 万点：真机上约 90ms 一批 → 每帧都有动作
const bitRevPerm = buildBitReversePerm(skCount);
let revCursor = 0;                          // bitRev 秩水位
const bitRevPending: number[] = [];         // 秩已过但点未解码 → 延迟队列自动补显

const advanceBitRevReveal = (targetRank, decodedEnd) => {
  while (revCursor < targetRank) {
    const k = bitRevPerm[revCursor++];
    if (k >= 0) {
      const i = k * skStride;               // 该骨架点对应的文件点
      if (i < decodedEnd) skeleton.reveal(k);        // 已解码 → 直接显示
      else bitRevPending.push(k);                     // 未解码 → 排队等解码后补显
    }
  }
  // 延迟队列里已解码的原地去重放行（略，L2411-2440）
};

for (let start = 0; start < count; start += BATCH) {
  const end = Math.min(count, start + BATCH);
  for (let i = start; i < end; i += 1) {
    decodePosColor(i, /*writeSkel*/ false);        // 解全部四属性 + 写入 PackedSplats
    spark.utils.setPackedSplat(arr, i, ...);       // 打包进泼溅本体
  }
  advanceBitRevReveal(Math.floor((end / count) * skCount), end);  // 显示水位跟随解码比例
  opts.onProgress?.(90 + Math.round((end / count) * 8));
  await yieldUI();                                 // 每批让帧：UI 不冻结
}
advanceBitRevReveal(bitRevPerm.length, count);     // 收尾放行全部
stage('全部点解码完成，构建泼溅本体…');
```

注解要点：
- **解码序与显示序解耦**是本步的灵魂：`decodedEnd`（解码水位）驱动 `revCursor`（显示水位），
  中间用 `bitRevPending` 延迟队列缝合两者速度差。
- `decodePosColor`（L2284-2322）内含 SOG 解码权威公式（与 PlayCanvas gsplat 逐一对照实锤）：

```ts
// means → 位置：n=(bL+256·bU)/65535 → v=mix(mins,maxs,n) → pos = sign(v)·(exp|v|−1)
// sh0  → 颜色（v2）：rgb = 0.5 + SH_C0·codebook[sh0字节]，A 直存 /255
```

---

### 第 4 步：真高斯渐现（零上传成本的渲染门控）

**为什么有第 4 步**：第 3 步结束时点全部在显存里了，如果一次性 `numSplats = count`，
视觉上就是「骨架 → 全量」一次硬切，没有过程感。此步让真实高斯**按时间节奏逐渐出现**。

**L2507-2544（完整核心，注释即文档）：**

```ts
// ★★ 真高斯渐现（2026-09-25「观赏感」核心突破）：纹理已一次性进显存，此后渐进改
//   packed.numSplats 是零上传成本的渲染门控（Dyno 每帧重读）——真实高斯按文件序
//   在骨架上逐渐填充。骨架作底衬，后半程让位退场 → 剪影→骨架加密→真高斯填充全程无跳变。
const SOG_RAMP_MS = 3800;
packed.numSplats = 1;   // 调用方 add 前不渲染；从 1 渐现
const stepRamp = (): boolean => {
  const k = Math.min(1, (performance.now() - rampT0) / SOG_RAMP_MS);
  const e = 1 - (1 - k) * (1 - k);                        // easeOut：主体快速成形、尾部精修
  packed.numSplats = Math.max(1, Math.floor(count * e));  // ← 每帧只改这一个数=渲染门控
  skMat.opacity = skBaseOpacity * (1 - Math.max(0, (k - 0.45) / 0.55)); // 45% 后骨架让位
  if (k < 1) return false;
  packed.numSplats = count;
  skeleton.disposeNow();                                   // 骨架无缝退场
  opts.onSkeleton?.(null);                                 // 通知调用方清引用
  return true;
};
// ★ 双通道驱动：纯 rAF 在后台标签页会被浏览器冻结——用户切走再回来渐现停在骨架态。
//   rAF 管前台帧同步；setInterval(400ms) 兜底（后台节流 ~1s 也能走完，时间基准幂等）。
const rampTick = () => { if (stepRamp()) clearInterval(tid); };
const loopRaf = () => { if (rampDone) return; if (stepRamp()) { clearInterval(tid); return; } requestAnimationFrame(loopRaf); };
requestAnimationFrame(loopRaf);
const tid = setInterval(rampTick, 400);
```

注解要点：
- `packed.numSplats` 是 Spark 每帧重读的渲染门控：**改它不触发任何纹理重传**，
  所以 3800ms 内每帧都能「多显示一批高斯」——这就是用户看到的「逐渐写实填充」。
- 双通道驱动是实测踩坑：headless/后台标签 rAF 冻结时，`setInterval` 兜底保证渐现必然走完。
- demo 侧的「Splats 计数跟随」（SparkLodDemo L570-590，250ms 轮询
  `packed.getNumSplats()`）让面板数字实时反映渐现进度——避免「填充热闹、计数不动」的假卡顿观感。

---

## 4. 格式路由矩阵（ModelLoader.ts）——回答「不同格式是否不同通道」

**解析通道按格式分，渐现渲染通道完全统一**（L108-230 的 `static async load`）：

| 格式 | 路由（ModelLoader） | 渐进四步 |
|---|---|---|
| `.ply`（高斯） | L182 → `loadGaussianProgressive`（字节流式边下边解，Range 24 窗剪影） | ✅ |
| `.splat` / `.spz` | L155/159 → `loadSplatProgressive`（同管线，32B 交错布局 / gzip 块状） | ✅ |
| `.sog` 单文件 | L167 → `loadSog` → `loadSogsFullSplat`（fflate 解包自解码） | ✅ |
| `meta.json` 目录 | L137/146 → `loadStream` → **同一个** `loadSogsFullSplat` | ✅ |
| GLB/GLTF/STL/OBJ/FBX | L178+ 网格模型，无点云概念 | 不适用 |

所有高斯格式的终点都是同一个 `PackedSplats → SplatMesh` 着色器——**渐进管线对色彩
零处理**（`liftColor` 只写骨架显示缓冲），这一点可用测试与代码注释向第三方证明。

---

## 5. 横切设计（第三方必须知道的五件事）

1. **AbortSignal 全链贯穿**：切换模型时 `abortCheck()`（L2272）立即清骨架并抛
   `AbortError`；SplatMesh 构建完才发现已切换也**立即 dispose**（数百 MB 不能等 GC，
   L2503-2504）。abort 不回退、直接向上抛。
2. **降级链**：SPZ 渐进失败→回退整包（L1608）；Range 采样不可用→顺序写实（L1684）；
   Spark 解码 0 点→32B 布局自打包兜底（L1733，不经 wasm 版本免疫）；泼溅仍 0 点→
   保留骨架不黑屏（L1741）。原则：**骨架期任何异常都不影响最终加载**。
3. **主线程让权**：所有重循环用 `yieldUI()`（setTimeout 0）分批让帧——进度条/FPS
   全程可读，阶段卡点一目了然。
4. **渲染配置三件套**（Base3DViewer L848，demo 已对齐）：
   `outputColorSpace=SRGB + toneMapping=NoToneMapping + exposure=0.7`。
   缺了这组大场景会泛白（曝光 1.0 比 0.7 亮 43%）——**第三方接手时不要删**。
5. **坐标翻转真源**：`DEFAULT_GAUSSIAN_FLIP=[0,0,π]`（Z 轴 180°）。3DGS 数据按
   viewer26 规则无 config 时硬编码 Z 轴翻转，three.js+Spark 侧必须照抄该规则，
   骨架与泼溅本体同翻转态。

---

## 6. 建议的阅读路径（半天可读完）

```
1. 跑 demo：点「轮廓骨架」+ 任一 SOG 模型，对照 §0 时间线看日志
2. 读 SparkLodDemo.tsx L451-626（loadXxx）  → 理解调用方式与回调接线
3. 读 ModelLoader.ts L108-230（load 路由）  → 理解格式分发
4. 读 pointCloudSkeleton.ts 四段核心：
   L2248-2267（第1步）→ L2324-2383（第2步）→ L2385-2497（第3步）→ L2507-2544（第4步）
5. 读 L2554 buildBitReversePerm + L2284 decodePosColor（解码公式）
6. 对照 pointCloudSkeleton.test.ts 验证理解（25 用例即行为规格）
```

调试技巧：demo 日志面板逐条对应 `onStage` 回调；在 `stage()`（L2109）加断点可
逐步观察四步推进；`?url=` 直填输入框可加载任意模型 URL 测试。
