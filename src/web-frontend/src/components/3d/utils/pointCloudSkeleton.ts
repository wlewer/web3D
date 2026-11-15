/**
 * pointCloudSkeleton —— 高斯点云「骨架先行」渐进加载（2026-09-24，方案 P0.5 参考实现产品化）
 *
 * 解决的问题：原始 PLY/.splat 无法分块流式渲染（Spark SplatMesh 必须整包解析完才可见），
 * 大文件加载期间画布空白。本模块利用「定长点记录字节流」特性：
 *   流式 fetch → 边下边解析 → THREE.Points 骨架**毫秒级上屏**（下载中持续充实）→
 *   SplatMesh 就绪后交叉淡化接管（数据全量，无丢弃）。
 *
 * 消费方：
 *   - Base3DViewer 高斯 PLY 分支（此前旁路直连 SplatMesh，大文件白屏重灾区）
 *   - ModelLoader `.splat` 分支
 * 铁律（实测教训，详见 docs/03-技术文档/3DGS浏览器渐进加载与对焦式渲染方案-v1.0.md）：
 *   - Spark 2.x 运行时 lod:true 是「加载后细化」，不提供渐进首帧——渐进靠本骨架层；
 *   - LoD 模式下 SplatMesh 内部点数/包围盒不可读 → 包围盒必须从字节流自行解析；
 *   - 骨架与 SplatMesh 需同位姿：调用方对两者应用同一 modelTransform。
 */
import * as THREE from 'three';
// ★ 2026-09-25 拆分：深度边缘检测（视角无关轮廓）算法已迁出到独立模块，
//   与骨架解析管线解耦，可独立单测 / 独立做性能剖析。此处 re-export 保持消费方与
//   既有单测的导入路径不变（依赖方向仍然单向：skeleton → depthEdgeDetector）。
import { DepthEdgeDetector, DEPTH_EDGE_INTERVAL } from './depthEdgeDetector';
import { OUTLINE_STD, auditOutlineCoverage, drawCapFor, screenDotPxFor } from './skeleton/outlineStandard';
import type { OutlineAudit } from './skeleton/outlineStandard';
// ★ 条纹交错序（2026-09-27）：L2 填充与 L1 缓存剪影渐显的「全模型同步均匀变密」调度
import { stripedIndex } from './skeleton/bitReverse';
export { DepthEdgeDetector, DEPTH_EDGE_INTERVAL };
// ★★ 剪影缓存单一真源（2026-09-26 闭环收口）：SOG / PLY·SPLAT / SPZ 三条渐进路径共用。
//   禁止在本文件内再写第二套 IndexedDB 实现（同物异名铁律）。
import {
  silKeyOf,
  getSilCache,
  putSilCache,
  quantizePos,
  dequantizeAll,
  silProbe,
  silProbeReset,
  type SilCacheProbeKind,
} from './silhouetteCache';
export { silKeyOf, SIL_CACHE_VER } from './silhouetteCache';
// ★ 2026-09-26 拆模块（pointCloudSkeleton 曾 4200+ 行，按职责切分到 utils/skeleton/）：
//   bitReverse = 显示调度纯函数（骨架 reveal 序 / 打包写入序），loadSogs 消费，本文件 re-export。
export {
  buildBitReversePerm,
  SIZE_BUCKET_ORDER,
  orderSlotsBySize,
  buildSizeBuckets,
  assertWriteSlotInvariants,
} from './skeleton/bitReverse';
//    structureIndex = 结构感知剪影的统计与去重（纯计算，可独立单测）
import { StructureIndex, VoxelSet } from './skeleton/structureIndex';
export { StructureIndex, VoxelSet } from './skeleton/structureIndex';
//    denseBBox = 密集域包围盒（离群鲁棒）——取景/机位校验/点径定标共用
import { computeDenseBBox, denseBBoxWork } from './skeleton/denseBBox';
export { computeDenseBBox, DENSE_BBOX_SAMPLE } from './skeleton/denseBBox';
//    loadSogs = SOG 路径四层实现（SogSkeleton + loadSogsFullSplat，约 1600 行）
export { SogSkeleton, loadSogsFullSplat } from './skeleton/loadSogs';
//    layout = PLY/.splat 布局解析（纯函数；「公式错一处全链偏移」故独立单测）
import { type PointLayout, parsePlyLayout, splatLayout } from './skeleton/layout';
export { parsePlyLayout, splatLayout, type PointLayout } from './skeleton/layout';
//    dotTuning = 显示规格与点径调参单一真源（面板实时调参经注册表广播到所有在册骨架）
import {
  attachStructureAttrs,
  patchStructureMaterial,
  writeStructAttr,
  structSizeTmp,
  structSharedUniforms,
  dotTuning,
  liftColor,
  calibrateSkeletonPointSize,
  registerDotRefresher,
  unregisterDotRefresher,
  DUST_OPACITY,
  DUST_COLOR,
  DUST_COLOR_LINEAR,
} from './skeleton/dotTuning';
export {
  type SkeletonDotTuning,
  type DotSizeRefreshable,
  attachStructureAttrs,
  patchStructureMaterial,
  writeStructAttr,
  structSharedUniforms,
  structSizeTmp,
  dotTuning,
  liftColor,
  calibrateSkeletonPointSize,
  getSkeletonDotTuning,
  setSkeletonDotTuning,
  DEFAULT_SKELETON_DOT_TUNING,
  patchPointSizeShader,
  registerDotRefresher,
  unregisterDotRefresher,
  DUST_OPACITY,
  DUST_COLOR,
  DUST_COLOR_LINEAR,
} from './skeleton/dotTuning';


export const concatU8 = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

/** 软圆点纹理（径向渐变，模块级单例）：方形硬点观感廉价且与泼溅落差大——
 *  软圆点让骨架观感贴近最终高斯，交叉淡化近乎无缝（2026-09-24 审查升级）。
 *  非浏览器环境（单测）返回 null → 无 map 回退方点，仅影响观感不影响数据。 */
let dotTexture: THREE.Texture | null | undefined;
export function getDotTexture(): THREE.Texture | null {
  if (dotTexture === undefined) {
    if (typeof document === 'undefined') {
      dotTexture = null;
      return dotTexture;
    }
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    // ★★ 微尘「硬核 + 微晕」（2026-09-26 实测修正，颗粒感的地基）：
    //   旧版 = 半径 45% 处 alpha 仍有 0.8 → 实质是**实心软盘**；密集点云下相邻盘互相
    //   重叠叠加成连续亮面（实测 grain 0.21，目标 0.45），正是用户指出的
    //   「还没到最后一层就大面积点云、看不到动感微尘颗粒感」。
    //   ★ sweep 实证：把点径 2.5→1.8→1.5 只让 grain 从 0.211→0.225（几乎不动），
    //   覆盖反而从 46% 掉到 40% ⇒ 瓶颈**不是点径**，是"每颗点的能量分布"。
    //   收紧为「亮核 + 快速衰减的微晕」：核 ≈ 精灵直径的 1/3（2.5px 精灵 → ~0.8px 核），
    //   核间自然留暗隙 → 颗粒可辨；微晕保留柔和感与无缝淡化（不像硬方块）。
    // ★ 精灵能量分布（2026-09-26 两轮实测定标的折中）：
    //   ① 实心软盘（45% 处 alpha 0.8）→ grain 0.212：密集时相邻盘叠加成连续亮面；
    //   ② 收紧成"硬核 + 微晕"（34% 处 alpha 0.42）→ grain 0.162 **更差**：核被光栅化成
    //      亚像素灰糊（覆盖同时从 46% 掉到 38%）——两头都是糊，只是糊法不同。
    //   ③ 结论：精灵能量分布不是有效杠杆，真正的杠杆是**密度自适应收细**（见
    //      applyDensityThin：点越多点越细，总墨量恒定）。故保持①的柔和分布。
    // ★★ 硬边微尘（2026-09-27 定稿，五个参数杠杆全部证伪后的渲染形态改动）：
    //   ① 旧「柔边圆盘」= alpha 从中心一路衰减 → 点间没有暗隙，grain 卡在 0.09~0.11；
    //   ② 中途试过「缩小亮核」（34% 处 0.42）→ 核变亚像素灰糊，grain 反而掉到 0.162；
    //   ③ 本版 = **核保持大（62% 实心）+ 边缘做硬（62%→100% 快速收敛）**：
    //      单颗尘仍是完整颗粒，但相邻颗粒之间留出清晰暗隙 —— 暗隙正是 grain 的物理来源。
    //   ★ grain = 局部明暗交替能量；柔边把暗隙填平了，硬边才留得住。
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.78, 'rgba(255,255,255,1)');
    g.addColorStop(0.90, 'rgba(255,255,255,0.45)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    dotTexture = new THREE.CanvasTexture(c);
    dotTexture.colorSpace = THREE.SRGBColorSpace;
  }
  return dotTexture;
}

/**
 * 相机平滑飞行（easeInOutQuad）：骨架早取景/接管重取景都用它——
 * 避免「取景框变化 → 相机瞬移」被感知为"模型坐标变了"（2026-09-24 用户实测反馈）。
 */
export function animateCameraTo(
  camera: THREE.PerspectiveCamera,
  controls: { target: THREE.Vector3; update(): void },
  position: THREE.Vector3,
  target: THREE.Vector3,
  durationMs = 700,
): void {
  const fromPos = camera.position.clone();
  const fromTgt = controls.target.clone();
  const t0 = performance.now();
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / durationMs);
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    camera.position.lerpVectors(fromPos, position, e);
    controls.target.lerpVectors(fromTgt, target, e);
    controls.update();
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/**
 * 两个包围盒是否足够接近（体积比 ≤2.5 倍且中心漂移 ≤20% 对角线）。
 * 用于决定「骨架早取景」后接管阶段是否还需要二次取景——接近就跳过，避免相机跳变。
 */
export function boxesSimilar(a: THREE.Box3, b: THREE.Box3): boolean {
  if (a.isEmpty() || b.isEmpty()) return false;
  const va = a.getSize(new THREE.Vector3());
  const vb = b.getSize(new THREE.Vector3());
  const la = va.length() || 1e-6;
  const lb = vb.length();
  if (Math.max(la, lb) / Math.min(la, lb) > 2.5) return false;
  const ca = a.getCenter(new THREE.Vector3());
  const cb = b.getCenter(new THREE.Vector3());
  return ca.distanceTo(cb) <= 0.2 * lb;
}


/**
 * 骨架统一接口：PointCloudSkeleton（交错布局 PLY/.splat）与 SpzSkeleton（块状布局 SPZ）共用，
 * 调用方（Base3DViewer/ModelLoader/demo）只面向此接口编程。
 */
export interface SkeletonLike {
  readonly points: THREE.Points;
  readonly parsedCount: number;
  readonly totalCount: number;
  readonly isDisposed: boolean;
  getBBox(): THREE.Box3;
  /** ★ 密集域包围盒（离群点鲁棒）：取景 / 机位校验 / 点径定标一律用这个，别用 getBBox */
  getDenseBBox(): THREE.Box3;
  /**
   * ★ 屏幕空间深度边缘刷新（视角无关轮廓，可选）：舱内自带节流。
   * 实现方写「列高判定 OR 屏幕深度突变」的并集样式；相机静止时结果稳定。
   */
  refreshDepthEdges?(camera: THREE.Camera, force?: boolean): void;
  /**
   * ★ L4（色彩高斯填充）接管瞬间把**填充期色调**平滑推到 1.0（可选实现，调用方用 `?.`）。
   *
   * **为什么需要**：填充展示期若短于色调窗 span（小模型 / 快网 / 高倍速），tone 会停在
   *   <1.0；而 L4 起泼溅接管、骨架开始**比例让位**，残留的暗色调会在接管瞬间形成
   *   **亮度断层**（违背第一节无缝契约）。本方法是该闭环的收口。
   * **实现要求**：必须做**过渡**（默认 ~1s）而非直接赋值，否则等于把跳变从
   *   「填充期末」挪到「接管瞬间」。tone 已满（≈1）时应为 no-op。
   *   ⚠ 2026-09-27 实测：色调窗 span(16.5s) 常长于实际填充期(12~14s) ⇒ 结束时 tone 仅
   *   ~0.77，兜底过渡若只有 400ms 会在 23% 亮度差上显得「啪地亮一下」；放慢到 1s 更自然。
   */
  finishTone?(durationMs?: number): void;
  fadeOutAndDispose(splat: { opacity: number }, durationMs?: number): void;
  disposeNow(): void;
}

/** 交叉淡化共用实现：splat 淡入 + 骨架淡出 → 移除释放。
 *  ★ 无缝衔接（2026-09-24 用户定稿）：这不是「切换完整模型」——泼溅用全时长缓入浮上，
 *  骨架前 40% 时间保持全显（泼溅在其上充分显形），之后才让位退场。全程无「换模型」跳变感。 */
export function fadeOutPoints(
  points: THREE.Points,
  splat: { opacity: number },
  durationMs: number,
  isDisposed: () => boolean,
  disposeNow: () => void,
): void {
  splat.opacity = 0;
  const mat = points.material as THREE.PointsMaterial;
  // ★ 基线不透明度必须现取（2026-09-26 修）：此前硬编码 0.92，微尘规格改成 0.5 后
  //   淡化第一帧会把骨架从 0.5 猛地提到 0.92（一次亮度跳变）；现按当前基线线性收。
  const baseOpacity = mat.opacity;
  const t0 = performance.now();
  const step = () => {
    if (isDisposed()) return;
    const k = Math.min(1, (performance.now() - t0) / durationMs);
    const e = k * k * (3 - 2 * k);   // smoothstep：缓入缓出
    splat.opacity = e;
    mat.opacity = baseOpacity * (1 - Math.max(0, (k - 0.4) / 0.6));
    if (k < 1) {
      requestAnimationFrame(step);
      return;
    }
    splat.opacity = 1;
    disposeNow();
  };
  requestAnimationFrame(step);
}

/**
 * ★★ 第四层「色彩高斯填充」共用实现（2026-09-26 四层管线对齐；PLY/SPLAT/SPZ 共用）
 *
 * 背景：SOG 路径一直有第四层（`packed.numSplats` 门控从 FILL_WATER_HEAD 渐增到全量，
 * 真高斯在微尘底衬上逐层填充），而 PLY/SPLAT/SPZ 只有一次性 2200ms 交叉淡化 ——
 * 用户诉求「**轮廓加载完后面就是色彩高斯点云充实填充**」在这三条路径上等于缺失。
 *
 * 原理：fileBytes 构建的 SplatMesh 内部同样是 PackedSplats，`numSplats` 是 Spark 每帧
 * 重读的渲染门控（**不参与纹理上传**）。把水位按档位从 W0 推到 total，色彩高斯就在
 * 微尘底衬上逐层浮现；骨架按同一进度让位（k≥0.85 起淡出、k=1 释放），全程无跳变。
 * 终态 `numSplats = total` → 画质与不带渐进加载时逐像素一致。
 *
 * @returns false = 该 SplatMesh 的 `numSplats` 不可写（Spark 版本差异）→ 调用方回退交叉淡化
 */
function startColorRamp(
  splat: SplatMeshLike,
  skeleton: SkeletonLike,
  total: number,
  opts: ProgressiveLoadOptions,
): boolean {
  const packed = (splat as unknown as { packedSplats?: { numSplats?: number } }).packedSplats;
  if (!packed || typeof packed.numSplats !== 'number') return false;
  const w0 = Math.max(1, Math.round(total * FILL_WATER_HEAD));
  if (total <= w0) return false;   // 无增量可渐现 → 走原交叉淡化
  try {
    packed.numSplats = w0;
  } catch {
    return false;
  }
  if (packed.numSplats !== w0) return false;   // 只读属性（防御）
  // 本层用「水位门控」取代「不透明度淡化」：真高斯从第一帧就是实色，靠数量增长浮现
  splat.opacity = 1;
  // ★ L4 分支可见化（2026-09-29）：哪条渐现路径直接上 chips，用户/排障一眼可判
  opts.onStage?.(`🌊 L4 路径【numSplats 水位渐现】：${w0} → ${total}（${(rampMsFor(total) / getProgressiveSpeed() / 1000).toFixed(1)}s 逐层浮现）`);
  // ★ L4 接管兜底（2026-09-27）：填充期色调若未走完（展示期短于 span），在此平滑推到 1.0，
  //   避免骨架残留暗色调在接管瞬间造成亮度断层（闭环收口，见 SkeletonLike.finishTone）。
  skeleton.finishTone?.();
  const mat = skeleton.points.material as THREE.PointsMaterial | undefined;
  const skOpacity = mat ? mat.opacity : 0;
  const ms = rampMsFor(total) / getProgressiveSpeed();
  const t0 = performance.now();
  let lastStep = -1;
  let done = false;
  let tid = 0;
  opts.onWatermark?.(w0);
  const w = window as unknown as { __wbRamp?: Record<string, number | boolean> };
  w.__wbRamp = { k: 0, n: w0, done: false, aborted: !!opts.signal?.aborted, layer: 4, colorRamp: true };
  const stepRamp = (): boolean => {
    if (done) return true;
    if (opts.signal?.aborted) {
      // 中止（切换模型）：停驱动并收尾探针。
      // ★ P1-1（2026-09-29 审计）：此前「调用方负责释放」——而生产链路（Base3DViewer）
      //   未接 signal ⇒ 没人释放，数百 MB PackedSplats 等 GC。向 SOG 口径（主动
      //   splat.dispose()，loadSogs stepRamp 中止分支）收敛；骨架由调用方清场不变。
      (splat as unknown as { dispose?: () => void }).dispose?.();
      (w.__wbRamp ??= {}).aborted = true;
      (w.__wbRamp ??= {}).done = true;
      done = true;
      return true;
    }
    const k = Math.min(1, (performance.now() - t0) / ms);
    (w.__wbRamp ??= {}).k = k;
    // ★★ 准线性缓动（2026-09-27，替代原 easeOut `1-(1-k)²`）：
    //   原曲线在末 20% 时间仅贡献 4% 密度增长（3.8s 档 = 末 760ms 画面几乎静止），与
    //   `rampMsFor` 注释宣称的「密度增长速率恒定」直接冲突，也违背用户诉求「L4 必须连续
    //   均匀持续逐渐」。改 `k^0.9` 后每 10% 时间片的密度增量均 ≥9%（最小区间落在末段，
    //   验算：k=0.9→1.0 增量 9.1%；k=0→0.1 增量 12.6%）⇒ 全程无停滞平台。
    //   骨架 opacity 共用同一 e（下方 317 行）⇒ 泼溅与骨架两条通道同时可见地变化。
    const e = Math.pow(k, 0.9);   // 准线性：曲线均匀化，末段不再停滞
    // ★ 档位量化（与 SOG 同款）：倍速下档位数不变、每档来得更快，观感仍是「多级渐现」
    const s = Math.min(RAMP_STEPS, Math.floor(e * RAMP_STEPS));
    if (s !== lastStep) {
      lastStep = s;
      packed.numSplats = s >= RAMP_STEPS
        ? total
        : Math.max(1, Math.floor(w0 + ((total - w0) * s) / RAMP_STEPS));
      (w.__wbRamp ??= {}).n = packed.numSplats;
      opts.onWatermark?.(packed.numSplats);
    }
    // ★★ 骨架比例让位（2026-09-27 无缝契约，替代「守恒到 k≥0.85」）：骨架不透明度
    //   随泼溅密度 e 连续反向变化——泼溅长一分、骨架淡一分，任意时刻总墨量近似
    //   恒定。旧版 k≥0.85 才让位：泼溅在满透明度骨架底下生长被完全遮住，用户
    //   观感=「冻结 3-10 秒后突然写实」（小猫 18.49s 接管→26.15s 完成，前 6.5s
    //   画面逐帧不变实测）。终态骨架 disposeNow，写实画质零关系。
    if (mat) mat.opacity = skOpacity * (1 - e);
    if (k < 1) return false;
    packed.numSplats = total;
    opts.onWatermark?.(total);
    opts.onStage?.(`✅ 色彩高斯填充完成 ${total}/${total}（100%）· 骨架退场`);
    skeleton.disposeNow();
    opts.onSkeleton?.(null);
    (w.__wbRamp ??= {}).done = true;
    done = true;
    return true;
  };
  // ★ 完成后统一摘除双通道 + 可见性监听（P1：此前只在「回前台」分支里摘监听，
  //   拖到 rAF/定时器跑完的常见路径会把 visibilitychange 监听永久留在 document 上——
  //   每次加载累积一个，跨模型切换线性泄漏）
  let onVis: (() => void) | null = null;
  const cleanup = (): void => {
    window.clearInterval(tid);
    if (onVis) document.removeEventListener('visibilitychange', onVis);
  };
  const tick = (): boolean => {
    const d = stepRamp();
    if (d) cleanup();
    return d;
  };
  const loopRaf = (): void => { if (!tick()) requestAnimationFrame(loopRaf); };
  requestAnimationFrame(loopRaf);
  // ★ 双通道驱动（rAF 管前台帧同步；setInterval 兜后台节流/冻结），与 SOG 渐现同款
  tid = window.setInterval(tick, 400);
  onVis = (): void => {
    if (document.visibilityState !== 'visible') return;   // 仅处理「回前台」
    if (!stepRamp()) return;
    cleanup();
  };
  document.addEventListener('visibilitychange', onVis);
  return true;
}

/**
 * ★ 剪影采样导出上限（缓存写盘用）：与 OUTLINE_MAX_POINTS 同量级，防止极端参数下
 * 采样账本数组无界增长（内存守护，非功能上限）。
 */
export const SIL_EXPORT_MAX = 2_000_000;

/**
 * ★★ 加载速度倍率（2026-09-26 用户「让速度可控」需求落地；与骨架点径面板同款设计）：
 * 只压缩【时间轴】，不动任何画质参数——终态 packed.numSplats 恒 = 全量、点径/点色/高斯
 * 参数逐点不变。三处受它调度：
 *   ① 写实填充切片步长 BATCH×S → 步数 = count/BATCH（S 越大步越少、越快）；
 *   ② 真高斯渐现窗口 SOG_RAMP_MS/S，并量化到固定 RAMP_STEPS 档，保证倍速下仍是
 *      「多级渐现」而非一口气到位；
 *   ③ 填充后期深度边缘扫描的收敛节奏（倍速时更早收）。
 * ★ 只想「步数不变还更快」时不要动 S（那靠砍掉每步的固定开销：见 FILL_SCAN_STOP），
 *   S 是「用步数换时间」的显式开关，默认 1 = 历史行为。
 */
export const DEFAULT_PROGRESSIVE_SPEED = 1;
/** 安全域：下限留出观感（步数不至于粗到跳变），上限受主线程卡顿容忍度约束 */
export const PROGRESSIVE_SPEED_RANGE = [0.5, 4] as const;
let progressiveSpeed = DEFAULT_PROGRESSIVE_SPEED;

export function getProgressiveSpeed(): number {
  return progressiveSpeed;
}

export function setProgressiveSpeed(v: number): void {
  if (!Number.isFinite(v) || v <= 0) return;
  const [lo, hi] = PROGRESSIVE_SPEED_RANGE;
  progressiveSpeed = Math.min(hi, Math.max(lo, v));
}

/** 切片步长基准点（1× 即 100 步左右填完大模型） */
export const FILL_BATCH_BASE = 60_000;
export function fillBatchSize(): number {
  return Math.max(6_000, Math.round(FILL_BATCH_BASE * progressiveSpeed));
}

/** 渐现离散档数：倍速下仍保持多级渐现（不被帧率压缩成一步到位） */
export const RAMP_STEPS = 120;

/**
 * ★ 第四层「色彩高斯填充」的预载水位与渐现窗口（单一真源，SOG 与 PLY/SPLAT/SPZ 共用）。
 * - `FILL_WATER_HEAD`：泼溅上屏瞬间的显示水位（= 渐现起点）。压到低位让「真高斯渐现」
 *   覆盖近乎全模型（稀疏→致密全程可见）；担心「从 1 个高斯重新长导致黑屏」是过度防御——
 *   骨架退场绑定 k≥0.85，渐现全程骨架兜底，W0 多低都不会黑屏。
 * - `rampMsFor`：窗口随规模自适应。固定窗口下点越多、每秒新增高斯越多，观感就成
 *   「一步到位」；按点数拉长窗口 → 密度增长速率恒定、过渡始终肉眼可见。
 *   ★ 只改显示调度节奏：终态 `numSplats = count`（全量泼溅、原画质）。
 */
export const FILL_WATER_HEAD = 0.1;
/**
 * ★ 观赏时长倍率（2026-10-04，对齐引擎栈 m15.setDuration / ?wbdur= 的用户诉求）：
 * 「两三秒演完的 L1-L4 体现不了动态观赏价值」⇒ rampMsFor 的基准值乘此倍率。
 * URL `?wbdurscale=<倍率>` 可指定（0.25~8）；只缩放时间轴，终态 numSplats 恒全量。
 */
let revealDurationScale = (() => {
  try {
    const q = new URLSearchParams(location.search).get('wbdurscale');
    const v = q ? Number(q) : 1;
    if (Number.isFinite(v) && v > 0) return Math.min(8, Math.max(0.25, v));
  } catch { /* 非浏览器 ⇒ 默认 */ }
  return 1;
})();
export function getRevealDurationScale(): number {
  return revealDurationScale;
}
export function setRevealDurationScale(v: number): void {
  if (!Number.isFinite(v) || v <= 0) return;
  revealDurationScale = Math.min(8, Math.max(0.25, v));
}
export function rampMsFor(count: number): number {
  // ★ 基准值 2026-10-04 复原观赏节奏（9000/6000/3800，即 2026-09-30 收紧前的原值）：
  //   当时收紧是为解「SOG 双下载整轮拖到 13~24s」；现在时长已有倍率/引擎侧 ?wbdur=
  //   统一调度，基准回到「逐层浮现可观赏」，快路径交给倍率压。
  const base = count >= 4_000_000 ? 9000 : count >= 1_500_000 ? 6000 : 3800;
  return base * revealDurationScale;
}
/**
 * ★ 填充后期收掉深度边缘扫描的阈值（2026-09-26 实测定标）：
 * 填充走完 60% 后，描边对剪影可读性的贡献远小于它每帧 ~60ms(150 万点) 的开销，
 * 而此时骨架退场与写实接管才是画面主角 → 直接 finishEdgeScan，每帧省一个 O(revealed)
 * 的 scan + 属性回写 + 12MB 级属性重传。骨架实例重建时该阈值同口径复位。
 */
export const FILL_SCAN_STOP = 0.6;

/** 剪影样式（2026-09-26「蝴蝶定稿」）：全模型均匀细尘——内部/边缘几乎同亮同大，
 *  禁止明暗分级（旧版内部 0.55 暗化在大场景远机位下不可见 → 「半成品补丁」观感） */
export const SILH_INTERIOR_SIZE = 1.0;
export const SILH_INTERIOR_SHADE = 0.9;
export const SILH_EDGE_SIZE = 1.15;
/** 填充态边缘样式（比剪影期收敛，随密度增长自然融入） */
export const FILL_EDGE_SIZE = 1.3;

export const EDGE_FILL_LEAD = 0.15;

/**
 * 骨架点云控制器：增量喂字节 → Points 渐进充实；交叉淡化退场。
 * 生命周期：create → pushBytes×N / pushSampleAt×N →（SplatMesh.initialized 后）fadeOutAndDispose
 * 或异常路径 disposeNow。points 可被调用方 add 到任意场景（移除由本类负责）。
 *
 * ★ 索引化显示（2026-09-24「轮廓先行」突破的地基）：显示顺序与点序解耦——
 *   geometry 带索引缓冲，`reveal(i)` 把任意点纳入绘制（drawRange=revealed），
 *   顺序下载的点和 Range 采样的轮廓点同走一条管线，互不干扰。
 */
/** 逐点写入共用临时向量（模块级复用，避免每点分配；跨模块共享故导出） */
/**
 * ★ 密度自适应收细的下限：点再多也最多收到基准的 40%（再细就低于单像素、点云消失）。
 */
export const DENSITY_THIN_FLOOR = 0.4;

/**
 * ★ 第三层「纹理浮现」在密度收细基础上再收的幅度（0.25 = 再收 25%）。
 *   方向必须是「越往后越细」：用户要求颗粒感全程可见，绝不能反向变粗（实测变粗即糊面）。
 */
export const TEXTURE_FINE = 0;

/**
 * ★ 薄膜层（第一层）屏幕点径下限（px）：薄膜是「细密微尘」的观感主体，
 *   每颗尘至少要占 1 个清晰像素才存在暗隙；低于 1px 会退化成亚像素灰雾。
 */
export const FILM_MIN_PX = OUTLINE_STD.filmMinPx;

/** ★ SPZ 第一层「轮廓独占」时长（ms）：解压完即完整轮廓，先让人看见轮廓再交棒第四层 */
export const SPZ_OUTLINE_HOLD_MS = 2000;

/** ★ SPZ 第三层「纹理浮现」时长（ms）与收细幅度（与 PLY/SOG 同语义） */
export const SPZ_TEXTURE_MS = 900;
export const SPZ_TEXTURE_FINE = 1;

/** 取景后模型占屏比例（经验值 0.3：骨架早取景让模型填满约 1/3 视野） */
export const FILM_FRAME_FILL = OUTLINE_STD.frameFill;

/**
 * ★ 薄膜目标覆盖率（闭环定标的唯一旋钮）：0.3 = 细密但留出暗隙。
 *   实测取舍曲线：覆盖 11%（成团）grain 0.133；覆盖 41%（铺匀）grain 0.095 ——
 *   两端都不达标，目标覆盖率就是在这条曲线上找 grain 峰值。
 */
export const FILM_TARGET_COV = OUTLINE_STD.filmCov;

/**
 * ★★ 填充层目标覆盖率（2026-09-27 用户定稿）：**色彩必须填满轮廓 ≥80% 才允许进纹理/写实**。
 *   用户原话：「先填满色彩的轮廓达到 80% 以上再开始纹理写实」。
 *   与薄膜层分开的原因：薄膜要"暗尘颗粒"（覆盖 30~50%），填充要"填满色彩"（覆盖 ≥80%）。
 */
export const FILL_TARGET_COV = OUTLINE_STD.fillCov;

/**
 * ★★ L3（写实加密）色调通道起点亮度（2026-09-27 新增，PSS 实测修复）
 *
 * **为什么需要**：填充期两条可见通道**同时失效**——
 *   ① 点径已被钳到 `minPx`（1.3px）下限 ⇒ `applyDensityThin` 的收细通道耗尽；
 *   ② 点数增长被像素饱和吃掉（09-26 定案：+12 万点全图仅新增 464 亮像素）。
 * 后果（PSS 首次实测）：L3 有 **连续 14 窗口 = 7.0s 无可见变化**（PSS·L3 = 0.50），
 * 正是用户投诉的「第三层一直等 3-10 秒」。
 *
 * **修法**：填充期整体亮度随**解码进度 p** 从该值连续升到 1.0
 *   ——「微尘由暗转亮 = 逐渐成形」，与 L1 暗尘规格同向、衔接无缝。
 *   用材质 `color`（填充期是 `0xffffff` 单位乘子）而非逐顶点属性 ⇒ **零上传开销**。
 *
 * **取值权衡**：太低会让「彩色填充」看起来发暗（违背「彩色斑斓」诉求），
 *   太高则单窗口亮度增量不足以被感知。0.45 对应全期约 55% 的亮度变化
 *   （实测 0.6 时静止段 dm 仅 0.2，远低于可感知阈值，故加大振幅）。
 * ★ **与薄膜层隔离**：只在 `!silhouetting && !hold` 时生效 ⇒ `DUST_COLOR` /
 *   `DUST_OPACITY` 的基准图标定口径（verify-dust-quality 的 grain/均亮）不受影响。
 */
export const FILL_TONE_MIN = 0.4;

/**
 * ★ L3 色调通道的时间窗（2026-09-27）：从「填充开始」（`paceT0`）起算，经过该时长色调走到 1.0。
 *
 * **必须用时间轴，不能用点数进度**：实测 `revealed` 早在「填充展示」结束前就到顶
 *   （小猫 20.6 万点：6.6s 即到 206170），`revealed/count` 锁死 1 ⇒ 色调恒定 ⇒
 *   6.60~12.36s **连续 11 个窗口逐像素冻结**（PSS 实测 d=0 且 dm=0）。
 *   `paceT0` 是「写实填充节奏阀」的起点，按墙钟推进，恰好覆盖整段填充展示期。
 *
 * 取值 10s 覆盖「填充开始 → 泼溅接管」的可见期（小猫实测 8.7s）；随速度倍率同比压缩。
 */
export const FILL_TONE_MS = 5000;

/**
 * ★★ 填充期屏幕点径「颗粒度天花板」（px，2026-09-27 实测定稿 4 → 1.9）：
 *   4px 的硬顶看似能凑出 85% 覆盖率，实测代价是**糊成白色实心块**（用户截图实证：
 *   PLY 雕像整个躯体成白面、只剩底座有颗粒）。颗粒感的物理前提是「点小 + 点间留暗隙」，
 *   靠放大点径凑覆盖率 = 用糊面换数字，方向错误。
 *   ⇒ 覆盖率不足时**优先靠点数**（密度），点径绝不超过本上限；不足就如实报缺口。
 */
export const FILL_MAX_PX = OUTLINE_STD.maxDotPx;

/**
 * ★★ 填充期「点密度上限」（点 / 屏幕像素，2026-09-27 实测定稿）：
 *   实测：场景76M 填充覆盖率 **99.9%** —— 即使点径压到最小（1.3px 下限）仍被填实，
 *   因为**点密度本身过量**（PLY 会把文件里的点全部上屏）。
 *   ⇒ 糊成白面的真因不是点径，是密度。超出本上限的点**不上屏**（drawRange 截断，
 *   按 reveal 序均匀截取 = 空间随机子集，不会成团），颗粒感因此得以保留。
 */
export const FILL_MAX_DENSITY = OUTLINE_STD.maxDensity;

/** ★ 轮廓骨架完整度门控（有 ≥1 点的格 / 轮廓格）：这是"轮廓完整体现"的硬判据 */
export const FILL_MIN_SKEL_COV = OUTLINE_STD.minSkelCov;

export const bboxTmp = new THREE.Vector3();

export class PointCloudSkeleton implements SkeletonLike {
  readonly points: THREE.Points;
  private readonly layout: PointLayout;
  private readonly posArr: Float32Array;
  /**
   * ★★ 第二层「彩色颗粒填充」的颜色缓冲（2026-09-26 用户定稿的分层逻辑）：
   *   底座预填**薄膜色**（L1 白色颗粒薄膜），顺序填充通道（pushBytes）到达的点改写为
   *   **真实色**（f_dc 反解）→ 观感 = 白色薄膜上彩色颗粒逐渐覆盖 = "填充颜色彩色斑斓的纹理"。
   *   ★ 薄膜通道（pushSampleAt / 缓存回填）刻意**不写颜色**，保持薄膜纯净白色。
   */
  private readonly colArr: Float32Array;
  private readonly idxArr: Uint32Array;
  private readonly seen: Uint8Array;
  private readonly bbox = new THREE.Box3();
  private parsed = 0;
  private revealed = 0;
  private carry: Uint8Array = new Uint8Array(0);
  private lastFlush = 0;
  private disposed = false;
  private fading = false;
  /** 距上次 flush 的顺序追加水位（GPU 范围式上传，避免整包重传 33MB 级数组） */
  private flushParsed = 0;
  private flushRevealed = 0;
  private scatteredSinceFlush = false;
  /** ★ 轮廓先行 hold（2026-09-24）：true 时顺序流解析进缓冲但不上屏，画面独占给 Range 剪影 */
  private hold = false;
  /**
   * ★ hold 管线标志（2026-09-27）：一旦走过 setHoldSequence(true)，顺序流的**内联 reveal
   *   永久关闭**——显示调度全部移交 releaseHeld 的条纹交错扫掠。否则 post-release 到达的
   *   顺序点会按文件序内联上屏（空间连续）→ 用户截图实证的「块状彩色补丁」。
   */
  private holdPipeline = false;
  private releasing = false;
  /** ★ 写实填充节奏阀（2026-09-25）：hold 释放时启动，reveal 上限随时间渐进放开（WRITE_FILL_MS） */
  private paceMs = 0;
  private paceT0 = 0;
  /**
   * ★★ 色调锁（2026-09-27 修复「L4 全程偏暗 · 用户实测 tone 只到 0.74 从未到 1.0」）：
   *   `finishTone()` 用 rAF 做 1s 补满，但下面的 L3 色调块判据是 `!silhouetting && !hold`
   *   —— L4 期这两个恰好都是 false ⇒ 该块**在 L4 期继续每帧按 L3 公式 `setScalar`**，
   *   把 finishTone 的补满**彻底冲掉**。
   *   而 L4 期它仍会被调到：`registerDotRefresher` 的刷新器 → `applyTextureBoost()`
   *   → `applyDensityThin()`（相机/点径刷新都会触发），所以覆盖是持续发生的。
   *   锁生效后：L3 块停写 → finishTone 的 1s 过渡真正落地 ⇒ L4 起点即为满亮度。
   */
  private toneLocked = false;
  /** 首次 flush 定标的点尺寸（<0 = 未定标）；hold 剪影期放大点径增强观赏性 */
  private baseSize = -1;
  /** ★ 定标时的密集盒对角线（调参系数变化后按同一次盒重算，避免盒抖动） */
  private baseDiag = 0;
  /** ★ 密集域包围盒缓存（离群点鲁棒）；denseAt=上次计算时的解析点数（增长 ≥10% 才重算） */
  private denseBbox = new THREE.Box3();
  private denseAt = -1;
  /** ★ 结构感知剪影：列高统计 / 剪影体素去重 / 逐点边缘标记 / 双层样式脏标 */
  private struct = new StructureIndex();
  private vox = new VoxelSet();
  private readonly edgeFlag: Uint8Array;
  private attrDirty = false;
  /** ★ 逐点样式脏区间（aPtSize/aPtShade 增量上传用；无区间=整包重传的历史语义） */
  private attrLo = Number.MAX_SAFE_INTEGER;
  private attrHi = -1;
  private silhouetting = false;
  /** 填充期「先描边」队列（release 时按最全统计构建，升序 = 文件序） */
  private edgeQ: Uint32Array = new Uint32Array(0);
  private edgeLen = 0;
  private edgeCursor = 0;
  /**
   * ★ 解析域内已见点数（2026-09-29 P0-1 泵账本）：`#{i < parsed : seen[i]=1}`。
   *   `revealed` 是全局账本——含「绝对序号在 parsed 之外」的剪影点（Range 采样/缓存
   *   回填分布全文件任意位置），慢网下 release 时 parsed 可能远小于剪影数 ⇒ 用
   *   revealed 判收敛会**提前假退出**（误报 100%）且此后 parsed 增长无人上屏
   *   （holdPipeline 永久关闭内联 reveal）⇒ waitFillDone 每次烧满 8s。
   *   泵的收敛判定必须用本专账。维护规则（每槽恰好计一次）：
   *   - 标记 seen 时 i ≥ parsed → 不计，由 pushBytes 越过该槽的时刻补计；
   *   - 标记 seen 时 i < parsed（reveal/补标）→ 标记时刻计（越过时刻已过、当时 seen=0 未计）。
   */
  private seenInParsed = 0;
  /** ★ 屏幕空间深度边缘检测器（视角无关轮廓）；构造时按真实点数重设容量 */
  private detector = new DepthEdgeDetector(1);
  private lastEdgeScan = 0;
  /** ★ 深度边缘扫描开关：写实填充填满后自动置 false → 终态停扫（见 finishEdgeScan） */
  private edgeScanActive = true;
  /** ★ 手动恢复标志：resumeEdgeScan() 置 true → 填满状态下放行**一轮**扫描后自动回落，
   *  否则「重新开启」会被入口的完成判定立刻再次停掉，恢复通道形同虚设。 */
  private edgeScanManual = false;
  /** ★ 剪影采样账本（缓存写盘用）：Range 采样通道写入的点序（升序无关，无竞态） */
  private silIdx: number[] = [];
  /**
   * ★ 第三层「纹理浮现」进度：1 = 填充期（颗粒偏粗，连成有色表面）→ 0 = 纹理收细完成
   *   （颗粒细、表面纹理浮现）。由 startTexturePhase 缓动到 0。
   */
  private textureK = 1;
  /** ★ 密度收细基准点数（首次上屏时的点数；此后点径 ∝ 1/√N） */
  private thinBaseN = 0;
  /** ★ 实测轮廓屏幕面积（measureCoverage 写入；闭环定标优先用它，替代经验估值） */
  private measuredSilPx = 0;
  /** ★ 上屏点数上限（按屏幕密度反推；0 = 不限制）—— 防点太多把轮廓填实糊白 */
  private drawCap = 0;
  /** ★ 彩色填充脏标 + 已上传颜色水位（顺序前缀，范围式上传；见 flush） */
  private colorDirty = false;
  private colorWater = 0;
  /**
   * ★ 写实填充心跳（2026-09-29）：hold release 后的填充期原先有 ~4~6s **零文字反馈**
   *   （下一条日志要等 waitFillDone + 覆盖率实测），用户实测中把这段静默当成「卡死」
   *   （09-29 猫 3.42s 写实充实后日志戛然而止）。填充泵每跨过 25/50/75% 回调一次，
   *   由 loader 转接 onStage —— 同时也是「泵死了」的可观测信号（心跳停在某个 % 不动）。
   */
  fillProgress?: (pct: number, revealed: number, total: number) => void;

  constructor(layout: PointLayout) {
    this.layout = layout;
    this.detector = new DepthEdgeDetector(Math.max(1, layout.count));
    this.posArr = new Float32Array(Math.max(1, layout.count) * 3);
    this.colArr = new Float32Array(Math.max(1, layout.count) * 3);
    // 底座预填薄膜色（线性空间；三层定稿的 L1）
    const [fr, fg, fb] = DUST_COLOR_LINEAR;
    for (let i = 0; i < this.colArr.length; i += 3) {
      this.colArr[i] = fr; this.colArr[i + 1] = fg; this.colArr[i + 2] = fb;
    }
    this.idxArr = new Uint32Array(Math.max(1, layout.count));
    this.seen = new Uint8Array(Math.max(1, layout.count));
    this.edgeFlag = new Uint8Array(Math.max(1, layout.count));
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(this.colArr, 3));
    geom.setIndex(new THREE.BufferAttribute(this.idxArr, 1));
    geom.setDrawRange(0, 0);
    attachStructureAttrs(geom, Math.max(1, layout.count));
    const dot = getDotTexture();
    // ★★ 三层定稿（2026-09-26 用户定稿，替代上一版"全程无色"）：
    //   L1 白色颗粒薄膜（薄膜通道写 DUST_COLOR_LINEAR，不写真实色）
    //   L2 彩色颗粒填充（顺序通道把点改写成真实色 → 彩色斑斓纹理逐层覆盖薄膜）
    //   L3 真高斯接管（泼溅渐现 + 骨架退场）
    //   ⇒ 材质开 vertexColors，基色置白（真实色由缓冲给出）。
    const mat = new THREE.PointsMaterial({
      size: 0.026,
      vertexColors: true,
      color: 0xffffff,
      sizeAttenuation: true,
      transparent: true,
      opacity: DUST_OPACITY,
      depthWrite: false,
      ...(dot ? { map: dot } : {}),   // ★ 软圆点精灵（观感贴近高斯，淡化过渡无缝）
    });
    patchStructureMaterial(mat);
    this.points = new THREE.Points(geom, mat);
    this.points.frustumCulled = false;   // drawRange 动态增长，包围球不更新会导致误剔除
    // ★★★ 复位共享点径钳制（2026-09-27，与 SOG 同因同修，详见 loadSogs 同处注释）：
    //   `structSharedUniforms` 是模块级单实例，上一条路径在填充/渐现阶段写入的
    //   `uMinPtPx/uMaxPtPx`（托底 3px / 密度收细）**不会随加载结束复位** ⇒ 本次
    //   `screenDotPxFor` 用旧值当钳制范围 ⇒ 反解 dotPx 偏大（实测 1.53×）⇒ rho 变小 ⇒
    //   filmCap / 轮廓面积只剩首次的 ~45%（日志实证：薄膜封顶 2.1 万 → 0.9 万）⇒
    //   剪影稀疏、边缘点连成「边框」。骨架新建 = 一次加载的起点，在此复位最安全。
    structSharedUniforms.uMinPtPx.value = dotTuning.minPx;
    structSharedUniforms.uMaxPtPx.value = dotTuning.maxPx;
    registerDotRefresher(this);           // ★ 面板调参/上层自适应立即广播到本骨架
  }

  /** 已解析点数 */
  get parsedCount(): number {
    return this.parsed;
  }

  /** 布局声明的总点数 */
  get totalCount(): number {
    return this.layout.count;
  }

  /** 已纳入绘制（reveal）的点数——轮廓采样后用于判定剪影是否真的上屏过 */
  get revealedCount(): number {
    return this.revealed;
  }

  /** 是否已释放（轮询循环的退出条件之一） */
  get isDisposed(): boolean {
    return this.disposed;
  }

  /** 解析期实时包围盒（LoD 模式下 Spark 内部盒不可读，这是取景的可靠来源） */
  getBBox(): THREE.Box3 {
    return this.bbox;
  }

  /** ★ 密集域包围盒（离群 floaters 鲁棒）：取景/机位校验/点径定标专用（缓存，增长 ≥10% 重算） */
  getDenseBBox(): THREE.Box3 {
    if (this.parsed >= 8 && (this.denseAt < 0 || this.parsed >= this.denseAt * 1.1)) {
      if (computeDenseBBox((k, out) => {
        out[0] = this.posArr[k * 3];
        out[1] = this.posArr[k * 3 + 1];
        out[2] = this.posArr[k * 3 + 2];
      }, this.parsed, denseBBoxWork)) {
        this.denseBbox.copy(denseBBoxWork);
        this.denseAt = this.parsed;
      }
    }
    return this.denseBbox.isEmpty() ? this.bbox : this.denseBbox;
  }

  /** ★ 写实填充节奏阀：节奏生效期内 reveal 上限随时间渐进放开（超时/未启用 → 放行） */
  private revealAllowed(vi: number): boolean {
    if (this.paceMs <= 0) return true;
    const el = performance.now() - this.paceT0;
    if (el >= this.paceMs) return true;
    return vi < Math.ceil(this.parsed * (el / this.paceMs));
  }

  /** 把点 i 纳入绘制（幂等；索引追加进 idxArr，drawRange 随之增长） */
  private reveal(i: number): void {
    if (i < 0 || i >= this.seen.length || this.seen[i]) return;
    this.seen[i] = 1;
    if (i < this.parsed) this.seenInParsed += 1;   // ★ P0-1 专账：解析域内才计（越界的由 pushBytes 越过时补计）
    this.idxArr[this.revealed] = i;
    this.revealed += 1;
    // ★ 边缘点按填充态描边样式上屏（结构线在填充期保持可读，随密度增长自然融入）
    if (this.edgeFlag[i]) {
      writeStructAttr(this.points.geometry, i, FILL_EDGE_SIZE, 1);
      this.attrDirty = true;
    }
  }

  /** 增量喂入顶点数据字节（可含跨块残缺记录，内部自动拼接；顺序充实的主通道） */
  pushBytes(v: Uint8Array): void {
    if (this.disposed || this.fading || !v.length) return;
    const layout = this.layout;
    const avail = this.carry.length ? concatU8(this.carry, v) : v;
    const nv = Math.floor(avail.length / layout.stride);
    if (nv <= 0) {
      this.carry = concatU8(this.carry, v);
      return;
    }
    const dv = new DataView(avail.buffer, avail.byteOffset, avail.byteLength);
    const colAttr = this.points.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    for (let k = 0; k < nv; k += 1) {
      const base = k * layout.stride;
      const vi = this.parsed + k;
      const x = layout.readX(dv, base);
      const y = layout.readY(dv, base);
      const z = layout.readZ(dv, base);
      this.posArr[vi * 3] = x;
      this.posArr[vi * 3 + 1] = y;
      this.posArr[vi * 3 + 2] = z;
      // ★★ 第二层「彩色颗粒填充」（2026-09-26 用户定稿）：顺序通道到达的点改写成真实色
      //   （f_dc/red-green-blue 反解 → 暗部提升 → 线性化）→ 白色薄膜上彩色颗粒逐层覆盖
      //   =「填充颜色彩色斑斓的纹理」。★ 薄膜通道（pushSampleAt / 缓存回填）不写颜色，
      //   保持 L1 纯净白薄膜。
      if (colAttr && layout.readRGB) {
        const c = layout.readRGB(dv, base);
        if (c && Number.isFinite(c[0])) {
          this.colArr[vi * 3] = liftColor(c[0]);
          this.colArr[vi * 3 + 1] = liftColor(c[1]);
          this.colArr[vi * 3 + 2] = liftColor(c[2]);
          this.colorDirty = true;
        }
      }
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        this.bbox.expandByPoint(bboxTmp.set(x, y, z));
        // ★ 结构感知剪影：全量点进列高统计 + 逐点边缘标记（填充期「先描边」的数据地基）
        this.struct.observe(x, y, z);
        this.edgeFlag[vi] = this.struct.classify(x, y, z) ? 1 : 0;
      }
      // ★ hold 期间只解析不显示（数据不丢）；releaseHeld 会把已解析点按节奏补 reveal。
      //   ★ holdPipeline（2026-09-27）：走过轮廓先行的加载，内联 reveal 永久关闭——
      //     post-release 到达的顺序点也由 releaseHeld 的条纹扫掠显示（全模型同步均匀变密），
      //     文件序内联上屏会造成空间连续的块状补丁（用户截图实证）。
      if (!this.holdPipeline && this.revealAllowed(vi)) this.reveal(vi);
    }
    // ★ P0-1 专账（2026-09-29）：parsed 前移 p0→p1，区间内所有 seen=1 的槽此刻首次
    //   进入解析域——无论 seen 来自更早的剪影标记（标记时 i ≥ parsed 未计）还是本批
    //   内联 reveal（vi ≥ parsed 未计）——此处各补计一次，每槽恒计一次（见 seenInParsed 注释）。
    {
      const p0 = this.parsed;
      // ★ P1-3（2026-09-29 审计）：头部少报/尾部 padding 会把 parsed 推过 count
      //   ⇒ seen/posArr 越界（静默丢点）且 revealed 永远追不上 parsed ⇒ 泵死循环。
      this.parsed = Math.min(this.layout.count, p0 + nv);
      let preSeen = 0;
      for (let q = p0; q < this.parsed; q += 1) if (this.seen[q]) preSeen += 1;
      this.seenInParsed += preSeen;
      // ★ 泵复活（2026-09-29 P0-1）：泵可能已正常退出（旧解析域全 seen）而字节后到——
      //   holdPipeline 永久关闭内联 reveal ⇒ 新解析点永远不上屏。检测到解析域出现未见槽
      //   且泵未运行时重启（releaseHeld 对 releasing 幂等）。
      if (this.holdPipeline && !this.hold && !this.releasing &&
          !this.disposed && !this.fading && this.seenInParsed < this.parsed) {
        this.releaseHeld();
      }
    }
    this.carry = avail.length > nv * layout.stride ? avail.slice(nv * layout.stride) : new Uint8Array(0);

    // 节流刷新（~160ms）：GPU 只画 drawRange 内的点；hold 期间顺序点不上屏，跳过 flush
    const now = performance.now();
    if (!this.hold && now - this.lastFlush > 160) {
      this.lastFlush = now;
      this.flush();
    }
  }

  /**
   * ★ 轮廓采样通道：把「文件任意位置」解出的单个点纳入骨架（配合 HTTP Range 采样）。
   * 与顺序通道（pushBytes）共用同一份 posArr/colArr/索引缓冲；已显示的点幂等跳过。
   * @param pointIdx 点在文件中的绝对序号（0 起）
   * @param dv 该点记录所在的 DataView
   * @param base 该点记录在 dv 内的字节偏移
   */
  pushSampleAt(pointIdx: number, dv: DataView, base: number): void {
    if (this.disposed || this.fading) return;
    if (pointIdx < 0 || pointIdx >= this.layout.count || this.seen[pointIdx]) return;
    const layout = this.layout;
    const x = layout.readX(dv, base);
    const y = layout.readY(dv, base);
    const z = layout.readZ(dv, base);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    // ★ 剪影期分级体素去重（2026-09-25 马赛克修复）：每粗体素至多 8 代表点（细格兜底）
    //   → 密集成团模型的剪影通过率自适应恢复，点距回到 ≈体素格（与点径定标匹配）。
    //   被去重的点不写不显，顺序流到达时照常经 pushBytes 充实
    this.struct.observe(x, y, z, true);
    if (this.silhouetting && !this.vox.tryAdmitTiered(x, y, z, this.struct.voxelCell)) return;
    this.posArr[pointIdx * 3] = x;
    this.posArr[pointIdx * 3 + 1] = y;
    this.posArr[pointIdx * 3 + 2] = z;
    this.bbox.expandByPoint(bboxTmp.set(x, y, z));
    // ★ 双层剪影：边缘点（结构顶）亮而大、内部点暗而小 → 剪影读出体块而非彩噪
    const edge = this.struct.classify(x, y, z);
    this.edgeFlag[pointIdx] = edge ? 1 : 0;
    writeStructAttr(
      this.points.geometry, pointIdx,
      edge ? SILH_EDGE_SIZE : SILH_INTERIOR_SIZE,
      edge ? 1 : SILH_INTERIOR_SHADE,
    );
    this.attrDirty = true;
    this.seen[pointIdx] = 1;
    if (pointIdx < this.parsed) this.seenInParsed += 1;   // ★ P0-1 专账（同 reveal 规则）
    this.idxArr[this.revealed] = pointIdx;
    this.revealed += 1;
    this.scatteredSinceFlush = true;   // 散写 → 下次 flush 走全量重传
    // ★ 剪影导出账本（缓存写盘用）：只记「采样通道写入」的点，与顺序填充通道无关——
    //   这样剪影 = 采样集本身，不受 release 后顺序点上屏的时序影响（无竞态）。
    if (this.silIdx.length < SIL_EXPORT_MAX) this.silIdx.push(pointIdx);
  }

  /**
   * ★★ 剪影导出（2026-09-26 闭环）：把 Range 采样得到的剪影点集（点序+位置+颜色+边缘位）
   * 打包给缓存层。首次加载算完即落盘，供二次加载毫秒级回填（跳过 24 次 Range 往返
   * 与 12% 点数解码）。
   * @returns null = 无采样点（Range 不可用 / 窗口全败）→ 不写缓存
   */
  exportSilhouette(): { idx: Uint32Array; pos: Float32Array; edge: Uint8Array; n: number } | null {
    const n = this.silIdx.length;
    if (this.disposed || n === 0) return null;
    const idx = Uint32Array.from(this.silIdx);
    const pos = new Float32Array(n * 3);
    const edge = new Uint8Array(n);
    for (let k = 0; k < n; k += 1) {
      const i = idx[k];
      pos[k * 3] = this.posArr[i * 3];
      pos[k * 3 + 1] = this.posArr[i * 3 + 1];
      pos[k * 3 + 2] = this.posArr[i * 3 + 2];
      edge[k] = this.edgeFlag[i];
    }
    return { idx, pos, edge, n };
  }

  /**
   * ★★ 剪影回填（缓存命中路径）：把缓存中的剪影点集直接写回缓冲并一次性上屏。
   * 与 `pushSampleAt` 共用同一写入语义（seen/idxArr/结构样式/列高统计），保证命中路径
   * 与首次路径的**视觉与后续填充行为完全一致**（含双层描边与填充期「先描边」队列）。
   * @returns 实际写入点数
   */
  importSilhouette(entry: { idx?: Uint32Array; pos: Float32Array; col?: Uint8Array | null; edge?: Uint8Array; n: number }): number {
    const list = this.stageSilhouette(entry);
    if (list.length > 0) {
      for (let k = 0; k < list.length; k += 1) this.admitStaged(list[k]);
      this.attrDirty = true;
      this.scatteredSinceFlush = true;
      this.flush();
    }
    return list.length;
  }

  /**
   * ★★ 剪影**渐显**回填（缓存命中路径，2026-09-27「层序定稿」）：剪影点进缓冲后按
   * 条纹交错序在 ms 时长内均匀显影（FILM_REVEAL_MS）——L1 是「逐渐均衡均匀渲染」的
   * 可感知阶段，不是瞬间白块 + 静止等待；显影完成回调 onDone → 调用方立即 release
   * 交棒 L2（无缝，无静止空白）。显影期间 hold 照常生效（顺序流只解析不上屏）。
   * @returns 实际写入（staged）点数；0 时直接回调 onDone（调用方走兜底路径）
   */
  importSilhouettePaced(
    entry: { idx?: Uint32Array; pos: Float32Array; col?: Uint8Array | null; edge?: Uint8Array; n: number },
    ms: number,
    onDone: () => void,
  ): number {
    const list = this.stageSilhouette(entry);
    if (list.length === 0) {
      onDone();
      return 0;
    }
    this.attrDirty = true;
    this.scatteredSinceFlush = true;
    this.flush();
    const n = list.length;
    let k = 0;
    const t0 = performance.now();
    const step = (): void => {
      if (this.disposed || this.fading) return;
      const f = Math.min(1, (performance.now() - t0) / Math.max(1, ms));
      const end = Math.min(Math.ceil(n * f), k + 200000);
      while (k < end) {
        this.admitStaged(list[stripedIndex(k, n)]);
        k += 1;
      }
      this.attrDirty = true;
      this.flush();
      if (k < n) {
        requestAnimationFrame(step);
      } else {
        onDone();
      }
    };
    requestAnimationFrame(step);
    return list.length;
  }

  /** 把已 staged（seen=1、样式已写）的点纳入绘制：只追加 idxArr（reveal 的 seen 守卫会拦它） */
  private admitStaged(i: number): void {
    this.idxArr[this.revealed] = i;
    this.revealed += 1;
  }

  /**
   * 剪影点落缓冲（不显示）：写位置/列高统计/结构样式/包围盒并置 seen=1（挡住顺序通道
   * 对同一点的重复统计），返回待显示索引列表（缓存序）。显示由 admitStaged 按调度放行。
   */
  private stageSilhouette(entry: { idx?: Uint32Array; pos: Float32Array; col?: Uint8Array | null; edge?: Uint8Array; n: number }): number[] {
    const list: number[] = [];
    if (this.disposed || this.fading) return list;
    const n = Math.min(entry.n, Math.floor(entry.pos.length / 3));
    for (let k = 0; k < n; k += 1) {
      // 无 idx = 密集序（SOG 语义：缓存序即骨架槽序）；有 idx = 源点绝对序（PLY/SPLAT）
      const i = entry.idx ? entry.idx[k] : k;
      if (i < 0 || i >= this.layout.count || this.seen[i]) continue;
      const x = entry.pos[k * 3];
      const y = entry.pos[k * 3 + 1];
      const z = entry.pos[k * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      this.posArr[i * 3] = x;
      this.posArr[i * 3 + 1] = y;
      this.posArr[i * 3 + 2] = z;
      // ★ 列高统计照常喂入（release 时 buildStructFillState 依赖它；与采样通道同参）
      this.struct.observe(x, y, z, true);
      const edge = entry.edge ? entry.edge[k] === 1 : false;
      this.edgeFlag[i] = edge ? 1 : 0;
      writeStructAttr(
        this.points.geometry, i,
        edge ? SILH_EDGE_SIZE : SILH_INTERIOR_SIZE,
        edge ? 1 : SILH_INTERIOR_SHADE,
      );
      this.bbox.expandByPoint(bboxTmp.set(x, y, z));
      this.seen[i] = 1;
      if (i < this.parsed) this.seenInParsed += 1;   // ★ P0-1 专账（同 reveal 规则）
      list.push(i);
    }
    return list;
  }

  /**
   * ★ 轮廓先行 hold（2026-09-24 用户定稿的两种渐进模式之一）：
   * hold=true 期间顺序流照常下载解析（数据不丢、bbox 照常增长供取景），但**不上屏**——
   * 画面独占给 Range 轮廓采样，让「全模型剪影」成为独立可感知的阶段。
   * 轮廓窗口全部返回（或超时保护）后 setHoldSequence(false)：已解析点分批补 reveal
   * → 剪影基础上逐渐加密写实。与 pushBytes 后续 reveal 天然衔接（seen 幂等防重复）。
   */
  setHoldSequence(hold: boolean): void {
    if (this.disposed || this.hold === hold) return;
    this.hold = hold;
    if (hold) {
      this.silhouetting = true;
      this.holdPipeline = true;
      return;
    }
    // ★ 启动写实填充节奏阀：填充全程 ≥ WRITE_FILL_MS（本地秒下也不瞬间填满）
    this.silhouetting = false;
    // ★ 密度收细基准 = 薄膜层点数（填充从这一密度开始加密，此后点径 ∝ 1/√N）
    this.thinBaseN = Math.max(this.thinBaseN, this.revealed);
    this.buildStructFillState();
    this.paceT0 = performance.now();
    // ★ 倍速作用于【时间轴】而非点量：节奏是纯时间驱动的，缩短窗口只让每一档来得更快，
    //   逐帧放行的点数（= 过程档位数）不变 → PLY/SPZ 路径天然满足「步数不变、只加快速度」。
    this.paceMs = WRITE_FILL_MS / getProgressiveSpeed();
    this.releaseHeld();
  }

  /**
   * ★ 剪影结构重分类（窗口全部落定后统计已足够）：对已上屏剪影点重算边缘/内部并刷新
   * 双层样式——admit 时的分类只有「统计-so-far」，早期窗口的列高统计还缺屋顶/地面对。
   */
  reclassifySilhouette(): void {
    if (this.disposed || !this.silhouetting || this.revealed === 0) return;
    const geom = this.points.geometry;
    for (let r = 0; r < this.revealed; r += 1) {
      const i = this.idxArr[r];
      const x = this.posArr[i * 3];
      const y = this.posArr[i * 3 + 1];
      const z = this.posArr[i * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const edge = this.struct.classify(x, y, z);
      this.edgeFlag[i] = edge ? 1 : 0;
      writeStructAttr(
        geom, i,
        edge ? SILH_EDGE_SIZE : SILH_INTERIOR_SIZE,
        edge ? 1 : SILH_INTERIOR_SHADE,
      );
    }
    this.attrDirty = true;
    this.flush();
  }

  /**
   * ★★ 屏幕空间深度边缘刷新（视角无关轮廓）：与列高判定取并集后写回逐点样式。
   *
   * 列高判定在世界空间生效，航拍俯视下投不出轮廓；屏幕深度突变判定只看相机与已上屏
   * 点，任何机位都能勾出建筑朝向观察者的那一圈。两者并集 = 街景/俯视都可读。
   *
   * 相机不动时结果稳定（同一相机下 scan 是确定性的，并集幂等不漂移）。
   * @param force true 跳过节流（切机位 / 重载 / 重置后立刻重算）
   */
  refreshDepthEdges(camera: THREE.Camera, force = false): void {
    if (this.disposed || this.revealed === 0) return;
    const now = performance.now();
    if (!force && now - this.lastEdgeScan < DEPTH_EDGE_INTERVAL) return;
    // ★ 写实已填满 → 终态停扫（2026-09-25）：深度描边是加载过渡期的可读性辅助，
    //   留着既反写实，又会让下面这段 O(revealed) 的 scan + 属性回写在填满后继续空转
    //   （150 万点实测单次约 61ms，节流间隔调多大都省不掉）。force 同样拒绝——
    //   终态重新描边一样违背写实目标；确需再看轮廓请显式 resumeEdgeScan()（只放行一轮）。
    if (!this.edgeScanActive) return;        // 已停扫：每帧到此为止，零开销
    // ★★ 填充后期收敛（2026-09-26 提速定标）：写实填充过半即收掉描边扫描——
    //   实测 150 万点模型单次 scan ≈ 61ms + O(revealed) 属性回写 + 全量属性重传，
    //   每 240ms 一轮；填充后半程骨架本就要给写实让位，这笔开销纯属浪费。
    //   edgeScanManual（显式 resume）不在此拦，仍走下方「填满即停」的旧规则。
    if (!this.edgeScanManual && this.totalCount > 0 && this.revealed / this.totalCount >= FILL_SCAN_STOP) {
      this.finishEdgeScan();
      return;
    }
    if (this.revealed >= this.totalCount) {
      if (!this.edgeScanManual) {
        this.finishEdgeScan();
        return;
      }
      this.edgeScanManual = false;
    }
    this.lastEdgeScan = now;
    // 相机矩阵就地刷新：调用方可能在首帧 render 之前就调（否则 matrixWorldInverse 还是单位阵）
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const det = this.detector;
    det.scan(this.posArr, null, this.revealed, camera.matrixWorldInverse, camera.projectionMatrix, this.structScale());
    const geom = this.points.geometry;
    const sil = this.silhouetting;
    let dirty = false;
    for (let r = 0; r < this.revealed; r += 1) {
      const i = this.idxArr[r];
      // ★ 脏区范围跟踪（flush 只传这一段，见 flush）：区间只收窄不放大，跨帧自动并合
      if (i < this.attrLo) this.attrLo = i;
      if (i > this.attrHi) this.attrHi = i;
      const edge = this.edgeFlag[i] || det.out[r] ? 1 : 0;
      if (edge === this.edgeFlag[i]) continue;
      this.edgeFlag[i] = edge;
      if (sil) {
        writeStructAttr(geom, i, edge ? SILH_EDGE_SIZE : SILH_INTERIOR_SIZE, edge ? 1 : SILH_INTERIOR_SHADE);
      } else {
        writeStructAttr(geom, i, edge ? FILL_EDGE_SIZE : 1, 1);
      }
      dirty = true;
    }
    if (dirty) {
      this.attrDirty = true;
      this.flush();
    }
  }

  /**
   * ★ 写实填充填满 → 收尾并永久停止深度边缘扫描（2026-09-25）。
   *
   * 收尾刻意复用 buildStructFillState() 而不是自己按猜测写回中性值：
   * 那正是「回到填充态权威基线」的实现，且它写的 (FILL_EDGE_SIZE,1)/(1,1)
   * 与本方法 fill 分支完全一致 → 停扫瞬间视觉连续、无跳变，
   * 也避免自己写死一个值而把结构判定算出的边缘点一并抹平。
   */
  private finishEdgeScan(): void {
    if (this.disposed || !this.edgeScanActive) return;
    this.edgeScanActive = false;
    this.buildStructFillState();
    this.attrDirty = true;
    this.flush();
  }

  /**
   * 重新开启深度边缘扫描（重载 / 重置场景 / 想再看一次轮廓时调用）。
   * ★ 语义是「放行一轮」而非长期开启：reveal 水位一旦已满，下一帧会自动再次停扫，
   *   因为终态画面本来就不该留描边。骨架实例重建时 edgeScanActive 默认即为 true。
   */
  resumeEdgeScan(): void {
    if (this.disposed) return;
    this.edgeScanActive = true;
    this.edgeScanManual = true;
    this.lastEdgeScan = 0;
  }

  /** 场景尺度（密集盒对角线）：深度边缘阈值的绝对下限，盒未就绪时回退包围盒 */
  private structScale(): number {
    const b = this.getDenseBBox();
    if (b.isEmpty()) return 0;
    b.getSize(structSizeTmp);
    return structSizeTmp.length();
  }

  /**
   * ★ 填充态结构状态构建（hold 释放时刻，此刻统计最全）：
   * ① 剪影内部点回归中性（剪影专属的暗/小样式不再合理）；
   * ② 全量重分类 edgeFlag（解析期分类用的统计-so-far）；
   * ③ 构建「先描边」队列（升序文件序，releaseHeld 节奏前 15% 按比例放行）；
   * ④ 边缘点统一填充态描边样式。
   */
  private buildStructFillState(): void {
    const geom = this.points.geometry;
    for (let r = 0; r < this.revealed; r += 1) {
      const i = this.idxArr[r];
      if (!this.edgeFlag[i]) writeStructAttr(geom, i, 1, 1);
    }
    let n = 0;
    for (let i = 0; i < this.parsed; i += 1) {
      const edge = this.struct.classify(this.posArr[i * 3], this.posArr[i * 3 + 1], this.posArr[i * 3 + 2]);
      this.edgeFlag[i] = edge ? 1 : 0;
      if (edge) n += 1;
    }
    this.edgeQ = n > 0 ? new Uint32Array(n) : new Uint32Array(0);
    let w = 0;
    for (let i = 0; i < this.parsed; i += 1) {
      if (this.edgeFlag[i]) {
        this.edgeQ[w] = i;
        w += 1;
        writeStructAttr(geom, i, FILL_EDGE_SIZE, 1);
      }
    }
    this.edgeLen = w;
    this.edgeCursor = 0;
    this.attrDirty = true;
  }

  /**
   * 释放 hold：把 hold 期间积压的已解析点**按节奏**补 reveal（2026-09-25 定稿）。
   * 每帧目标 = parsed × min(1, elapsed/WRITE_FILL_MS)——剪影之后点云在骨架上
   * 逐渐加密的全过程可持续感知；「逐渐写实」模式不经此路径，行为不变。
   * ★ 先描边（2026-09-25 结构感知剪影）：节奏前 15% 窗口内按比例放行边缘点，
   *   结构线先于密度浮出，其余仍按顺序充实。
   */
  private releaseHeld(): void {
    if (this.releasing) return;
    this.releasing = true;
    const BATCH = 200000;   // 单帧 reveal 上限（防卡顿），正常节奏下每帧远小于此值
    const count = this.layout.count;
    let k = 0;              // ★ 条纹交错显示序数（0..count，回绕补漏慢网迟到的点）
    let fillDone = 0;       // 本轮填充已 reveal 数（不含剪影，节奏阀按它计量）
    let lastMile = 0;       // 心跳已报的最高里程碑（25/50/75）
    let tid = 0;
    // ★ 双通道驱动（2026-09-26）：此前纯 rAF——后台标签页 rAF 被浏览器冻结，
    //   用户加载中切走再回来，写实充实永远停在骨架态（渐现 loopRaf 已修同款）。
    //   补 setInterval(400) 兜底（后台被节流到 ≥1s 仍会走，节奏按墙钟推进），
    //   并在回前台时立即追帧，避免最长 400ms 的补帧延迟。
    const onVis = (): void => { if (!document.hidden) void step(); };
    const stop = (): void => {
      window.clearInterval(tid);
      document.removeEventListener('visibilitychange', onVis);
    };
    const step = (): boolean => {
      if (this.disposed || this.fading) {
        stop();
        this.releasing = false;
        return true;
      }
      const el = performance.now() - this.paceT0;
      const target = Math.min(this.parsed, Math.ceil(this.parsed * Math.min(1, el / this.paceMs)));
      if (this.edgeCursor < this.edgeLen) {
        const p = Math.min(1, el / (this.paceMs * EDGE_FILL_LEAD));
        const eT = Math.min(this.edgeLen, Math.ceil(p * this.edgeLen));
        while (this.edgeCursor < eT) {
          this.reveal(this.edgeQ[this.edgeCursor]);
          this.edgeCursor += 1;
        }
      }
      // ★★ 条纹交错均匀填充（2026-09-27，替代文件序扫掠）：第 fillDone 个显示的点 =
      //   stripedIndex(k, count) —— 任意进度下每个空间条纹的密度都相同 →
      //   「全模型同步均匀变密」，消除文件序的空间扫掠锋面（用户截图实证的块状补丁）。
      //   j ≥ parsed（慢网未解析到）→ 跳过，k 回绕一圈时补上（reveal 幂等）。
      const end = Math.min(target, fillDone + BATCH);
      let guard = BATCH * 2;   // 单帧槽位扫描上限（跳过未解析点也计入，防慢网下长扫卡顿）
      while (fillDone < end && guard > 0) {
        guard -= 1;
        if (k >= count) k = 0;
        const j = stripedIndex(k, count);
        k += 1;
        if (j < this.parsed && !this.seen[j]) {
          this.reveal(j);
          fillDone += 1;
        }
      }
      this.flush();
      // ★ 填充心跳（2026-09-29）：里程碑各报一次，消灭「写实充实→纹理浮现」
      //   之间 ~4~6s 的零反馈空窗；若心跳停在某个 % 不动 = 填充泵死亡，可直接定位。
      //   ★ 90% 档（2026-09-29 二次）：75→100% 跨度最长（下载尾段拖慢时可达 10s+），
      //     用户的 7s→17s 等待正落在此区间 —— 加一档让「下载受限」可见。
      if (this.fillProgress && count > 0) {
        const pct = (this.revealed / count) * 100;
        const mile = pct >= 90 ? 90 : pct >= 75 ? 75 : pct >= 50 ? 50 : pct >= 25 ? 25 : 0;
        if (mile > lastMile) {
          lastMile = mile;
          this.fillProgress(mile, this.revealed, count);
        }
      }
      // ★ 100% 终点心跳（2026-09-29）：填充泵停止的**可时间戳标记**——若「100% → 覆盖
      //   完成」之间仍有长间隔，间隙在 waitFillDone/覆盖率侧而非泵本身。
      //   ★ P0-1（2026-09-29）：收敛判定改用「解析域内已见专账」——revealed 含绝对序号
      //     在 parsed 之外的剪影点，慢网下会提前假收敛；且 100% 必须是 revealed≥count
      //     的真实口径，parsed<count 时如实报当前百分比。
      if (this.seenInParsed < this.parsed || this.edgeCursor < this.edgeLen) {
        // ★ 帧驱动续拍（2026-09-26 闭环修复，实测回归）：此前只在启动时调了一次
        //   requestAnimationFrame，step 返回 false 后无人续拍 → 所谓「双通道」实际只剩
        //   400ms 兜底定时器在推进，写实填充退化成 ~10 次跳跃（设计意图是逐帧平滑生长）。
        //   现在未追平则预约下一帧；后台标签页 rAF 被冻结时由 setInterval 兜底照常推进。
        //   两通道都调 step：k 单调回绕推进 + reveal 幂等 + 节奏按墙钟时间比例 → 并存自洽。
        requestAnimationFrame(step);
        return false;   // 节奏未追平 / 顺序流仍在写入，下一拍继续
      }
      if (this.fillProgress) {
        this.fillProgress(Math.min(100, Math.round((this.revealed / count) * 100)), this.revealed, count);
      }
      this.releasing = false;
      stop();
      return true;
    };
    document.addEventListener('visibilitychange', onVis);
    requestAnimationFrame(step);
    tid = window.setInterval(() => { step(); }, 400);
  }

  /** 下载结束后的最终刷新（丢弃不足一个 stride 的残尾） */
  finalize(): void {
    if (this.disposed) return;
    this.flush();
  }

  private flush(): void {
    const geom = this.points.geometry;
    // ★ 每批上屏后按当前点数重算密度收细（点越密 → 点越细，保持颗粒离散）
    if (this.revealed > 0) this.applyDensityThin();
    // ★ 密度上限截断（2026-09-27）：超出「点/像素上限」的点不上屏 —— 按 reveal 序均匀
    //   截取（空间随机子集，不成团）。实测场景76M 不截断时填充覆盖 99.9% = 糊成白面。
    const drawCount = this.drawCap > 0 ? Math.min(this.drawCap, this.revealed) : this.revealed;
    (this.points.geometry as THREE.BufferGeometry).setDrawRange(0, drawCount);
    const pos = geom.getAttribute('position') as THREE.BufferAttribute;
    const idx = geom.getIndex() as THREE.BufferAttribute;
    if (this.scatteredSinceFlush) {
      // 轮廓采样散写 → 全量重传（按数组全长：采样点可落在顺序进度之外的任意下标）
      pos.addUpdateRange(0, this.posArr.length);
    } else {
      // 纯顺序追加 → 范围式增量上传（435M 级模型避免每 160ms 重传 50MB+ 数组）
      const pCount = (this.parsed - this.flushParsed) * 3;
      if (pCount > 0) pos.addUpdateRange(this.flushParsed * 3, pCount);
    }
    const rCount = this.revealed - this.flushRevealed;   // 索引槽恒为顺序追加，范围传即可
    if (rCount > 0) idx.addUpdateRange(this.flushRevealed, rCount);
    pos.needsUpdate = true;
    idx.needsUpdate = true;
    // ★ 彩色填充上传（顺序前缀范围式；薄膜色底座在构造时已整包上传过一次）
    if (this.colorDirty) {
      const col = geom.getAttribute('color') as THREE.BufferAttribute | undefined;
      if (col) {
        const from = this.colorWater * 3;
        const to = Math.min(this.parsed, this.colArr.length / 3) * 3;
        if (to > from) {
          col.addUpdateRange(from, to - from);
          col.needsUpdate = true;
          this.colorWater = to / 3;
        }
      }
      this.colorDirty = false;
    }
    // ★ 逐点结构样式（aPtSize/aPtShade）脏上传
    if (this.attrDirty) {
      (geom.getAttribute('aPtSize') as THREE.BufferAttribute).needsUpdate = true;
      (geom.getAttribute('aPtShade') as THREE.BufferAttribute).needsUpdate = true;
      this.attrDirty = false;
    }
    // ★★ 2026-09-29：删除原在此处的 `geom.setDrawRange(0, this.revealed)` ——
    //   它把上方 1248 行按 drawCap 截断后的 drawRange **无条件覆盖回全量**，
    //   密度上限截断（09-27 场景76M 防糊面）从此变成死代码（setDrawRange 后写者胜）。
    this.flushParsed = this.parsed;
    this.flushRevealed = this.revealed;
    this.scatteredSinceFlush = false;

    // ★ 首次 flush 自动定标点尺寸（实时盒对角线）；hold 剪影期放大点径——
    //   稀疏剪影 + 大点径 + 提亮 = 「全模型轮廓」的观赏性（用户 09-24 五轮反馈定稿）
    if (this.baseSize < 0 && !this.bbox.isEmpty()) {
      // ★ 密集盒定标（离群点会把全盒对角线撑爆几个量级 → 点径巨大糊屏/取景拉近后巨块）
      this.baseDiag = this.getDenseBBox().getSize(new THREE.Vector3()).length();
      this.baseSize = calibrateSkeletonPointSize(this.baseDiag);
    }
    if (this.baseSize > 0) this.syncDotSize();
  }

  /**
   * ★ 点径落到材质（单一出口）：世界点径 = 定标基线 × 增益 ×（hold 期再乘 holdScale）。
   * 面板调参（setSkeletonDotTuning）经注册表回调进这里，实时生效无需重载模型。
   */
  private syncDotSize(): void {
    const mat = this.points.material as THREE.PointsMaterial;
    if (!mat) return;
    mat.size = this.baseSize * dotTuning.gain * (this.hold ? dotTuning.holdScale : 1);
    // ★ 点径探针（e2e 判读用）：暴露「世界点径 / 定标对角线 / 屏幕钳制值 / 当前点数」。
    //   脚本用「截图轮廓像素对角线 ÷ 模型对角线」即可换算出**每颗尘实际渲染几像素**——
    //   这是判断"是否亚像素灰雾"的唯一硬证据（此前三项外观调参都被证伪，就差这个数）。
    const w = window as unknown as {
      __wbDot?: Record<string, number>; __wbDotFilm?: Record<string, number>;
    };
    const snap = {
      world: mat.size,
      diag: this.baseDiag ?? 0,
      maxPx: structSharedUniforms.uMaxPtPx.value,
      minPx: structSharedUniforms.uMinPtPx.value,
      revealed: this.revealed,
      hold: this.hold ? 1 : 0,
    };
    w.__wbDot = snap;
    // ★ 薄膜期快照（e2e 判读用）：只记「薄膜刚成形」那一次，避免终态值冒充薄膜值
    //   （此前用结束态探针得出 5.01px / 钳制 1.198px，无法反映薄膜真实像素直径）。
    if (!w.__wbDotFilm && this.revealed >= 1000) w.__wbDotFilm = snap;
  }

  /** ★ 点径调节回调（注册表广播用）：尺寸系数变了按当前密集盒重算定标 */
  refreshDotSize(): void {
    if (this.disposed || this.baseSize < 0 || !this.baseDiag) return;
    this.baseSize = calibrateSkeletonPointSize(this.baseDiag);
    this.syncDotSize();
    this.applyTextureBoost();
  }

  /**
   * ★★ 第三层「纹理浮现」（2026-09-26 四层定稿）：
   *   ②彩色颗粒填充期颗粒稍粗（连成有色表面）→ ③纹理期**收细 + 结构线浮出** → ④真高斯接管。
   *   为什么必须做成独立一层：此前 PLY 路径「填充完 → 直接进真高斯」，中间没有可感知的
   *   「纹理浮现」事件，用户看到的是「点云铺满 → 泼溅替换」两步，过程感缺失。
   * @param ms 收细时长（按速度倍率压缩）；期间逐帧把屏幕点径上限从「粗」缓动回面板值
   */
  startTexturePhase(ms = 1400): Promise<void> {
    // ★ 填充期结束信号 → 色调兜底收口（2026-09-27）：本方法即「填充展示期结束、进入纹理层」
    //   的时刻。若色调窗 span 长于实际填充期（小模型/快网），tone 会停在 <1.0；在此平滑
    //   推到 1.0，避免纹理层与 L4 接管阶段残留暗色调（finishTone 已满时为 no-op）。
    this.finishTone();
    // ★ 探针（e2e 判读用）：记录本层真实时长与启止时刻
    const w = window as unknown as { __wbTex?: Record<string, number> };
    (w.__wbTex ??= {}).ms = ms;
    (w.__wbTex ??= {}).t0 = +performance.now().toFixed(0);
    (w.__wbTex ??= {}).k0 = this.textureK;
    if (this.disposed || this.textureK <= 0) { (w.__wbTex ??= {}).skipped = 1; return Promise.resolve(); }
    return new Promise((resolve) => {
      const t0 = performance.now();
      const from = this.textureK;
      const step = (): void => {
        if (this.disposed) { this.textureK = 0; resolve(); return; }
        const k = Math.min(1, (performance.now() - t0) / Math.max(1, ms));
        const e = 1 - (1 - k) * (1 - k);            // easeOut：主体收细快、尾部精修
        this.textureK = from * (1 - e);
        this.applyTextureBoost();
        if (k < 1) { requestAnimationFrame(step); return; }
        this.textureK = 0;
        this.applyTextureBoost();
        (w.__wbTex ??= {}).tEnd = +performance.now().toFixed(0);
        resolve();
      };
      requestAnimationFrame(step);
      // ★ 后台标签页 rAF 冻结兜底：定时器照样能把收细走完（时间驱动，幂等）
      const tid = window.setInterval(() => {
        if (this.disposed) { window.clearInterval(tid); resolve(); return; }
        if (performance.now() - t0 < ms) return;
        window.clearInterval(tid);
        this.textureK = 0;
        this.applyTextureBoost();
        resolve();
      }, 300);
    });
  }

  /**
   * 纹理期点径处理（2026-09-27 定稿）：**不再收细点径**（TEXTURE_FINE=0）——
   * 按 A 方案「轮廓不退化」铁律，纹理层只做纹理渐现，不收细、不侵蚀轮廓覆盖。
   * ★ 必须走屏幕钳制（而非世界点径）：近景下世界点径早已被 maxPx 钉住，调世界尺寸无效。
   */
  /**
   * ★★ 密度自适应收细（2026-09-26 四层定稿的核心观感机制）：
   *   填充期点数从 22 万涨到 141 万（6.4×），若点径不变，相邻点必然重叠糊成一张亮面——
   *   这正是用户指出的「还没到最后一层就大面积点云、看不到动感微尘颗粒感」。
   *   物理约束：**总墨量（点数 × 单点投影面积）恒定**才不会饱和 ⇒ 点径 ∝ 1/√N。
   *   ★ 实证：单独调点径（2.5→1.5px）grain 只从 0.211→0.225，改精灵能量分布反而掉到
   *     0.162 —— 都不是有效杠杆；随密度收细才是（填充全程保持颗粒离散）。
   */
  /**
   * ★★ 覆盖率闭环自适应（2026-09-27）：薄膜点径不再靠手工调参，而是**按目标覆盖率反推**。
   *   随机重叠模型：覆盖 c = 1 − exp(−密度 × π/4 × px²)，反解得
   *     px = √( −4·ln(1−c) / (π · 密度) )，密度 = 已上屏点数 / 取景后模型占屏像素。
   *   ★ 为什么必须闭环：四个手工杠杆（点径/精灵能量/窗口数/采样密度）全部证伪，
   *   因为"细密"与"颗粒可辨"直接冲突——覆盖越连续、暗隙越少、grain 越低。
   *   只有把「点/像素密度」和「单点像素直径」绑定成一件事，才能换模型自动适配。
   */
  /**
   * ★ L4 接管时把填充期色调平滑推到 1.0（见 `SkeletonLike.finishTone` 注释）。
   * 用 ~400ms 短过渡而非直接赋值，避免把亮度跳变从「填充期末」挪到「接管瞬间」。
   */
  finishTone(durationMs = 1000): void {
    // ★ 先锁再判（tone 已满也要锁）：锁上之后 L3 色调块不再写 color，
    //   否则「公式值」会在下一帧把这里的 1.0 拉回去（见 toneLocked 字段注释）。
    this.toneLocked = true;
    if (this.disposed || this.fading) return;
    const m = this.points.material as THREE.PointsMaterial;
    if (m.color.r >= 0.999) return;                       // 色调已满 → no-op
    const from = m.color.r;
    const t0 = performance.now();
    const step = (): void => {
      if (this.disposed) return;
      const k = Math.min(1, (performance.now() - t0) / Math.max(1, durationMs));
      m.color.setScalar(from + (1 - from) * k);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  private applyDensityThin(): void {
    if (this.disposed || this.fading) return;
    // ★★ L3 色调通道（2026-09-27，见 FILL_TONE_MIN 注释）：填充期补第三条可见通道。
    //   ⚠ 必须放在**所有 early return 之前**——填充期走的是下方 `revealed >= 1000`
    //   分支（`calibrateFilmCoverage(FILL_TARGET_COV)` 后直接 return）；放在函数末尾
    //   或 `applyTextureBoost` 里都不会被执行（首版即因此失效：PSS·L3 纹丝不动）。
    if (!this.silhouetting && !this.hold && !this.toneLocked && this.layout.count > 0) {
      // ⚠★ 进度量必须走**时间轴**（`paceT0` 起算），不能用 revealed/parsed：实测
      //   revealed 早在填充展示结束前就顶到 206170/count ⇒ p 锁死 1 ⇒ 色调恒定 ⇒
      //   6.60~12.36s 连续 11 窗口逐像素冻结（d=0、dm=0）。`paceT0` 是写实填充节奏阀的
      //   墙钟起点，按它推进才能覆盖整段填充展示期。
      // span 随点数自适应（大模型填充期更长）：基数 + count/18，clamp [9s, 34s]；随倍速压缩。
      //   ⚠ 2026-09-27 用户实测校准：用户环境小猫填充展示期 **14s**（比 e2e 的 9.4s 慢一半），
      //   原公式 `4s + count/25`=12.2s 覆盖不到 ⇒ 尾部 1.8s 色调停更、仍被感知为「等 5 秒」。
      //   改为 `5s + count/18`：20.6 万 → 16.5s（覆盖 14s ✓）；596 万 → clamp 34s。
      const spanMs = Math.max(9000, Math.min(34000, FILL_TONE_MS + this.layout.count / 18));
      const span = Math.max(1, spanMs / getProgressiveSpeed());
      const el = performance.now() - this.paceT0;
      // ★ 曲线 γ=1.8（easeIn，**后段发力**）：填充前期点数/点径本身在变（d>0），色调无需抢戏；
      //   7s 之后两条通道同时失效、画面 d=0，此时才需要色调提供主要变化。
      //   线性曲线把变化均匀摊开 ⇒ 后段每窗口增量不足（实测 dm≈0.8，卡在阈值 1.0 下方）；
      //   γ=1.8 使后段每窗口增量升到 ~3+ ⇒ 真正可感知。
      const p = this.paceMs > 0 ? Math.min(1, Math.pow(el / span, 1.5)) : 0;
      const tone = FILL_TONE_MIN + (1 - FILL_TONE_MIN) * p;
      (this.points.material as THREE.PointsMaterial).color.setScalar(tone);
      // 探针（单次赋值，非遍历，开销可忽略）：e2e 核对色调是否真在推进
      (window as unknown as { __wbTone?: Record<string, number> }).__wbTone =
        { p: +p.toFixed(3), tone: +tone.toFixed(3), el: Math.round(el), span: Math.round(span), locked: 0 };
    } else if (!this.silhouetting && !this.hold) {
      // ★ 锁定后（L4 期）仍要看得见色调：读**材质实际色**，否则探针停在最后一帧的 L3 值，
      //   无法判断 finishTone 是否真的把亮度补满（正是本轮定错方向的原因）。
      const m = this.points.material as THREE.PointsMaterial;
      (window as unknown as { __wbTone?: Record<string, number> }).__wbTone =
        { p: 1, tone: +m.color.r.toFixed(3), el: 0, span: 0, locked: 1 };
    }
    // 薄膜层走闭环定标（目标覆盖 = 完整轮廓，但暗尘不糊）
    if (this.silhouetting || this.hold) { this.calibrateFilmCoverage(); return; }
    // ★★ 填充层也走闭环（2026-09-27 用户定稿）：**色彩必须填满轮廓 ≥80% 才进纹理**。
    //   此前填充期用 1/√N 收细（点越密越细）→ 覆盖率卡在 ~50%，用户看到的就是
    //   "还没填满色彩就进纹理/写实"。现在按 FILL_TARGET_COV 反推点径：点越多点越大，
    //   直到把轮廓填实（上限受线程 maxPx 约束，不会糊成马赛克）。
    if (this.revealed >= 1000) { this.calibrateFilmCoverage(FILL_TARGET_COV); return; }
    // ★ 基准 N₀ 必须取「薄膜层定形时的点数」，不能取首次 flush 的个位数：
    //   N₀≈1 会让 k=√(1/22万)≈0 直接撞上收细下限 → 薄膜被压成亚像素、几乎不可见
    //   （实测回归：L2 覆盖 45.8% → 7.3%，真空洞 12）。未定形前一律不收细。
    if (this.thinBaseN === 0) {
      if (this.revealed < 1000) return;
      this.thinBaseN = this.revealed;
    }
    const n0 = this.thinBaseN;
    const k = Math.sqrt(n0 / Math.max(n0, this.revealed));   // 1 → 1/√(N/N₀)，单调不增
    structSharedUniforms.uMaxPtPx.value =
      Math.max(dotTuning.minPx, dotTuning.maxPx * Math.max(DENSITY_THIN_FLOOR, k));
  }

  /** 点径落到材质（含密度收细 + 纹理层收尾 + 薄膜层屏幕下限） */
  private applyTextureBoost(): void {
    if (this.disposed || this.fading) return;
    this.applyDensityThin();
    // ★★ 薄膜层「屏幕下限兜底」（2026-09-27 三模型实测修复）：
    //   小猫 47M 薄膜 4.6 万点 / 6.5 万轮廓像素（0.71 点/像素，密度合理）却只覆盖 **10%**——
    //   若每颗尘真有 1px，覆盖应 ≥40% ⇒ 实测只剩下一种解释：薄膜点被渲成**亚像素**，
    //   肉眼看是"一层稀灰雾"而不是"细密微尘"（grain 仅 0.138）。
    //   薄膜期把屏幕下限抬到 FILM_MIN_PX，保证每颗尘至少占 1 个清晰像素（暗隙随之出现）。
    //   ★ 只作用于薄膜层：填充期点本来就更密，抬下限会糊面（与密度收细互相打架）。
    structSharedUniforms.uMinPtPx.value = (this.silhouetting || this.hold)
      ? Math.max(dotTuning.minPx, FILM_MIN_PX)
      : dotTuning.minPx;
  }

  /**
   * ★★ 真实屏幕覆盖测量（2026-09-27「真达标」核心）：把已上屏的点**投影到屏幕栅格**，
   *   实现**委派共用 auditOutlineCoverage**（本方法只喂数据 + 落地副作用）。
   *   ★ 为什么不能用估算：「填满轮廓」此前按 0.3×视口的面积估值反推，实测只有 29%
   *     （估值与真实轮廓面积差约 5 倍）→ 门控形同虚设。这里用的是相机真投影，还顺带
   *     给出**真实轮廓像素面积**（闭环定标改用真值，不再靠经验系数）。
   * @returns null = 无相机/无点数（调用方需降级）；cov ∈ [0,1]
   */
  measureCoverage(vp: { camera: THREE.Camera; width: number; height: number }): OutlineAudit | null {
    if (this.disposed || this.revealed <= 0) return null;
    // ★★ 单一真源（2026-09-27 代码审查修复）：测量实现只在 skeleton/outlineStandard.ts 一份，
    //   本方法只负责「喂入本骨架的数据 + 落地副作用」，不再重复实现形态学测量。
    //   （此前 PLY 内联一份、公共模块一份 → 两处按同一算法各写一遍，改一处漏一处的高危结构）
    const audit = auditOutlineCoverage({
      points: this.points,
      posArr: this.posArr,
      count: this.revealed,
      idxArr: this.idxArr,
      vp,
      availableCount: this.parsed,
      dotPx: structSharedUniforms.uMaxPtPx.value,
      drawCap: 0,
    });
    if (!audit) return null;
    this.measuredSilPx = audit.silPx;              // 闭环定标用真值
    // ★ 密度上限必须单调不减（同 SOG 的反馈死循环教训：上限收紧 → 画出点变少 →
    //   测得轮廓变小 → 上限更紧 → …）。填充期轮廓只会随铺开而增长，取 max 才物理正确。
    this.drawCap = Math.max(this.drawCap, drawCapFor(audit.silPx));
    this.flush();                                  // 立即重画（填充结束后不再有 reveal 批次）
    (window as unknown as { __wbCov?: unknown }).__wbCov = {
      kind: "ply", skelCov: +audit.skelCov.toFixed(4), pixCov: +audit.pixCov.toFixed(4),
      availableCov: +audit.availableCov.toFixed(4), map: audit.map,
      silPx: audit.silPx, dotPx: +audit.dotPx.toFixed(2), drawnPts: audit.drawnPts,
    };
    return audit;
  }

  /**
   * 写实填充是否已填满（供上层「填满色彩再进纹理」门控用）。
   * @param timeoutMs 超时放行上限（绝不卡死加载）
   */
  async waitFillDone(timeoutMs = 8000): Promise<boolean> {
    const t0 = performance.now();
    for (;;) {
      if (this.disposed) return false;
      // ★ P0-1（2026-09-29）：收敛判定改用「解析域内已见专账」——revealed 含绝对序号
      //   在 parsed 之外的剪影点，慢网/缓存命中下会提前假收敛（泵误退 + 100% 假报），
      //   parsed 后续增长反而永远追不上 ⇒ 本超时每次烧满。
      if (!this.releasing && this.seenInParsed >= this.parsed && this.edgeCursor >= this.edgeLen) return true;
      if (performance.now() - t0 > timeoutMs) {
        // ★ 2026-09-29：超时放行必须留痕——两台机器实测「覆盖完成」都精确等于
        //   下载完成+8.00s，即本超时**每次被烧满** ⇒ 条件从未成立（幽灵间隔的来源）。
        console.warn(`[skeleton] waitFillDone 超时放行：seenInParsed=${this.seenInParsed} revealed=${this.revealed} `
            + `parsed=${this.parsed} edgeCursor=${this.edgeCursor}/${this.edgeLen} releasing=${this.releasing}`);
        return false;
      }
      await new Promise((r) => { setTimeout(r, 100); });
    }
  }

  /** ★ 填充泵状态快照（09-29 幽灵间隔排查用；覆盖率日志会带上它） */
  get fillStats(): {
    revealed: number; parsed: number; seenInParsed: number;
    releasing: boolean; edgeCursor: number; edgeLen: number;
  } {
    return {
      revealed: this.revealed, parsed: this.parsed, seenInParsed: this.seenInParsed,
      releasing: this.releasing, edgeCursor: this.edgeCursor, edgeLen: this.edgeLen,
    };
  }

  /** 覆盖率闭环定标（薄膜 / 填充共用；cov = 目标覆盖率） */
  private calibrateFilmCoverage(covTarget: number = FILM_TARGET_COV): void {
    if (this.disposed || this.fading || this.revealed <= 0) return;
    const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 720;
    // 优先用**实测轮廓面积**（measureCoverage 写入）；无实测时退回经验估值
    const silPx = this.measuredSilPx > 0
      ? this.measuredSilPx
      : Math.max(1, FILM_FRAME_FILL * vw * vh);
    const density = this.revealed / silPx;                   // 点 / 像素
    const cov = Math.min(0.92, Math.max(0.05, covTarget));
    const px = Math.sqrt((-4 * Math.log(1 - cov)) / (Math.PI * Math.max(density, 1e-6)));
    const target = Math.min(dotTuning.maxPx, Math.max(FILM_MIN_PX, px));
    structSharedUniforms.uMaxPtPx.value = target;
    structSharedUniforms.uMinPtPx.value = Math.max(dotTuning.minPx, Math.min(FILM_MIN_PX, target));
    // ★ 纹理层：在"密度收细"的基础上再收一档（×0.75）→ 本层有可见 delta（表面纹理浮现），
    //   且方向正确（越到后面越细），与用户「颗粒感要全程可见」一致。
    if (this.textureK < 1) {
      structSharedUniforms.uMaxPtPx.value = Math.max(
        dotTuning.minPx,
        structSharedUniforms.uMaxPtPx.value * (1 - TEXTURE_FINE * (1 - this.textureK)),
      );
    }
  }

  /**
   * 交叉淡化退场：splat 淡入 + 骨架让位退场（无缝衔接，默认 2200ms），完成后自行移除并 dispose。
   * @param splat 已就绪的 SplatMesh（其 opacity 由本方法接管；调用方无需再设置）
   */
  fadeOutAndDispose(splat: { opacity: number }, durationMs = 2200): void {
    if (this.disposed || this.fading) return;
    this.fading = true;
    fadeOutPoints(this.points, splat, durationMs, () => this.disposed, () => this.disposeNow());
  }

  /** 立即移除并释放（错误路径 / 模型切换用） */
  disposeNow(): void {
    if (this.disposed) return;
    this.disposed = true;
    unregisterDotRefresher(this);
    this.points.parent?.remove(this.points);
    this.points.geometry.dispose();
    (this.points.material as THREE.Material).dispose();
  }
}

/**
 * SPZ 骨架解析器（块状布局，2026-09-24 压缩格式突破之一）：
 * SPZ v2 = gzip 全文件压缩 + 25B 头（magic/version/num/shDegree/fractionalBits）+
 * 顺序数据块 positions(num×9B 24-bit 定点) → alphas(num) → colors(num×3) → scales → …。
 * 坐标块在最前 → 流式解压后**真实坐标先到先渲染**，颜色块到齐升级彩色——
 * 全部是从原文件解出的真实数据（已在 butterfly.spz 实测验证：point0=(-0.665,-0.652,0.131)）。
 */
export class SpzSkeleton implements SkeletonLike {
  readonly points: THREE.Points;
  private readonly posArr: Float32Array;
  private readonly colArr: Float32Array;
  private readonly num: number;
  private readonly fb: number;
  private readonly bbox = new THREE.Box3();
  private parsed = 0;
  private colorsReady = false;
  private lastFlush = 0;
  private disposed = false;
  private fading = false;
  /** ★ 密集域包围盒缓存（离群点鲁棒）；denseAt=上次计算时的解析点数（增长 ≥10% 才重算） */
  private denseBbox = new THREE.Box3();
  private denseAt = -1;
  /** ★ 点径定标态：baseDiag=定标用密集盒对角线，calibrated=已定标（调参后可重算） */
  private baseDiag = 0;
  private calibrated = false;
  /**
   * ★★ 密度上限（P1-4，2026-09-30 对齐 PLY/SOG 口径）：
   *   SPZ 骨架按真实坐标点云顺序上屏（idxArr=null，不做体素去重），大模型时已解析点数
   *   远超屏幕分辨率 ⇒ 全画 = 像素饱和糊成「白面」（PLY 自 09-27 场景76M 起就有这道
   *   截断防护，SPZ 独缺）。此值 = 实际允许上屏的点数上限，由 measureCoverage 按实测
   *   轮廓面积经 drawCapFor() 定标；0 = 尚未定标 ⇒ flush 退化为全量（同修复前行为）。
   *   ★ 必须【定标 + 截断】两条都接上：只声明字段不接线即死字段（TS 未使用红线）。
   */
  private drawCap = 0;

  constructor(num: number, fractionalBits: number) {
    this.num = num;
    this.fb = fractionalBits;
    this.posArr = new Float32Array(Math.max(1, num) * 3);
    this.colArr = new Float32Array(Math.max(1, num) * 3);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(this.colArr, 3));
    geom.setDrawRange(0, 0);
    // ★ 补齐统一管线（2026-09-25）：屏幕空间双钳制着色器——SPZ 小坐标系模型
    //   定标去地板后点径可能亚像素，uMinPtPx 下限兜底；aPtSize/aPtShade 缺席
    //   会让着色器 attribute 读 0（clamp 后恒 1.25px），必须先挂 attributes
    attachStructureAttrs(geom, Math.max(1, num));
    const dot = getDotTexture();
    const mat = new THREE.PointsMaterial({
      size: 0.026,
      vertexColors: false,          // colors 块到齐后切换彩色
      color: DUST_COLOR,            // ★ 坐标期 = 第二层微尘：中性灰（2026-09-26 原 0x6ea8ff 蓝调偏离「无色剪影」规格）
      sizeAttenuation: true,
      transparent: true,
      opacity: DUST_OPACITY,
      depthWrite: false,
      ...(dot ? { map: dot } : {}),
    });
    patchStructureMaterial(mat);
    this.points = new THREE.Points(geom, mat);
    this.points.frustumCulled = false;
    registerDotRefresher(this);
  }

  get parsedCount(): number { return this.parsed; }
  get totalCount(): number { return this.num; }
  get isDisposed(): boolean { return this.disposed; }
  getBBox(): THREE.Box3 { return this.bbox; }

  /**
   * ★★ 统一轮廓标准测量（全格式共用 `auditOutlineCoverage`，2026-09-27）：
   *   SPZ 骨架是**密集序真实坐标点云**（idxArr = null），点径用世界尺寸换算成屏幕像素，
   *   与 PLY 用同一口径——这样两种格式的「骨架完整度 / 像素覆盖」可直接横向对比。
   */
  measureCoverage(vp: { camera: THREE.Camera; width: number; height: number }): OutlineAudit | null {
    if (this.disposed || this.parsed <= 0 || this.bbox.isEmpty()) return null;
    // ★ 点径屏幕像素用**精确透视换算 + 屏幕钳制**（与 PLY 同口径；此前用对角线估算 → 高估一倍）
    const worldSize = (this.points.material as THREE.PointsMaterial).size;
    const worldPos = this.points.getWorldPosition(new THREE.Vector3());
    const dotPx = screenDotPxFor(
      worldSize, vp, worldPos,
      structSharedUniforms.uMinPtPx.value, structSharedUniforms.uMaxPtPx.value,
    );
    const audit = auditOutlineCoverage({
      points: this.points, posArr: this.posArr, count: this.parsed, idxArr: null, vp, dotPx, drawCap: 0,
      availableCount: this.num,
    });
    if (audit) {
      // ★★ P1-4 密度锚定标（与 PointCloudSkeleton.measureCoverage 同口径）：
      //   必须【单调 max】保序——上限收紧会让画出点变少、测得轮廓变小、上限更紧，
      //   PLY 侧踩过的「反馈死循环」不得在 SPZ 重演；填充期轮廓只随铺开增长 ⇒ max 物理正确。
      this.drawCap = Math.max(this.drawCap, drawCapFor(audit.silPx));
      this.flush();                       // 定标后立即按新上限重画
      (window as unknown as { __wbCov?: unknown }).__wbCov = {
        kind: 'spz', skelCov: +audit.skelCov.toFixed(4), pixCov: +audit.pixCov.toFixed(4),
        silPx: audit.silPx, dotPx: +audit.dotPx.toFixed(2), drawnPts: audit.drawnPts,
      };
    }
    return audit;
  }

  /** ★ 点径落地（与 PointCloudSkeleton 同源口径）：定标 × 增益 */
  refreshDotSize(): void {
    if (this.disposed) return;
    if (!this.calibrated && !this.bbox.isEmpty()) {
      this.baseDiag = this.getDenseBBox().getSize(new THREE.Vector3()).length();
      this.calibrated = true;
    }
    if (!this.calibrated) return;
    (this.points.material as THREE.PointsMaterial).size =
      calibrateSkeletonPointSize(this.baseDiag) * dotTuning.gain;
  }

  /** ★ 密集域包围盒（离群 floaters 鲁棒）：取景/机位校验/点径定标专用 */
  getDenseBBox(): THREE.Box3 {
    if (this.parsed >= 8 && (this.denseAt < 0 || this.parsed >= this.denseAt * 1.1)) {
      if (computeDenseBBox((k, out) => {
        out[0] = this.posArr[k * 3];
        out[1] = this.posArr[k * 3 + 1];
        out[2] = this.posArr[k * 3 + 2];
      }, this.parsed, denseBBoxWork)) {
        this.denseBbox.copy(denseBBoxWork);
        this.denseAt = this.parsed;
      }
    }
    return this.denseBbox.isEmpty() ? this.bbox : this.denseBbox;
  }

  /** 喂入【已 gunzip 解压】的字节（内部按 SPZ 块边界解析；可整段重复喂） */
  pushDecompressed(dec: Uint8Array): void {
    if (this.disposed || this.fading) return;
    const before = this.parsed;
    const posEnd = 25 + this.num * 9;
    // ── positions 块：24-bit 有符号定点（小端），实值 = int24 / 2^fractionalBits ──
    const avail = Math.min(dec.length, posEnd) - 25;
    const pCount = Math.max(0, Math.floor(avail / 9));
    const scale = 1 / (1 << this.fb);
    for (let i = this.parsed; i < pCount; i++) {
      const o = 25 + i * 9;
      for (let k = 0; k < 3; k++) {
        let v = dec[o + k * 3] | (dec[o + k * 3 + 1] << 8) | (dec[o + k * 3 + 2] << 16);
        if (v >= 0x800000) v -= 0x1000000;
        this.posArr[i * 3 + k] = v * scale;
      }
      if (Number.isFinite(this.posArr[i * 3]) && Number.isFinite(this.posArr[i * 3 + 2])) {
        this.bbox.expandByPoint(bboxTmp.set(this.posArr[i * 3], this.posArr[i * 3 + 1], this.posArr[i * 3 + 2]));
      }
    }
    // ★ P0-4（2026-09-29 审计）：单调化——缓存命中路径已置 parsed=num（全量），
    //   此处无条件覆盖 `parsed = pCount` 会把计数**回退**到解压早期小值 ⇒
    //   setDrawRange 回退 =「全轮廓闪现 → 塌缩 → 重新长出」。取 max 保单调。
    this.parsed = Math.max(this.parsed, pCount);
    // ── colors 块（alpha 块之后，u8 sRGB）──
    const colorStart = posEnd + this.num;
    if (!this.colorsReady && dec.length >= colorStart + this.num * 3) {
      for (let i = 0; i < this.num; i++) {
        this.colArr[i * 3] = dec[colorStart + i * 3] / 255;
        this.colArr[i * 3 + 1] = dec[colorStart + i * 3 + 1] / 255;
        this.colArr[i * 3 + 2] = dec[colorStart + i * 3 + 2] / 255;
      }
      this.colorsReady = true;
      const mat = this.points.material as THREE.PointsMaterial;
      mat.vertexColors = true;
      mat.color.set(0xffffff);
      mat.needsUpdate = true;
      this.flush();
    }
    // 节流刷新 + 首次上屏定标点尺寸
    const now = performance.now();
    if (this.parsed > before && now - this.lastFlush > 160) {
      this.lastFlush = now;
      this.flush();
      // ★ 首次上屏定标（走 refreshDotSize 同一出口，保证调参与自动定标口径一致）
      if (before === 0 && !this.bbox.isEmpty()) this.refreshDotSize();
    }
  }

  /** 下载结束后的最终刷新 */
  finalize(): void {
    if (this.disposed) return;
    this.flush();
    this.refreshDotSize();
  }

  /**
   * ★ 剪影导出（缓存写盘用）：positions 块解压完成（parsed === num）后调用。
   * SPZ 骨架上屏的是**真实坐标点云**（无体素去重/无双层结构样式），故只导出位置+bbox。
   */
  exportSilhouette(): { pos: Float32Array; n: number; mn: number[]; mx: number[] } | null {
    if (this.disposed || this.parsed <= 0 || this.bbox.isEmpty()) return null;
    const n = Math.min(this.parsed, this.num);
    const pos = new Float32Array(n * 3);
    pos.set(this.posArr.subarray(0, n * 3));
    return {
      pos, n,
      mn: [this.bbox.min.x, this.bbox.min.y, this.bbox.min.z],
      mx: [this.bbox.max.x, this.bbox.max.y, this.bbox.max.z],
    };
  }

  /**
   * ★ 剪影回填（缓存命中路径）：把缓存位置直接写回缓冲并一次性上屏，
   * 跳过「下载 + gunzip 到 positions 块结束」的等待（真实坐标点云因此**触发即显**）。
   * 注意：解压仍会在后台继续（colors 块与整包 SplatMesh 构建都需要），
   * `pushDecompressed` 随后写入的同位坐标是同值幂等，不会造成跳变。
   */
  importSilhouette(pos: Float32Array, n: number): number {
    if (this.disposed || this.fading) return 0;
    const m = Math.min(n, this.num, Math.floor(pos.length / 3));
    if (m <= 0) return 0;
    this.posArr.set(pos.subarray(0, m * 3));
    this.parsed = m;
    for (let i = 0; i < m; i += 1) {
      const x = this.posArr[i * 3];
      const y = this.posArr[i * 3 + 1];
      const z = this.posArr[i * 3 + 2];
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        this.bbox.expandByPoint(bboxTmp.set(x, y, z));
      }
    }
    this.flush();
    this.refreshDotSize();
    return m;
  }

  private flush(): void {
    const geom = this.points.geometry;
    (geom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    const colAttr = geom.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (colAttr) colAttr.needsUpdate = true;
    // ★★ P1-4 密度截断（见 drawCap 字段注释）：此前无条件 `setDrawRange(0, parsed)`
    //   画出**全部**已解析点 ⇒ 大模型 SPZ 糊白面。drawCap=0（未定标）退化为原行为，零破坏。
    const drawCount = this.drawCap > 0 ? Math.min(this.drawCap, this.parsed) : this.parsed;
    geom.setDrawRange(0, drawCount);
  }

  fadeOutAndDispose(splat: { opacity: number }, durationMs = 2200): void {
    if (this.disposed || this.fading) return;
    this.fading = true;
    fadeOutPoints(this.points, splat, durationMs, () => this.disposed, () => this.disposeNow());
  }

  disposeNow(): void {
    if (this.disposed) return;
    this.disposed = true;
    unregisterDotRefresher(this);
    this.points.parent?.remove(this.points);
    this.points.geometry.dispose();
    (this.points.material as THREE.Material).dispose();
  }
}

/** 渐进加载选项 */
export interface ProgressiveLoadOptions {
  /** 下载进度 0~100（下载阶段） */
  onProgress?: (percent: number) => void;
  /** 骨架创建（调用方负责 add 到场景并应用 modelTransform）；骨架退场完成后回调 null */
  onSkeleton?: (skeleton: SkeletonLike | null) => void;
  /** 阶段日志（页面日志面板直通）：剪影上屏/采样不可用等关键节点 */
  onStage?: (msg: string) => void;
  /**
   * ★ 第四层「色彩高斯填充」水位广播（PLY/SPLAT/SPZ）：每档 numSplats 变化时回调。
   * HUD 计数必须用它——`packed.getNumSplats()` 会被 Spark 排序器回写污染
   * （实测 89.7万→139.1万→倒退 89.7万 乱跳），与 SOG 路径同一口径。
   */
  onWatermark?: (n: number) => void;
  /** Spark fileType（.splat 必传 SPLAT；PLY 可省略让 Spark 自识别） */
  fileType?: unknown;
  /** 运行时 LoD（WebWorker tiny-lod 建树，后台不阻塞渲染） */
  lod?: boolean;
  /** 骨架启用的最小文件体积（字节）；content-length 小于它走直载不建骨架。默认 10MB */
  minSkeletonBytes?: number;
  /**
   * ★ 渐进模式（2026-09-24 用户定稿两档，demo 页可切换）：
   * - true（默认）「先轮廓骨架」：Range 采样期 hold 顺序流显示，全模型剪影独立呈现后
   *   再开始写实充实（3.5s 超时保护强制放行，防 Range 异常卡死写实）；
   * - false「直接渐进写实」：跳过 Range 采样，纯顺序流一点点显现（从文件头长到文件尾）。
   */
  outlineFirst?: boolean;
  /**
   * ★★ 视口提供者（2026-09-27「真达标」）：返回当前相机 + 画布尺寸，用于**真实屏幕投影
   *   覆盖率测量**（`PointCloudSkeleton.measureCoverage`）。
   *   不传 = 退回解析估算（会低估覆盖率，门控不可信）——生产查看器应传。
   */
  getViewport?: () => { camera: THREE.Camera; width: number; height: number } | null;
  /**
   * ★ 中止信号（2026-09-24「切换即消掉」定稿）：切换模型时调用方 abort 上一轮加载——
   * 下载流立刻断开、解码/打包循环在批次边界抛 AbortError 停止、中间缓冲随调用栈释放。
   * 未传则行为不变（编辑器等长生命周期调用方零破坏）。
   */
  signal?: AbortSignal;
  /**
   * ★★ iframe 四层预览模式（2026-09-29，与 Showcase iframe 引擎协作）：
   * - true：剪影→薄膜→写实填充→纹理浮现 前三层跑完后**保留粒子骨架不淡出、不建最终
   *   SplatMesh**（最终模型由 viewer26 引擎独立渲染），由调用方在 iframe 首帧
   *   （viewer:first-frame）时交叉淡出交棒。与 Spark 同内核同编排，仅末段收口不同。
   * - undefined/false：走原第四层（色彩高斯填充 + 交叉淡化）并构建最终 SplatMesh，
   *   供 Spark 等自带渲染能力的引擎使用。
   */
  previewOnly?: boolean;
}

/** abort 检查：已中止则抛 AbortError（调用方 catch 负责清理骨架/泼溅） */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('加载已中止（切换模型）', 'AbortError');
}

/** 渐进加载结果 */
export interface ProgressiveLoadResult {
  /** previewOnly 模式返回 null（不建最终 SplatMesh，骨架由调用方持有交棒） */
  model: SplatMeshLike | null;
  /** 骨架是否参与过本次加载（false = 体积小/布局解析失败，走整包） */
  skeletonUsed: boolean;
}

/** Spark SplatMesh 的最小结构面（避免 utils 层直接依赖 @sparkjsdev/spark 类型） */
export interface SplatMeshLike {
  initialized: Promise<unknown>;
  opacity: number;
}

/** 懒取 Spark 模块（避免 utils 层顶层 import 造成循环依赖） */
let sparkModule: { SplatMesh: new (o: never) => SplatMeshLike; SplatFileType: Record<string, unknown> } | null = null;
export async function getSpark(): Promise<{ SplatMesh: new (o: never) => SplatMeshLike; SplatFileType: Record<string, unknown> }> {
  if (!sparkModule) {
    sparkModule = (await import('@sparkjsdev/spark')) as unknown as { SplatMesh: new (o: never) => SplatMeshLike; SplatFileType: Record<string, unknown> };
  }
  return sparkModule;
}

/**
 * ★ SPZ 渐进加载（压缩格式突破之一，2026-09-24）：
 * SPZ 是 gzip 全文件压缩 —— 浏览器 DecompressionStream 可**边下边解压**，
 * 而 SPZ 布局把 positions 块放在最前 → 真实坐标毫秒级上屏，colors 块到齐变彩色。
 * 单一遍读网络流：原始压缩字节照收（供 SplatMesh 整包解析），同时喂给解压器出骨架。
 */
/**
 * ★ 屏幕点径上限缓动：把 uMaxPtPx 在 ms 内收到 ratio 倍（SPZ 第三层「纹理浮现」用）。
 *   与 PointCloudSkeleton.startTexturePhase 同语义，但 SpzSkeleton 无收细通道，故在此实现。
 */
async function easeDotPx(ratio: number, ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  const from = structSharedUniforms.uMaxPtPx.value;
  const to = Math.max(dotTuning.minPx, from * ratio);
  const t0 = performance.now();
  // ★ 用定时器而非 rAF（2026-09-27 回归修复）：无头/后台标签页 rAF 被节流 →
  //   缓动永不推进 → 整条加载管线卡死（实测蝴蝶日志停在 0.64s、再无"泼溅接管"，
  //   silMs 从 0.7s 涨到 6.7s）。定时器驱动 + 可中断，任何环境下都会推进到终值。
  const STEP = 60;
  for (;;) {
    if (signal?.aborted) break;
    const k = Math.min(1, (performance.now() - t0) / ms);
    structSharedUniforms.uMaxPtPx.value = from + (to - from) * k;
    if (k >= 1) break;
    await new Promise((r) => { setTimeout(r, Math.min(STEP, ms * (1 - k))); });
  }
  structSharedUniforms.uMaxPtPx.value = to;
}

async function loadSpzProgressive(url: string, opts: ProgressiveLoadOptions): Promise<ProgressiveLoadResult> {
  if (typeof (globalThis as unknown as { DecompressionStream?: unknown }).DecompressionStream === 'undefined') {
    throw new Error('浏览器不支持 DecompressionStream（需 Chrome 80+ / Safari 16.4+ / Firefox 113+）');
  }
  const resp = await fetch(url, { signal: opts.signal });
  if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
  const total = Number(resp.headers.get('content-length') || 0);
  // ★ 第二层上屏计时基准（统一探针 __silMs 口径）
  const tSpz = performance.now();
  silProbeReset();   // ★ 每轮加载重置探针（防上一轮 writeMs/bytes 残留被误读，见 silProbeReset）

  const rawChunks: Uint8Array[] = [];
  let rawReceived = 0;
  // 解压缓冲（只需到 colors 块结束；其后解压字节对骨架无用，直接丢弃）
  let buf = new Uint8Array(1 << 20);
  let bufLen = 0;
  let skeleton: SpzSkeleton | null = null;
  let buffering = true;
  let headerOk = false;
  let num = 0;
  let fb = 0;
  let colorEnd = Number.MAX_SAFE_INTEGER;
  /** ★ 剪影缓存句柄（header 解析时确定；finalize 时用于落盘 + 探针） */
  let spzSilKey = '';
  let spzReadMs = 0;
  let spzHit = false;

  // ★★ 死锁逃生信号（2026-10-12）：buffering 翻转（骨架数据齐/头无效）时 resolve。
  //   背景：netReader 的 `await gzWriter.write(v)` 挂起期间若 pump 因 buffering=false 退场，
  //   未决的 write 永远无人消费（TransformStream 背压死锁）→ 加载超时、骨架尘点永留屏幕
  //   （Forge 5.9MB 实测必现，蝴蝶小文件纯靠时序运气）。write 与本信号竞速即可逃生。
  let signalBufferingDone: () => void = () => {};
  const bufferingDone = new Promise<void>((resolve) => { signalBufferingDone = resolve; });
  const stopBuffering = () => {
    if (!buffering) return;
    buffering = false;
    signalBufferingDone();
  };

  const handleDec = (chunk: Uint8Array) => {
    if (!buffering) return;
    if (bufLen + chunk.length > buf.length) {
      let cap = buf.length * 2;
      while (cap < bufLen + chunk.length) cap *= 2;
      const nb = new Uint8Array(cap);
      nb.set(buf.subarray(0, bufLen));
      buf = nb;
    }
    buf.set(chunk, bufLen);
    bufLen += chunk.length;

    if (!headerOk) {
      if (bufLen < 25) return;
      const magic = buf[0] | (buf[1] << 8) | (buf[2] << 16) | (buf[3] << 24);
      if (magic !== 0x5053474e) {   // "NGSP" little-endian —— 非 SPZ v2 → 整包回退
        stopBuffering();
        return;
      }
      num = buf[8] | (buf[9] << 8) | (buf[10] << 16) | (buf[11] << 24);
      fb = buf[13];
      if (num <= 0) { stopBuffering(); return; }
      colorEnd = 25 + num * 9 + num + num * 3;
      headerOk = true;
      skeleton = new SpzSkeleton(num, fb);
      opts.onSkeleton?.(skeleton);
      // ★★ 剪影缓存（2026-09-26 闭环）：命中则**位置立即可见**，不必等 gunzip 解到
      //   positions 块结束（1M 点 ≈ 9MB 解压产物）。解压照常继续（colors 块与整包
      //   SplatMesh 构建都要用），随后写入的同位坐标是同值幂等 → 无跳变。
      const skRef = skeleton;
      spzSilKey = silKeyOf(url, num, total);
      const tr0 = performance.now();
      void getSilCache(spzSilKey).then((cached) => {
        spzReadMs = +(performance.now() - tr0).toFixed(0);
        if (!cached || cached.n <= 0 || skRef.isDisposed) {
          silProbe({ kind: 'spz', src: url, key: spzSilKey, hit: false, n: null, readMs: spzReadMs });
          return;
        }
        // ★ 解压已先行填过位置（本地极快时可能已发生）→ 真实坐标优先，不再回填量化值
        if (skRef.parsedCount > 0) return;
        const rv0 = performance.now();
        const wrote = skRef.importSilhouette(dequantizeAll(cached.pos, cached.n, cached.mn, cached.mx), cached.n);
        if (wrote > 0) {
          spzHit = true;
          (window as unknown as { __silMs?: number }).__silMs = performance.now() - tSpz;
          opts.onStage?.(`⚡ 轮廓缓存命中：${(wrote / 10000).toFixed(1)} 万点真实坐标点云触发即显`);
          silProbe({
            kind: 'spz', src: url, key: spzSilKey, hit: true, n: wrote,
            readMs: spzReadMs, revealMs: +(performance.now() - rv0).toFixed(0), bytes: cached.pos.byteLength,
          });
        }
      });
      return;
    }
    skeleton!.pushDecompressed(buf.subarray(0, bufLen));
    if (bufLen >= colorEnd) stopBuffering();   // 骨架所需数据齐 → 停止解压消费（并解救未决 write）
  };

  const ds = new DecompressionStream('gzip');
  const gzWriter = ds.writable.getWriter();
  const gzReader = (ds.readable as ReadableStream<Uint8Array>).getReader();
  let writerClosed = false;
  const pump = (async () => {
    for (;;) {
      const { value, done } = await gzReader.read();
      if (done) break;
      if (value) handleDec(value);
      if (!buffering) break;
    }
  })().catch((e) => {
    // ★ 观测性（2026-10-12）：pump 异常 = gzReader 无人消费 ⇒ 未决 write 背压挂起 ⇒
    //   netReader 循环卡死。落一条错误便于归因（不阻断主流程，最终由超时守卫兜底）。
    console.error('[SPZ] 解压泵异常（后续 write 将背压挂起）:', e);
    throw e;
  });

  const netReader = resp.body.getReader();
  for (;;) {
    throwIfAborted(opts.signal);
    const { done, value } = await netReader.read();
    if (value) {
      rawChunks.push(value);
      rawReceived += value.length;
      if (total > 0) opts.onProgress?.(Math.round((rawReceived / total) * 100));
      if (buffering) {
        // ★ 死锁修复（2026-10-12）：write 与 bufferingDone 竞速 —— 若等待期间骨架数据齐
        //   （buffering 翻转、pump 退场），未决 write 将永远无人消费，必须立即逃生，
        //   让循环推进到下方 close() 分支。write 的浮动 rejection 已被捕获吞掉。
        await Promise.race([gzWriter.write(value).catch(() => {}), bufferingDone]);
      }
    }
    if (done) break;
    if (!buffering && !writerClosed) {
      writerClosed = true;
      gzWriter.close().catch(() => { /* 骨架数据已齐，提前结束解压 */ });
    }
  }
  if (!writerClosed) {
    writerClosed = true;
    try { await gzWriter.close(); } catch { /* ignore */ }
  }
  await pump.catch(() => { /* 解压中断不影响整包加载 */ });
  const sk = skeleton as SpzSkeleton | null;   // TS 闭包窄化规避：骨架在 handleDec 闭包内创建
  sk?.finalize();
  if (sk) (window as unknown as { __silMs?: number }).__silMs = performance.now() - tSpz;
  // ★★ 第一层「轮廓先行」独占（2026-09-27 补齐 SPZ 缺口）：
  //   实测蝴蝶日志 = 解压完 1.82s 直接「泼溅接管」，全程没有「轮廓独占」「写实充实」阶段
  //   ——SPZ 是四条渐进路径里唯一没接轮廓先行的，用户看到的就是"轮廓没完整就开始写实"。
  //   解压结束 = 骨架已是**完整轮廓**（SPZ 的 positions 块在最前，真实坐标点云）；
  //   此后独占一段时间，让完整轮廓被看见，再交棒第四层。
  // ★ 阶段说明（2026-09-27）：SPZ 此前「解压完直接泼溅」，用户看到"轮廓没完整就开始写实"。
  //   此行同时是"门控是否被跳过"的判据（无点/已中止/无视口 三种跳过原因一眼可见）。
  if (sk && sk.parsedCount > 0) {
    opts.onStage?.(`⚡ SPZ 骨架就绪：${(sk.parsedCount / 10000).toFixed(1)} 万点（${opts.getViewport ? '视口已接' : '无视口→不做覆盖率实测'}）`);
  }
  if (sk && sk.parsedCount > 0 && !opts.signal?.aborted) {
    const spd = Math.max(0.1, getProgressiveSpeed());
    const wait = Math.round(SPZ_OUTLINE_HOLD_MS / spd) - (performance.now() - tSpz);
    opts.onStage?.(`⚡ 轮廓剪影 ${(sk.parsedCount / 10000).toFixed(1)} 万点已上屏（完整轮廓独占 ${Math.max(0, wait / 1000).toFixed(1)}s）`);
    // ★ 分段等待 + 全程可中断（2026-09-27 复位，与 PLY 轮廓先行同语义）：L1 完整轮廓是
    //   独立可感知的层，独占期 = L1 在屏展示而非空白 idle；切换模型时 120ms 分段轮询
    //   abort 立刻交棒，绝不白等。
    const deadline = performance.now() + Math.max(0, wait);
    while (performance.now() < deadline) {
      if (opts.signal?.aborted) break;
      await new Promise((r) => { setTimeout(r, Math.min(120, deadline - performance.now())); });
    }
    if (opts.signal?.aborted) {
      sk.disposeNow();
      throw new DOMException('加载已中止（切换模型）', 'AbortError');
    }
    // ★★ 统一轮廓标准门控（2026-09-27，与 PLY 同一判据）：用真实投影测「骨架完整度」，
    //   ≥80% 才算"轮廓完整体现"；SPZ 的点是解压出的全量真实坐标，无更多点可补 →
    //   不足时如实上报（不谎称达标，也不引入放大点径凑数字的错误方向）。
    const vp = opts.getViewport?.() ?? null;
    if (vp) {
      const a = sk.measureCoverage(vp);
      if (a) {
        opts.onStage?.(a.skelCov >= Math.min(FILL_MIN_SKEL_COV, a.availableCov)
          ? `✅ 轮廓骨架完整（实测完整度 ${(a.skelCov * 100).toFixed(1)}% ≥ ${(FILL_MIN_SKEL_COV * 100).toFixed(0)}% · 像素覆盖 ${(a.pixCov * 100).toFixed(1)}% 保持颗粒）`
          : `⚠️ 轮廓骨架完整度 ${(a.skelCov * 100).toFixed(1)}% < ${(FILL_MIN_SKEL_COV * 100).toFixed(0)}%（SPZ 点数已全量上屏，无更多点可补 · 像素覆盖 ${(a.pixCov * 100).toFixed(1)}%）`);
      }
    }
    // ★ 第三层「纹理浮现」：泼溅接管前把颗粒收细一档（与 PLY/SOG 同一语义，
    //   观感 = 彩色微尘 → 颗粒收细 → 表面纹理浮现 → 真高斯接续）
    const texMs = Math.round(SPZ_TEXTURE_MS / spd);
    opts.onStage?.(`🎨 纹理浮现：颗粒收细（${(texMs / 1000).toFixed(1)}s）…`);
    await easeDotPx(SPZ_TEXTURE_FINE, texMs, opts.signal);
    opts.onStage?.('✅ 纹理完成 → 真高斯泼溅接续');
  }
  if (opts.signal?.aborted) {
    sk?.disposeNow();
    throw new DOMException('加载已中止（切换模型）', 'AbortError');
  }
  // ★ 首次算出 → 量化落盘（二次加载「触发即显」的唯一来源；命中路径无需重写）
  if (sk && !spzHit && spzSilKey) {
    const exp = sk.exportSilhouette();
    if (exp) {
      const q = quantizePos(exp.pos, null, exp.n, exp.mn, exp.mx);
      const tW = performance.now();
      void putSilCache(spzSilKey, { pos: q, n: exp.n, mn: exp.mn, mx: exp.mx }).then((bytes) => silProbe({
        kind: 'spz', src: url, key: spzSilKey, hit: false, n: exp.n,
        readMs: spzReadMs, writeMs: +(performance.now() - tW).toFixed(0), bytes,
      }));
    }
  }

  // ── SplatMesh 构建（原始 .spz 压缩字节整包解析；骨架交叉淡化退场）──
  const spark = await getSpark();
  const allBytes = concatU8All(rawChunks);
  const splat = new spark.SplatMesh({
    fileBytes: allBytes.buffer,
    fileType: spark.SplatFileType.SPZ,
  } as never) as SplatMeshLike;
  await splat.initialized;
  // ── ★★ 第四层：色彩高斯填充（2026-09-26 四层管线对齐，与 PLY/SOG 同款）──
  if (sk) {
    const total = (splat as unknown as { packedSplats?: { getNumSplats?: () => number } })
      .packedSplats?.getNumSplats?.() ?? 0;
    if (total > 0 && startColorRamp(splat, sk, total, opts)) {
      opts.onSkeleton?.(null);
    } else {
      sk.fadeOutAndDispose(splat);
      opts.onSkeleton?.(null);
    }
  }
  return { model: splat, skeletonUsed: !!sk };
}

/**
 * ★ 第二层「微尘剪影」采样参数（2026-09-26 定稿：密度对齐「细密均匀微尘」观感基准）
 *
 * 观感基准（用户 2026-09-26 定稿）= 蝴蝶剪影：极高密度、空间绝对均匀、中性无色彩，
 * 轮廓靠密度与均匀度读出，而不是靠颜色或粗细。
 *
 * - 24 窗均布 Range 采样，目标 **25% 总点数**（上限 **100 万**）。
 *   历史：0.12/50 万（2026-09-24 五轮）在 150 万点模型上只有 18 万点，读作「稀疏星点」；
 *   且与 SOG 路径剪影预算（`min(skCount, 1e6)` = 最高 100 万）**口径不一致** ——
 *   同一条管线两条路径观感不同。现统一到 100 万上限。
 * - 单窗上限 **4MB**（24 窗 ≈ 96MB 最坏一次性采样）：**字节预算才是密度的真上限**，
 *   点数比例只是意图；加倍预算换来约 2× 实际密度（大 stride 场景尤其明显）。
 *   代价只在**首访**支付——剪影缓存（silhouetteCache）接管二次加载：0 网络、0 解码。
 *   首访带宽敏感时可下调本值（密度随之下降），见设计定稿 §2。
 */
/**
 * ★ 剪影采样窗口数（2026-09-27 三模型 ×3 次实测定稿：24 → 72）
 *   旧值 24 取的是「每段中位的一块连续字节」，而 PLY/SPLAT 的点在文件里是**空间有序**的
 *   ⇒ 一个窗口 = 一个空间团块 → 实测小猫薄膜 uniCV 1.08（成团）、真空洞 10（阈值 6），
 *   观感是"斑块"而不是"细密均匀微尘"。
 *   改为 72 个更小的窗口铺满全文件：总采样字节不变（winBytes = 总量/窗口数自动变小），
 *   空间覆盖显著变匀 —— 均匀度是颗粒感的前提（唯一达标的场景76M 正是洞 0 / uniCV 0.63）。
 */
/**
 * 采样窗口数（2026-09-27 三轮 ×2 模型实测定稿 72 → 192）：
 *   数据三角验证：小猫薄膜 4.7 万点 / 6.8 万轮廓像素（局部密度 0.7 点/像素）
 *   却只覆盖 11%、真空洞 12、uniCV 1.0 —— 只有"点塌缩成几个团块"能同时解释这三项
 *   （团内实心 → grain 低；团外空 → 洞多、覆盖低）。72 窗仍不够散（每窗仍是一段连续
 *   字节，而 PLY 点按空间有序存储 ⇒ 一窗 = 一团）。
 *   192 个更小的窗铺满全文件（总采样字节不变，winBytes 按窗口数自动变小），
 *   用"更多采样位置"换空间均匀 —— 均匀是颗粒感的前提。
 */
const OUTLINE_WINDOWS = 192;
/**
 * 剪影采样点数比例（**当前值 0.35**）
 *
 * ★ 历史沿革（保留论证链，防回退）：0.25 → 0.12（192 窗铺匀后追求颗粒暗隙：覆盖越连续 →
 *   颗粒纹理越弱，0.12 让点间重新留出暗隙、grain 回升）→ **0.35（当前）**。
 *
 * ★★ 与 SOG 路径的**口径差（2026-09-27 审计发现，待统一）**：
 *     本路径 = `min(count × OUTLINE_RATIO, 100万)`；SOG 路径 = `min(count, 100万)`。
 *     ⇒ **count < 286 万时两者目标差 1~2.86 倍**（本例 count=179.5 万：62.8 万 vs 100 万；
 *       两个格式的「微尘颗粒密度观感差异」即源于此）。只有 count > 286 万才都封顶 100 万而一致。
 *     ⇒ 统一必须走**覆盖率闭环**（PLY `calibrateFilmCoverage` / SOG `applyScreenDensityCap`
 *       + `filmCap`）而非采样比例 —— 「要颗粒感还是密度」是产品取舍，见体验层真源§五。
 *
 * ★ 改本值属**剪影语义变更**：必须同时把 `SIL_CACHE_VER` +1，否则命中旧密度缓存，
 *   实测表现＝「改了参数指标纹丝不动」（v6 之前已踩过两次，见 silhouetteCache 注释）。
 */
const OUTLINE_RATIO = 0.35;
const OUTLINE_MAX_POINTS = 1_000_000;
const OUTLINE_WINDOW_MAX = 4 * 1024 * 1024;
// ★ hold 剪影期点径放大系数已并入 SkeletonDotTuning.holdScale（默认 2.0 = 2026-09-25
//   西红柿首富浏览器实测定稿值）——旧常量 SILHOUETTE_HOLD_SIZE_SCALE 无人引用已删除，
//   调参真源只有 dotTuning 一份（禁止同物异名）。

/**
 * ★ 写实填充节奏（2026-09-25「观赏感」定稿）：剪影独占结束后，骨架点云的 reveal 上限
 * 按「parsed × min(1, elapsed/本值)」渐进放开——本地下载再快，填充全程也不少于本时长。
 * 此前 releaseHeld 每帧放 20 万点，193 万模型 ≈10 帧（0.17s）瞬间填满，用户实测
 * 「就一个阶段直接填充了」毫无过程感；真实网络慢时下载本身就是节奏（cap≥parsed 不拖慢）。
 */
export const WRITE_FILL_MS = 4000;

/**
 * ★ L1 薄膜渐显时长（ms，2026-09-27「层序定稿」）：轮廓缓存命中路径的剪影点按条纹
 *   交错序在本时长内**均匀渐显**——L1 是「逐渐均衡均匀渲染」的可感知阶段，
 *   不是瞬间白块 + 静止等待；显影完成**立即无缝交棒 L2**（release），全程无静止空白。
 *   Range 采样路径的渐显 = 24 窗到达节奏（天然渐进），无需本值。
 */
export const FILM_REVEAL_MS = 1600;

/**
 * ★ 轮廓先行（2026-09-24 第二次突破）：HTTP Range 稀疏采样。
 * 用户定稿语义：先「整个模型的骨架轮廓」，再「点云写实充实」——顺序下载只能让模型
 * 从文件头长到文件尾（写实期缺块、不协调）。本函数在骨架建立后立刻向文件均布 24 个
 * 窗口发 Range 请求（206），把每个窗口的点就地解出（真实坐标+真实颜色）→
 * 下载刚开始就是**全模型剪影**，随后顺序流在剪影上持续充实密度。
 * 服务器不支持 Range（非 206）/ 无 content-length / 任何异常 → 静默放弃（顺序流兜底）。
 * @returns 所有窗口全部落定后 resolve（无论成败）——轮廓先行模式以此作为释放顺序流显示的时机
 */
function startOutlineSampling(
  url: string,
  total: number,
  layout: PointLayout,
  skeleton: PointCloudSkeleton,
  signal?: AbortSignal,
): Promise<void> {
  const dataLen = total - layout.dataStart;
  if (dataLen < layout.stride * 4) return Promise.resolve();
  // ★ 剪影按【点数】定密度（2026-09-24 四轮「骨架没显示」实锤修复）：此前按字节定
  //   （24×192KB），大 stride 文件（435M PLY = 237B/点）只采到 1.9 万点（1%）——
  //   散布在巨大场景里根本看不见。五轮提至 12%（上限 50 万）+ 剪影提亮/大点径（观赏性），
  //   窗口字节随之自适应；本地毫秒级上屏，真实网络首窗也 <0.5s。
  const targetPoints = Math.min(Math.ceil(layout.count * OUTLINE_RATIO), OUTLINE_MAX_POINTS);
  const winBytes = Math.min(
    OUTLINE_WINDOW_MAX,
    Math.max(layout.stride, Math.ceil((targetPoints * layout.stride) / OUTLINE_WINDOWS)),
  );
  return (async () => {
    const jobs: Promise<void>[] = [];
    for (let w = 0; w < OUTLINE_WINDOWS; w += 1) {
      const segStart = layout.dataStart + Math.floor((dataLen * w) / OUTLINE_WINDOWS);
      const segEnd = layout.dataStart + Math.floor((dataLen * (w + 1)) / OUTLINE_WINDOWS);
      if (segEnd - segStart < layout.stride) continue;
      // 窗口取段中位（避免总读段首造成采样偏斜），起点对齐 stride
      let start = segStart + Math.floor((segEnd - segStart - winBytes) / 2);
      start = layout.dataStart + Math.ceil((start - layout.dataStart) / layout.stride) * layout.stride;
      const end = Math.min(start + winBytes - 1, segEnd - 1);
      if (end < start) continue;
      jobs.push((async () => {
        try {
          const resp = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal });
          if (resp.status !== 206 || resp.headers.get('content-encoding')) return;   // 不支持 Range / 透传压缩流 → 放弃该窗口
          if (signal?.aborted) return;
          const buf = new Uint8Array(await resp.arrayBuffer());
          if (signal?.aborted) return;
          const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
          // 窗口内逐点解析：绝对点序 = (文件偏移 - dataStart) / stride
          const first = Math.ceil((start - layout.dataStart) / layout.stride);
          for (let p = first; ; p += 1) {
            const rel = layout.dataStart + p * layout.stride - start;
            if (rel < 0 || rel + layout.stride > buf.byteLength) break;
            skeleton.pushSampleAt(p, dv, rel);
          }
          skeleton.finalize();   // 采样点立即上屏（内部只是 flush，非破坏性）
        } catch { /* 单窗口失败无碍整体 */ }
      })());
    }
    await Promise.all(jobs);
  })();
}

/**
 * 高斯点云渐进加载：流式下载 + 骨架先行 + SplatMesh 接管交叉淡化。
 * 适用格式（2026-09-24 突破后）：.ply / .splat（交错布局骨架）+ **.spz**（块状布局流式解压骨架）。
 * 任何骨架期异常都不影响最终加载（降级为整包，总比黑屏强）。
 */
export async function loadGaussianProgressive(url: string, opts: ProgressiveLoadOptions = {}): Promise<ProgressiveLoadResult> {
  // ── .spz：流式 gunzip 骨架（压缩格式突破）——失败回退整包 ──
  if (/\.spz($|\?)/i.test(url)) {
    try {
      return await loadSpzProgressive(url, opts);
    } catch (e) {
      // ★ abort 不回退：切换模型的中止直接向上抛（整包路径只会白费显存）
      if (opts.signal?.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
      console.warn('⚠️ SPZ 渐进骨架失败，回退整包加载:', e);
      opts.onSkeleton?.(null);
      const spark = await getSpark();
      opts.fileType = spark.SplatFileType.SPZ;   // 整包路径需显式 fileType
      // 继续走下方通用整包路径
    }
  }

  const minBytes = opts.minSkeletonBytes ?? 10 * 1024 * 1024;
  let skeleton: PointCloudSkeleton | null = null;
  // ★ 第二层上屏计时基准（统一探针 __silMs 口径，与 SOG/SPZ 三条路径一致）
  const tLoad = performance.now();
  silProbeReset();   // ★ 每轮加载重置探针

  try {
    const resp = await fetch(url, { signal: opts.signal });
    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
    const total = Number(resp.headers.get('content-length') || 0);
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    // ── Phase 1：读到头布局（PLY）或判定放弃 ──
    let layout: PointLayout | 'pending' | null = null;
    let headBuf: Uint8Array = new Uint8Array(0);
    for (;;) {
      throwIfAborted(opts.signal);
      const { done, value } = await reader.read();
      if (value) {
        if (!opts.previewOnly) chunks.push(value);   // ★ previewOnly 免存整份文件（骨架增量直接用 value）
        received += value.length;
        headBuf = concatU8(headBuf, value);
        if (total > 0) opts.onProgress?.(Math.round((received / total) * 100));
      }
      if (headBuf.length > 0) {
        if (/\.splat($|\?)/i.test(url)) {
          layout = splatLayout(Math.max(1, Math.floor((total || received * 4) / 32)));
        } else {
          layout = parsePlyLayout(headBuf);
          if (layout === 'pending') {
            if (done) layout = null;
            else continue;
          }
        }
        break;
      }
      if (done) break;
    }

    // ── 骨架初始化（体积达标 + 布局可用才建；否则静默走整包）──
    const bigEnough = total === 0 || total >= minBytes;
    if (layout && layout !== 'pending' && layout.count > 0 && bigEnough) {
      skeleton = new PointCloudSkeleton(layout);
      const outlineFirst = opts.outlineFirst !== false;   // 默认「先轮廓骨架」
      // ★ 轮廓先行 hold（2026-09-24 用户定稿，2026-09-27 复位并修正时序）：
      //   hold 必须先于 pushBytes——否则文件头解析的彩色点会抢在 L1 薄膜前上屏
      //   （这正是用户「第一层没显示就出彩色」的根因：此前 hold 被误删，L1/L2 从 0ms 重叠）。
      //   hold 期间顺序流只解析不上屏，画面独占给剪影渐显（L1 独立可感知阶段）；
      //   薄膜渐显完成 / 24 窗全部落定 → 立即 release 交棒 L2，全程无静止空白。
      if (outlineFirst && total > 0) skeleton.setHoldSequence(true);
      if (headBuf.length > layout.dataStart) skeleton.pushBytes(headBuf.subarray(layout.dataStart));
      opts.onSkeleton?.(skeleton);
      // ★ 填充心跳转接（2026-09-29）：骨架类不持有 onStage，由 loader 桥接。
      //   dlPct（函数级，Phase-2 下载循环里更新）—— 填充被下载限速时（revealed 追 parsed），
      //   心跳里能直接看到「卡在哪一步是下载」，把等待归因到真凶。
      //   ★ 防刷屏（2026-09-29 二次）：下载尾段每个 chunk 都会触发「泵复活→立即收敛→
      //     终点心跳」循环（实测 13 个 chunk = 13 条 100% 刷屏）——同百分比 600ms 内去重。
      //   （dlPct 引用 Phase-2 处的函数级声明，闭包调用时已初始化。）
      let lastBeat = { pct: -1, at: 0 };
      skeleton.fillProgress = (pct, n, total) => {
        const now = performance.now();
        if (pct === lastBeat.pct && now - lastBeat.at < 600) return;
        lastBeat = { pct, at: now };
        const dl = dlPct >= 0 && dlPct < 100 ? ` · 下载 ${Math.round(dlPct)}%` : '';
        opts.onStage?.(`⏳ 写实充实 ${pct}%（${(n / 10000).toFixed(1)}/${(total / 10000).toFixed(1)} 万点${dl}）…`);
      };
      if (outlineFirst && total > 0) {
        const skRef = skeleton;
        const kind: SilCacheProbeKind = /\.splat($|\?)/i.test(url) ? 'splat' : 'ply';
        // ★ key 指纹 = 文件总字节数（content-length）：重新导出/替换同点数文件 → key 变，
        //   杜绝旧剪影误命中（幽灵轮廓）
        const cacheKey = silKeyOf(url, layout.count, total);
        const cacheReadT0 = performance.now();
        const cacheRead = getSilCache(cacheKey);
        const release = () => {
          skRef.setHoldSequence(false);
          opts.onStage?.('🎬 写实充实：彩色微尘在骨架上全模型同步均匀加密…');
        };
        // 超时保护：Range 挂起/极慢也不能卡死写实（6s 强制放行，迟到的窗口照常补点）
        const timer = setTimeout(release, 6000);
        // ★ L1 渐显完成 → 立即 release（无缝交棒，无静止独占）：
        //   采样路径的「渐显」= 24 窗陆续上屏的过程本身；缓存路径 = importSilhouettePaced
        //   的条纹均匀显影。两者完成后都走这里，L2 与 L1 最后一颗尘同帧衔接。
        const scheduleRelease = () => {
          clearTimeout(timer);
          if (!skRef || skRef.revealedCount === 0) {
            opts.onStage?.('⚠️ Range 采样不可用（非 206 或窗口全失败），改为顺序写实');
            release();
            return;
          }
          opts.onStage?.(`⚡ 轮廓剪影 ${(skRef.revealedCount / 10000).toFixed(1)} 万点渐显完成，无缝交棒写实充实`);
          // ★ 结构感知剪影：窗口全部落定，列高统计已足够全 → 剪影点重分类刷新双层样式
          skRef.reclassifySilhouette();
          (window as unknown as { __silMs?: number }).__silMs = performance.now() - tLoad;
          release();
        };
        // ★★ 剪影闭环（2026-09-26）：先查 IndexedDB —— 命中则毫秒级回填剪影，**跳过 24 窗
        //   Range 往返（可达 48MB）与 12% 点数解码**；未命中才走 Range 采样，并在算完后
        //   落盘供二次加载。两条路径共用同一 release/reclassify 语义（视觉与填充行为一致）。
        void (async () => {
          const cached = await cacheRead;
          const readMs = +(performance.now() - cacheReadT0).toFixed(0);
          if (opts.signal?.aborted) return;
          const cIdx = cached?.idx;
          if (cached && cached.n > 0 && cIdx && cached.n <= layout.count) {
            const rv0 = performance.now();
            // 位置从 Uint16 反量化回真实坐标（骨架缓冲是 Float32）
            const pos = dequantizeAll(cached.pos, cached.n, cached.mn, cached.mx);
            // ★ 条纹均匀渐显（FILM_REVEAL_MS）：L1 独立可感知阶段的可见窗口，
            //   显影完成回调里立即 release —— L1→L2 无缝衔接，全程无静止空白。
            const filmMs = Math.max(200, Math.round(FILM_REVEAL_MS / getProgressiveSpeed()));
            const wrote = skRef.importSilhouettePaced(
              { idx: cIdx, pos, edge: cached.edge, n: cached.n },
              filmMs,
              () => { clearTimeout(timer); release(); },
            );
            if (wrote > 0) {
              (window as unknown as { __silMs?: number }).__silMs = performance.now() - tLoad;
              opts.onStage?.(`⚡ 轮廓缓存命中：${(wrote / 10000).toFixed(1)} 万点剪影 ${(filmMs / 1000).toFixed(1)}s 条纹均匀渐显，完成后无缝写实`);
              silProbe({
                kind, src: url, key: cacheKey, hit: true, n: wrote, readMs,
                revealMs: +(performance.now() - rv0).toFixed(0),
                bytes: cached.pos.byteLength + cIdx.byteLength + (cached.edge?.byteLength ?? 0),
              });
              // ★ 命中路径不调 reclassifySilhouette：缓存自带的边缘位就是首次
              //   「全窗口落定后重分类」的结果（等价且更省一次 O(n) 遍历）
              return;
            }
          }
          silProbe({ kind, src: url, key: cacheKey, hit: false, n: null, readMs });
          const outlineDone = startOutlineSampling(url, total, layout, skRef, opts.signal);
          void outlineDone.then(() => {
            scheduleRelease();
            // ★ 首次算出 → 量化落盘（二次加载毫秒级回填的唯一来源）。
            //   落盘点在「剪影上屏后、填充尚未开始」：中途切走/中止也不影响下次命中。
            const exp = skRef.exportSilhouette();
            if (!exp || exp.n === 0) return;
            let mn0 = Infinity; let mn1 = Infinity; let mn2 = Infinity;
            let mx0 = -Infinity; let mx1 = -Infinity; let mx2 = -Infinity;
            for (let k = 0; k < exp.n; k += 1) {
              const x = exp.pos[k * 3]; const y = exp.pos[k * 3 + 1]; const z = exp.pos[k * 3 + 2];
              if (x < mn0) mn0 = x; if (x > mx0) mx0 = x;
              if (y < mn1) mn1 = y; if (y > mx1) mx1 = y;
              if (z < mn2) mn2 = z; if (z > mx2) mx2 = z;
            }
            const mn = [mn0, mn1, mn2];
            const mx = [mx0, mx1, mx2];
            const q = quantizePos(exp.pos, null, exp.n, mn, mx);
            const tW = performance.now();
            void putSilCache(cacheKey, {
              pos: q, n: exp.n, mn, mx,
              edge: exp.edge, idx: exp.idx,
            }).then((bytes) => silProbe({
              kind, src: url, key: cacheKey, hit: false, n: exp.n,
              readMs, writeMs: +(performance.now() - tW).toFixed(0), bytes,
            }));
          }, scheduleRelease);
        })();
      }
    }

    // ── Phase 2：继续下载 + 增量解析 ──
    // ★ L3 探针（2026-09-26 四层管线统一观测）：每 5% 写入 __wbFill 水位，
    //   与 SOG 路径同口径——e2e 才能对四条路径用同一套断言（此前只有 SOG 有该探针）。
    let nextFillProbe = 0.05;
    let dlPct = -1;            // ★ 下载百分比（填充心跳归因用，见 fillProgress 桥接）
    for (;;) {
      throwIfAborted(opts.signal);
      const { done, value } = await reader.read();
      if (value) {
        if (!opts.previewOnly) chunks.push(value);   // ★ previewOnly 免存整份文件（省一份内存拷贝）
        received += value.length;
        if (total > 0) {
          dlPct = (received / total) * 100;
          opts.onProgress?.(Math.round(dlPct));
        }
        skeleton?.pushBytes(value);
        if (skeleton && total > 0 && received / total >= nextFillProbe) {
          nextFillProbe += 0.05;
          (window as unknown as { __wbFill?: Record<string, unknown> }).__wbFill = {
            n: skeleton.revealedCount, count: skeleton.totalCount, sk: true, layer: 3,
          };
        }
      }
      if (done) break;
    }
    throwIfAborted(opts.signal);
    skeleton?.finalize();
    // ★★ L4 预构建并行化（2026-09-29，用户命题「第一层显示就开始准备最后一层」）：
    //   字节此刻已全量（下载在 L2 剪影/L3 填充期间早已完成）⇒ SplatMesh 全量解码+打包
    //   与 L3 填充/覆盖率/纹理层**并行**，L3 结束时泼溅已就绪 = 零等待续接。
    //   对齐 SOG 路径既有「真高斯预载」范式（loadSogs 填充期并行构建 packed splats）。
    //   内存：预构建期间骨架+泼溅共存——与原 L4 ramp 期间的共存窗口等量，只是前移。
    const buildT0 = performance.now();
    let splatDoneAt = -1;
    // ★ previewOnly（iframe 四层预览）不预构建 SplatMesh：最终模型由 viewer26 渲染，
    //   构建数百 MB 级 PackedSplats 纯属浪费显存/CPU；chunks 累积也一并跳过（省整份文件拷贝）。
    const splatPromise: Promise<SplatMeshLike> | null = opts.previewOnly ? null : (async (): Promise<SplatMeshLike> => {
      const bytesAll = concatU8All(chunks);
      let s = new (await getSplatMeshCtor())({
        fileBytes: bytesAll.buffer,
        ...(opts.fileType ? { fileType: opts.fileType } : {}),
        ...(opts.lod ? { lod: true } : {}),
      } as never) as SplatMeshLike;
      await s.initialized;
      // ★ 构建完才发现已切换：立即释放（PackedSplats 数百 MB 级，不能等 GC）
      if (opts.signal?.aborted) {
        (s as unknown as { dispose?: () => void }).dispose?.();
        throw new DOMException('加载已中止（切换模型）', 'AbortError');
      }
      // ★ 解码守卫（2026-09-24）：Spark 解出 0 点 = 解码异常（骨架在屏、泼溅是空的 →
      //   淡出结束必黑屏）→ .splat 32B 布局自打包兜底。
      if (readSplatCount(s) === 0) {
        console.warn('⚠️ SplatMesh 解码 0 点（Spark 解码异常）→ .splat 32B 布局自打包兜底');
        const fallbackSplat = await packSplatsFromBytes(bytesAll).catch(() => null);
        if (fallbackSplat) s = fallbackSplat;
      }
      return s;
    })();
    splatPromise?.then(() => { splatDoneAt = performance.now(); }, () => { });
    splatPromise?.catch(() => { });   // 防 unhandled rejection；错误在下方 await 处原样重抛
    // ★★ 第三层「纹理浮现」（2026-09-26 四层定稿）：填充完成后**先收细颗粒让表面纹理浮现**，
    //   再交棒给真高斯泼溅。此前 PLY 路径「填充完 → 直接进泼溅」，中间缺一个可感知事件，
    //   过程感只有两步；现在骨架仍在屏（泼溅尚未构建），这一层是纯骨架动画 → 效果明确可见。
    //   ★ 时长受速度倍率压缩（只改时间轴，不改观感档位）。
    if (skeleton && skeleton.revealedCount > 0) {
      // ★★ 「填满色彩再进纹理」门控（2026-09-27 用户定稿）：
      //   此前纹理层挂在「下载完成」而非「填充填满」上，实测只剩 0.24s 填充就进纹理
      //   （日志 写实充实 2.20s → 纹理浮现 2.44s）→ 用户看到"还没填满就开始纹理/写实"。
      //   现在等 reveal 追上解析进度（覆盖率按 FILL_TARGET_COV=0.85 闭环放大点径）再进。
      const filled = await skeleton.waitFillDone(Math.round(8000 / getProgressiveSpeed()));
      // ★★ 「真达标」覆盖率硬门控（2026-09-27）：用**真实屏幕投影**测覆盖率，
      //   不足 FILL_TARGET_COV 就放大点径重测（最多 3 轮，上限 FILL_MAX_PX 防马赛克）。
      //   此前按 0.3×视口面积估值反推 → 实测只有 29%，门控形同虚设。
      const vp = opts.getViewport?.() ?? null;
      if (vp) {
        // ★ 闭环三步（2026-09-27 真达标）：测真实轮廓面积 → 按真值重算点径 → 复测。
        //   此前是"测量归测量、定标归估算"，两者都不生效（点径 2.01px 三轮纹丝不动）。
        // ★ 判据分工（2026-09-27 定稿，对齐用户认可的那张猫图）：
        //   ①「轮廓骨架完整度」= 有≥1点的格 / 轮廓格 → **门控 ≥80%**（这才是"轮廓完整"）
        //   ②「像素覆盖」= 观感填满度 → **目标是 50~60% 的颗粒感**，不是 100%
        //     （实测：用户称赞的猫图覆盖率 52%；场景76M 冲到 99.9% 反而糊成白面）
        let m = skeleton.measureCoverage(vp);
        for (let attempt = 0; attempt < 2 && m && m.skelCov < FILL_MIN_SKEL_COV; attempt += 1) {
          opts.onStage?.(`📐 彩色填充实测：骨架完整度 ${(m.skelCov * 100).toFixed(1)}% · 像素覆盖 ${(m.pixCov * 100).toFixed(1)}% · 轮廓 ${m.silPx} px · 点径 ${m.dotPx}px`);
          skeleton.refreshDotSize();                       // 闭环按「实测轮廓面积」重算点径
          // ★ 无缝改造（2026-09-27）：移除原 260ms 人工暂停——覆盖率复测不再插入静止等待，
          //   门控与渲染连续推进（measureCoverage 读当前帧投影，无需锁帧）。
          m = skeleton.measureCoverage(vp);
        }
        const done = m;
        const pump = skeleton.fillStats;
        const pumpNote = `泵${pump.releasing ? '未停' : '已停'} ${pump.revealed}/${pump.parsed}`;
        opts.onStage?.(done && done.skelCov >= Math.min(FILL_MIN_SKEL_COV, done.availableCov)
          ? `✅ 彩色微尘轮廓骨架完整（实测完整度 ${(done.skelCov * 100).toFixed(1)}% ≥ ${(FILL_MIN_SKEL_COV * 100).toFixed(0)}% · 像素覆盖 ${(done.pixCov * 100).toFixed(1)}% 保持颗粒 · ${filled ? '泵正常收敛' : `⚠ 超时放行 ${pumpNote}`}）→ 进入纹理层`
          : `⚠️ 轮廓骨架完整度未达 ${(FILL_MIN_SKEL_COV * 100).toFixed(0)}%（实测 ${done ? (done.skelCov * 100).toFixed(1) : '-'}% · 像素覆盖 ${done ? (done.pixCov * 100).toFixed(1) : '-'}% · ${filled ? '泵正常收敛' : `⚠ 超时放行 ${pumpNote}`}）→ 进入纹理层`);
      } else {
        // 无视口 → 无法真测，如实说明（不谎称达标）
        opts.onStage?.(filled
          ? '✅ 彩色微尘填充完成（点数已全部上屏；未接视口 → 未做真实覆盖率实测）→ 进入纹理层'
          : '⚠️ 填充等待超时 → 直接进入纹理层（不卡死加载）');
      }
      const texMs = Math.round(600 / getProgressiveSpeed());
      opts.onStage?.(`🎨 纹理浮现：颗粒收细、结构线浮出（${(texMs / 1000).toFixed(1)}s）…`);
      await skeleton.startTexturePhase(texMs);
      opts.onStage?.('✅ 纹理完成 → 真高斯泼溅接续');
    }
    throwIfAborted(opts.signal);
    // ★★ iframe 四层预览模式（previewOnly）：剪影→薄膜→写实填充→纹理浮现 前三层跑完后
    //   保留粒子骨架不淡出、不建最终 SplatMesh（最终模型由 viewer26 引擎独立渲染），交棒时机
    //   由调用方在 iframe 首帧（viewer:first-frame）时交叉淡出。与 Spark 同内核同编排，仅末段收口不同。
    if (opts.previewOnly) {
      opts.onStage?.('🔆 四层预览就绪：粒子留屏，等待引擎首帧交棒…');
      return { model: null, skeletonUsed: !!skeleton };
    }
    // ★ 预构建未就绪才提示（并行化后大概率已就绪；此提示出现 = 解码确实还需时间）
    if (splatDoneAt < 0) opts.onStage?.('⏳ 真高斯泼溅构建中（全量解码 + 打包）…');
    const awaitStart = performance.now();
    const splat = await splatPromise!;   // previewOnly 已在上方早返回，此处必非空
    const buildMs = Math.round((splatDoneAt > 0 ? splatDoneAt : performance.now()) - buildT0);
    const overlapped = splatDoneAt > 0 && splatDoneAt <= awaitStart;
    opts.onStage?.(`⚡ 真高斯泼溅就绪（构建 ${buildMs}ms${overlapped ? ' · 与填充并行，零等待续接' : ''}）`);

    // ── ★★ 第四层：色彩高斯填充（2026-09-26 四层管线对齐）──
    //   此前只有一次性 2200ms 交叉淡化 = 缺第四层（用户诉求「轮廓加载完后面就是色彩
    //   高斯点云充实填充」在 PLY/SPLAT 路径上等于没有）。现与 SOG 同款：`numSplats`
    //   水位门控渐增 → 色彩高斯在微尘底衬上逐层填充，骨架绑进度让位。
    //   门控不可写（Spark 版本差异）→ 回退原交叉淡化（行为完全兼容）。
    if (skeleton) {
      if (readSplatCount(splat) === 0) {
        console.warn('⚠️ 泼溅仍为 0 点：保留骨架点云显示（不淡出、不黑屏）');
        opts.onStage?.('⚠️ L4 路径【0 点守卫】：泼溅解码为 0，保留骨架不淡出');
      } else if (startColorRamp(splat, skeleton, readSplatCount(splat), opts)) {
        opts.onSkeleton?.(null);   // 通知调用方清除引用（移除由本层的 ramp 完成）
      } else {
        console.warn('⚠️ numSplats 门控不可用 → 回退交叉淡化（无第四层渐现）');
        // ★ 回退分支也上 chips（此前只在 console，用户看不到走了哪条路）
        opts.onStage?.('⚠️ L4 路径【回退交叉淡化】：numSplats 门控不可写（无逐层渐现，2.2s 淡化）');
        skeleton.fadeOutAndDispose(splat);
        opts.onSkeleton?.(null);
      }
    }
    return { model: splat, skeletonUsed: !!skeleton };
  } catch (e) {
    // 骨架期任何异常：清骨架后向上抛（调用方决定降级/重试）
    skeleton?.disposeNow();
    opts.onSkeleton?.(null);
    throw e;
  }
}

/** 读取 SplatMesh 实际解码点数（解码守卫专用；HUD 计数禁用它——会被排序器回写污染） */
const readSplatCount = (m: SplatMeshLike) =>
  (m as unknown as { packedSplats?: { getNumSplats?: () => number } }).packedSplats?.getNumSplats?.() ?? -1;

export const concatU8All = (chunks: Uint8Array[]): Uint8Array => {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
};

/**
 * ★★ 2026-10-01 P1 加固：自打包兜底只对「真 32B 定长 .splat」成立。
 *   旧实现无条件把 bytes 当 32B 记录解释——若 Spark 解码 0 点的真是 .spz(gzip+NGSP)/.ply/.sog(ZIP)，
 *   这里会把**压缩流/头部字节**解成满屏垃圾几何且无任何告警（与 viewer26 侧 m14-wb-order
 *   2026-10-01 修的「.spz 误列 32B 白名单」是同一类缺陷，见 MEMORY §0.10）。
 *   ⇒ 双重把关：① 容器魔数显式拒绝（gzip/zlib/ZIP/PLY/NGSP）② 首记录必须是有限 f32
 *     （.splat 首字段 = 3×f32 位置；gzip 头字节当 f32 读出来必是巨值/NaN）。
 *   拒绝时返回 null 并留痕告警——宁可如实报错，绝不静默产出垃圾几何。
 */
function looksLikeSplat32(bytes: Uint8Array): boolean {
  if (bytes.length < 32) return false;
  const b0 = bytes[0], b1 = bytes[1], b2 = bytes[2], b3 = bytes[3];
  // ① 容器魔数：这些格式**绝不可**按 32B 定长切（压缩流是比特流，不是块流）
  if (b0 === 0x1f && b1 === 0x8b) return false;                                   // gzip（.spz 原文件）
  if (b0 === 0x78 && (b1 === 0x01 || b1 === 0x5e || b1 === 0x9c || b1 === 0xda)) return false; // zlib
  if (b0 === 0x50 && b1 === 0x4b) return false;                                   // ZIP（.sog）
  if (b0 === 0x4e && b1 === 0x47 && b2 === 0x53 && b3 === 0x50) return false;     // NGSP（.spz 解压后）
  if (b0 === 0x70 && b1 === 0x6c && b2 === 0x79) return false;                    // "ply"（PLY 文本头）
  // ② 内容合理性：.splat 首记录 = 3×f32 位置 + 3×f32 线性缩放，必须有限且缩放为正
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < 6; i += 1) {
    const v = dv.getFloat32(i * 4, true);
    if (!Number.isFinite(v) || Math.abs(v) > 1e7) return false;   // gzip 头当 f32 = 巨值/NaN
  }
  const s0 = dv.getFloat32(12, true), s1 = dv.getFloat32(16, true), s2 = dv.getFloat32(20, true);
  if (!(s0 > 0 && s1 > 0 && s2 > 0)) return false;                // 线性缩放必须为正
  return true;
}

/**
 * .splat 32B 记录自打包兜底（2026-09-24）：Spark 解码异常时，用与骨架同一份字节
 * 直接构建 PackedSplats——布局 = 3×f32 位置 + 3×f32 线性缩放 + 4×u8 四元数(±128 编码)
 * + 4×u8 RGBA。不经过 spark wasm 解码器，版本免疫。
 * ★★ 2026-10-01 加固：入口先过 looksLikeSplat32，非 32B 定长格式一律拒绝并留痕。
 */
async function packSplatsFromBytes(bytes: Uint8Array): Promise<SplatMeshLike | null> {
  if (!looksLikeSplat32(bytes)) {
    console.warn('⚠️ 32B 自打包兜底拒绝：字节不是 .splat 定长布局（gzip/zlib/ZIP/PLY/NGSP 容器）'
      + ' head=0x' + bytes[0]?.toString(16) + ' 0x' + bytes[1]?.toString(16)
      + ' ⇒ 兜底放弃，如实报错（不再静默产出垃圾几何）');
    return null;
  }
  const n = Math.floor(bytes.length / 32);
  if (n <= 0) return null;
  const spark = await import('@sparkjsdev/spark');
  const packed = new spark.PackedSplats({ maxSplats: n });
  const arr = packed.ensureSplats(n);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < n; i += 1) {
    const b = i * 32;
    spark.utils.setPackedSplat(
      arr, i,
      dv.getFloat32(b, true), dv.getFloat32(b + 4, true), dv.getFloat32(b + 8, true),
      dv.getFloat32(b + 12, true), dv.getFloat32(b + 16, true), dv.getFloat32(b + 20, true),
      (dv.getUint8(b + 24) - 128) / 128, (dv.getUint8(b + 25) - 128) / 128,
      (dv.getUint8(b + 26) - 128) / 128, (dv.getUint8(b + 27) - 128) / 128,
      dv.getUint8(b + 31) / 255,
      dv.getUint8(b + 28) / 255, dv.getUint8(b + 29) / 255, dv.getUint8(b + 30) / 255,
    );
    if ((i & 0x7ffff) === 0x7ffff) await new Promise<void>((r) => setTimeout(r, 0));
  }
  packed.numSplats = n;
  const splat = new spark.SplatMesh({ packedSplats: packed }) as unknown as SplatMeshLike;
  await splat.initialized;
  return splat;
}

/** 懒取 SplatMesh 构造器（避免 utils 层顶层 import Spark 造成循环依赖） */
let splatMeshCtor: (new (o: never) => SplatMeshLike) | null = null;
export async function getSplatMeshCtor(): Promise<new (o: never) => SplatMeshLike> {
  if (!splatMeshCtor) {
    const mod = await import('@sparkjsdev/spark');
    splatMeshCtor = mod.SplatMesh as unknown as new (o: never) => SplatMeshLike;
  }
  return splatMeshCtor;
}

/**
 * SOG / PCSOGS 骨架（2026-09-24 压缩格式矩阵收官）：
 * meta.json(v2) 的 means 双 webp（低位/高位字节）解出**真实坐标**，sh0 webp + codebook
 * 解出**真实颜色**——解码公式与 viewer26/Spark 的 GPU 着色器逐一对照实锤：
 *   n   = (bL + 256·bU) / 65535
 *   v   = mix(means_mins, means_maxs, n)
 *   pos = sign(v)·(exp(|v|) − 1)
 *   rgb = 0.5 + SH_C0·codebook[sh0字节]
 * webp 需整包下载才能解码（无法像 PLY 边下边解），但 means/sh0 仅几 MB、远小于整包，
 * 骨架仍比 SplatMesh(PCSOGS) 就绪早数秒 —— 轮廓照常先行，写实交给本体接管。
 */
