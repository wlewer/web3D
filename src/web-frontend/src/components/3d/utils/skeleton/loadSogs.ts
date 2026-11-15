/**
 * ★★ SOG（meta.json 流式目录 / 单文件 .sog）渐进加载 —— 2026-09-26 从 pointCloudSkeleton.ts 拆出。
 *
 * 内含：SogSkeleton（骨架类）+ webp 像素/偏移工具 + loadSogsFullSplat（四层管线的 SOG 实现）。
 * 三层定稿：①白色颗粒薄膜（稀疏抽样剪影）→ ②彩色颗粒填充（解码前缀染色）→ ③真高斯渐现接管。
 *
 * ⚠ 与 pointCloudSkeleton.ts 存在**运行期单向引用**（模块级 hoisting 安全）：本模块从主文件
 *   借用共享工具（点径调参/结构属性/缓动工具等）；主文件只 re-export 本模块的公开符号。
 */
import * as THREE from 'three';
import { DepthEdgeDetector, DEPTH_EDGE_INTERVAL } from '../depthEdgeDetector';
// ★★ 统一轮廓标准（2026-09-27）：SOG 与 PLY/SPZ 共用同一套测量与判据（单一真源）
import { auditOutlineCoverage, screenDotPxFor, drawCapFor, targetDotPx, OUTLINE_STD } from './outlineStandard';
import type { OutlineAudit } from './outlineStandard';
import {
  silKeyOf, getSilCache, putSilCache, quantizePos, dequantizePoint, silProbe, silProbeReset, fnv1a,
  type SilCacheEntry,
} from '../silhouetteCache';
import { StructureIndex, VoxelSet } from './structureIndex';
// ★ S2-2：SOG ZIP 解包移入 Web Worker（29MB 包实测主线程阻塞 110.5s）；worker 不可用自动回落主线程
import { unzipSogZip } from './sogUnzip';
import { computeDenseBBox, denseBBoxWork } from './denseBBox';
// ★ 2026-10-01 可插拔特效（方案 docs/04-开发文档/L1-L4可插拔特效架构设计方案-v1.0.md）：
//   填充序不再写死，改由**策略表**提供（默认 stripe = demo 口径）。
//   切换：URL ?wbfx=<name> > localStorage('wb:fx') > 默认；?wbfx=sequential 即回退旧顺序前缀。
import { getStrategy, resolveFxName } from './fxStrategies';
import type { FxContext, FxStrategy } from './fxStrategies';
import {
  buildBitReversePerm, orderSlotsBySize, buildSizeBuckets, assertWriteSlotInvariants,
} from './bitReverse';
import {
  type SkeletonLike,
  attachStructureAttrs,
  patchStructureMaterial,
  writeStructAttr,
  getDotTexture,
  concatU8All,
  structSharedUniforms,
  structSizeTmp,
  throwIfAborted,
  fadeOutPoints,
  bboxTmp,
  dotTuning,
  DUST_COLOR,
  DUST_COLOR_LINEAR,
  DUST_OPACITY,
  SILH_INTERIOR_SIZE,
  SILH_INTERIOR_SHADE,
  SILH_EDGE_SIZE,
  FILL_EDGE_SIZE,
  EDGE_FILL_LEAD,
  RAMP_STEPS,
  FILL_WATER_HEAD,
  FILL_TONE_MIN,
  FILL_SCAN_STOP,
  fillBatchSize,
  getProgressiveSpeed,
  rampMsFor,
  calibrateSkeletonPointSize,
  getSkeletonDotTuning,
  registerDotRefresher,
  unregisterDotRefresher,
  type SplatMeshLike,
} from '../pointCloudSkeleton';

// ★ 逐格屏幕密度上限的模块级 scratch（避免每次 pass 分配）：
//   counts 栅格按需扩容；mat = proj × view 组合矩阵复用（applyScreenDensityCap 专用）
let screenCapCounts = new Uint32Array(0);
// ★★ 边缘点独立计数栅格（2026-09-27 杀「假方框」）：边缘点单独受一个更严的逐格上限约束，
//   见 applyScreenDensityCap 内 EDGE_CELL_FACTOR 的说明。与总数栅格分开，互不侵占预算。
let screenCapEdgeCounts = new Uint32Array(0);
/**
 * ★★ 边缘点的逐格上限系数（2026-09-27 杀用户报的「立体方框」）。
 *
 * **为什么必须单独约束边缘点**：均匀削薄下，**1D 边缘**（墙角/地板边，源数据密度约是内部的 10 倍）
 * 会保持**连续线**，而 **2D 面**被削成**散点** ⇒ 观感就是「一条实线框住的立体方框」
 * （用户实拍：第二次加载的地板只剩一条连续白边框、墙面成空心矩形）。
 * 只调全局密度解决不了——点与面的对比是**几何维度**造成的，不是总点数造成的。
 *
 * ⇒ 对边缘点用 `perCell × 0.5` 的更严上限，把连续线**打散成点**：
 *   仍保留「结构线」提示（轮廓先行观感），但不再连成实心框。
 * ★ 只在**填充期**生效：薄膜期保持原口径，不削弱「轮廓先行」的第一印象。
 */
const EDGE_CELL_FACTOR = 0.5;
const screenCapMat = new THREE.Matrix4();

export class SogSkeleton implements SkeletonLike {
  readonly points: THREE.Points;
  private readonly bbox = new THREE.Box3();
  private readonly _count: number;
  private readonly positions: Float32Array;
  /** 显示索引表（追加式）：稀疏抽样与顺序前缀共用一条 admit 通道 */
  private readonly idxArr: Uint32Array;
  private readonly seen: Uint8Array;
  private revealed = 0;        // idxArr 显示水位
  private nextSeq = 0;         // 顺序前缀推进水位
  /** ★ v2 均匀填充序：固定置换（域=_count）上的单调游标；每点恰好放行一次 ⇒ 终态全量 */
  private fillCursor = 0;
  /** ★ 特效策略（2026-10-01）：延迟解析——需等 positions/密集盒就绪后才能构造 ctx */
  private fxStrategy: FxStrategy | null = null;
  private fxCtx: FxContext = { count: 0 };
  private posWater = 0;        // pos/col 连续前缀已上传水位（点序）
  private posScattered = false; // 抽样超前散写 → 下次 flush 全量重传
  private idxFlushed = 0;      // idxArr 已上传水位
  private disposed = false;
  /** ★ 点径定标态（SOG 路径专用：伊娃 diag=0.264 就在这条上） */
  private baseDiag = 0;
  private calibrated = false;
  /** ★ 结构感知剪影：逐点样式脏标（aPtSize/aPtShade） */
  private attrDirty = false;
  /** ★ 逐点样式脏区间（增量上传用；无区间=整包重传的历史语义） */
  private attrLo = Number.MAX_SAFE_INTEGER;
  /** ★ 上屏点数上限（按实测轮廓密度反推；0 = 不限制）——防「点太多把轮廓填实糊白」 */
  private drawCap = 0;
  /**
   * ★ 密度上限生效开关（2026-09-27 修复层级耦合）：**只在填充期生效**。
   *   薄膜期（第①层）必须用全量采样点铺满轮廓（22 万点），若被填充的密度上限截断，
   *   薄膜会掉到 7.9% 覆盖（实测回归）——两层的需求本来就是反的：
   *   薄膜要「完整布满」，填充要「颗粒不糊」，上限只该管后者。
   */
  densityCapActive = false;
  /**
   * ★ 薄膜期上屏点数上限（0=未定标不限；2026-09-27 新增）：
   *   薄膜的「完整布满」≠ 全量放行——西红柿 2.26 点/px（带内 5+ 层 α 叠加）饱和成
   *   亮面（均亮 165、grain 0.072）。按 OUTLINE_STD.filmCov 反解允许密度
   *   rho = -ln(1-filmCov)/(π/4·px²) × 轮廓面积，截断落在洗牌序上=空间均匀，
   *   skelCov 不掉（均匀子集 vs 当年 7.9% 回归的偏斜截断是两回事）。
   */
  private filmCap = 0;
  /**
   * ★★ 逐格屏幕密度上限（2026-09-27 修真 bug）——**每次 pass 独立重算并覆盖写**。
   *
   * 为什么必须独立成字段：此前逐格上限直接 `Math.min` 写回 filmCap / drawCap，与
   * 「全局密度锚（filmCap 公式 / drawCap=drawCapFor(silPx)）」混在同一变量里。
   * 而全局锚是**随相机重定标**的（取景变化 → 轮廓面积变 → 上限变），逐格上限是
   * **当前帧视觉状态**的产物 —— 两者语义不同，用 min 混写 ⇒ 全局锚被「历史最小值」污染。
   *
   * ★ 实测故障链（用户报「第二次加载出现正方体框架轮廓、固定不动」）：
   *   缓存命中使剪影 **400ms** 就上屏（首次要 4~6s），此刻取景飞行**尚未落定**、
   *   相机仍在上一个模型/初始机位 ⇒ 投影区极小 ⇒ 逐格 pass 算出 lo≈2500
   *   ⇒ `Math.min` 把 filmCap 永久钉死在 2500。此后相机飞到位、lo 涨到 20 万，
   *   但 min 只能取小 ⇒ **永远回不到正确密度**。画面表现：几千个点按均匀抽样散布
   *   整个包围盒，其中「边缘点（大而亮）」成为唯一可见部分 ⇒ **看起来就是一个
   *   稀疏的立体框架/正方体网格，且静止不动**（正是用户截图 2508 / 11771 亮点）。
   *   注：`loadSogs.ts` 填充期注释里「早测轮廓面积偏小 → 上限过紧（3.8 万 vs 16 万）」
   *   记录的就是同一现象，当时的「每 4 批重测」缓解手段被这个 min 写回抵消掉了。
   *
   * 修复口径：逐格上限每次 pass **覆盖写**（相机一变就重算），全局锚各自独立重算；
   *   最终绘制上限 = `Min(全局锚, 逐格上限)`，由 `effectiveCap` 单点求值。
   */
  private cellCap = 0;
  /** ★ 逐格上限抗抖动保持窗（ms）：见 applyScreenDensityCap 内的说明 */
  private static readonly CELL_CAP_HOLD_MS = 1500;
  /** ★ 保持窗内见过的最大逐格上限（= 实际生效值，避免瞬变掉档） */
  private cellCapHi = 0;
  private cellCapHiT = 0;

  /**
   * ★★ 跨加载密度锚持久化（2026-09-27 修用户报「**第一次加载正常、第二次被立体方框框住**」）。
   *
   * **实测不对称（同一模型「其域-沙发」两次加载，A/B 取证）**：
   *   | | 第一次(miss) | 第二次(hit) |
   *   | `cellCap` 收敛 | 75820 | 78568 |（已一致 ✓，上轮修的）
   *   | **`effective` 终值** | **63974** | **37958** |（**第二次稀疏 1.69×** ✗）
   * ⇒ 钉住的是**全局锚** `drawCap = drawCapFor(audit.silPx)`，而 `audit` 是按
   *   **`count: this.revealed`** 测的 —— 两次加载在「测量时刻」的 reveal 进度本就不同
   *   （首次剪影 100 万 / 缓存 69.6 万；`dotPx`、`silPx` 随之不同）⇒ **锚天生不对称**。
   *
   * **后果正是用户看到的"框"**：第二次点数少 1.69× ⇒ 2D 面被削薄，而 1D 边缘
   *   （墙角/地板边，源点密度约是内部的 10 倍）仍连成连续线 ⇒ 「立体方框」。
   *   （配合 ★.13.2：这不是几何转换，也不是边缘强调——`FILL_EDGE_SIZE` 仅 1.3×。）
   *
   * **修法**：把**收敛后的全局锚**按模型（`silKey`）持久化；下次加载**先播种再闭环**。
   *   库机位权威、取景不飞（日志「已采用模型库镜头参数（跳过自动取景）」）⇒ 该锚就是
   *   「**模型 + 机位**」的稳定属性，复用是物理正确的。播种只作为 `Math.max` 的下限，
   *   闭环仍可按需上修（相机真拉近时不会因为播种而被压住）。
   *   ★ 只播种 `drawCap`（填充期锚），**不动 `filmCap`**：薄膜层有自己的 filmCov 口径，
   *     用填充锚播种会把薄膜画得过密。
   */
  private capKey = '';
  private capSavedAt = 0;
  /** 由加载器注入模型缓存 key（与剪影缓存同源，保证「同模型」判定一致） */
  setCapKey(k: string): void { this.capKey = k; }

  /**
   * 播种上次加载收敛的标定状态（无存储/非法值均为 no-op；首次加载天然 no-op）。
   *
   * ★★ 为什么点径标定也要播种（2026-09-27 用户实拍 A/B 的第二处不对称）：
   *   同一模型两次加载实测 **`dotPx` 2.5px（首次，撞面板上限）vs 1.76px（二次）** ——
   *   点小 30% ⇒ 面积小 50% ⇒ 内部面显稀、而密度高约 10 倍的 1D 边缘仍连成线
   *   ⇒ 实拍帧里第二次的地板只剩"一条连续边框"、墙面成空心矩形 = 用户说的「立体方框」。
   *   成因是闭环的**不动点依赖初值**：
   *     `filmScale = clamp(target / audit.dotPx, 0.3, 2)`，而 `audit.dotPx` 由**当前状态**测出；
   *     `mat.size = calibrateSkeletonPointSize(baseDiag) × gain × filmScale`，
   *     而 `baseDiag` 又取自「当前已 reveal 点集」的密集盒。
   *     两次加载起始状态不同（首次剪影 100 万 / 缓存 69.6 万）⇒ 收敛到**两个不同不动点**
   *     （首次被面板上限 `uMaxPtPx` 钳住、二次没有）。
   *   ⇒ 播种 `baseDiag` 与 `filmScale`（**不播种最终 size**，保证面板增益/点径滑块仍然实时生效）。
   */
  seedDensityAnchor(cap: number, diag = 0, filmScale = 0, silPx = 0): void {
    if (Number.isFinite(cap) && cap > 0) this.drawCap = Math.max(this.drawCap, cap);
    if (Number.isFinite(diag) && diag > 0) {
      this.baseDiag = diag;
      this.calibrated = true;      // 阻止用「当前 reveal 子集」重测 baseDiag
    }
    if (Number.isFinite(filmScale) && filmScale > 0) {
      this.filmScale = Math.min(2, Math.max(0.3, filmScale));
    }
    // ★★★ 轮廓面积下限（2026-09-27，本类最关键的抗不对称项）：
    //   实测「同一模型 + 同机位」两次加载的 `audit.silPx` 随**已显示点数**大幅变化 ——
    //     第一次 已显示 55229 → silPx **106688**
    //     第二次 已显示 14650 → silPx **61504**
    //   因为 `auditOutlineCoverage` 的形态学闭运算会把点"撑开"，点越少测得越小；
    //   而 `drawCap = drawCapFor(silPx)`、`filmCap = rho × full.silPx` 都用它 ⇒
    //   **上限成了依赖自身状态的反馈环**：点少 → 测小 → 上限小 → 更稀 ⇒
    //   第二次填充期「地板只剩一条边框、墙面成空心矩形」= 用户说的立体方框。
    //   播种下限后，两轮从同一 `silPx` 出发 ⇒ 上限不再被"起手点少"压低
    //   （仍保留 `Math.max`：相机真拉近时测得更大 ⇒ 正常上修）。
    if (Number.isFinite(silPx) && silPx > 0) this.silPxFloor = silPx;
  }
  /** ★ 轮廓面积测量下限（跨加载播种；见 seedDensityAnchor 注释） */
  private silPxFloor = 0;
  /** ★ 本轮回测到的最大轮廓面积（用于持久化，见 capKey 注释） */
  private silPxMax = 0;
  private static readonly CAP_STORE_PREFIX = 'wb:capv1:';

  /**
   * ★ 当前生效的密度上限（唯一求值点）：`Min(全局锚, 逐格上限)`。
   * 两者各自独立重算，禁止把逐格结果 min 写回全局锚（见 cellCap 注释的故障链）。
   */
  private get effectiveCap(): number {
    const base = this.densityCapActive ? this.drawCap : this.filmCap;
    const cap = this.cellCap <= 0 ? base : (base > 0 ? Math.min(base, this.cellCap) : this.cellCap);
    // ★★ 轮廓保持（2026-09-30 用户定稿）：薄膜期**不做「先给后收」的截断** —— 全量轮廓
    //   一次成型后，若再被 filmCap 截到 1/10，观感就是「轮廓已完整 → 突然变少变暗」
    //   （用户对比图实锤：图1 亮而完整 → 图2 变暗变少）。薄膜闭环此期只用于**点径定标**
    //   （filmScale 照常生效），不缩点数；填充期（densityCapActive=true）不受影响，
    //   颗粒感仍由 drawCap 控制。
    if (this.outlineFullHold && !this.densityCapActive) return Math.max(cap, this.revealed);
    return cap;
  }

  /** ★ 轮廓保持开关（薄膜期不截断点数；填充期自动失效） */
  private outlineFullHold = false;
  setOutlineFullHold(on: boolean): void { this.outlineFullHold = on; }

  /**
   * ★ 自适应刷新密度上限（填充期由加载器每 4 批调用）：内部就是重测一次覆盖率——
   *   measureCoverage 会按最新轮廓面积更新 drawCap 并立即 flushDraw 生效。
   */
  refreshDrawCap(vp: { camera: THREE.Camera; width: number; height: number }): OutlineAudit | null {
    return this.measureCoverage(vp);
  }
  private attrHi = -1;
  /** ★ 当前生效的边缘标志（列高判定 OR 屏幕深度检测并集）——markStructure 与深度刷新共用 */
  private readonly silFlag: Uint8Array;
  /** ★ 当前样式阶段（true=剪影态双层样式，false=填充态中性样式；由 markStructure 同步） */
  private silhouetteMode = true;
  /** ★ 屏幕空间深度边缘检测器（视角无关轮廓）；构造时按真实点数重设容量 */
  private detector = new DepthEdgeDetector(1);
  private lastEdgeScan = 0;
  /** ★ 深度边缘扫描开关：骨架全量填满后自动置 false → 终态停扫（见 finishEdgeScan） */
  private edgeScanActive = true;
  /** ★ 手动恢复标志：resumeEdgeScan() 置 true → 填满状态下放行**一轮**扫描后自动回落 */
  private edgeScanManual = false;
  /** ★ 密集域包围盒缓存（离群点鲁棒）；denseAt=上次计算时的显示点数（增长 ≥10% 才重算） */
  private denseBbox = new THREE.Box3();
  private denseAt = -1;

  constructor(count: number, positions: Float32Array, colors: Float32Array | null) {
    this._count = count;
    this.positions = positions;
    this.idxArr = new Uint32Array(Math.max(1, count));
    this.seen = new Uint8Array(Math.max(1, count));
    this.silFlag = new Uint8Array(Math.max(1, count));
    this.detector = new DepthEdgeDetector(Math.max(1, count));
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (colors) geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.setIndex(new THREE.BufferAttribute(this.idxArr, 1));
    geom.setDrawRange(0, 0);   // ★ 0 点起步：抽样剪影 / 分批解码期间逐渐生长（写实过程）
    attachStructureAttrs(geom, Math.max(1, count));
    const dot = getDotTexture();
    const mat = new THREE.PointsMaterial({
      size: 0.02,   // 占位；首个点显示时用真实包围盒对角线定标
      vertexColors: !!colors,
      color: colors ? 0xffffff : DUST_COLOR,   // ★ 统一中性灰（无逐顶点色 → 省颜色缓冲上传；剪影即「无色轮廓」）
      sizeAttenuation: true,
      transparent: true,
      opacity: DUST_OPACITY,   // ★ 基准图标定（见 DUST_OPACITY 注释）
      depthWrite: false,
      ...(dot ? { map: dot } : {}),
    });
    patchStructureMaterial(mat);
    this.points = new THREE.Points(geom, mat);
    this.points.frustumCulled = false;
    registerDotRefresher(this);
    // ★★★ 复位共享点径钳制（2026-09-27 修「第二次加载密度砍半 → 立方体边框伪影」）：
    //   `structSharedUniforms` 是**模块级单实例**（跨加载、跨格式共享）。上一条路径在
    //   L3/L4 阶段把 `uMinPtPx/uMaxPtPx` 改成了薄膜托底 / 密度收细值，**没有随加载结束复位**
    //   ⇒ 本次的 `screenDotPxFor` 会拿旧值当钳制范围，反解出的 `dotPx` 偏离面板基准
    //   （用户双日志实证：第二次的 dotPx 是第一次的 1.53×）⇒ `rho = -4ln(1-filmCov)/(π·px²)`
    //   变小 ⇒ `filmCap` 只剩首次的 **43%**（实测：薄膜封顶 2.1 万 → **0.9 万**、填充封顶
    //   11.2 万 → **5.1 万**、测得轮廓 186298px → **84525px**）⇒ 剪影只剩约 9000 个点，
    //   其中「大而亮的边缘点」沿模型边界连成**立方体边框**（用户红线标注截图实锤）。
    //   骨架新建 = 一次加载的起点，在此复位到面板基准最安全（首访/命中两路都覆盖）。
    {
      const dt0 = getSkeletonDotTuning();
      structSharedUniforms.uMinPtPx.value = dt0.minPx;
      structSharedUniforms.uMaxPtPx.value = dt0.maxPx;
    }
  }

  get parsedCount(): number { return this.revealed; }
  /** ★ 2026-09-29 审计补齐：与 PLY/SPZ 同名同义（已上屏点数）——此前 SOG 只有内部
   *   `revealed` 无 getter，跨格式消费方只能误用 parsedCount（实为显示水位）。 */
  get revealedCount(): number { return this.revealed; }
  get totalCount(): number { return this._count; }
  get isDisposed(): boolean { return this.disposed; }
  getBBox(): THREE.Box3 { return this.bbox; }

  /**
   * ★★ 统一轮廓标准测量（全格式共用 `auditOutlineCoverage`，2026-09-27 接入）：
   *   SOG 用索引绘制（idxArr 为显示水位，点序稀疏）→ idxArr 必须传，
   *   点径走**精确透视换算 + 屏幕钳制**，与 PLY/SPZ 同口径，跨格式数字可直接比较。
   */
  measureCoverage(vp: { camera: THREE.Camera; width: number; height: number }): OutlineAudit | null {
    {
      const w = window as unknown as Record<string, unknown>;
      w.__wbMcCalls = ((w.__wbMcCalls as number) ?? 0) + 1;
      w.__wbMcLast = { disposed: this.disposed, revealed: this.revealed, vp: !!vp, w: vp?.width ?? 0, h: vp?.height ?? 0 };
    }
    if (this.disposed || this.revealed <= 0) return null;
    const worldSize = (this.points.material as THREE.PointsMaterial).size;
    const worldPos = this.points.getWorldPosition(new THREE.Vector3());
    const dotPx = screenDotPxFor(
      worldSize, vp, worldPos,
      structSharedUniforms.uMinPtPx.value, structSharedUniforms.uMaxPtPx.value,
    );
    const audit = auditOutlineCoverage({
      points: this.points, posArr: this.positions, count: this.revealed, idxArr: this.idxArr,
      // ★ 测「实际上屏」口径（含密度截断）：首次调用时 drawCap=0 → 测全量并据此设定上限；
      //   之后的调用（门控）测的就是截断后的真实画面口径（数字与观感一致）
      //   ★ 薄膜期传 filmCap（2026-09-27）：薄膜/填充两层截断口径互不串线
      //   ★ 统一走 effectiveCap（全局锚 × 逐格上限），见 cellCap 注释的故障链
      vp, dotPx, drawCap: this.effectiveCap,
    });
    if (audit) {
      (window as unknown as { __wbCov?: unknown }).__wbCov = {
        kind: 'sog', skelCov: +audit.skelCov.toFixed(4), pixCov: +audit.pixCov.toFixed(4),
        silPx: audit.silPx, dotPx: +audit.dotPx.toFixed(2), drawnPts: audit.drawnPts,
        availableCov: +audit.availableCov.toFixed(4), map: audit.map,
      };
      // ★ 密度上限（照 PLY 已验证方案）：按实测轮廓面积封顶上屏点数，超出不画。
      //   ★ 必须单调不减（2026-09-27 修反馈死循环）：上限收紧 → 画出点变少 → 测得轮廓
      //   变小 → 上限更紧 → … 收敛到 silPx=200/5820 点（实测翻车）。填充期轮廓只会随
      //   铺开而增长，取 max 才是物理正确的方向。
      // ★★ 轮廓面积取「本轮最大值」并施加跨加载播种下限（见 silPxFloor / seedDensityAnchor 注释）：
      //   实测同一模型同机位两次加载 silPx 106688(已显示 55229) vs 61504(已显示 14650) —
      //   它随「已显示点数」变化，直接当锚就会形成「点少→测小→上限小→更稀」的反馈环。
      this.silPxMax = Math.max(this.silPxMax, audit.silPx);
      const capPx = Math.max(this.silPxMax, this.silPxFloor);
      this.drawCap = Math.max(this.drawCap, drawCapFor(capPx));
      // ★★ 薄膜期密度上限（2026-09-27）：rho(filmCov @ max(filmMinPx, dotPx)) × 轮廓面积。
      //   ★ 轮廓面积用【全量投影】（drawCap=0）测量——与当前截断无关的稳定锚，
      //   允许随相机取景变化重定标（缓存命中时剪影毫秒级上屏，取景飞行尚未落定，
      //   首测偏小；闭环复测修正），且不会「截断→轮廓变小→上限更紧」螺旋。
      if (!this.densityCapActive) {
        const px = Math.max(OUTLINE_STD.filmMinPx, audit.dotPx);
        const rho = (-4 * Math.log(1 - OUTLINE_STD.filmCov)) / (Math.PI * px * px);
        const full = auditOutlineCoverage({
          points: this.points, posArr: this.positions, count: this.revealed, idxArr: this.idxArr,
          vp, dotPx, drawCap: 0,
        });
        if (full && full.silPx > 0) {
          this.silPxMax = Math.max(this.silPxMax, full.silPx);
          const fullPx = Math.max(this.silPxMax, this.silPxFloor);   // ★ 同 drawCap：施加播种下限
          // ★★★ 必须与 drawCap 同款「单调不减」（2026-09-27 修薄膜封顶被反复压低）：
          //   旧写法是**覆盖写**，于是每次重测都可能把上限改小。而薄膜期的轮廓面积
          //   **只会随「已上屏点数增多 / 相机拉近」而增大**，方向单向 ⇒ 取 max 才是物理正确的方向
          //   （与下方 drawCap 的注释同一条论证：收紧 → 画出点变少 → 测得轮廓变小 → 上限更紧 → …
          //   实测收敛到极小值翻车）。
          //   用户双日志实证：第一次（miss，revealed 81.6 万）薄膜封顶 **2.1 万**；
          //   第二次（hit，revealed 69.6 万）**0.9 万**，轮廓 186298px → **84525px**，
          //   填充封顶 11.2 万 → **5.1 万** ⇒ 剪影只剩约 9000 点，边缘点连成「立方体边框」。
          this.filmCap = Math.max(this.filmCap, Math.max(1, Math.floor(rho * fullPx)));
        }
      }
    }
    // ★★ 逐格屏幕密度上限（2026-09-27 假轮廓修复）：全局 cap 只管平均管不了分布——
    //   密集面（墙面/地板/屋顶）局部密度 ≫ 平均 → 尘点叠成连续板 = 「假几何」
    //   （其域沙发 meta.json 灰板、西红柿屋顶亮片实锤）。
    //
    // ★★★ 必须放在 `if (audit)` **之外**（2026-09-27 修第二条自锁）：
    //   `auditOutlineCoverage` 依赖形态学闭运算求「轮廓区域」，点位过稀时膨胀/腐蚀
    //   填不平间隙 → `silN === 0` → **返回 null**。而「点过稀」恰恰可能是上一次截断的
    //   结果 ⇒ 若把逐格 pass 关在 if(audit) 内，就形成
    //     「截断 → 画面点稀 → audit 失败 → 上限永不更新 → 继续按旧小值截断」
    //   的**自锁**：画面永久停在「稀疏点 + 只看得见最密的边缘线」＝ 用户实测的
    //   「假框架轮廓 / 正方体网格，固定不动」。
    //   逐格 pass 只依赖「相机矩阵 + 点位置」（不依赖 audit），因此无条件执行、
    //   每次覆盖重算，锁死链即断。
    this.applyScreenDensityCap(vp);
    this.flushDraw();   // 立即生效（填充结束后不再有 reveal 批次）
    return audit;
  }

  /**
   * ★★ 逐格屏幕密度上限（2026-09-27 假轮廓修复）：
   * 把已 reveal 点投影到 4px 屏幕栅格，每格最多保留 K 颗（超出者 swap-partition
   * 到 idxArr 尾部、不进 drawRange）：
   *   · 薄膜期 K = ⌈0.55 × 16⌉ = 9（filmCov 颗粒口径）
   *   · 填充期 K = ⌈0.85 × 16⌉ = 14（彩色填充比薄膜密一档，但仍留暗隙）
   * 结果**覆盖写**独立字段 `cellCap`（禁 min 写回全局锚，见 cellCap 注释的故障链）；
   *   最终绘制上限 = `effectiveCap` = Min(全局锚, cellCap)。
   * 节流：≥600ms 且（相机或 revealed 变化）才重算；O(revealed) 投影 ~100ms/300 万点，
   * 摊销后可忽略。幕外/背面点恒保留（不计格），相机回转无 pop-in。
   * ★ idxArr 顺序被本方法打乱无副作用：绘制集 = 前缀（drawRange），颜色/样式按槽位寻址。
   */
  private lastCapPassAt = 0;
  private lastCapPassKey = '';
  private applyScreenDensityCap(vp: { camera: THREE.Camera; width: number; height: number }): void {
    const n = this.revealed;
    {
      const w = window as unknown as Record<string, unknown>;
      w.__wbCapCalls = ((w.__wbCapCalls as number) ?? 0) + 1;
      w.__wbCapSkip = { n, disposed: this.disposed, skipped: this.disposed || n < 50_000 };
    }
    if (this.disposed || n < 50_000) return;   // 小模型不构成灰板规模
    const now = performance.now();
    const cam = vp.camera as THREE.PerspectiveCamera;
    const key = `${cam.position.x.toFixed(1)},${cam.position.y.toFixed(1)},${cam.position.z.toFixed(1)},${n >>> 16}`;
    if (now - this.lastCapPassAt < 600 && key === this.lastCapPassKey) return;
    this.lastCapPassAt = now;
    this.lastCapPassKey = key;
    cam.updateMatrixWorld();
    const m = screenCapMat.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const e = m.elements;
    const CELL = 4;
    const gw = Math.max(1, Math.ceil(vp.width / CELL));
    const gh = Math.max(1, Math.ceil(vp.height / CELL));
    const cells = gw * gh;
    if (screenCapCounts.length < cells) screenCapCounts = new Uint32Array(cells);
    const counts = screenCapCounts.subarray(0, cells);
    counts.fill(0);
    // ★★ 边缘点独立计数（见 EDGE_CELL_FACTOR 注释）：边缘点除受总上限约束外，
    //   还受 `perCellEdge` 的专项上限 ⇒ 连续线被打散成点，"立体方框"不再成形。
    if (screenCapEdgeCounts.length < cells) screenCapEdgeCounts = new Uint32Array(cells);
    const edgeCounts = screenCapEdgeCounts.subarray(0, cells);
    edgeCounts.fill(0);
    const perCell = this.densityCapActive ? 14 : 9;
    const perCellEdge = Math.max(2, Math.round(perCell * (this.densityCapActive ? EDGE_CELL_FACTOR : 1)));
    const pos = this.positions;
    const idx = this.idxArr;
    let lo = 0;
    for (let r = 0; r < n; r += 1) {
      const i = idx[r];
      const x = pos[i * 3];
      const y = pos[i * 3 + 1];
      const z = pos[i * 3 + 2];
      const cx = e[0] * x + e[4] * y + e[8] * z + e[12];
      const cy = e[1] * x + e[5] * y + e[9] * z + e[13];
      const cw = e[3] * x + e[7] * y + e[11] * z + e[15];
      let keep = true;
      if (cw > 0.001) {
        const gx = ((cx / cw + 1) * 0.5) * gw;
        const gy = ((1 - cy / cw) * 0.5) * gh;
        if (gx >= 0 && gy >= 0 && gx < gw && gy < gh) {
          const cell = (gy | 0) * gw + (gx | 0);
          // ★ 总上限 + 边缘专项上限（后者只在填充期收紧，见 EDGE_CELL_FACTOR）
          const overTotal = counts[cell] >= perCell;
          const isEdge = this.silFlag[i] === 1;
          const overEdge = isEdge && edgeCounts[cell] >= perCellEdge;
          counts[cell] += 1;
          if (isEdge) edgeCounts[cell] += 1;
          keep = !overTotal && !overEdge;   // 格内超额 → 淘汰
        }
      }
      if (keep) {
        const t = idx[lo];
        idx[lo] = i;
        idx[r] = t;
        lo += 1;
      }
    }
    // ★★ 保留数写入**独立的逐格上限**，覆盖写（2026-09-27 修真 bug）。
    //   历史写法是把 lo 用 Math.min 写回 filmCap/drawCap —— 与「全局密度锚」共用变量，
    //   导致「取景飞行未落定」时算出的极小 lo 被永久钉死（缓存命中路径必然触发：
    //   剪影 400ms 上屏而取景尚未落定）。表现为「稀疏框架轮廓 + 画面静止不动」。
    //   逐格上限本就是「当前帧视觉状态」的产物，相机一变就该整体重算 ⇒ 覆盖写。
    //
    // ★★ 但覆盖写会带来**瞬时抖动**（2026-09-27 用户实测「第二次加载出现明显方框」）：
    //   lo 随（相机投影 × 水位 × 逐格竞争）逐帧瞬变，`min(全局锚, cellCap)` 跟着瞬变
    //   ⇒ 画面密度突然掉档。稀疏帧里「1D 边缘保留成连续线 / 2D 面被均匀削成散点」
    //   的对比被放大 ⇒ 看起来就是「斜插进模型的假方框」。
    //   实测同一模型两次加载：首次 37680→57368→57371→57587（单调）；
    //   **第二次出现 40431→14610→50406→57793 的 2.7× 低谷**（明显不对称）。
    //   处置：取最近 CELL_CAP_HOLD_MS 内的**最大值**——抹掉瞬时低谷；
    //   相机真正拉远时该窗过后自然跟随（不是永久钉死）。
    const nowMs = performance.now();
    if (nowMs - this.cellCapHiT > SogSkeleton.CELL_CAP_HOLD_MS) {
      this.cellCapHi = lo;
      this.cellCapHiT = nowMs;
    } else if (lo > this.cellCapHi) {
      this.cellCapHi = lo;
    }
    this.cellCap = this.cellCapHi;
    // ★★ 持久化收敛后的**全局锚**（= max(filmCap, drawCap)，不含瞬变的逐格上限），
    //   供下次加载播种 —— 见 capKey 注释的不对称实测。
    //   ⚠ 必须存全局锚而不是 `effectiveCap`：后者含逐格上限的瞬时低谷，存下去会污染下次加载。
    if (this.capKey && nowMs - this.capSavedAt > 1500) {
      this.capSavedAt = nowMs;
      const anchor = Math.max(this.filmCap, this.drawCap);
      if (anchor > 0) {
        try {
          // 一并存点径标定的两个来源（baseDiag / filmScale）——见 seedDensityAnchor 注释
          localStorage.setItem(SogSkeleton.CAP_STORE_PREFIX + this.capKey, JSON.stringify({
            c: Math.round(anchor), d: +this.baseDiag.toFixed(4), f: +this.filmScale.toFixed(4),
            s: Math.round(this.silPxMax),   // ★ 轮廓面积（抗「点少→测小→上限小」反馈环，见 silPxFloor）
          }));
        } catch { /* 隐私模式 / 配额满：静默忽略，不影响渲染 */ }
      }
    }
    // 探针（与 __wbCov 同口径：单次对象赋值，非遍历，开销可忽略）——e2e 判读上限是否被钉死
    (window as unknown as { __wbCap?: unknown }).__wbCap = {
      cellCap: this.cellCap, cellCapRaw: lo, filmCap: this.filmCap, drawCap: this.drawCap,
      effective: this.effectiveCap, revealed: n, perCell,
      cam: [+cam.position.x.toFixed(2), +cam.position.y.toFixed(2), +cam.position.z.toFixed(2)],
    };
    // ★ partition 打乱了 CPU 侧 idxArr 序 → GPU 索引缓冲已过期，必须整段重传，
    //   否则 drawRange 画出的仍是旧序（逐格截断对渲染不生效）。整段 = n×4B
    //   （300 万点 ≈ 12MB），节流在 600ms+相机/水位变化门控下摊销可接受。
    const idxAttr = this.points.geometry.getIndex();
    if (idxAttr) {
      idxAttr.addUpdateRange(0, n);
      idxAttr.needsUpdate = true;
      if (this.idxFlushed < n) this.idxFlushed = n;   // 已整段重传，防 flush 重复
    }
  }

  /** ★ 密集域包围盒（离群 floaters 鲁棒）：取景/机位校验/点径定标专用（按已 reveal 点算） */
  getDenseBBox(): THREE.Box3 {
    if (this.revealed >= 8 && (this.denseAt < 0 || this.revealed >= this.denseAt * 1.1)) {
      if (computeDenseBBox((k, out) => {
        const i = this.idxArr[k];
        out[0] = this.positions[i * 3];
        out[1] = this.positions[i * 3 + 1];
        out[2] = this.positions[i * 3 + 2];
      }, this.revealed, denseBBoxWork)) {
        this.denseBbox.copy(denseBBoxWork);
        this.denseAt = this.revealed;
      }
    }
    return this.denseBbox.isEmpty() ? this.bbox : this.denseBbox;
  }

  /**
   * ★ 稀疏抽样点立即上屏（SOG「轮廓先行」）：means 图隔 stride 抽样解码出的点
   * （散布全模型）一次性 admit → 全模型剪影瞬时呈现。抽样是超前散写 →
   * pos/col 走一次全量重传（143MB 级单次 ~50ms，之后顺序阶段回到范围上传）。
   */
  revealIndices(indices: ArrayLike<number>): void {
    if (this.disposed) return;
    for (let k = 0; k < indices.length; k += 1) this.admit(indices[k]);
    // ★ 全量重传只买一次（2026-09-26 提速）：抽样点位置在 Phase A 已全部写进骨架缓冲并
    //   整包传过；此后 reveal 只是往 idxArr 追加下标（admit 不写 position）→ 再设
    //   posScattered 会让后续每一批都白重传 30MB（实测 23 次增量 reveal = 690MB）。
    if (!this.posFulled) {
      this.posFulled = true;
      this.posScattered = true;
    }
    this.flushDraw();
  }

  /**
   * ★ 位置缓冲已被外部重写 → 申请一次全量重传（2026-09-30 渐进拼接用）：
   * revealIndices 只在首次消费 posScattered，若「粗点云先上屏、随后写全量/精化点位」，
   * 必须在写完后显式申请一次重传，否则补全的点位不会上传。
   */
  markPositionsDirty(): void {
    if (this.disposed) return;
    this.posScattered = true;
  }

  /**
   * ★★ 绘制序随机化（2026-09-27 截断偏斜修复）：把 [0, n) 的显示序 Fisher-Yates 洗牌。
   * idxArr 前段 = 剪影准入序（体素分级扫描按 Morton 文件序走，空间成簇）——任何
   * setDrawRange 尾部截断（薄膜 filmCap / 填充 drawCap）都会画出「空间上的一小块」。
   * 洗牌后截断 = 空间均匀随机子集。颜色（colorizeRange）与样式（writeStructAttr）
   * 都按【槽位】寻址，与绘制序解耦 → 洗牌零副作用。
   * 必须在剪影完整上屏后、任何截断生效前调用一次。
   */
  randomizeDrawOrder(n: number = this.revealed): void {
    if (this.disposed) return;
    const count = Math.min(n, this.revealed);
    if (count < 3) return;
    const idx = this.idxArr;
    for (let i = count - 1; i > 0; i -= 1) {
      const j = (Math.random() * (i + 1)) | 0;
      const t = idx[i]; idx[i] = idx[j]; idx[j] = t;
    }
    const idxAttr = this.points.geometry.getIndex();
    if (idxAttr) {
      idxAttr.addUpdateRange(0, count);
      idxAttr.needsUpdate = true;
      if (this.idxFlushed < count) this.idxFlushed = count;   // 已整段重传，防 flush 重复
    }
  }

  /**
   * ★★★ 2026-10-01 均匀填充序 v2（**固定置换 + 游标**；对齐 demo/PLY 口径，格式无关）
   *
   * 【缺陷】原实现是**顺序前缀**：`for (i = nextSeq; i < end; i++) admit(i)`。
   *   SOG 纹理行主序 + 转换器空间连贯写入 ⇒ 前缀 = 空间上一小块 ⇒ **一块一块亮**
   *   （方块/棋盘 + 硬竖缝扫掠）。用户两组序列图（cat / 港科大）实证。
   *
   * 【v1 的错误（自查纠正，勿重蹈）】v1 写成 `stripedIndex(k, end)`，而 `end` 每次调用都变
   *   ⇒ **同一个槽位 k 在不同调用里映射到不同下标** ⇒ 后一次算出已用过的下标（被 seen 吞掉），
   *   而另一些下标**永远轮不到** ⇒ 终态**填不满**，违反「终态必须全量」红线。
   *
   * 【v2 正确做法】置换的**域固定为 _count**（一次确定、全程不变），用一个**游标**在置换上顺序推进：
   *   · 游标处的下标**尚未就绪**（≥ bound）⇒ 停在原地等 n 增长（**不跳过、不丢弃**）
   *   · 已就绪 ⇒ 放行并推进游标
   *   正确性：游标单调扫完全排列；每个下标 j 终会等到 bound=_count ⇒ **必然恰好全部放行一次**
   *     （seen 去重 + 全排列双射）⇒ 终态全量 ✓
   *   均匀性：任一时刻已放行集合 = { P[j] : j < cursor, P[j] < bound }，即**可用范围内的均匀子集**
   *     ⇒ 任意进度都整片均匀铺开（正是 demo「任意进度每个条纹密度相同」）✓
   *
   * 【安全性】只放行 `P[j] < bound`（当前就绪范围）⇒ **绝不取未解码下标，无垃圾几何**；
   *   乱序下标由既有 `posScattered` 通道兜底（flushDraw 全量重传一次，之后 posWater=_count）。
   *
   * 【回滚】`SOS_FILL_UNIFORM = false` ⇒ 置换退化为恒等（P[j]=j）⇒ 与旧顺序前缀**逐字节等价**。
   * 【覆盖格式】sog / meta.json（本路径）；ply / splat / ksplat 走 PointCloudSkeleton 的 stripedIndex；
   *   spz 解码为 32B splat 后走上述之一；viewer26 引擎侧 .splat 走 Morton+条纹水位、其余走哈希闸门。
   */
  reveal(n: number): void {
    if (this.disposed) return;
    const total = this._count;
    const bound = Math.min(Math.max(n, 0), total);
    let scattered = false;
    // §3.2 契约里的 progress（[0,1]）：每次 reveal 更新一次（不是每点一次，零额外开销）
    if (total > 0) this.fxCtx.progress = Math.min(1, this.revealed / total);
    // ★ 策略延迟解析（首次 reveal 时装配；此后固定，避免中途换策略导致重复/遗漏放行）
    if (!this.fxStrategy) {
      // ★ 密集盒而非全量 AABB（项目铁律 §2：离群点/取景/点径定标一律用 getDenseBBox）。
      //   原先这里用 this.bbox（随 admit 单调增长的全量盒），与引擎栈 m23 的逐轴 2%/98%
      //   分位盒**同名字不同义**（P1-3 两栈对齐才发现的偏差）⇒ 同一个「center」在两栈指向
      //   不同的点，形状类策略移植过去就跑偏。
      const box = this.getDenseBBox();
      const has = !box.isEmpty();
      // 先用 min/max 直接算中心（不经过 Vector3）⇒ 之后 getSize 复用 bboxTmp 不会踩脏
      const c = has
        ? [(box.min.x + box.max.x) * 0.5, (box.min.y + box.max.y) * 0.5, (box.min.z + box.max.z) * 0.5]
        : null;
      const r = has ? box.getSize(bboxTmp).length() * 0.5 : 0;
      this.fxCtx = {
        count: total,
        positions: this.positions,
        center: c ?? undefined,
        radius: has ? r : undefined,
        // §3.2 契约补全（两栈逐字段对齐）：与 center/radius 同源的密集盒 + 装配时刻 + 进度
        bbox: has
          ? { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] }
          : undefined,
        time: (typeof performance !== 'undefined' ? performance.now() : 0) / 1000,
        progress: 0,
      };
      this.fxStrategy = getStrategy(resolveFxName(1));
    }
    const fx = this.fxStrategy;
    while (this.fillCursor < total) {
      const i = fx(this.fillCursor, total, this.fxCtx);
      if (i >= bound) break;                 // 尚未就绪 ⇒ 原地等待，下批继续
      if (i !== this.fillCursor) scattered = true;
      if (!this.seen[i]) this.admit(i);
      this.fillCursor += 1;
    }
    if (scattered) this.posScattered = true;
    this.nextSeq = this.fillCursor;          // 与 flushDraw 的顺序上传判定保持同一语义
    this.flushDraw();
  }

  /** 单点纳入显示（seen 去重 + 增量 bbox） */
  private admit(i: number): void {
    // ★★ 槽位下标必须夹在 [0,_count)（2026-10-28 抓栈定位）：buildBitReversePerm 的长度是
    //   2^⌈log2(skCount)⌉，溢出槽位填 -1；渐进拼接档 `revealIndices(perm.subarray(0,end))`
    //   直接把它们喂进来（填充期的 advanceBitRevReveal 有 k>=0 卫兵，这条没有）。
    //   `seen` 是 Uint8Array ⇒ seen[-1] 恒 undefined、写回也丢 ⇒ 去重完全失效：每个 -1 每轮
    //   都再 admit 一次，`revealed` 无上限虚增越过 skCount，且 idxArr 里落下 0xFFFFFFFF。
    //   后果三连：① 索引缓冲上传越界（WebGL: bufferSubData srcOffset+length too large，
    //   实测 45 次/加载）② aPtSize 脏区上界被 0xFFFFFFFF 撑成 2^32 长度上传 ③ 这些下标
    //   越界取顶点 ⇒ 全部画在原点（即历史「补显的点堆成一小坨」现象）。
    if (i < 0 || i >= this._count) return;
    if (this.seen[i]) return;
    this.seen[i] = 1;
    const x = this.positions[i * 3];
    const y = this.positions[i * 3 + 1];
    const z = this.positions[i * 3 + 2];
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      this.bbox.expandByPoint(bboxTmp.set(x, y, z));
    }
    this.idxArr[this.revealed] = i;
    this.revealed += 1;
  }

  /**
   * ★ 逐点结构样式（结构感知剪影）：
   * @param edge true=边缘点（结构顶），false=内部点
   * @param silhouette true=剪影期样式（边缘大而亮/内部小而暗），false=填充态（边缘描边/内部中性）
   */
  markStructure(i: number, edge: boolean, silhouette: boolean): void {
    if (this.disposed || i < 0 || i >= this._count) return;
    this.silFlag[i] = edge ? 1 : 0;   // 供 refreshDepthEdges 求并集
    this.silhouetteMode = silhouette;
    writeStructAttr(
      this.points.geometry, i,
      edge ? (silhouette ? SILH_EDGE_SIZE : FILL_EDGE_SIZE) : (silhouette ? SILH_INTERIOR_SIZE : 1),
      edge ? 1 : (silhouette ? SILH_INTERIOR_SHADE : 1),
    );
    this.attrDirty = true;
  }

  /**
   * ★★ 屏幕空间深度边缘刷新（视角无关轮廓）：与抽样期列高判定取并集写回逐点样式。
   * SOG 剪影期点少（10 万级）但空间覆盖全，深度突变判定在这里性价比最高——
   * 骨架一亮起就能看到建筑体块描边，填充期继续跟着相机更新轮廓线。
   * @param force true 跳过节流（切机位 / 重载 / 重置后立刻重算）
   */
  refreshDepthEdges(camera: THREE.Camera, force = false): void {
    if (this.disposed || this.revealed === 0) return;
    const now = performance.now();
    if (!force && now - this.lastEdgeScan < DEPTH_EDGE_INTERVAL) return;
    // ★ 骨架已全量填满 → 终态停扫（2026-09-25）：与 PointCloudSkeleton 同口径。
    //   骨架最终由 SplatMesh 交叉淡入接管，残留描边不会留在终态写实画面；
    //   但填满后继续每 240ms 空扫全量点是纯浪费，故此处同样收尾停扫。
    //   resumeEdgeScan() 可放行一轮，之后自动回落。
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
    det.scan(this.positions, this.idxArr, this.revealed, camera.matrixWorldInverse, camera.projectionMatrix, this.structScale());
    const geom = this.points.geometry;
    const sil = this.silhouetteMode;
    let dirty = false;
    for (let r = 0; r < this.revealed; r += 1) {
      const i = this.idxArr[r];
      // ★ 脏区范围跟踪（flush 只传这一段，见 flushDraw）
      if (i < this.attrLo) this.attrLo = i;
      if (i > this.attrHi) this.attrHi = i;
      const edge = this.silFlag[i] || det.out[r] ? 1 : 0;
      if (edge === this.silFlag[i]) continue;
      this.silFlag[i] = edge;
      if (sil) {
        writeStructAttr(geom, i, edge ? SILH_EDGE_SIZE : SILH_INTERIOR_SIZE, edge ? 1 : SILH_INTERIOR_SHADE);
      } else {
        writeStructAttr(geom, i, edge ? FILL_EDGE_SIZE : 1, 1);
      }
      dirty = true;
    }
    if (dirty) {
      this.attrDirty = true;
      this.flushDraw();
    }
  }

  /**
   * ★ 骨架填满 → 收尾并停止深度边缘扫描（2026-09-25）。
   *
   * 刻意**不做**全量样式重建（与 PointCloudSkeleton 不同的取舍，原因如下）：
   * SOG 的结构判定器 struct/vox 是加载函数内的局部变量，SogSkeleton 类内并不持有，
   * 想回到「纯结构基线」就只能靠猜着写值，反而可能抹掉 recall 判定；而骨架随后会被
   * SplatMesh 交叉淡入接管、本体淡出，残留描边不会留在终态写实画面。
   * 这里只保证「最后一帧样式确实已上传」即止。
   */
  private finishEdgeScan(): void {
    if (this.disposed || !this.edgeScanActive) return;
    this.edgeScanActive = false;
    this.attrDirty = true;
    this.flushDraw();
  }

  /**
   * 重新开启深度边缘扫描（重载 / 重置场景 / 想再看一次轮廓时调用）。
   * ★ 语义是「放行一轮」而非长期开启：reveal 水位一旦已满，下一帧会自动再次停扫。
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

  /** ★ 抽样期位置已整包上传过一轮（此后 reveal 只追加下标，无需再触发全量重传） */
  private posFulled = false;

  /**
   * ★★ 第二层「彩色颗粒填充」（2026-09-26 用户定稿）：把 [fromSlot, toSlot) 的颜色上传。
   * 颜色值由加载函数写入**共享的**颜色缓冲（`skColorsArr`）——按「已解码顺序前缀」染色，
   * 与解码同序 ⇒ 只需范围上传，零额外遍历、零额外分配。
   * 薄膜色底座在构造时已随首帧整包上传（见 SogSkeleton 构造注释）。
   */
  colorizeRange(fromSlot: number, toSlot: number): void {
    if (this.disposed || toSlot <= fromSlot) return;
    const colAttr = this.points.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!colAttr) return;
    colAttr.addUpdateRange(fromSlot * 3, (toSlot - fromSlot) * 3);
    colAttr.needsUpdate = true;
  }

  /** GPU 上传：idx 恒范围追加；pos/col 抽样散写走一次全量、顺序推进走范围增量 */
  private flushDraw(): void {
    const geom = this.points.geometry;
    // ★ 密度上限截断（2026-09-27，照 PLY 已验证方案）：超出「点/像素上限」的点不上屏。
    //   实测：SOG 149 万点 / 23.5 万轮廓像素 = 6.3 点/像素（超上限 10 倍）→ 饱和成亮面
    //   （均亮 188.7、grain 0.104）。
    //   ★★ 截断前提（2026-09-27 修正）：「索引几何按 reveal 序均匀截取」只对 PLY 成立——
    //   SOG 的剪影 reveal 序是体素准入序（Morton 文件序，空间成簇），尾部截断画出的是
    //   「空间上的一小块」（实证：填充期八分位直方图 18% vs 53.5%）。剪影上屏后必须先
    //   randomizeDrawOrder 洗牌，截断才是空间均匀子集。
    // ★ 唯一求值点 effectiveCap = Min(全局锚, 逐格上限)；两个来源各自覆盖重算
    const activeCap = this.effectiveCap;
    geom.setDrawRange(0, activeCap > 0
      ? Math.min(activeCap, this.revealed)
      : this.revealed);
    const idxAttr = geom.getIndex();
    if (idxAttr && this.revealed > this.idxFlushed) {
      idxAttr.addUpdateRange(this.idxFlushed, this.revealed - this.idxFlushed);
      idxAttr.needsUpdate = true;
      this.idxFlushed = this.revealed;
    }
    // ★ 逐点结构样式脏上传（2026-09-26 提速）：按本轮实际写过的下标区间增量上传。
    //   原先无脑 needsUpdate=全量重传（150 万点 ≈ 12MB/轮），扫描一停就白省，故保留
    //   「无区间 = 全量」语义：buildStructFillState 那类全量重建不设区间即整包上传。
    if (this.attrDirty) {
      const sizeAttr = geom.getAttribute('aPtSize') as THREE.BufferAttribute;
      const shadeAttr = geom.getAttribute('aPtShade') as THREE.BufferAttribute;
      if (this.attrHi >= this.attrLo) {
        const len = this.attrHi - this.attrLo + 1;
        sizeAttr.addUpdateRange(this.attrLo, len);
        shadeAttr.addUpdateRange(this.attrLo, len);
      }
      sizeAttr.needsUpdate = true;
      shadeAttr.needsUpdate = true;
      this.attrDirty = false;
      this.attrLo = Number.MAX_SAFE_INTEGER;
      this.attrHi = -1;
    }
    const posAttr = geom.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = geom.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (this.posScattered) {
      // 全量重传（数组全长）：抽样点可落在顺序进度之外的任意下标
      posAttr.addUpdateRange(0, posAttr.array.length);
      posAttr.needsUpdate = true;
      if (colAttr) { colAttr.addUpdateRange(0, colAttr.array.length); colAttr.needsUpdate = true; }
      this.posScattered = false;
      this.posWater = this._count;
    } else if (this.nextSeq > this.posWater) {
      // 顺序推进 → 范围式增量上传（597 万点避免每批重传 143MB）
      const seg = (this.nextSeq - this.posWater) * 3;
      posAttr.addUpdateRange(this.posWater * 3, seg);
      posAttr.needsUpdate = true;
      if (colAttr) { colAttr.addUpdateRange(this.posWater * 3, seg); colAttr.needsUpdate = true; }
      this.posWater = this.nextSeq;
    }
    // 首个点显示时用实时包围盒定标点尺寸（★ 密集盒：离群点撑爆全盒 → 点径巨大会糊屏）
    if (this.revealed > 0 && this.idxFlushed === this.revealed && !this.bbox.isEmpty()) {
      this.refreshDotSize();
    }
  }

  /** ★ 薄膜闭环点径倍率（applyFilmClosedLoop 写入；1 = 面板定标值） */
  private filmScale = 1;

  /** ★ 点径落地（与 PointCloudSkeleton 同源口径）：定标 × 增益 ×（薄膜闭环倍率） */
  /**
   * ★ L4 接管时把填充期色调平滑推到 1.0（见 `SkeletonLike.finishTone` 注释，与 PLY 路径同款）。
   * 用 ~400ms 短过渡而非直接赋值，避免把亮度跳变从「填充期末」挪到「接管瞬间」。
   */
  finishTone(durationMs = 1000): void {
    if (this.isDisposed) return;
    const m = this.points.material as THREE.PointsMaterial;
    if (m.color.r >= 0.999) return;                       // 色调已满 → no-op
    const from = m.color.r;
    const t0 = performance.now();
    const step = (): void => {
      const k = Math.min(1, (performance.now() - t0) / Math.max(1, durationMs));
      m.color.setScalar(from + (1 - from) * k);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  refreshDotSize(): void {
    if (this.disposed) return;
    const mat = this.points.material as THREE.PointsMaterial;
    if (!this.calibrated && !this.bbox.isEmpty()) {
      this.baseDiag = this.getDenseBBox().getSize(new THREE.Vector3()).length();
      this.calibrated = true;
    }
    if (!this.calibrated) return;
    mat.size = calibrateSkeletonPointSize(this.baseDiag) * dotTuning.gain * this.filmScale;
  }

  /**
   * ★★ 薄膜闭环定标（2026-09-27，与 PLY 同一标准 OUTLINE_STD.filmCov）：
   *   按实测密度反推目标屏幕点径 → 换算回世界点径倍率落地。
   *   ★ 此前 SOG 薄膜直接用面板 maxPx（2.5px 大亮点）→ 均亮 221（用户截图的"白块"）。
   *   闭环后点径收敛到「暗尘颗粒」区间（与首页轮播蝴蝶基准一致）。
   */
  applyFilmClosedLoop(vp: { camera: THREE.Camera; width: number; height: number }): OutlineAudit | null {
    {
      const w = window as unknown as Record<string, unknown>;
      w.__wbFilmCalls = ((w.__wbFilmCalls as number) ?? 0) + 1;
    }
    // ★ 2026-09-27 三段收敛：① 首测（顺带一次性定标 filmCap 并截断生效）→
    //   ② 复测（截断后的真实密度口径）→ 按它反解目标点径 → ③ 终测返回真实口径。
    //   此前单段测的是「未截断全量」的密度（西红柿 2.26 点/px）→ targetDotPx 反解出
    //   0.55px 亚像素点径 → 被 filmMinPx 钳住 → 闭环失效，薄膜停在饱和亮面。
    this.measureCoverage(vp);
    const audit = this.measureCoverage(vp);
    if (!audit || audit.drawnPts <= 0 || audit.dotPx <= 0) return audit;
    const target = targetDotPx(audit.drawnPts / Math.max(1, audit.silPx), OUTLINE_STD.filmCov);
    this.filmScale = Math.min(2, Math.max(0.3, target / audit.dotPx));
    this.refreshDotSize();
    return this.measureCoverage(vp);   // 复测：返回闭环后的真实口径
  }

  /**
   * ★ W2（2026-09-29 审计 P0-3）：填充完整度不足时的闭环放大点径——按因子上调
   *   filmScale 后重定标。屏幕点径上限由 structSharedUniforms.uMaxPtPx 钳制
   *   （screenDotPxFor），与 PLY 的 FILL_MAX_PX 同源，天然防马赛克。
   *   供「skelCov < minSkelCov → 放大点径重测」循环使用（对齐 PLY 填充门控）。
   */
  raiseDotScale(factor: number): void {
    if (this.disposed || !(factor > 1)) return;
    this.filmScale = Math.min(2, this.filmScale * factor);
    this.refreshDotSize();
  }

  fadeOutAndDispose(splat: { opacity: number }, durationMs = 2200): void {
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

/** webp → 原始像素字节（数据纹理无色彩管理，getImageData 即文件字节） */
function webpPixels(img: ImageBitmap | HTMLImageElement): Uint8ClampedArray {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, img.width, img.height).data;
}

const SOG_SH_C0 = 0.28209479177387814;

/** webp RGBA 像素行的字节偏移（第 i 个 splat） */
function sogsPixelOffset(i: number, w: number): number {
  return (Math.floor(i / w) * w + (i % w)) * 4;
}

const clamp01b = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * ★★ SOGS 全量自解码 → SplatMesh（2026-09-24，SOG/meta.json 渲染单一真源）。
 *
 * 背景（实锤）：spark 2.2.0 的 wasm fileType 白名单**拒绝 "pcsogs"**（meta.json 目录
 * 显式 fileType 必报 "Invalid file type: pcsogs"），仅 .sog ZIP（PK 魔数自动识别
 * PCSOGSZIP）可用；且 worker 侧没有任何 unpacked SOGS 多文件拉取逻辑——
 * 2.1.0 → 2.2.0 升级只做了类型级检查，运行时回归漏掉了 meta.json 流式路径。
 *
 * 本函数自己把 SOGS 解码成完整泼溅数据（公式与 viewer26/Spark GPU 着色器逐一对照，
 * 已在真实 179.5 万点文件上验证 bbox/颜色域）：
 *   means_l/u → 位置；quats → 旋转（qmode 最大分量还原）；scales → codebook/线性 → exp；
 *   sh0 → 颜色 + 透明度。v1/v2 meta 均支持。SH 高阶项忽略（基色渲染，观感已足够）。
 *
 * 流程：并行拉取 webp（逐文件进度）→ means+sh0 先解码 → **真实颜色骨架先行上屏** →
 * quats/scales 解码 → utils.setPackedSplat 打包 → SplatMesh(packedSplats) → 无缝衔接退场。
 *
 * @param source meta.json 目录 URL，或 .sog ZIP 单文件 URL（内部 fflate 解包，同样走本管线）
 */
// ★★ 轮廓剪影 IndexedDB 缓存（2026-09-26）——实现已抽到 utils/silhouetteCache.ts 单一真源，
//   SOG / PLY·SPLAT / SPZ 三条渐进路径共用（含 key 规范化、内容指纹、量化、LRU 淘汰、
//   统一探针）。本文件只负责「何时查 / 何时写 / 命中后怎么回填骨架」。

/**
 * meta.json 里**用到的**字段（2026-10-02 清 eslint any 时补的类型；原先是 `meta: any`）。
 * means / sh0 / quats / scales 都是「一张或若干张 webp + 量化域」的同一形状 ⇒ 抽 SOGAttrMeta。
 * `[k: string]: unknown` 保留索引签名：meta.json 里其它字段（version/count/…）照读不误，
 * 只是**用到的**这些被显式钉住 —— 字段名拼错 ⇒ 编译期红，不会在运行时变静默 undefined。
 */
interface SOGAttrMeta {
  /** 属性图文件列表（webp）；渐进路径下可能有 2 张（means_l / means_u），其余表通常 1 张 */
  files?: string[];
  /** 量化域最小值（v1 水准：mins/maxs 显式给出） */
  mins?: number[];
  /** 量化域最大值 */
  maxs?: number[];
  /** v2 码本（v1 由 means.min/max 直接导出） */
  codebook?: number[];
}

interface SOGMeta {
  count?: number;
  version?: number;
  means?: SOGAttrMeta;
  sh0?: SOGAttrMeta;
  quats?: SOGAttrMeta;
  scales?: SOGAttrMeta;
  [k: string]: unknown;
}

export async function loadSogsFullSplat(
  source: string,
  opts: {
    onProgress?: (percent: number) => void;
    onSkeleton?: (s: SkeletonLike | null) => void;
    /** ★ 阶段回调（接入调用方页面日志；同时仍输出 console） */
    onStage?: (msg: string) => void;
    /**
     * ★ 渐进模式（默认 true=「先轮廓骨架」）：means 图隔 stride 抽样解码出稀疏剪影
     * 先上屏（SOG 数据在 webp 里无法 HTTP Range 采样，抽样解码就是它的"Range"），
     * 再全量逐批加密写实。false=跳过剪影直接顺序加密。
     */
    outlineFirst?: boolean;
    /** ★ 中止信号：切换模型时立即停下载/停解码（调用方负责清理已挂出的骨架） */
    signal?: AbortSignal;
    /**
     * ★★ 渐现水位广播（2026-09-26）：每档 numSplats 变化时回调当前显示点数。
     * HUD 计数必须用这个，禁直读 packed.getNumSplats()——Spark 排序器会回写该值
     * （浏览器实测 89.7万→139.1万→倒退 89.7万→169万乱跳），用户观感=「卡在 80 多万」。
     */
    onWatermark?: (n: number) => void;
    /**
     * ★★ ZIP 包内 meta 起点取景回调（2026-09-27「假立体小盒子」修复）：
     * .sog 整包的 meta.json 在包内，调用方无法像 meta.json 目录那样在加载前取景——
     * 整个 83MB 下载期间相机停在默认机位，剪影上屏即「边视带/小线框」（用户截图实证），
     * 直到填充期骨架 30% 自动取景才飞到正确机位。解包拿到 meta 第一时间回调
     * means.mins/maxs，调用方立刻 fitCamera → 薄膜第一帧就在正确机位。
     * 仅 ZIP 分支回调（meta.json 目录模型由调用方在加载前自行起点取景，避免二次飞行）。
     */
    onMeansBBox?: (mins: number[], maxs: number[]) => void;
    /** ★★ 视口提供者（2026-09-27 统一标准）：真实屏幕投影覆盖率门控需要相机 + 画布尺寸 */
    getViewport?: () => { camera: THREE.Camera; width: number; height: number } | null;
    /**
     * ★★ iframe 四层预览模式（2026-09-29）：填充/纹理浮现完成后保留粒子骨架、
     * 不构建最终 SplatMesh（最终模型由 viewer26 引擎渲染），返回 null 交棒。
     */
    previewOnly?: boolean;
  } = {},
): Promise<SplatMeshLike | null> {
  const t0 = performance.now();
  silProbeReset();   // ★ 每轮加载重置探针
  const stage = (msg: string) => {
    // ★ 开发期计时日志（2026-09-27 审查整改）：生产/测试控制台不该被内部计时刷屏，
    //   一律 DEV-only；需要常显时应走 onStage（页面日志面板）而不是 console。
    if (import.meta.env?.DEV) {
      console.log(`[SogsSplat] ${msg}（+${((performance.now() - t0) / 1000).toFixed(2)}s）`);
    }
    opts.onStage?.(msg);
  };
  /**
   * 重活之间让出主线程：进度条/FPS 持续可读，阶段卡点也一目了然。
   * ★★ 可见性感知（2026-09-26 实锤修复）：setTimeout(0) 在【后台标签页】被 Chrome
   *   钳制到 1 次/秒、持续后台 5 分钟后仅 1 次/分钟（节能模式甚至整页冻结）——
   *   用户「加载后切窗口打字」回来看到填充卡在 90%、剪影只剩碎片（其域沙发实测
   *   两张截图同卡 32.8万 splats）。MessageChannel 派发的宏任务不走定时器钳制
   *   （React scheduler 同款），后台照常全速推进；前台保持 setTimeout(0) 原行为。
   */
  const mcYield = (): Promise<void> =>
    new Promise<void>((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        resolve();
      };
      ch.port2.postMessage(0);
    });
  /**
   * ★ 临时诊断埋点（2026-10-03，`?wbsogdbg=1` 才生效）：用于定位「大 SOG 包填充段静默停滞」。
   *   背景：173 万点 SOG 卡在 92% 且**零 pageerror / 零挂起 fetch / 零挂起图片解码**，
   *   主线程空闲 ⇒ 常规探针无法定位，必须在每个 await 前后打印才能夹出真凶。
   *   默认关闭 ⇒ 生产路径逐字不变；定位完成后可整体删除。
   */
  const sogDbgOn = typeof location !== 'undefined' && /(\?|&)wbsogdbg=1/.test(location.search);
  const dbg = (m: string): void => {
    if (!sogDbgOn) return;
    try {
      const g = window as unknown as { __sogTrace?: unknown[] };
      (g.__sogTrace ??= []).push(m);
    } catch { /* ignore */ }
    console.log('[SOGDBG] ' + m);
  };
  dbg('Z0 埋点信道就绪');
  const yieldUI = (): Promise<void> => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      try {
        return mcYield();
      } catch {
        /* MessageChannel 不可用 → 落回定时器（最坏走钳制，不自死） */
      }
    }
    return new Promise<void>((r) => setTimeout(r, 0));
  };

  // ★★ 进度唯一真源：单调不减出口（审计 P1-7，2026-09-29 修「92→90 回退」）
  //   —— 三处 Stage 各自按自己的口径起算，段间/迭代间出现「后报 < 先报」的倒退：
  //     ① 剪影快路径报 92(:1658/:1769) → 填充循环按 90+×8 起算(:2208 首次≈90)
  //        ⇒ 进度条肉眼可见从 92 倒回 90；
  //     ② 目录两段式 doFetch 各自 doneCount 从 0 起算 ⇒ 第二段开头从 ≈40 掉回接近 0。
  //   收敛为单一出口：所有阶段一律经 reportPct 上报，只放行严格更大的值，
  //   下行静默丢弃 ⇒ 外部进度条严格单调递增（符合审计「抽统一映射表」的修法）。
  let lastPct = -1;
  // ★ 每次加载重置序列表（2026-09-30 审查补）：`lastPct` 是**本次调用**的函数局部态，
  //   而 `__wbPctSeq` 挂在 window 上**跨加载存活**——若不重置，第二次加载会把新序列
  //   续在上次的 [1..100] 之后，呈现「100 → 1」的**假回退**，令单调断言误判。
  //   ★ 此缺陷易被掩盖：若调用方/探针每次跑前手动清空则看不出来，必须在入口自兜住，
  //     令 lastPct 与序列的生命周期对齐（同为「每次加载」）。
  (window as unknown as { __wbPctSeq?: number[] }).__wbPctSeq = [];
  const reportPct = (rawPct: number): void => {
    if (!opts.onProgress) return;
    const v = Math.max(0, Math.min(100, Math.round(rawPct)));
    if (v <= lastPct) return;   // 单调闸门：同值/下行不重复上报
    lastPct = v;
    opts.onProgress(v);
    // ★ 调试出口：上报序列快照（e2e 可据此断言「单调不减」，P1-7 的回归证据）
    ((window as unknown as { __wbPctSeq?: number[] }).__wbPctSeq ??= []).push(v);
  };
  const isZip = /\.sog($|\?)/i.test(source);
  // ★ 必须就地初始化（2026-09-29 修复「SOG/meta.json 预览全灭」）：目录分支原靠
  //   fetchDataFiles 内 files={} 兜底，两段式重构后 doFetch 直接 files[k]=data ——
  //   未初始化 = TypeError 静默炸掉整条管线（Network 实锤：fetch 200 后无下文）
  let files: Record<string, Uint8Array> = {};
  // ★ meta.json 按**用到的字段**声明类型（原先 `meta: any` ⇒ 整张表隐形，属性图名字
  //   拼错也是静默 undefined，运行时才发现）。索引签名仍留 unknown ⇒ 老字段照用不误。
  let meta: SOGMeta | null;
  let baseUrl: string;
  // ★ 数据文件拉取函数（目录分支定义）：两段式（2026-09-29「SOG 预览无粒子」修复）——
  //   'silhouette' 只拉剪影必需（means+sh0，约 2-3 成体积）→ 剪影不再等全量 80MB；
  //   'all' 补拉 quats/scales 供填充期（与剪影扫描并行预热，Phase B 前 await 收口）
  let fetchDataFiles: ((scope?: 'silhouette' | 'all') => Promise<void>) | null = null;

  /**
   * meta.json 用到的字段（means / sh0 / quats / scales 共用「一张 or 多张webp」的形状，
   * 故抽成 SOGAttrMeta）。只声明用到的 —— 少一个 ⇒ 编译期就红，不会在运行时才发现。
   */
  const optionalPixels = async (attr: SOGAttrMeta | null | undefined): Promise<Uint8ClampedArray | null> => {
    const file = attr?.files?.[0];        // 多图表只取第一张（剪影/填充都按单张解码）
    if (!file) return null;
    try {
      const img = await bitmapOf(lookup(file));
      if (img.width !== w || img.height !== meansH) {
        console.warn(`⚠️ SOG 属性图尺寸不符（${img.width}×${img.height}，期望 ${w}×${meansH}），退默认值`);
        return null;
      }
      return webpPixels(img);
    } catch (e) {
      console.warn('⚠️ SOG 属性图解码失败（退默认值，不阻断）:', e);
      return null;
    }
  };

  if (isZip) {
    // ── .sog ZIP：整包下载 → fflate 解包（与 Spark PCSOGSZIP 同源数据）──
    const resp = await fetch(source, { signal: opts.signal });
    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
    const total = Number(resp.headers.get('content-length') || 0);
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      throwIfAborted(opts.signal);
      const { done, value } = await reader.read();
      if (value) {
        chunks.push(value);
        received += value.length;
        if (total > 0) reportPct(Math.round((received / total) * 88));
      }
      if (done) break;
    }
    const zipBytes = concatU8All(chunks);
    reportPct(89);
    stage(`ZIP 下载完成 ${Math.round(zipBytes.length / 1048576)}MB，开始解包…`);
    // ★ S2-2：解包移入 Web Worker——fflate unzipSync 对 29MB 包实测主线程阻塞 110.5s
    //   （进度条冻结、画布输入卡死）。worker 路径 zip 字节/解包产物全部 transfer 零拷贝；
    //   worker 不可用（CSP/file://）或崩溃时自动回落主线程 unzipSync（与旧实现逐字节等价）。
    const unzipped = await unzipSogZip(zipBytes, opts.signal);
    files = {};
    meta = null;
    for (const [name, data] of Object.entries(unzipped)) {
      const base = name.split(/[\\/]/).pop()!;
      if (base === 'meta.json') {
        meta = JSON.parse(new TextDecoder().decode(data));
      } else {
        files[base] = data;
      }
    }
    if (!meta) throw new Error('SOG 包内无 meta.json');
    stage(`ZIP 解包完成：${Object.keys(files).length} 个数据文件`);
    baseUrl = '';
    // ★★ ZIP 起点取景（见 onMeansBBox 注释）：解包即回调，薄膜第一帧即正确机位
    {
      const mn = meta?.means?.mins as unknown;
      const mx = meta?.means?.maxs as unknown;
      if (Array.isArray(mn) && Array.isArray(mx) && mn.length === 3 && mx.length === 3) {
        opts.onMeansBBox?.(mn as number[], mx as number[]);
      }
    }
  } else {
    // ── meta.json 目录：逐文件并行拉取（进度按文件数均分）──
    baseUrl = source.slice(0, source.lastIndexOf('/') + 1);
    const metaResp = await fetch(source, { signal: opts.signal });
    if (!metaResp.ok) throw new Error(`HTTP ${metaResp.status}`);
    meta = await metaResp.json();
    // ★★ 流式路径起点取景（2026-09-27 与 ZIP 路径对齐，修「假立体小盒子」）：
    //   ZIP 分支在解包后回调 `onMeansBBox` 把相机放到 meta 包围盒（见上方 854 行），
    //   流式分支此前**完全没有这一步** ⇒ 骨架第一帧停在「上一个模型机位/默认机位」
    //   ⇒ 模型在屏幕上错位/过小，剪影期只有墙角线可见 = 用户实测的
    //   「稀疏的立体框架 / 正方体网格」。这里 meta 一拿到就回调（早于骨架上屏，时机更优）。
    {
      const mn = meta?.means?.mins as unknown;
      const mx = meta?.means?.maxs as unknown;
      if (Array.isArray(mn) && Array.isArray(mx) && mn.length === 3 && mx.length === 3) {
        opts.onMeansBBox?.(mn as number[], mx as number[]);
      }
    }
    const fetchFile = async (file: string): Promise<Uint8Array> => {
      const r = await fetch(baseUrl + file, { signal: opts.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${file}`);
      return new Uint8Array(await r.arrayBuffer());
    };
    // ★ 数据文件拉取抽成函数 + 两段式（2026-09-29「SOG 预览无粒子」修复）：
    //   原版一次性拉全部属性文件（≈全量 80MB）才扫描剪影 → 剪影等到内核自己下完全量
    //   才出现，几乎必然晚于 viewer26 首帧 → 粒子从未被看见（交棒已先发生）。
    //   现拆两段：'silhouette' 只拉 means+sh0（剪影扫描仅需位置+基色）→ 提前数倍；
    //   'all' 串行补拉 quats/scales 供填充期（去重：fetchAll 先收敛 fetchSil）。
    //   ★ pctBase/pctCap（2026-09-29 修段间回退）：两段式各自 doneCount 从 0 起算，
    //     若都乘同一个 cap，第二段开头会从第一段的终点掉回接近 0 ⇒ 进度条倒退。
    //     现按【段区间】线性映射：pctBase→pctCap，两段首尾相接且严格上行。
    const doFetch = async (
      keys: string[], tag: string, pctBase = 0, pctCap = 88,
    ): Promise<void> => {
      const names: string[] = [];
      const jobs: Promise<void>[] = [];
      let doneCount = 0;
      // ★ 按【属性键】取 files 数组（means 有两个文件；此前误用 'means_l' 当键 → means 双文件漏拉）
      for (const key of keys) {
        // ★ 下标访问绕开 `unknown` 索引签名（SOGMeta 的 [k: string]: unknown 让 meta[key] 变 unknown），
        //   这里键是**运行期**字符串 ⇒ 只能集中 cast 回属性表，不能预生成字面量类型
        const attr = (meta as Record<string, SOGAttrMeta | undefined> | null)?.[key];
        for (const f of attr?.files ?? []) {
          // ★ 已拉过就跳过（渐进拼接：剪影段只拉 means_l，补齐轮不重复下载同一文件）
          if (!f || names.includes(f) || files[f.split('/').pop()!]) continue;
          names.push(f);
          jobs.push(
            fetchFile(f).then((data) => {
              // ★ 统一按 basename 存取（meta 里 files 可能带子路径）
              files[f.split('/').pop()!] = data;
              doneCount += 1;
              // ★ 进度按【本段区间】映射而非从 0 乘封顶值（剪影段 0→40 / 填充段 40→88）
              reportPct(pctBase + (doneCount / Math.max(1, names.length)) * (pctCap - pctBase));
            }),
          );
        }
      }
      if (!names.length) {
        // 剪影段（means/sh0）缺失 = meta 结构损坏，保持原报错语义；填充段缺失交 lookup 报
        if (tag === '剪影段') throw new Error('meta.json 缺少数据文件列表');
        return;
      }
      await Promise.all(jobs);
      stage(`目录文件拉取完成（${tag}）：${names.join(', ')}`);
    };
    let fetchSil: Promise<void> | null = null;
    let fetchAll: Promise<void> | null = null;
    fetchDataFiles = (scope: 'silhouette' | 'all' = 'all'): Promise<void> => {
      if (scope === 'silhouette') {
        fetchSil ??= doFetch(['means', 'sh0'], '剪影段', 0, 40);
        return fetchSil;
      }
      fetchAll ??= (async () => {
        await (fetchSil ??= doFetch(['means', 'sh0'], '剪影段', 0, 40));
        // ★ 渐进拼接：补齐 means_u / sh0（means_l 已在剪影段拉过 → doFetch 自动跳过）
        await doFetch(['means', 'sh0'], '剪影段补齐', 40, 60);
        await doFetch(['quats', 'scales'], '填充段', 60, 88);
      })();
      return fetchAll;
    };
  }
  reportPct(90);

  // ★ 窄化：ZIP 分支缺 meta.json 时上面 1203 行已抛；目录分支必然赋值 ⇒ 到这儿一定非空
  //   （原先 `meta: any` 把「可能为空」这个事实整个藏掉了，这里是补回它）
  if (!meta) throw new Error('SOG 包内无 meta.json');
  const count = Number(meta.count);
  if (!(count > 0)) throw new Error('meta.json count 非法');
  // ★ 旧版 SOG 工具 bug 防御（PlayCanvas _patchCodebooks 同款）：codebook[0] 为 null 时
  //   查表得 undefined → 颜色/缩放 NaN → 渲染发黑
  const metaCbs = meta as unknown as Record<string, { codebook?: (number | null)[] } | undefined>;
  for (const key of ['scales', 'sh0', 'shN']) {
    const cb = metaCbs[key]?.codebook;
    if (cb && cb[0] == null) cb[0] = (cb[1] as number) + ((cb[1] as number) - (cb[255] as number)) / 255;
  }
  const isV2 = meta.version === 2;
  const means = meta.means;
  if (!means?.files || !Array.isArray(means.mins) || !Array.isArray(means.maxs)) throw new Error('meta.json 缺 means');

  const lookup = (f: string): Uint8Array => {
    const data = files[f.split('/').pop()!];
    if (!data) throw new Error(`SOG 数据文件缺失: ${f}`);
    return data;
  };

  // ★★ 轮廓剪影缓存：先查 IndexedDB（仅 pathname 规范 key，去 origin/query 稳定命中）。
  //   命中则剪影位置已就绪，means webp 解码（~0.8s）完全多余 → 跳过，直接毫秒级回填；
  //   means 解出位延迟到填充期（与 sh0/quats/scales 同批）。
  //   key = pathname + count + **meta.json 文本指纹**（重新转换会重生成 codebook → 指纹变，
  //   杜绝「同点数不同内容误命中旧剪影」的幽灵轮廓）。
  // ★ 前置：缓存查询与下方 if(outlineFirst) 共用；opts.outlineFirst 默认开启
  const outlineFirst = opts.outlineFirst !== false;
  let silKey = '';
  let silCached: SilCacheEntry | null = null;
  let silhouetteCached = false;
  let silReadMs = 0;
  // ★★★★ 剪影缓存总开关（2026-09-27，用户定调「不让它走分支」）：
  //   缓存命中路径（下方 `if (cached.n > 0)`）**是第二次加载与第一次观感不同的唯一来源**：
  //   它的点集（去重后 69.6 万）、边缘位（回放旧分类）、reveal 序（恒等序）与首次路径
  //   （100 万预算 + struct 实时逐点分类 + 体素准入序）都不同，实测两轮实拍帧观感不等价
  //   （第二次填充期「地板只剩一条连续边框、墙面成空心矩形」＝用户反复报的「立体方框」），
  //   且这个差异**无法通过调参收敛**（已试：密度锚/点径/轮廓面积跨加载播种 + 边缘点专项
  //   逐格上限，均只改善不消除 —— 因为差异是「点集与样式来源不同」这一结构性事实）。
  //   ⇒ 按用户指示：**关闭缓存，两次加载完全同源**（第二次也走首次扫描+配额加密路径）。
  //   **代价（必须知情）**：第二次加载的轮廓从「~400ms 毫秒级上屏」回到「扫描+配额 ~2-4s」；
  //     但两次观感完全一致，且不再需要跨加载播种（播种已随之自动失效：silKey 为空）。
  //   **恢复方式**：把下面的 `false` 改回 `true` 即恢复旧行为（含毫秒级轮廓）。
  const SIL_CACHE_ENABLED = false;
  /**
   * ★★ 剪影「渐进拼接」总开关（2026-09-30 用户命题「不如从一开始就渲染点云逐渐形成薄膜」）：
   * - true：means_l 解出即刻上屏一层**稀疏均匀点云**（索引等距抽样 → Morton 序下空间均匀），
   *   全量轮廓扫描随后补全加密 —— 用户立刻看得到点云，轮廓一点点成形；
   * - false：复原「扫描完一次成型」行为（观感基准对照 / 一键熔断）。
   */
  const SOG_PROGRESSIVE_OUTLINE = true;
  /** 首屏稀疏点云是否已上屏（决定全量/精化后是否需要申请位置重传） */
  let earlyOutlineRevealed = false;
  /** ★ 是否真的用过 8bit 粗解码（means_u 缺席）——只有粗解码才需要「精化轮」，
   *  否则白跑一次全池重解 + 一次全量重传（2026-09-30 日志自证的质量缺陷修复） */
  let coarseDecoded = false;
  if (outlineFirst && SIL_CACHE_ENABLED) {
    silKey = silKeyOf(source, count, fnv1a(JSON.stringify(meta)));
    const tr0 = performance.now();
    silCached = await getSilCache(silKey);
    silReadMs = +(performance.now() - tr0).toFixed(0);
    silhouetteCached = !!(silCached && silCached.n > 0);
    // ★★ 缓存 bbox 自校验（2026-09-27 修「第二次加载变成立方体框架」）：
    //   缓存里的位置是按**写入时的 bbox** 量化、按**读取时的 bbox** 反量化的（见
    //   silhouetteCache.quantizePos/dequantizePoint）。而写入端用的是
    //   `meta.means.mins/maxs`，且带 `?? [0,0,0] / ?? [1,1,1]` 兜底——一旦 bbox 语义
    //   变过（或写入时取到兜底值），反量化就会把整片点云 clamp 进错误的单位立方体，
    //   表现为「点全部贴在立方体的角/棱/面上」，即用户截图里的**稀疏立体网格**；
    //   而首次加载（miss）直接用解码位置 ⇒ 完全正常 —— 正是「第一次好、第二次坏」。
    //   这里用 meta 的 mins/maxs 做对照，偏差 >5% 即判定缓存不可信 → 丢弃、落回首次
    //   计算（自愈，与「内容指纹不符 → key 自然不同」同一闭环思想）。
    if (silhouetteCached && silCached) {
      const mn = (meta as { means?: { mins?: unknown } } | null)?.means?.mins;
      const mx = (meta as { means?: { maxs?: unknown } } | null)?.means?.maxs;
      if (Array.isArray(mn) && Array.isArray(mx) && mn.length === 3 && mx.length === 3) {
        const bad = [0, 1, 2].some((c) => {
          const span = Math.max(1e-6, Math.abs((mx[c] as number) - (mn[c] as number)));
          return Math.abs(silCached!.mn[c] - (mn[c] as number)) > span * 0.05
              || Math.abs(silCached!.mx[c] - (mx[c] as number)) > span * 0.05;
        });
        if (bad) {
          console.warn('⚠️ 剪影缓存 bbox 与 meta 不符 → 丢弃缓存并重新扫描（防点云塌缩成立方体）');
          silCached = null;
          silhouetteCached = false;
        }
      }
    }
  }
  // ★ 缓存未命中：剪影段只拉 means+sh0（剪影扫描仅需位置+基色，≈2-3 成体积 → 粒子
  //   提前数十秒；2026-09-29「SOG 流式预览无粒子」修复——此前缺省 'all' 等于没拆段）；
  //   quats/scales（填充段）与剪影扫描/渐显并行预热，Phase A 末尾 await 收口。
  if (!silhouetteCached && fetchDataFiles) {
    await fetchDataFiles('silhouette');
    // ★ 后台预热填充段（失败由 Phase A 末尾 await 统一暴露；catch 防 unhandled rejection）
    void fetchDataFiles('all').catch(() => { });
  }

  // ── webp → 像素：means 仅剪影需要位置；缓存命中时位置已在缓存，means 解码头
  //   延迟到填充期（见 Phase A 末尾），这里跳过 → 剪影少等 ~0.8s = 毫秒级关键 ──
  let w = 0;
  let meansH = 0;
  let pxL: Uint8ClampedArray = new Uint8ClampedArray(0);
  let pxU: Uint8ClampedArray = new Uint8ClampedArray(0);
  if (!silhouetteCached) {
    // ★ means 双图并行解码（串行 await 白白多等半张图的解码时间——剪影提速）
    const iL = await bitmapOf(lookup(means.files[0]));
    w = iL.width;
    meansH = iL.height;
    if (w * iL.height < count) throw new Error('means webp 尺寸与 count 不符');
    pxL = webpPixels(iL);
    // ★ 渐进拼接：means_u 可能尚未到位（剪影段只保证 means_l）→ pxU 暂空走 8bit 粗位置，
    //   Phase A 末尾填充段收口后按全精度补全
    const uName = (means.files[1] ?? '').split('/').pop()!;
    if (uName && files[uName]) {
      const iU = await bitmapOf(files[uName]);
      if (iU.width === w && iU.height === meansH) pxU = webpPixels(iU);
      else console.warn('⚠️ SOG means_u 尺寸不符，剪影先用粗位置');
    }
    if (!pxU) coarseDecoded = true;   // ★ 标记：本次剪影用的是 8bit 粗位置 → 后续需精化
  }
  // ★ 注：可选属性图（sh0/quats/scales）的解码函数 `optionalPixels` 已上移到 files/meta
  //   声明区（那里就近定义 `lookup`，读起来是一条链；本处只留调用）。
  // ★ sh0/quats/scales 仅为「填充写实」所需，剪影只需 means 位置 → 延迟到剪影上屏后
  //   再解码（见 Phase A 末尾），剪影少等 ~1s 的 webp 解码 =「触发即出轮廓」关键提速。
  let px0: Uint8ClampedArray | null = null;
  let pxQ: Uint8ClampedArray | null = null;
  let pxS: Uint8ClampedArray | null = null;
  const sh0 = meta.sh0;
  const sc = meta.scales;
  const sh0cb: number[] = isV2 ? (sh0?.codebook ?? []) : [];
  const sh0mn: number[] = (sh0?.mins ?? [0, 0, 0, 0]) as number[];
  const sh0mx: number[] = (sh0?.maxs ?? [1, 1, 1, 1]) as number[];
  const sccb: number[] = isV2 ? (sc?.codebook ?? []) : [];
  const scmn: number[] = (sc?.mins ?? [0, 0, 0]) as number[];
  const scmx: number[] = (sc?.maxs ?? [0, 0, 0]) as number[];

  await yieldUI();

  // ── 预分配 + 骨架（0 点）先行上屏：容器先挂进场景，随后点云分批充实生长 ──
  const spark = await import('@sparkjsdev/spark');
  const packed = new spark.PackedSplats({ maxSplats: count });
  const arr = packed.ensureSplats(count);
  const centers = new Float32Array(count * 3);
  const colors = new Float32Array(count * 4);
  const quats = new Float32Array(count * 4);
  const scales = new Float32Array(count * 3);
  // ★ 集成显卡友好：骨架只是过渡剪影，点数封顶 SK_CAP，隔步抽样建更小的缓冲
  //   （原全 count 建骨架 = 597 万点 ×6×4B ≈ 143MB 纯浪费，把集成 GPU 显存峰值顶高致崩溃）
  // ★ 池容量 150万 → 240万（2026-09-27 实测决策）：西红柿 597 万点在 150 万池下
  //   skStride=4，细特征区（顶梢/底缘）原始点就稀，再隔 4 取 1 → 投影覆盖只有 43.5%
  //   （16×16 占据图实证：洞集中在两端）。提到 240 万（stride=2.5→2）细特征点数翻倍。
  //   ★ 显存影响可控：多出的 90 万槽只在 CPU 侧（positions/colors 各 +10.8MB），
  //   GPU 上屏仍受 drawCap（0.6 点/px 密度上限）约束，不随池容量增长。
  const SK_CAP = 2_400_000;
  const skCount = Math.min(count, SK_CAP);
  // ★ 必须 ceil：floor 会让 count<2×SK_CAP 时步长取整为 1 → 骨架只覆盖「文件前 skCount 个点」，
  //   Morton 排序下尾部整片区域没有骨架点（实测体育馆/画廊轮廓缺一块即此根因）。
  //   ceil 后抽样均匀铺满全文件（末点必被采到）。
  const skStride = Math.max(1, Math.ceil(count / skCount));
  const skPositions = new Float32Array(skCount * 3);
  const skColorsArr = new Float32Array(skCount * 3);
  // ★★ 三层定稿（2026-09-26 用户定稿）：骨架带颜色缓冲，底座 = 薄膜色（L1 白色颗粒薄膜），
  //   填充期把解码前缀的槽染上真实色（L2 彩色颗粒填充）→ 白色薄膜上彩色斑斓纹理逐层覆盖。
  //   代价：多 ~18MB 颜色缓冲（150 万槽）与一次整包上传（此前为省显存置 null）。
  for (let i = 0; i < skColorsArr.length; i += 3) {
    skColorsArr[i] = DUST_COLOR_LINEAR[0];
    skColorsArr[i + 1] = DUST_COLOR_LINEAR[1];
    skColorsArr[i + 2] = DUST_COLOR_LINEAR[2];
  }
  const skeleton = new SogSkeleton(skCount, skPositions, skColorsArr);
  // ★★ 播种「上次加载收敛的填充期密度锚」（见 SogSkeleton.capKey 注释的 1.69× 不对称实测）：
  //   实测同一模型两次加载最终 effective 63974 vs 37958 —— 根因是锚由「已 reveal 点集」
  //   测出，两次测量时刻的 reveal 进度不同（首次剪影 100 万 / 缓存 69.6 万）⇒ 第二次更稀
  //   ⇒ 2D 面被削薄、只剩 1D 边缘 ⇒ 观感「被立体方框框住」。
  //   播种后两次从同一锚出发；闭环仍按 `Math.max` 上修，相机真拉近不会被压住。
  //   首次加载无存储 ⇒ 天然 no-op，行为与之前完全一致。
  if (silKey) {
    skeleton.setCapKey(silKey);
    try {
      const raw = localStorage.getItem('wb:capv1:' + silKey);
      if (raw) {
        // 新格式 JSON；兼容旧格式（纯数字字符串）
        if (raw.startsWith('{')) {
          const o = JSON.parse(raw) as { c?: number; d?: number; f?: number; s?: number };
          skeleton.seedDensityAnchor(o.c ?? 0, o.d ?? 0, o.f ?? 0, o.s ?? 0);
        } else {
          skeleton.seedDensityAnchor(Number(raw));
        }
      }
    } catch { /* 隐私模式 / 数据损坏：静默忽略 */ }
  }
  // ★★ 早期时间线探针：骨架此刻已 onSkeleton → 调用方立即 scene.add，但 drawRange
  //   = 0（一个点都还没 reveal）⇒ 画面纯黑。直到 Phase A 首批剪影点上屏才有画面，
  //   这段「黑窗」就是用户说的「最开始卡着没有轮廓」。打点量化它（e2e --early 读取）。
  const tl = (tag: string): void => {
    const w = window as unknown as { __wbTl?: Record<string, number> };
    (w.__wbTl ??= {})[tag] = +performance.now().toFixed(0);
  };
  // ★★ onSkeleton 已下移到【首帧预热之后】（见 decodePosColor 定义末尾）：调用方
  //    add 的那一刻 drawRange 就必须已有值，否则画面纯黑（见下方预热注释）。
  stage(`开始渐进解码 ${count} 点（v${isV2 ? 2 : 1}，means 图 ${w}×${meansH}）`);
  reportPct(90);

  /** ★ abort 检查：切换模型 → 立即清骨架并停止（解码/打包的中间缓冲随调用栈释放） */
  const abortCheck = () => {
    if (!opts.signal?.aborted) return;
    skeleton.disposeNow();
    opts.onSkeleton?.(null);
    throw new DOMException('加载已中止（切换模型）', 'AbortError');
  };

  // ── ★ 分批渐进主循环（2026-09-24 写实过程定稿）──
  const mins = means.mins as number[];
  const maxs = means.maxs as number[];

  // ★★ 位置解码查表（2026-09-26 提速，逐位精确版）：means 是 8 位×2 量化 → 每轴
  //   可能取值只有 65536 个（码 = bL + 256·bU）。按码预计算最终值
  //   sign(v)·(exp|v|−1)，与旧逐点 Math.exp 路径【输入相同 → 输出逐位相同】，
  //   查表只是把 65536×3 次 exp 提前到加载前一次性算（≈2ms），每点剩一次数组读。
  //   ⚠ 前一版按 |v| 均匀量化（(av·4096)|0 截断）是近似的——exp 放大绝对误差，
  //   远场点（|v| 大）可偏移亚像素级以上，已废弃。
  const posLut = [
    new Float32Array(65_536),
    new Float32Array(65_536),
    new Float32Array(65_536),
  ];
  for (let c = 0; c < 3; c += 1) {
    const mn = mins[c];
    const span = maxs[c] - mins[c];
    const lut = posLut[c];
    for (let code = 0; code < 65_536; code += 1) {
      const v = mn + span * (code / 65_535);
      lut[code] = v < 0 ? -(Math.exp(-v) - 1) : v > 0 ? Math.exp(v) - 1 : 0;
    }
  }

  // ★★ 颜色/缩放查表（2026-09-26 提速）：sh0 与 scales 都是「单字节像素 → 结果」的
  //   纯函数（v2 索引 256 项 codebook，v1 线性映射），定义域只有 256 个取值 → 逐项
  //   预计算后查表与逐点算**完全等价**（无插值、无近似），终态点色/点缩放逐点不变。
  //   ★ alpha（px0[o+3]/255）与 quats 同理但只 1~3 次除法/点，不进表（非热项）。
  //   ★ 注：px0/pxS 延迟到剪影上屏后才解码（见下），故此处只建空表，由 rebuildLuts()
  //     在解码完成后填充；剪影期不取色（silhouette=true 已跳过）。
  // ★ const 而非 let：rebuildLuts() 是**原地**逐格写（见下），从不重新绑定数组 ——
  //   2026-10-02 清 lint 时顺手钉死，免得后人误以为「重建 = 换一个新数组」。
  const shLut = new Float32Array(256 * 3);        // [px] → RGB（三通道同表：同一函数）
  const scLut = new Float32Array(3 * 256);        // [c][px] → 缩放
  /** 用已解码的 px0/pxS 重建颜色/缩放查表（剪影上屏后调用，可重复调用；原地写回） */
  const rebuildLuts = (): void => {
    const v2sh = isV2 ? sh0cb : [];
    const lastSh = v2sh.length - 1;
    const lastSc = sccb.length - 1;
    for (let px = 0; px < 256; px += 1) {
      if (px0) {
        if (isV2) {
          shLut[px] = clamp01b(0.5 + SOG_SH_C0 * v2sh[Math.min(lastSh, px)]);
          shLut[256 + px] = clamp01b(0.5 + SOG_SH_C0 * v2sh[Math.min(lastSh, px)]);
          shLut[512 + px] = clamp01b(0.5 + SOG_SH_C0 * v2sh[Math.min(lastSh, px)]);
        } else {
          for (let c = 0; c < 3; c += 1) {
            shLut[c * 256 + px] = clamp01b(sh0mn[c] + (sh0mx[c] - sh0mn[c]) * (px / 255));
          }
        }
      }
      if (pxS) {
        for (let c = 0; c < 3; c += 1) {
          scLut[c * 256 + px] = isV2
            ? Math.exp(sccb[Math.min(lastSc, px)])
            : Math.exp(scmn[c] + (scmx[c] - scmn[c]) * (px / 255));
        }
      }
    }
  };

  /** 解第 i 点的位置（+ 颜色 + 写入骨架缓冲）。
   *  silhouette=true：剪影期只解位置、跳过真色彩（骨架统一单色，符合「没有色彩的轮廓」）；
   *  silhouette=false（填充期）：写 packed colors[] 真实色彩，骨架仍写中性灰。 */
  const decodePosColor = (i: number, writeSkel = true, givenOff = -1, silhouette = false) => {
    const o = givenOff >= 0 ? givenOff : sogsPixelOffset(i, w);
    // means → 真实位置：码 = bL + 256·bU → 查逐位精确预计算表（sign·(exp|v|−1)）
    for (let c = 0; c < 3; c += 1) {
      // ★ 渐进拼接（2026-09-30）：means_u 尚未到位时 pxU 为空 → 用 pxL 走 8bit 粗位置。
      //   v*257 把 0..255 线性映射到 0..65535，复用同一张 posLut（无第二套数学）。
      centers[i * 3 + c] = pxU
        ? posLut[c][pxL[o + c] + 256 * pxU[o + c]]
        : posLut[c][pxL[o + c] * 257];
    }
    if (!silhouette) {
      // sh0 → 颜色 + 透明度（v2 codebook / v1 线性；图缺失退灰白）
      if (px0) {
        if (isV2) {
          colors[i * 4] = shLut[px0[o]];
          colors[i * 4 + 1] = shLut[256 + px0[o + 1]];
          colors[i * 4 + 2] = shLut[512 + px0[o + 2]];
          colors[i * 4 + 3] = px0[o + 3] / 255;
        } else {
          const logit = sh0mn[3] + (sh0mx[3] - sh0mn[3]) * (px0[o + 3] / 255);
          colors[i * 4] = shLut[px0[o]];
          colors[i * 4 + 1] = shLut[256 + px0[o + 1]];
          colors[i * 4 + 2] = shLut[512 + px0[o + 2]];
          colors[i * 4 + 3] = 1 / (1 + Math.exp(-logit));
        }
      } else {
        colors[i * 4] = 0.72; colors[i * 4 + 1] = 0.74; colors[i * 4 + 2] = 0.78; colors[i * 4 + 3] = 1;
      }
    }
    if (writeSkel) {
      const k = Math.floor(i / skStride);
      if (k < skCount) {
        skPositions[k * 3] = centers[i * 3];
        skPositions[k * 3 + 1] = centers[i * 3 + 1];
        skPositions[k * 3 + 2] = centers[i * 3 + 2];
        // ★ 本通道 = 薄膜通道（L1）：写薄膜色，**不写真实色**——真实色由填充期的
        //   colorizeSkeletonPrefix 按「已解码前缀」染上（L2 彩色颗粒填充）。
        skColorsArr[k * 3] = DUST_COLOR_LINEAR[0];
        skColorsArr[k * 3 + 1] = DUST_COLOR_LINEAR[1];
        skColorsArr[k * 3 + 2] = DUST_COLOR_LINEAR[2];
      }
    }
  };

  // ★★★ 首帧预热（2026-09-26「最开始卡着没有轮廓点云」的直接修复）：
  //   骨架此刻才被 onSkeleton 交出 → 调用方立即 scene.add，但缓冲原本全空
  //   （drawRange=0）⇒ 画面纯黑。实测 sofa：骨架进场景 3.73s → 首批剪影点上屏
  //   4.53s，中间 **0.80s 纯黑**。这里抢在 onSkeleton 之前先解一档剪影点上屏，
  //   ⇒ add 那一刻 drawRange 已有值，首帧即见轮廓（0.80s 黑窗归零）。
  //   ★ 幂等安全：Phase A 会重解同一批 i（skPositions 写同值），reveal 的 seen 去重
  //     防止重复索引；样式沿用 attachStructureAttrs 的中性值 aPtSize=1 / aPtShade=1。
  {
    // ★ warmN 取一整档（6.5 万解码点，与 Phase A 首档增量同量）：预热点集与 Phase A
    //   首档重合，Phase A 后续 reveal 由 seen 去重自动跳过，不会重复上屏。
    const warmN = Math.min(count, 65_536);
    const warmIdx: number[] = [];
    for (let i = 0; i < warmN; i += 1) {
      decodePosColor(i, true, -1, true);   // 预热：剪影期，跳过真色彩
      const k = Math.floor(i / skStride);
      if (k < skCount) warmIdx.push(k);
    }
    // ★ 轮廓先行模式 warm 不上屏（2026-09-26 用户定稿「剪影一次成型」）：文件头片段
    //   先亮出来 = 「骨架一点点形成」，正是用户否决的效果。解码照跑（预热不白费），
    //   完整剪影由 Phase A 结束后一次性上屏。非轮廓模式（逐渐写实）保留早期反馈。
    if (warmIdx.length && opts.outlineFirst === false) skeleton.revealIndices(warmIdx);
    tl('skelAdded');
    opts.onSkeleton?.(skeleton);
    // ★★ 剪影「渐进拼接」（2026-09-30 用户命题）：means_l 刚解出就先上屏一层**稀疏均匀
    //   点云**（索引等距抽样，Morton 序下即空间均匀）→ 用户立刻看得到点云；全量轮廓
    //   扫描随后补全加密，观感=点云一点点拼出轮廓，而不是对着海报等整幅剪影。
    if (SOG_PROGRESSIVE_OUTLINE && !silhouetteCached && pxL) {
      // ★★ 多档等距抽样（2026-09-30 二次迭代，修「首屏后干等 2s 再整块出现」）：
      //   stride 逐档减半，每档都覆盖**全模型** → 每档上屏一次 = 点云一层层均匀加密
      //   拼出轮廓。几何级数总成本 ≈ 最大档的 2 倍，首档 6 万点约百毫秒级。
      // ★★ 位反转序渐进（2026-09-30 二次修正「第 2 档点云退化变暗」）：
      //   位反转置换的**任意前缀都是全场均匀抽样**（内核既有定论，见 bitReverse.ts）
      //   ⇒ 逐档只增不减、可见构成不 churn。旧 stride 档在密度封顶（薄膜封顶）下会重洗
      //   可见子集 → 用户实测「第二张点云数量退化、暗了很多」。
      //   档位 skCount/16 → /8 → /4 → /2，每档一次上屏；主扫描随后补满全量。
      const perm = buildBitReversePerm(skCount);
      const tiers = [16, 8, 4, 2].map((d) => Math.max(1, Math.floor(skCount / d)));
      let tierDone = 0;
      const tierTotal = tiers.reduce((s, t) => s + t, 0);
      for (let ti = 0; ti < tiers.length; ti += 1) {
        const tier = tiers[ti];
        const end = Math.min(tier, perm.length);
        for (let i = 0; i < end; i += 1) {
          decodePosColor(Math.min(perm[i] * skStride, count - 1), true, -1, true);
        }
        tierDone += end;
        // ★ 扫描期进度可见（2026-10-01 修「卡 90」）：此前 90 → 92 之间隔着数秒的
        //   解码+全池扫描，进度条纹丝不动、海报又盖住画面 ⇒ 用户只能判定"卡死"。
        //   渐进拼接档位映射 90→91，主扫描再 91→92。
        reportPct(90 + (tierDone / Math.max(1, tierTotal)));
        // ★ 每档申请位置重传（revealIndices 只在首次消费 posScattered，不申请则不上传）
        skeleton.markPositionsDirty();
        skeleton.revealIndices(perm.subarray(0, end));
        earlyOutlineRevealed = true;
        stage(`✨ 渐进拼接：${end} 点位反转序上屏（全场均匀）`);
        await yieldUI();
        abortCheck();
      }
    }
  }
  // ── Phase A（轮廓先行，outlineFirst 默认 true）：在骨架抽样网格上隔步取点解码位置+颜色
  //    → 稀疏骨架点均匀覆盖全模型 → 剪影瞬时上屏。SOG 数据在 webp 里无法 HTTP Range 采样，
  //    抽样解码即其"Range"。reveal 用骨架索引（0..skCount-1），避免越界访问抽样缓冲。
  //    ★ 结构感知剪影：抽样点天然全模型均匀 → 正好给列高统计定标；剪影体素去重
  //    （每体素 1 代表点，表面均匀无斑块）+ 逐点边缘标记（结构顶亮大/内部暗小）。──

  // ★ 骨架渲染状态快照（e2e 探针用；剪影期末 / 填充期 / 渐现起点三处对照）
  const probeSkelState = (sk: SkeletonLike): Record<string, unknown> => {
    const g = sk.points.geometry;
    const mat = sk.points.material as THREE.PointsMaterial;
    const n = g.drawRange?.count ?? 0;
    const sizeAttr = g.getAttribute('aPtSize') as THREE.BufferAttribute | undefined;
    const shadeAttr = g.getAttribute('aPtShade') as THREE.BufferAttribute | undefined;
    let sMin = Infinity; let sMax = -Infinity; let sSum = 0; let hSum = 0; let cnt = 0;
    if (sizeAttr) {
      const a = sizeAttr.array as Float32Array;
      for (let q = 0; q < n; q += 24) { const v = a[q]; if (v < sMin) sMin = v; if (v > sMax) sMax = v; sSum += v; cnt += 1; }
    }
    if (shadeAttr) { const a = shadeAttr.array as Float32Array; for (let q = 0; q < n; q += 24) { hSum += a[q]; cnt += 1; } }
    // ★★ 已上屏点的空间分布（八分位直方图）：填充期「18% vs 53.5%」不是亮度问题
    //   （shade 几乎未变），只能是被画出来的点集中在一小块空间 → 直方图证实/证伪。
    //   顺带统计「零位置点」：剪影预算满额会提前 break，未解码到的位置的点
    //   停在原点，它们占 drawRange 但不落在模型上。
    let zeroPos = 0;
    const oct = new Array<number>(8).fill(0);
    const idxAttr = g.getIndex();
    const posAttr = g.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (idxAttr && posAttr) {
      const ia = idxAttr.array as ArrayLike<number>;
      const pa = posAttr.array as Float32Array;
      const bb = sk.getDenseBBox();
      const c = bb.getCenter(new THREE.Vector3());
      const half = bb.getSize(new THREE.Vector3()).multiplyScalar(0.5);
      for (let q = 0; q < n; q += 1) {
        const k = ia[q] | 0;
        const x = pa[k * 3]; const y = pa[k * 3 + 1]; const z = pa[k * 3 + 2];
        if (!(Math.abs(x) + Math.abs(y) + Math.abs(z) > 1e-9)) { zeroPos += 1; continue; }
        const u = half.x > 0 ? (x - c.x) / half.x : 0;
        const v = half.y > 0 ? (y - c.y) / half.y : 0;
        const w = half.z > 0 ? (z - c.z) / half.z : 0;
        oct[(u > 0 ? 1 : 0) | (v > 0 ? 2 : 0) | (w > 0 ? 4 : 0)] += 1;
      }
    }
    // ★★ 屏幕空间投影（临时诊断）：用 demo 镜像的相机把已上屏点投到 NDC，统计
    //    覆盖栅格 —— 判定「骨架画在上半 / 终态模型在下半」是投影位置问题还是渲染问题。
    const cam = (window as unknown as { __wbCamObj?: THREE.Camera }).__wbCamObj;
    let scr = null;
    if (cam && posAttr && idxAttr) {
      const ia = idxAttr.array as ArrayLike<number>;
      const pa = posAttr.array as Float32Array;
      const v = new THREE.Vector3();
      const GW = 24; const GH = 14;
      const grid = new Array<number>(GW * GH).fill(0);
      let onScreen = 0; let minX = 1e9; let maxX = -1e9; let minY = 1e9; let maxY = -1e9;
      for (let q = 0; q < n; q += 1) {
        const k = ia[q] | 0;
        v.set(pa[k * 3], pa[k * 3 + 1], pa[k * 3 + 2]);
        v.project(cam);
        const sx = (v.x * 0.5 + 0.5) * GW;
        const sy = (1 - (v.y * 0.5 + 0.5)) * GH;
        if (sx >= 0 && sx < GW && sy >= 0 && sy < GH) { onScreen += 1; grid[(sy | 0) * GW + (sx | 0)] += 1; }
        if (v.x < minX) minX = v.x; if (v.x > maxX) maxX = v.x;
        if (v.y < minY) minY = v.y; if (v.y > maxY) maxY = v.y;
      }
      scr = {
        onScreen,
        ndc: [+minX.toFixed(2), +minY.toFixed(2), +maxX.toFixed(2), +maxY.toFixed(2)],
        grid: grid.map((c) => (c > 0 ? 1 : 0)).join(''),
      };
    }
    // ★★ 已绘制范围「前段 vs 后段」逐点样式对比：填充期新增 reveal 的点零像素贡献，
    //    若后段尺寸/明暗为 0 ⇒ 新点的属性没写进去（被画出来但不可见）。
    const tail = { size: [0, 0, 0], shade: [0, 0], onScreen: 0, total: 0, zeroPos: 0, zeroIdx: 0 };
    if (sizeAttr && shadeAttr && idxAttr && n > 0) {
      const ia = idxAttr.array as ArrayLike<number>;
      const pa = (posAttr?.array ?? []) as Float32Array;
      const sa = sizeAttr.array as Float32Array;
      const ha = shadeAttr.array as Float32Array;
      const from = Math.floor(n * 0.8);
      let tMin = Infinity; let tMax = -Infinity; let tSum = 0; let tCnt = 0;
      let hSum2 = 0;
      for (let q = from; q < n; q += 1) {
        const k = ia[q] | 0;
        const v = sa[k]; if (v < tMin) tMin = v; if (v > tMax) tMax = v; tSum += v; tCnt += 1;
        hSum2 += ha[k];
        // ★★★ 后段已上屏点里「位置仍是 (0,0,0)」有几个 / 索引为 0 有几个：
        //   填充期 reveal 的新点若 skPositions 从没写过 → 全挤原点 → 画面零贡献。
        if (!(Math.abs(pa[k * 3]) + Math.abs(pa[k * 3 + 1]) + Math.abs(pa[k * 3 + 2]) > 1e-9)) tail.zeroPos += 1;
        if (k === 0) tail.zeroIdx += 1;
      }
      tail.size = [tCnt ? +tMin.toFixed(3) : 0, +(tCnt ? tSum / tCnt : 0).toFixed(3), +tMax.toFixed(3)];
      tail.shade = [tCnt ? +(hSum2 / tCnt).toFixed(3) : 0];
      // ★★ 后段点在屏幕内有几个（bitRev 新 reveal 的点若几乎全在视锥外 ⇒ 填充期零画面贡献）
      let tailOn = 0;
      const v2 = new THREE.Vector3();
      for (let q = from; q < n; q += 1) {
        if (!cam) { tailOn = -1; break; }   // -1 = 相机未就绪（e2e 可辨识，勿当 0 处理）
        const k = ia[q] | 0;
        v2.set(pa[k * 3], pa[k * 3 + 1], pa[k * 3 + 2]).project(cam);
        if (Math.abs(v2.x) <= 1 && Math.abs(v2.y) <= 1 && v2.z < 1) tailOn += 1;
      }
      tail.onScreen = tailOn;
      tail.total = tCnt;
    }
    // ★★★ GPU 侧上传状态（决定性探针）：version 只在 needsUpdate=true 时 +1，GPU 上传后
    //   不回退。填充期若 position 的 version 不涨 ⇒ 新 reveal 骨架点的坐标从未进显存，
    //   画面上它们永远停在剪影期那批坐标（原点/旧值）——这才是「轮廓一直不动」的真身。
    const rangesOf = (a: THREE.BufferAttribute | undefined): string => {
      if (!a) return 'n/a';
      const rs = (a as unknown as { updateRanges?: Array<{ start: number; count: number }> }).updateRanges;
      return rs && rs.length ? rs.map((r) => `${r.start}+${r.count}`).join(',') : 'full(0)';
    };
    const up = {
      posV: posAttr ? posAttr.version : -1,
      posR: rangesOf(posAttr),
      idxV: idxAttr ? idxAttr.version : -1,
      idxR: rangesOf(idxAttr as THREE.BufferAttribute | undefined),
    };
    const bb = sk.getDenseBBox();
    return {
      screen: scr,
      tail,
      up,
      denseBox: [bb.min.x, bb.min.y, bb.min.z, bb.max.x, bb.max.y, bb.max.z].map((v) => +v.toFixed(2)),
      octants: oct,
      zeroPos,
      drawn: n,
      matVisible: sk.points.visible,
      opacity: mat.opacity,
      size: mat.size,
      minPx: structSharedUniforms.uMinPtPx.value,
      inScene: !!sk.points.parent,
      kids: sk.points.parent ? (sk.points.parent as THREE.Object3D).children.length : -1,
      ptSize: [cnt ? +sMin.toFixed(3) : 0, +(cnt ? sSum / cnt : 0).toFixed(3), +sMax.toFixed(3)],
      shade: +(cnt ? hSum / cnt : 0).toFixed(3),
    };
  };
  const struct = new StructureIndex();
  const vox = new VoxelSet();
  const edgeSkelFlag = new Uint8Array(skCount);
  const edgeSkelList: number[] = [];   // 升序骨架点（填充期「先描边」队列）
  let lastEdgeK = -1;
  /** 剪影期实际 admit 的骨架点（Phase B 开始时内部点回归中性用） */
  let sparseSkIdxFinal: Int32Array = new Int32Array(0);
  let sn2Final = 0;
  if (outlineFirst) {
    const sn = Math.min(skCount, 1_000_000);   // 剪影预算 ≤100 万（蝴蝶细尘密度；配额轮 positions-only 快）
    const sparseSkIdx = new Int32Array(skCount + 2);
    let sn2 = 0;
    // ★★ 轮廓剪影 IndexedDB 缓存（2026-09-26）：首次算出后落盘，后续加载毫秒级回填，
    //   跳过 2s 的 means webp 解码+扫描 →「触发即出细密均匀微尘轮廓」
    // ★ key 规范为「仅 pathname（去 origin/query）」：同模型首次相对路径、二次带 origin
    //   绝对路径时仍能命中同一缓存（实测两次加载 source 形态不一致导致 key 漂移）
    //   （silKey / silCached / silhouetteCached 已在上方「前置缓存查询」算好，此处直接复用）
    const cached = silCached;
    if (cached && cached.n > 0) {
      // 缓存命中：直接回填骨架缓冲并毫秒级上屏（细密均匀微尘、无色彩），跳过扫描与 means 解码
      const cbStart = performance.now();
      sn2 = cached.n;
      const q = cached.pos;
      const mm = cached.mn;
      const mxx = cached.mx;
      const edgeBits = cached.edge;
      const pos: [number, number, number] = [0, 0, 0];
      for (let k = 0; k < sn2; k += 1) {
        dequantizePoint(q, k, mm, mxx, pos);
        skPositions[k * 3] = pos[0];
        skPositions[k * 3 + 1] = pos[1];
        skPositions[k * 3 + 2] = pos[2];
        skColorsArr[k * 3] = DUST_COLOR_LINEAR[0]; skColorsArr[k * 3 + 1] = DUST_COLOR_LINEAR[1]; skColorsArr[k * 3 + 2] = DUST_COLOR_LINEAR[2];
        // ★★ 命中路径的「视觉一致性」闭环（2026-09-26）：缓存携带逐点边缘位 →
        //   双层剪影样式（边缘亮而大 / 内部暗而小）与首次完全一致；否则会退化成
        //   均匀微尘（与首次观感不同）。同时回填 edgeSkelFlag / edgeSkelList，
        //   让「填充期先描边队列」「渐现期内部点回归中性」与首次路径同源。
        const e = edgeBits ? edgeBits[k] === 1 : false;
        skeleton.markStructure(k, e, true);
        edgeSkelFlag[k] = e ? 1 : 0;
        if (e) edgeSkelList.push(k);
      }
      skeleton.revealIndices(Uint32Array.from({ length: sn2 }, (_, k) => k));
      // ★ 截断前提：准入序（缓存也是体素准入序回放）空间成簇，先洗牌再谈截断
      skeleton.randomizeDrawOrder(sn2);
      // ★★ 薄膜即刻定标（2026-09-27）：闭环必须在剪影第一帧就生效——缓存命中路径
      //   剪影毫秒级上屏，等填充前才闭环的话头几秒是未截断的百万点亮面（实测 L2 帧
      //   均亮 195/grain 0.077 全按未封顶口径在判）。取景飞行未落定时首测偏小 →
      //   filmCap 以全量投影为锚、填充前闭环会复测修正。
      {
        const vp0 = opts.getViewport?.();
        if (vp0) skeleton.applyFilmClosedLoop(vp0);
      }
      sparseSkIdxFinal = Int32Array.from({ length: sn2 }, (_, k) => k);
      sn2Final = sn2;
      (window as unknown as { __silMs?: number }).__silMs = performance.now() - t0;
      tl('outlineDone');
      stage(`轮廓缓存命中：${sn2} 点剪影毫秒级上屏（双层结构线随缓存恢复），开始写实加密…`);
      silProbe({
        kind: 'sog', src: source, key: silKey, hit: true, n: sn2,
        readMs: silReadMs, revealMs: +(performance.now() - cbStart).toFixed(0),
        bytes: q.byteLength + (edgeBits?.byteLength ?? 0),
      });
      // ★ 快路径跳过诊断快照（probeSkelState 全量遍历 1M 点 ≈300ms，纯调试用，会拖垮「毫秒级」诉求）
      reportPct(92);
      await yieldUI();
    } else {
    silProbe({ kind: 'sog', src: source, key: silKey, hit: false, n: null, readMs: silReadMs });
    // ★★ 全骨架池逐点过分级准入（2026-09-25 大场景马赛克三轮根因修复）：
    // 此前 outlineStride 隔步抽样（≈1/3 池）在 Morton 序文件上空间偏斜——密集区
    // 独占抽样份额（西红柿 49.7 万抽样只有 5.67 万个不重复细格，8.8 点/格），
    // 稀疏区零覆盖；「保底补采」再从同一偏斜池灌回重复点 = 密集 blob + 空洞，
    // 叠加世界空间点径 = 大颗圆盘马赛克（用户实测截图）。改为全池 150 万逐点
    // 准入：分级去重天然保证每粗格 ≤8 代表点（空间均匀与文件序/密度无关），
    // 均匀模型预算到顶提前停（尾部 ≤~10% Morton 偏斜由 Phase B 秒级补齐），
    // 成团模型扫满全池 = 「轮廓点少就加大限制」的正解（池 ×3 而非预算放宽）。
    for (let k = 0; k < skCount; k += 1) {
      // ★ i 钳制到 count-1：尾部 k×skStride 可能 ≥ count（越界读像素=花点）
      const si = Math.min(k * skStride, count - 1);
      decodePosColor(si, true, -1, true);   // 剪影期扫描：只解位置、无色彩
      const sk = Math.floor(si / skStride);
      const cx = centers[si * 3];
      const cy = centers[si * 3 + 1];
      const cz = centers[si * 3 + 2];
      struct.observe(cx, cy, cz, true);
      const edge = struct.classify(cx, cy, cz);
      // 尾部钳制会让多个 k 落到同一骨架点——边缘表只记一次
      if (sk !== lastEdgeK) {
        lastEdgeK = sk;
        if (edge) {
          edgeSkelFlag[sk] = 1;
          edgeSkelList.push(sk);
        }
      }
      // ★ 剪影分级体素去重（每粗格 ≤8 代表点，空间均匀）：被去重的骨架点
      //   不进剪影（Phase B 顺序/bitRev 照常补显）
      if (vox.tryAdmitTiered(cx, cy, cz, struct.voxelCell)) {
        skeleton.markStructure(sk, edge, true);
        // ★ reveal 索引必须用【实际写入的骨架点】（钳制后 ≠ k）；重复项由 admit 的 seen 去重
        sparseSkIdx[sn2] = sk;
        sn2 += 1;
        if (sn2 >= sn) break;   // 预算到顶（均匀模型省解码；成团模型达不到顶=全池覆盖）
      }
      // ★ 剪影「一次成型」（2026-09-26 用户定稿，替代 09-25 的「边解边上屏」）：
      //   用户实测否决增量上屏——「骨架不是一点点形成的，蝴蝶是毫秒级整个轮廓出现，
      //   再在骨架基础上稀疏点云写实」。扫描期不上屏，yieldUI 保留（扫描要数秒，
      //   让出主线程保页面响应 + 响应中止切换）；完整剪影在扫描+配额加密结束后由
      //   revealIndices 一次性毫秒级闪现。解码等待期交给加载进度条（生产端另有海报垫底）。
      if ((k & 0xffff) === 0) {
        // ★ 全池扫描进度可见（2026-10-01 修「卡 90」）：91→92 随扫描推进
        reportPct(91 + (k / Math.max(1, skCount)));
        dbg('M 主扫描 k=' + k + '/' + skCount + ' sn2=' + sn2 + '/' + sn);
        await yieldUI();
        abortCheck();
      }
    }
    // ★★ 剪影配额加密（2026-09-25 四轮）：成团模型全池去重后只剩「不重复格数」个
    //    代表点（西红柿 55953 / 预算 50 万，≈9600 粗格 × 每格上限 8）——剪影太稀
    //    = 满屏彩纸屑无轮廓（用户实测截图）。第二遍起全池扫描按「每粗格 quota 个」
    //    均匀补点：跨格密度一致（无 Morton 前后偏斜）；同格多点在格内聚簇
    //    （cell=对角线/230，亚格级）远景不可见、只贡献连续饱满度。
    //    池内每格点数分布不均（Σmin(cellPts,q) 随 q 单调）⇒ 配额逐轮翻倍续扫
    //    （cnt 跨轮累计，同一实例不重复 admit），直到预算填满/配额封顶/无进展。
    //    实测每轮 ~0.4s（跳过结构统计，纯解码+准入）。均匀模型第一遍即满额
    //    → 本段零开销跳过。重复 reveal / markStructure 均幂等。
    if (sn2 < sn) {
      const voxQ = new VoxelSet();
      let quota = Math.min(512, Math.ceil(sn / Math.max(1, vox.coarseCount)));
      voxQ.startQuota(quota);
      const before = sn2;
      let beforeRound = sn2;
      for (let round = 0; round < 4 && sn2 < sn; round += 1) {
        dbg('Q 配额轮开始 round=' + round + ' sn2=' + sn2);
        if (round > 0) {
          if (sn2 === beforeRound) break;   // 池已榨干（格内点数全部 < 配额）
          quota = Math.min(512, quota * 2);
          voxQ.startQuota(quota);
          beforeRound = sn2;
        }
        for (let k = 0; k < skCount && sn2 < sn; k += 1) {
          const si = Math.min(k * skStride, count - 1);
          // ★★ 2026-10-04 提速（大 SOG「卡 92% 十分钟」根因修复）：
          //   配额轮与主扫描遍历的是**同一批 si**（k*skStride 钳制序完全一致），
          //   主扫描已把每个 si 的位置写进常驻的 centers[]、把 skPositions/skColorsArr
          //   写进骨架缓冲 ⇒ 此处的 decodePosColor（LUT 解码 + sogsPixelOffset 像素
          //   偏移计算 + 骨架缓冲重写同值）是**纯冗余重算**，实测 173 万点每轮多付
          //   一整遍解码代价（×4 轮 ≈ 分钟级观感卡死）。
          //   直接读 centers（与刚解出的值逐位相同），语义零变化：
          //   tryAdmitQuota / markStructure / sparseSkIdx 全不受影响。
          const sk = Math.floor(si / skStride);
          if (voxQ.tryAdmitQuota(centers[si * 3], centers[si * 3 + 1], centers[si * 3 + 2], struct.voxelCell)) {
            skeleton.markStructure(sk, edgeSkelFlag[sk] === 1, true);
            sparseSkIdx[sn2] = sk;
            sn2 += 1;
            if (sn2 >= sn) break;
          }
          if (sn2 > 0 && (sn2 & 0xffff) === 0) {
            // ★ 加密轮次同样不上屏（「剪影一次成型」定稿）：只让出主线程保响应
            reportPct(92);   // 配额加密已是扫描末段，进度顶到剪影上屏点（单调闸门防回退）
            await yieldUI();
            abortCheck();
          }
        }
        dbg('Q 配额轮结束 round=' + round + ' sn2=' + sn2);
      }
      if (sn2 !== before) {
        stage(`剪影配额加密：每格 ${quota} 点，${before} → ${sn2}（预算 ${sn}）`);
      }
    }
    dbg('R 配额加密全部结束 sn2=' + sn2 + ' 准备一次成型上屏');
    // ★★ 剪影「一次成型」的唯一上屏点（2026-09-26 用户定稿）：完整 50 万点剪影
    //    毫秒级闪现（一次全量重传 ~50ms），蝴蝶视频同款——先完整轮廓、后写实加密。
    // ★ 渐进拼接：首屏粗点云已消费掉唯一一次全量重传 → 全量轮廓写完后申请重传，
    //   否则补全的点位不会上传（revealIndices 只在首次消费 posScattered）
    if (earlyOutlineRevealed) skeleton.markPositionsDirty();
    // ★ 轮廓保持：薄膜期不截断点数（消除「先给后收」回退，见 effectiveCap 注释）
    skeleton.setOutlineFullHold(true);
    skeleton.revealIndices(sparseSkIdx.subarray(0, sn2));
    // ★ 截断前提（2026-09-27）：准入序沿 Morton 文件序空间成簇，任何尾部截断
    //   （薄膜 filmCap / 填充 drawCap）都会画出「空间上的一小块」——先洗牌再截断。
    skeleton.randomizeDrawOrder(sn2);
    // ★★ 薄膜即刻定标（2026-09-27）：闭环在剪影第一帧生效——实测闭环曾晚 2.5s
    //   （隔着剪影缓存落盘），用户/审计看到的头 2.5s 是未截断的百万点亮面。
    {
      const vp0 = opts.getViewport?.();
      if (vp0) skeleton.applyFilmClosedLoop(vp0);
    }
    sparseSkIdxFinal = sparseSkIdx;
    sn2Final = sn2;
    (window as unknown as { __silMs?: number }).__silMs = performance.now() - t0;
    tl('outlineDone');
    stage(`轮廓先行：${sn2 >= sn ? '预算满额' : '全池去重'} ${sn2} 点全模型剪影一次性上屏，开始全量加密写实…`);
    // ★ 剪影期末快照（对照填充期 viz：包围盒是否偏小 → 取景框是否框住了「半个模型」）
    ((window as unknown as { __wbSkSnapA?: unknown }).__wbSkSnapA ??= probeSkelState(skeleton));
    reportPct(92);
    await yieldUI();
    // ★ 首次算出 → 量化落盘 IndexedDB（Uint16，体量减半→读取快一倍），供后续加载毫秒级回填。
    //   落盘时机刻意放在「剪影刚上屏、填充尚未开始」：用户中途切走/中止也不影响下次命中。
    if (!cached) {
      const mm = (means?.mins as number[] | undefined) ?? [0, 0, 0];
      const mxx = (means?.maxs as number[] | undefined) ?? [1, 1, 1];
      // ★ 去重：配额加密轮用独立 VoxelSet，可能重复 admit 首轮已入选的骨架点 →
      //   缓存 n 必须是真实不重复点数（否则命中回填白跑重复项、并拖长毫秒级上屏）
      const seenSlot = new Uint8Array(skCount);
      const idxOut = new Uint32Array(sn2);
      const edgeOut = new Uint8Array(sn2);
      let m = 0;
      for (let k = 0; k < sn2; k += 1) {
        const s = sparseSkIdx[k];
        if (seenSlot[s]) continue;
        seenSlot[s] = 1;
        idxOut[m] = s;
        edgeOut[m] = edgeSkelFlag[s];   // ★ 双层剪影样式随缓存落盘（命中路径视觉一致性的根）
        m += 1;
      }
      // ★ 缓存写入同样受总开关管控（SIL_CACHE_ENABLED=false 时不再落盘，避免空 key 写入）
      if (SIL_CACHE_ENABLED) {
      const q = quantizePos(skPositions, idxOut.subarray(0, m), m, mm, mxx);
      const tW = performance.now();
      void putSilCache(silKey, { pos: q, n: m, mn: mm, mx: mxx, edge: edgeOut.subarray(0, m) })
        .then((bytes) => silProbe({
          kind: 'sog', src: source, key: silKey, hit: false, n: m,
          readMs: silReadMs, writeMs: +(performance.now() - tW).toFixed(0), bytes,
        }));
      }
    }
    }
    if (silhouetteCached) {
      // ★ 缓存命中：剪影已上屏，此处才拉取数据文件 + 解 means（填充期才需位置）+ 可选属性图。
      //   早段的文件拉取 + means 解码（~0.8s）被跳过 → 剪影毫秒级上屏的关键。
      if (fetchDataFiles) await fetchDataFiles();
      const [iL, iU] = await Promise.all([
        bitmapOf(lookup(means.files[0])),
        bitmapOf(lookup(means.files[1])),
      ]);
      w = iL.width;
      meansH = iL.height;
      if (w * iL.height < count || iU.width !== w || iU.height !== iL.height) throw new Error('means webp 尺寸与 count 不符');
      pxL = webpPixels(iL);
      pxU = webpPixels(iU);
      // ★★★ 补全全量骨架槽位位置（2026-09-27 修「第二次加载出现立方体框架 · 固定不动」）：
      //   缓存只携带 **sn2 个剪影点**的位置，命中路径此前也只写 skPositions[0, sn2)
      //   —— 而骨架池容量是 skCount（本例 179.5 万 ≫ sn2 69.6 万）⇒ 槽位 [sn2, skCount)
      //   一直保持 Float32Array 的初值 **(0,0,0)**。填充期 advanceBitRevReveal 按
      //   bitRevPerm 覆盖**全部** skCount 个槽位 ⇒ 后半段 reveal 出来的点全部堆在原点
      //   ⇒ 骨架 bbox、深度边缘检测、逐格密度上限全被这团原点伪影污染，
      //   画面表现就是「模型之外多出一块方正的假框架，而且固定不动」（用户截图实锤）；
      //   「骨架已显示」计数冲到 238 万 > 总点数 179 万，也是同一处失配的旁证。
      //   首访（miss）路径用 decodePosColor 遍历全池 ⇒ 天然没有这段空洞，
      //   这正是「第一次正常、第二次异常」的确切原因。
      //   修法：means 图此刻已解码（w/meansH/pxL/pxU 就绪），顺带按**同一映射**
      //   `k = floor(si/skStride)` 补齐剩余槽位，与首访路径完全同源。
      for (let k = sn2Final; k < skCount; k += 1) {
        decodePosColor(Math.min(k * skStride, count - 1), true, -1, true);
      }
      // 探针：补全后仍为原点的槽位数应为 0（e2e 判读「是否还有空洞」）
      {
        let zeroCnt = 0;
        for (let k = sn2Final; k < skCount; k += 1) {
          if (skPositions[k * 3] === 0 && skPositions[k * 3 + 1] === 0 && skPositions[k * 3 + 2] === 0) zeroCnt += 1;
        }
        (window as unknown as { __wbFillSlots?: unknown }).__wbFillSlots = {
          sn2: sn2Final, skCount, refilled: skCount - sn2Final, zeroAfter: zeroCnt,
        };
      }
    }
    // ★ 填充段数据收口（2026-09-29 两段式拉取配套）：quats/scales 已与剪影并行预热，
    //   此处 await 确保填充解码前就位（剪影早已上屏，不损「触发即出轮廓」）
    dbg('A 剪影段结束，进入填充段收口');
    if (fetchDataFiles) await fetchDataFiles('all');
    dbg('B fetchDataFiles(all) 已收口');
    // ★ 精化轮（渐进拼接）：means_u 到位 → 16bit 全精度重解点位，消除 8bit 粗位置的块感
    if (coarseDecoded && !pxU) {
      const uName = (means.files[1] ?? '').split('/').pop()!;
      if (uName && files[uName]) {
        const iU = await bitmapOf(files[uName]);
        if (iU.width === w && iU.height === meansH) pxU = webpPixels(iU);
      }
    }
    // ★ 仅在「确实用过粗解码」时才精化（否则白跑全池重解 + 20MB 全量重传，日志自证缺陷）
    if (coarseDecoded && earlyOutlineRevealed && pxU) {
      for (let k = 0; k < skCount; k += 1) decodePosColor(Math.min(k * skStride, count - 1), true, -1, true);
      skeleton.markPositionsDirty();
      stage('🔍 轮廓精化：means_u 到位，点位已按全精度刷新');
    }
    // ★ 延迟解码可选属性图（剪影只用 means 位置）→ 剪影少等 ~1s webp 解码 =
    //   「触发即出轮廓」关键提速。解码完重建颜色/缩放查表，填充期才用真色彩。
    dbg('C 精化轮结束，准备解可选属性图');
    px0 = await optionalPixels(meta.sh0);
    dbg('D sh0 解码完');
    pxQ = await optionalPixels(meta.quats);
    dbg('E quats 解码完');
    pxS = await optionalPixels(meta.scales);
    dbg('F scales 解码完');
    rebuildLuts();
    dbg('G LUT 重建完');
    abortCheck();
    await yieldUI();
    dbg('H yieldUI 返回，剪影准备阶段全部完成');
  }

  // ★ 填充期恢复封顶（颗粒感由 drawCap 控制；轮廓保持只作用于薄膜期）
  skeleton.setOutlineFullHold(false);
  // ── Phase B（全量加密写实）：逐批解全部四属性 + 打包 PackedSplats +
  //    skeleton 按 bit-reversal 置换序补显示非抽样点 + 让帧 —— 点云从剪影「处处均匀」
  //    地逐渐加密到全量。此前按文件序 reveal：Morton 空间序数据呈「空间扫掠锋面」
  //    （半边密半边疏，用户截图观感=缺失/半吊子）。解码仍按文件序（缓存友好），
  //    只改显示调度：显示水位跟随解码比例，秩已到但点未解码的进延迟队列自动补显。──
  // ★ 切片步长 = 基准 × 加载速度倍率：步数 = count/BATCH（倍速 = 步少但每步更粗，终态不变）
  // ★ Phase B 数据保险（2026-09-29 两段式拉取配套）：两档渐进路径都必经此处，幂等收口
  //   （fetchAll ??= 去重）——保证 quats/scales 无论 outlineFirst 与否都已就位。
  dbg('I 进入 Phase B 入口');
  if (fetchDataFiles) await fetchDataFiles('all');
  dbg('J Phase B 数据保险完');
  const BATCH = fillBatchSize();
  dbg('K BATCH=' + BATCH + ' 就绪');
  // ★ 结构感知剪影 → 填充态样式切换：边缘点统一填充态描边样式（含剪影期被体素去重
  //   跳过的边缘点）。★剪影内部点「回归中性」已移到渐现开始时（见下 packed.numSplats=1
  //   处）——填充期画面上只有骨架（真实泼溅 numSplats=1 未上屏），提前静音内部点会让
  //   全模型底衬熄灭，只剩解码 reveal 的空间成团扫掠（其域沙发：文件序圣诞树区在前、
  //   沙发区在后 → 中段「树亮沙发黑」= 用户 82 万 splats 截图实锤）。
  for (let j = 0; j < edgeSkelList.length; j += 1) skeleton.markStructure(edgeSkelList[j], true, false);
  // ── 渐现/填充两期共用的骨架显示基线（提前捕获：填充期托底会改这些值，渐现期
  //    stepRamp 的 hold 插值必须从未放大的基线出发，否则 holdScale 二次叠加）──
  const skMat = skeleton.points.material as THREE.PointsMaterial;
  const skBaseOpacity = skMat.opacity;
  const skBaseSize = skMat.size;   // 渐现期保持剪影大点用（见 stepRamp 内 hold 回收）
  const panelMinPx = structSharedUniforms.uMinPtPx.value;   // 面板 minPx（托底期临时抬高、结束还原）
  // ★ 5 → 3（2026-09-27 假轮廓修复）：5px 托底在密集面（墙面/地板/屋顶）上把尘点
  //   打成 5px 圆盘连片 = 「连续灰板假几何」（其域沙发 meta.json 实测截图）。
  //   3px 仍远高于面板 1.25px（远机位可见性兜底保留 2.4×），灰板密度减半以上；
  //   配合逐格屏幕密度上限（applyScreenDensityCap）从「密度」侧再断连片。
  const RAMP_HOLD_MIN_PX = 3;
  // ★★ 写实填充期可见性托底（2026-09-26 用户「82 万 splats 只剩碎片树」截图定案）：
  //    填充期画面上【只有骨架】（真实泼溅 numSplats=1 尚未渐现），而填充态样式把
  //    剪影内部点「回归中性（暗/小）」+ 库机位较远（其域沙发实测投影 ~2px）+
  //    uMinPtPx 仍是面板 1.25 → 整模型点云近乎隐形。e2e 三档截图实锤：解码
  //    36万→84万→135万、骨架已显 53.6万→100.8万，覆盖率恒 16.9%（250/336 空格），
  //    泼溅接管瞬间（hold 生效）跳 53.6%。修复：与渐现 hold 同款托底提到填充期——
  //    holdScale 大点 + 屏幕下限（3px，2026-09-27 由 5 下调见上注）；
  //    k≥0.75 由 stepRamp 现有插值收回，终态无影响。
  skMat.size = skBaseSize * getSkeletonDotTuning().holdScale;
  structSharedUniforms.uMinPtPx.value = Math.max(panelMinPx, RAMP_HOLD_MIN_PX);
  // ★ 中止安全：填充期被 abort（切换模型）时 stepRamp 尚未接管，托底值会残留在共享
  //   uMinPtPx 上污染后续骨架 → 监听 abort 还原面板值；渐现驱动启动即摘除本监听
  //   （此后由 stepRamp 的中止分支负责还原，避免完成后的迟到 abort 误改新加载的值）。
  const onFillAbort = (): void => { structSharedUniforms.uMinPtPx.value = panelMinPx; };
  opts.signal?.addEventListener('abort', onFillAbort, { once: true });
  // ★ bit-reversal 显示调度状态
  const bitRevPerm = buildBitReversePerm(skCount);
  let revCursor = 0;                 // bitRev 秩水位（perm 下标）
  const bitRevPending: number[] = []; // 秩已过但点未解码的骨架点（等解码后补显）
  let skRevealed = sn2Final;         // 已上屏骨架点累计（写实加密日志写照 / __wbFill 调试出口）
  /** 推进显示水位到 targetRank：admit 所有「秩 ≤ targetRank 且已解码」的骨架点 */
  /**
   * ★★ 第二层「彩色颗粒填充」：把「已解码前缀」对应的骨架槽染上真实色（sh0 反解值）。
   * 只在 px0（sh0 属性图）就绪后生效；无水色数据时骨架保持薄膜色（不影响 L1）。
   * 颜色缓冲由本函数持有 → 直接写 + `skeleton.colorizeRange` 范围上传。
   */
  let colorSlotWater = 0;
  const colorizeSkeletonPrefix = (decodedEnd: number): void => {
    if (!px0) return;
    const upto = Math.min(skCount, Math.ceil(decodedEnd / skStride));
    if (upto <= colorSlotWater) return;
    for (let k = colorSlotWater; k < upto; k += 1) {
      const si = Math.min(k * skStride, count - 1);
      skColorsArr[k * 3] = colors[si * 4];
      skColorsArr[k * 3 + 1] = colors[si * 4 + 1];
      skColorsArr[k * 3 + 2] = colors[si * 4 + 2];
    }
    skeleton.colorizeRange(colorSlotWater, upto);
    colorSlotWater = upto;
  };

  const advanceBitRevReveal = (targetRank: number, decodedEnd: number): void => {
    const newly: number[] = [];
    while (revCursor < targetRank) {
      const k = bitRevPerm[revCursor];
      revCursor += 1;
      if (k >= 0) {
        if (k * skStride < decodedEnd) newly.push(k);
        else bitRevPending.push(k);
      }
    }
    // 延迟队列消化：本轮已解码的补显示，其余原地保留（原地去重写，避免 spread 爆栈）
    let wri = 0;
    for (let q = 0; q < bitRevPending.length; q += 1) {
      const k = bitRevPending[q];
      if (k * skStride < decodedEnd) newly.push(k);
      else { bitRevPending[wri] = k; wri += 1; }   // 未解码：原地左移，去重写（防 spread 爆栈）
    }
    bitRevPending.length = wri;
    if (newly.length) {
      // ★ P0-5（2026-09-29 审计）：perm 覆盖全部 skCount 槽位——含 Phase A 已 reveal 的
      //   剪影槽（admit 幂等跳过但旧代码照加计数）⇒ skRevealed 虚增上限=剪影数，
      //   自己的注释都实锤过「骨架已显示 238 万 > 总点数 179 万」（L1769），而 e2e
      //   依据它断言。改为只计 `revealIndices` 真实新增（revealIndices 幂等，返回前
      //   后差值即新增数）。
      const before = skeleton.revealedCount;
      skeleton.revealIndices(newly);
      skRevealed += Math.max(0, skeleton.revealedCount - before);
    }
  };
  // ★ 先描边（2026-09-25 结构感知剪影）：解码进度前 15% 内按比例放行边缘骨架点
  //   （只放行已解码的：edgeSkelList 升序，二分/线性推进到解码边界）
  let edgeCursor = 0;
  const advanceEdgeReveal = (decodedEnd: number): void => {
    if (edgeCursor >= edgeSkelList.length) return;
    // 解码边界：edgeSkelList 升序，线性推进（单调，均摊 O(1)）
    let bound = edgeCursor;
    while (bound < edgeSkelList.length && edgeSkelList[bound] * skStride < decodedEnd) bound += 1;
    const prog = Math.min(1, decodedEnd / count);
    const target = Math.min(bound, Math.ceil(Math.min(1, prog / EDGE_FILL_LEAD) * edgeSkelList.length));
    if (target > edgeCursor) {
      skeleton.revealIndices(edgeSkelList.slice(edgeCursor, target));
      edgeCursor = target;
    }
  };
  // ── ★★ 写实填充空间均匀化（2026-09-26 用户截图：过渡期「左半已写实、右半只剩
  //    稀疏骨架」被误判为轮廓缺陷/加载出问题）。根因：packed.numSplats 是【文件序
  //    前缀门控】，SOG 文件序=Morton 扫掠序 → 填充前沿在空间上成片推进（笔直分界线
  //    即铁证），未轮到的区域只剩 ~8% 抽样骨架。
  //    修复：写入口按「Morton 键位反转序」重排——连续 slot 的体素在空间上大跨度
  //    跳变，任意前缀都是全场均匀抽样（与骨架 bit-reversal 同思想，搬到打包层）。
  //    ★ 只改「中途显示哪些点」：Spark 每帧按深度排序渲染、终态 numSplats=count
  //    全量上屏，画质与顺序无关零变化。排序键用 means 原始字节（16 位量化的高 8 位），
  //    无需 exp 解码真实坐标。──
  const uniformOrderT0 = performance.now();
  const writeSlot = new Uint32Array(count);
  {
    const expand8 = (v: number): number => {
      let x = v & 0xff;
      x = (x | (x << 8)) & 0x00ff00ff;
      x = (x | (x << 4)) & 0x0f0f0f0f;
      x = (x | (x << 2)) & 0x33333333;
      x = (x | (x << 1)) & 0x55555555;
      return x;
    };
    const rev32 = (v: number): number => {
      v = ((v >>> 1) & 0x55555555) | ((v & 0x55555555) << 1);
      v = ((v >>> 2) & 0x33333333) | ((v & 0x33333333) << 2);
      v = ((v >>> 4) & 0x0f0f0f0f) | ((v & 0x0f0f0f0f) << 4);
      v = ((v >>> 8) & 0x00ff00ff) | ((v & 0x00ff00ff) << 8);
      return ((v >>> 16) | (v << 16)) >>> 0;
    };
    // 键 = 24 位 Morton 的位反转：按键升序恰好等于「Morton 秩按位反转」的访问序
    const keys = new Uint32Array(count);
    for (let i = 0; i < count; i += 1) {
      const o = sogsPixelOffset(i, w);
      keys[i] = (rev32(expand8(pxU[o]) | (expand8(pxU[o + 1]) << 1) | (expand8(pxU[o + 2]) << 2)) >>> 8) >>> 0;
    }
    // LSD 基数排序（3 趟 8bit）→ 显示序，再反演成「每点的写入 slot」
    let cur = new Uint32Array(count);
    let alt = new Uint32Array(count);
    for (let i = 0; i < count; i += 1) cur[i] = i;
    for (let shift = 0; shift < 24; shift += 8) {
      const cnt = new Uint32Array(256);
      for (let i = 0; i < count; i += 1) cnt[(keys[cur[i]] >>> shift) & 0xff] += 1;
      let sum = 0;
      for (let b = 0; b < 256; b += 1) { const c = cnt[b]; cnt[b] = sum; sum += c; }
      for (let i = 0; i < count; i += 1) {
        const k = (keys[cur[i]] >>> shift) & 0xff;
        alt[cnt[k]] = cur[i];
        cnt[k] += 1;
      }
      const tmp = cur; cur = alt; alt = tmp;
    }
    // ── ★ 渐现写入序重排（v2 中位扩散；纯函数 orderSlotsBySize/buildSizeBuckets 见
    //    buildBitReversePerm 旁，不变量单测锁死 + assertWriteSlotInvariants 运行时卫兵）──
    if (pxS) {
      const lgs = new Float32Array(count);
      for (let i = 0; i < count; i += 1) {
        const o = sogsPixelOffset(i, w);
        const vol = Math.max(
          scLut[pxS[o]] * scLut[256 + pxS[o + 1]] * scLut[512 + pxS[o + 2]],
          1e-12,
        );
        lgs[i] = Math.log(vol);
      }
      const sizeBkt = buildSizeBuckets(lgs);
      const ordered = orderSlotsBySize(cur, sizeBkt);
      for (let s = 0; s < count; s += 1) writeSlot[ordered[s]] = s;
      assertWriteSlotInvariants(writeSlot, sizeBkt, 'SOG 渐现写入序');
    }
  }

  // ★ 日志指纹必须与实现同步（2026-09-26 教训：v2 已上线但此处仍印 v1 文案
  //   「尺寸升序，小颗粒先上场」——用户照日志判断「还是老逻辑」，排查被带偏）
  stage(`⚡ 写实填充均匀序就绪（${(performance.now() - uniformOrderT0).toFixed(0)}ms，v2 中位扩散 + 桶内 Morton 均匀——中位尺寸先上场立面感、两端桶交替补细节，任意进度全空间均匀）`);
  // ── 写实填充主循环：解码 → 打包 → 分批上屏。BATCH 受【加载速度倍率】调度 ──
  const fillSteps = Math.ceil(count / BATCH);
  // ★★ 早测封顶（2026-09-27，照 PLY 已验证方案）：填充**开始前**就实测轮廓面积并设定
  //   上屏点数上限 —— 此前放在填充结束后才量，密度上限全程没生效（149 万点 / 23.5 万像素
  //   = 6.3 点/像素，超上限 10 倍 → 饱和糊白面）。填充期内每批 flushDraw 都会按上限截断。
  {
    const covVp0 = opts.getViewport?.() ?? null;
    if (covVp0) {
      // ★ 薄膜闭环定标（与 PLY 同标准）：按实测密度反推点径（暗尘颗粒），顺带量出轮廓面积
      const a0 = skeleton.applyFilmClosedLoop(covVp0);
      if (a0) {
        // ★ 薄膜已完成、即将进入填充 → 从此刻起密度上限才生效（薄膜期不截断）
        skeleton.densityCapActive = true;
        stage(`📐 薄膜闭环定标完成：像素覆盖 ${(a0.pixCov * 100).toFixed(1)}%（目标 ${(OUTLINE_STD.filmCov * 100).toFixed(0)}%）· 薄膜封顶 ${(a0.drawnPts / 10000).toFixed(1)} 万点 · 轮廓 ${a0.silPx} px → 填充封顶 ${(a0.silPx * OUTLINE_STD.maxDensity / 10000).toFixed(1)} 万点`);
      }
    }
  }
  // ★ 自适应刷新（2026-09-27 实测必需）：早测发生在薄膜刚结束时，此时轮廓面积偏小
  //   → 上限过紧（实测 3.8 万点 vs 理想 ~16 万，完整度被压到 62.7%）。轮廓面积随填充
  //   铺开而增长，每 4 批重测一次让上限跟着轮廓一起长，最终收敛到真实面积。
  const covVp = opts.getViewport?.() ?? null;
  // ★★ 真高斯预载水位（2026-09-26 定案，2026-09-26 当晚修正）：填充段只打包不进 GPU
  //    （纹理等打包完一次上传），填充期画面只有骨架。渐现起点 = 本值 × count。
  //    ▼▼▼ 关键修正 ▼▼▼ 此前这里设 0.7（"上屏就有七成内容，渐现只补三成"），结果
  //    「真高斯渐现」只覆盖 70%→100%——底下的 70% 在填充结束瞬间一次性啪地出现，
  //    渐现期变成"给已经完成的模型补最后 30%"，用户实测观感=「模型早就完了还在卡着
  //    补充」，完全丢失了视频里"稀疏→致密全过程渐现"的体验。
  //    ✔ 正确做法：预载水位压到低位，让「真高斯渐现」覆盖近乎全模型（稀疏→致密全程
  //    可见）。担心"从 1 个高斯重新长导致第二段黑屏"是过度防御——骨架退场绑定在
  //    k≥0.85（见 stepRamp 的 skMat.opacity），渐现全程骨架都兜底，无论 W0 多低都不会
  //    黑屏；W0 只是"渐现起点水位"，越低渐现越完整、越接近视频效果。
  //    ★ 只改显示调度：纹理仍是一次上传全量（numSplats 是 Dyno 每帧重读的渲染
  //      门控，不参与上传），终态 numSplats=count 画质零变化。
  //    （水位常量 FILL_WATER_HEAD 已提到模块级单一真源，PLY/SPLAT/SPZ 第四层共用同值）
  // ★ 填充期骨架「渐进收细」起点（2026-09-26 实测定案）：骨架池密度远超屏幕像素
  //   分辨率——剪影期 41 万点已把模型投影区「像素饱和」（sofa 实测 +12 万点画面新增
  //   亮点仅 464 像素），加密在像素层面不可见 ⇒ 填充期必须靠「点由粗变细」提供可感知
  //   进展。起点从 0.55 提前到 0.2，让收细贯穿整个填充后半程；终点不变（hold=1×、
  //   minPx=面板值），与渐现期衔接公式（stepRamp holdK）不受影响。
  const FILL_THIN_START = 0.2;
  // ★ 点云写照日志（2026-09-26 用户要求「每 5 万/10 万一条清晰点云日志」）：按全量
  //   自适应步长（≈count/20，下限 10 万）印一条，全加载期 ~20 条，日志即时间线。
  //   同时镜像 window.__wbFill={n,count,sk} 供 e2e 在写实填充中段按点数触发截图。
  // ★ 骨架渲染状态快照（e2e 探针用；剪影期末 / 填充期 / 渐现起点三处对照）
  const FILL_LOG_STEP = Math.max(100_000, Math.ceil(count / 20));
  let nextFillLog = FILL_LOG_STEP;
  // ★★ 诊断总闸（2026-09-26 性能收口）：填充主循环内的探针/A-B 分支默认全关。
  //   probeSkelState 会遍历 drawRange 内全部点（sofa 百万级）做八分位+屏幕投影+
  //   后 20% 逐点统计；按批执行 = 数十批 × 百万次投影 ≈ 数千万次运算，实打实拖慢
  //   写实填充。诊断时开 localStorage['wb:diag']='1'，e2e 脚本会自行打开。
  //   ★ 禁止再往这个循环里加「全量遍历」类探针——先想清楚它是每批还是每帧跑。
  let diagOn = false;
  try { diagOn = localStorage.getItem('wb:diag') === '1'; } catch { diagOn = false; }
  for (let start = 0; start < count; start += BATCH) {
    // ★ 每 4 批重测一次轮廓面积 → 密度上限随铺开自适应增长（测量 ~5ms，成本可忽略）。
    //   早测发生在薄膜刚结束时、面积偏小 → 上限过紧（实测 3.8 万点，完整度被压到 62.7%）。
    if (covVp && (start / BATCH) % 4 === 0) skeleton.refreshDrawCap(covVp);
    const end = Math.min(count, start + BATCH);
    // ★ 像素偏移就地递推（2026-09-26 提速）：sogsPixelOffset(i,w) 数学上恒等于 i*4
    //   （⌊i/w⌋·w + i%w = i），webp 像素内存连续、无行间隙 → 偏移无条件 +4。
    //   ⚠ 曾错误地在「行边界」冻结一次偏移（行首=上一行末的假设不成立），导致批内
    //   首个换行之后的全部点读到【前一个 splat】的像素——位置/颜色/四元数/缩放整体
    //   错位一格（BATCH=6万、w=2444 时 ~96% 点中毒），高频色彩模型呈「虫蛀斑点」。
    let o = sogsPixelOffset(start, w);
    for (let i = start; i < end; i += 1) {
      decodePosColor(i, true, o, false);   // 填充期：写真实色彩供 PackedSplats
      // quats → 旋转。★ mode=byte-252 指示被省略分量 d 的轴：0→w、1→x、2→y、3→z
      //   （PlayCanvas gsplat-sog-data 官方排列，2026-09-24 实测修正——此前偏移 1 位，
      //   导致各向异性高斯方向随机化 → 毛发类模型表面质感杂乱发暗「色彩不真实」）
      if (pxQ) {
        const mode = pxQ[o + 3] - 252;   // 着色器 uint(q.w*255+0.5)-252；px 即 q.w*255
        const a = (pxQ[o] / 255 - 0.5) * Math.SQRT2;
        const b = (pxQ[o + 1] / 255 - 0.5) * Math.SQRT2;
        const c = (pxQ[o + 2] / 255 - 0.5) * Math.SQRT2;
        const d = Math.sqrt(Math.max(0, 1 - (a * a + b * b + c * c)));
        if (mode === 0) { quats[i * 4] = a; quats[i * 4 + 1] = b; quats[i * 4 + 2] = c; quats[i * 4 + 3] = d; }
        else if (mode === 1) { quats[i * 4] = d; quats[i * 4 + 1] = b; quats[i * 4 + 2] = c; quats[i * 4 + 3] = a; }
        else if (mode === 2) { quats[i * 4] = b; quats[i * 4 + 1] = d; quats[i * 4 + 2] = c; quats[i * 4 + 3] = a; }
        else { quats[i * 4] = b; quats[i * 4 + 1] = c; quats[i * 4 + 2] = d; quats[i * 4 + 3] = a; }
      } else {
        quats[i * 4 + 3] = 1;
      }
      // scales → 缩放（查表：v2 codebook / v1 线性 → exp 的等价表；图缺失退 0.01 微 splat）
      if (pxS) {
        scales[i * 3] = scLut[pxS[o]];
        scales[i * 3 + 1] = scLut[256 + pxS[o + 1]];
        scales[i * 3 + 2] = scLut[512 + pxS[o + 2]];
      } else {
        scales[i * 3] = 0.01; scales[i * 3 + 1] = 0.01; scales[i * 3 + 2] = 0.01;
      }
      // 打包 PackedSplats 并进同一循环：解码即打包，不再单独跑全量循环。
      // ★ 写入 slot = writeSlot[i]（中位尺寸桶先发 + 桶内 Morton 均匀，见 orderSlotsBySize
      //   文档）：numSplats 前缀门控下任意进度都是「主体表面有面感 + 全空间均匀加密」，
      //   疏密混合场景不再出漂浮大 blob，也不再有「小颗粒独占前段、主体压轴」的中段缺失
      spark.utils.setPackedSplat(
        arr, writeSlot[i],
        centers[i * 3], centers[i * 3 + 1], centers[i * 3 + 2],
        scales[i * 3] || 1e-6, scales[i * 3 + 1] || 1e-6, scales[i * 3 + 2] || 1e-6,
        quats[i * 4], quats[i * 4 + 1], quats[i * 4 + 2], quats[i * 4 + 3],
        colors[i * 4 + 3],
        colors[i * 4], colors[i * 4 + 1], colors[i * 4 + 2],
      );
      o += 4;   // 像素内存连续：offset(i+1) = offset(i)+4，无条件递推（见循环头警示）
    }
    // ★★ 第二层「彩色颗粒填充」（2026-09-26 用户定稿）：把**已解码前缀**的骨架槽染上真实色
    //    → 白色薄膜上彩色斑斓的颗粒逐层覆盖（此前整段填充期都是白的，丢了色调立体感）。
    //    与解码同序 = 顺序前缀 → 范围上传，零额外遍历/分配。无 sh0 数据则保持薄膜色。
    colorizeSkeletonPrefix(end);
    // ★ 本批点立即上屏：显示水位跟随解码比例 → 已显示点经 bit-reversal 序均匀铺满全场
    //    （「处处均匀加密」的核心一步；skeleton 只持有 skCount 抽样点，避免越界访问缓冲）
    advanceBitRevReveal(Math.floor((end / count) * bitRevPerm.length), end);
    // ★ 先描边：解码进度前 15% 内按比例放行边缘骨架点（结构线先于密度浮出）
    advanceEdgeReveal(end);
    // ★★ 填充期骨架「渐进收细」（2026-09-26）：填充期画面上只有骨架，若全程维持
    //    2× 粗点 + 屏幕下限 5px，颗粒早把模型投影铺满——实测骨架已显 53.6万→100.8万
    //    （近翻倍）覆盖率却恒定 18.07%，用户看到的是「数字在涨、画面永远是粗块」。
    //    后半程随解码进度把 hold 倍率与屏幕下限线性收回，颗粒由粗剪影转细点云 =
    //    填充期唯一看得见的「进展」。终点恰为 skBaseSize / panelMinPx，与渐现期
    //    hold 插值同一基线，衔接无跳变。
    {
      const p = end / count;
      if (p > FILL_THIN_START) {
        const t = Math.min(1, (p - FILL_THIN_START) / (1 - FILL_THIN_START));
        skMat.size = skBaseSize * (1 + (getSkeletonDotTuning().holdScale - 1) * (1 - t));
        structSharedUniforms.uMinPtPx.value =
          panelMinPx + (Math.max(panelMinPx, RAMP_HOLD_MIN_PX) - panelMinPx) * (1 - t);
      }
      // ★★ L3 色调通道（2026-09-27，与 PLY 路径同款；见 FILL_TONE_MIN 注释）：
      //   点径收细撞 minPx 下限、点数被像素饱和吃掉 ⇒ 亮度是唯一还剩的连续可见量。
      //   全程生效（不像上方那样设 FILL_THIN_START 门槛）：填充早期本就有点数增长，
      //   但亮度同步上升可让「逐渐成形」在感知上更连续。
      //   ⚠ 本块只在**填充循环内**执行，而该循环必然早于 L4 的 finishTone 结束
      //     （finishTone 在循环之后的 ramp 启动处调用）⇒ 不存在「回写覆盖补满」的风险。
      //     对照：PLY 路径的色调块挂在 `applyDensityThin`（由点径刷新器在 L4 期仍会触发），
      //     会被 finishTone 之后继续每帧写 ⇒ 那边必须加 toneLocked 锁（已修）。
      skMat.color.setScalar(FILL_TONE_MIN + (1 - FILL_TONE_MIN) * p);
    }
    // ★ 点云写照：每 ~10 万点一条（e2e 亦按 __wbFill.n 在写实填充中段触发截图）
    //   ★ 2026-09-26 注：此处曾有一句「每批强制全量重传索引缓冲」的验证性修复，用于
    //     排查「填充期新点零像素贡献」——实测覆盖率纹丝不动，假设已证伪并移除：
    //     填充期覆盖率恒定是【骨架稀疏抽样 + 真高斯未上传】的结构性结果（终态
    //     58.9% − 填充期 18% 的差值全由真高斯贡献），与索引上传无关。保留它会让
    //     填充期白白多传 30 批 × 数 MB 索引。
    {
      const wf = ((window as unknown as { __wbFill?: Record<string, unknown> }).__wbFill ??= {});
      wf.n = end; wf.count = count; wf.sk = skRevealed;
      // ★★ 渲染状态探针（2026-09-26 定位「填充期 18% vs 骨架期 54.6%」）：填充期画面上
      //    只有骨架，覆盖率却恒定不动 ⇒ 必须能看到「画了几颗 + 每颗多大多亮」，否则只能猜。
      if (diagOn) wf.viz = probeSkelState(skeleton);
      if (end >= nextFillLog) {
        nextFillLog += FILL_LOG_STEP;
        stage(`⏳ 写实加密 ${end}/${count}（${Math.round((end / count) * 100)}%）· 骨架已显示 ${skRevealed}`);
      }
    }
    // ★ 临时 A/B：localStorage['wb:skel-force-bright']==='1' 时把已上屏点强制为
    //   「最大描边 + 全亮」，验证填充期低覆盖是「点太暗/太小」还是「点没画出来」。
    if (diagOn && localStorage.getItem('wb:skel-hide') === '1') skeleton.points.visible = false;
    if (diagOn && localStorage.getItem('wb:skel-force-bright') === '1') {
      const _g = skeleton.points.geometry;
      const _sz = _g.getAttribute('aPtSize') as THREE.BufferAttribute | undefined;
      const _sh = _g.getAttribute('aPtShade') as THREE.BufferAttribute | undefined;
      const _ix = _g.getIndex();
      const _n = _g.drawRange?.count ?? 0;
      if (_sz && _sh && _ix) {
        const ia = _ix.array as ArrayLike<number>;
        const sa = _sz.array as Float32Array;
        const ha = _sh.array as Float32Array;
        for (let q = 0; q < _n; q += 1) { const k = ia[q] | 0; sa[k] = 1.8; ha[k] = 1; }
        _sz.needsUpdate = true; _sh.needsUpdate = true;
      }
    }
    // ★ 填充期从【剪影已报到的 92】接续上行到 98：原 `90+×8` 起点低于前方已报的 92，
    //   循环首次迭代就报 ≈90 ⇒ 进度条肉眼可见从 92 倒回 90（审计 P1-7 的典型倒退）。
    reportPct(92 + Math.round((end / count) * 6));
    await yieldUI();
    abortCheck();
  }
  // ★★ 真高斯预载水位：填充段只打包（纹理要等打包完才一次上传），把水位定在
  //    FILL_WATER_HEAD 而不是 count——SplatMesh 上屏那一刻画面里已有七成真高斯，
  //    渐现期补剩下三成；若定 count 就等于把填充段进度全丢掉、从 1 个高斯重新长。
  packed.numSplats = Math.max(1, Math.round(count * FILL_WATER_HEAD));
  opts.onWatermark?.(packed.numSplats);   // HUD 计数从预载水位起步（勿报 0）
  stage(`✅ 写实填充完成：${fillSteps} 步 × ${BATCH} 点（速度 ×${getProgressiveSpeed()}）· 真高斯预载 ${(packed.numSplats / 10000).toFixed(1)} 万/${(count / 10000).toFixed(1)} 万`);
  // ★ 第三层「纹理浮现」在 SOG 路径是**内嵌在填充期**的（FILL_THIN_START 起颗粒由粗转细、
  //   结构线先描边）；与 PLY 的独立纹理阶段观感等价，仅呈现方式不同（避免重复造一个阶段）。
  stage('🎨 纹理已随填充收细浮现 → 真高斯接续');
  // ★★ 统一轮廓标准门控（2026-09-27 接入；★ 2026-09-29 W2 升级为闭环，审计 P0-3）：
  //   用**真实屏幕投影**测「骨架完整度」（有≥1点的格 / 轮廓格）与「像素覆盖」。
  //   此前 SOG 只上报不门控：填充按步数走完即进 L4，完整度不足时用户看到的是
  //   「没填满就开始写实」——与 PLY 的「先填满再写实」契约（FILL_MIN_SKEL_COV 硬门控
  //   + 2 轮闭环重定标）不一致。现对齐：完整度不足 → 放大点径重测（≤2 轮，
  //   屏幕点径上限由 uMaxPtPx 钳制防马赛克，与 PLY 的 FILL_MAX_PX 同源）。
  {
    const covVp = opts.getViewport?.() ?? null;
    if (covVp) {
      let a = skeleton.measureCoverage(covVp);
      for (let attempt = 0; attempt < 2 && a && a.skelCov < Math.min(OUTLINE_STD.minSkelCov, a.availableCov); attempt += 1) {
        stage(`📐 彩色填充实测：完整度 ${(a.skelCov * 100).toFixed(1)}% · 像素覆盖 ${(a.pixCov * 100).toFixed(1)}% · 放大点径重测`);
        skeleton.raiseDotScale(1.3);
        a = skeleton.measureCoverage(covVp);
      }
      if (a) {
        stage(a.skelCov >= Math.min(OUTLINE_STD.minSkelCov, a.availableCov)
          ? `✅ 轮廓骨架完整（实测完整度 ${(a.skelCov * 100).toFixed(1)}% ≥ ${(OUTLINE_STD.minSkelCov * 100).toFixed(0)}% · 像素覆盖 ${(a.pixCov * 100).toFixed(1)}% 保持颗粒）`
          : `⚠️ 轮廓骨架完整度 ${(a.skelCov * 100).toFixed(1)}% < ${(OUTLINE_STD.minSkelCov * 100).toFixed(0)}%（SOG 骨架池已限，无更多点可补 · 像素覆盖 ${(a.pixCov * 100).toFixed(1)}%）`);
      }
    }
  }
  // ★ 收尾：把延迟队列与剩余秩全部放行（此时全量已解码）
  advanceBitRevReveal(bitRevPerm.length, count);
  advanceEdgeReveal(count);
  stage('全部点解码完成，构建泼溅本体…');

  // ★★ iframe 四层预览模式（previewOnly，2026-09-29）：填充/纹理浮现完成后保留粒子
  //   骨架、不构建最终 SplatMesh（PackedSplats 数组无 GPU 资源，交 GC 即可），交棒由
  //   调用方在 viewer26 首帧时交叉淡出。与 Spark 同内核同编排，仅末段收口不同。
  if (opts.previewOnly) {
    reportPct(100);
    stage('🔆 四层预览就绪：粒子留屏，等待引擎首帧交棒…');
    return null;
  }

  // ── SplatMesh 构建（打包已并入上方分批循环；不经过 spark wasm 解码器，版本免疫）──
  // ★ 此处不再置 numSplats=count：上屏瞬间七成内容已在（FILL_WATER_HEAD），
  //   由渐现期从该水位补到全量（见 stepRamp 的 RAMP_W0）。
  // ★ 渐现起点骨架快照（对照填充期 wf.viz，二分「18%→54.6%」这个跳变发生在哪一刻）
  ((window as unknown as { __wbSkSnap?: unknown }).__wbSkSnap ??= probeSkelState(skeleton));
  ((window as unknown as { __wbSkSnapA?: unknown }).__wbSkSnapA ??= probeSkelState(skeleton));
  const splat = new spark.SplatMesh({ packedSplats: packed }) as unknown as SplatMeshLike;
  await splat.initialized;
  // ★ 构建完才发现已切换：立即释放（PackedSplats 数百 MB 级，不能等 GC）再抛 AbortError
  if (opts.signal?.aborted) (splat as unknown as { dispose?: () => void }).dispose?.();
  abortCheck();
  reportPct(100);
  // ★★ 真高斯渐现（2026-09-25「观赏感」核心突破）：纹理已一次性进显存，此后渐进改
  //   packed.numSplats 是零上传成本的渲染门控（Dyno 每帧重读）——真实高斯按文件序
  //   在骨架上逐渐填充，而非 2200ms opacity 淡化。此前骨架封顶 150 万=全量 13%，
  //   「150 万骨架 → 1116 万本体」的唯一视觉事件就是那次淡化，用户实测
  //   「直接从 100 多万高斯切换到 1000 万高斯，没有过程感」即此。骨架作底衬，
  //   后半程让位退场 → 剪影→骨架加密→真高斯填充全程无跳变。
  // ★ 渐现窗口随规模自适应（2026-09-26 用户反馈大场景「250万→500万像直接切换」）：
  //    固定 3.8s 窗口下，点越多每秒新增的高斯越多，观感就成「一步到位」。按点数拉长
  //    窗口，让密度增长速率保持恒定、过渡始终肉眼可见；骨架仍作底衬后半程让位退场。
  //    ★ 只改显示调度节奏——终态 packed.numSplats=count（全量泼溅、原画质），不降像素。
  const SOG_RAMP_MS = rampMsFor(count);
  // ★★ 渐现起点 = 填充段预载水位（此前硬置 1：填充段的全部进度在点上传上屏后被
  //    丢掉，画面从「骨架」直接退回「1 个高斯」再重新长一遍 = 第二段黑屏/慢启动）。
  //    现从 FILL_WATER_HEAD×count 接着补到全量，骨架同步让位，两段无缝。
  const RAMP_W0 = Math.max(1, packed.numSplats);
  // ★ 剪影内部点此时才「回归中性（暗/小）」：真实泼溅即将上屏、底衬该让位了
  //   （填充期保持剪影亮度做全模型发光底衬，避免解码成团扫掠期的黑屏中段）。
  //   边缘点已在填充前切描边样式；此中性化只动内部点，k≥0.85 骨架整体淡出。
  if (outlineFirst) {
    for (let j = 0; j < sn2Final; j += 1) {
      const k = sparseSkIdxFinal[j];
      if (!edgeSkelFlag[k]) skeleton.markStructure(k, false, false);
    }
  }
  // ★ L4 接管兜底（2026-09-27，与 PLY 路径同款）：填充期色调若未走完，在此平滑推到 1.0，
  //   避免骨架残留暗色调在接管瞬间造成亮度断层。
  skeleton.finishTone?.();
  stage('🎬 真高斯渐现：泼溅本体在骨架上逐渐填充…');
  opts.signal?.removeEventListener('abort', onFillAbort);   // 渐现期还原职责移交 stepRamp
  // （skMat/skBaseOpacity/skBaseSize/panelMinPx/RAMP_HOLD_MIN_PX 已在填充托底处捕获——
  //   填充期骨架已放大 holdScale 倍，stepRamp 的 hold 插值从 skBaseSize 基线出发不二次叠加）
  // ★ 渐现窗口 ÷ 速度倍率（终态画质不受影响；档位数由 RAMP_STEPS 锁住，见 stepRamp）
  const RAMP_MS = SOG_RAMP_MS / getProgressiveSpeed();
  const rampT0 = performance.now();
  let rampDone = false;
  let lastRampStep = -1;
  // ★ 渐现期点云写照日志：与写实加密同款自适应步长（≈count/20、下限 5 万），~15 条
  const RAMP_LOG_STEP = Math.max(50_000, Math.ceil(count / 20));
  let nextRampLog = RAMP_LOG_STEP;
  // ★ 冒烟调试出口（test 页专用）：冻结复现时读 window.__wbRamp 定位是 k 停了还是驱动停了
  (window as unknown as { __wbRamp?: Record<string, number | boolean> }).__wbRamp = {
    k: 0, done: false, aborted: !!opts.signal?.aborted,
  };
  const stepRamp = (): boolean => {
    if (rampDone) return true;
    if (opts.signal?.aborted) {
      ((window as unknown as { __wbRamp?: Record<string, number | boolean> }).__wbRamp ??= {}).aborted = true;
      structSharedUniforms.uMinPtPx.value = panelMinPx;   // 中止还原面板值
      (splat as unknown as { dispose?: () => void }).dispose?.();
      ((window as unknown as { __wbRamp?: Record<string, number | boolean> }).__wbRamp ??= {}).done = true;
      rampDone = true;
      return true;
    }
    const k = Math.min(1, (performance.now() - rampT0) / RAMP_MS);
    ((window as unknown as { __wbRamp?: Record<string, number | boolean> }).__wbRamp ??= {}).k = k;
    // ★★ 准线性缓动（2026-09-27，与 PLY 路径同款，替代原 easeOut `1-(1-k)²`）：
    //   原曲线末 20% 时间仅贡献 4% 密度增长 ⇒ 末段画面静止，与「密度增长速率恒定」
    //   冲突。改 `k^0.9` 后每 10% 时间片增量 ≥9%（最小区间在末段）⇒ 全程可见变化。
    //   本文件内 e 的四个消费点（水位 step / holdK 点径 / skMat.opacity / uMinPtPx 托底）
    //   全部与 e 单调相关，故曲线匀化后四条通道同步变得均匀。
    const e = Math.pow(k, 0.9);   // 准线性：曲线均匀化，末段不再停滞
    // ★★ 渐现档位量化（2026-09-26 速度可控配套）：窗口随倍速缩短后，若仍按帧逐点改
    //   numSplats，高档位下每帧要跳进几十万点 = 观感「一步到位」（违背多级渐现）。
    //   这里把 [0,1] 的填充曲线切成固定 RAMP_STEPS 档，只在档位变化时更新水位 →
    //   倍速下档位数不变、每档来得更快，观感仍是「多级渐现」。终态依旧 = 全量 count。
    const step = Math.min(RAMP_STEPS, Math.floor(e * RAMP_STEPS));
    if (step !== lastRampStep) {
      lastRampStep = step;
      // ★ 水位从 RAMP_W0 补到 count（不是从 0 起），档位数 RAMP_STEPS 不变：每档
      //   的增量因起点抬高而变大，观感仍是「多级渐现」，只是不再有二次从头启动。
      packed.numSplats = step >= RAMP_STEPS
        ? count
        : Math.max(1, Math.floor(RAMP_W0 + ((count - RAMP_W0) * step) / RAMP_STEPS));
      // ★ 调试出口同步水位（e2e 采样对比 __wbRamp.n vs HUD 可二分「管线没广播/页面没消费」）
      ((window as unknown as { __wbRamp?: Record<string, number | boolean> }).__wbRamp ??= {}).n = packed.numSplats;
      opts.onWatermark?.(packed.numSplats);   // ★ HUD 计数真源（getNumSplats 会被排序器污染，禁直读）
      // ★ 点云写照：水位每跨 ~10 万印一条（k 同步记录，日志=可直接对照截图的时间线）
      if (packed.numSplats >= nextRampLog) {
        nextRampLog += RAMP_LOG_STEP;
        stage(`🎬 真高斯渐现 k=${Math.round(k * 100)}% · 显示 ${packed.numSplats}/${count}（${Math.round((packed.numSplats / count) * 100)}%）`);
      }
    }
    // ★★ 骨架比例让位（2026-09-27 无缝契约，替代「剪影态守恒到 k≥0.85」）：
    //   旧版骨架全程扛满 hold 大点 + 满不透明度、k≥0.85 才让位——泼溅在骨架底下
    //   生长被完全遮住，用户观感=「冻结 3-10 秒后突然写实」（小猫 18.49s→26.15s
    //   逐帧对照实锤）。改为骨架三参数（点径 hold/不透明度/屏幕下限托底）全部
    //   随泼溅密度 e **连续反向**变化：泼溅长一分、骨架让一分，任意时刻总墨量
    //   近似恒定 → 无空档、无冻结、无末段突跳。远机位可见性不受损：e 小（泼溅
    //   稀疏）时 hold/托底仍近乎全量兜底；e 大时泼溅已致密、不需要骨架遮挡。
    //   终态骨架整体 dispose，写实画质零关系。
    const hold = getSkeletonDotTuning().holdScale;
    if (skBaseSize > 0) {
      // 点径：填充期末基线（1×）在 k∈[0,0.25] 平滑升向 hold，随后随 e 连续收回
      const kHold = Math.min(1, k / 0.25);
      const holdK = kHold * (1 - e);
      skMat.size = skBaseSize * (1 + (hold - 1) * holdK);
    }
    skMat.opacity = skBaseOpacity * (1 - e);   // 比例让位：泼溅长一分、骨架淡一分
    // 渐现期屏幕下限托底随 e 连续收回（远机位可见性兜底在 e 小时仍全量）
    structSharedUniforms.uMinPtPx.value =
      panelMinPx + (Math.max(panelMinPx, RAMP_HOLD_MIN_PX) - panelMinPx) * (1 - e);
    if (k < 1) return false;
    packed.numSplats = count;
    opts.onWatermark?.(count);
    stage(`✅ 真高斯渐现完成 ${count}/${count}（100%）· 骨架退场`);
    skeleton.disposeNow();
    opts.onSkeleton?.(null);
    ((window as unknown as { __wbRamp?: Record<string, number | boolean> }).__wbRamp ??= {}).done = true;
    rampDone = true;
    return true;
  };
  // ★ 双通道驱动（2026-09-25）：纯 rAF 在后台标签页会被浏览器冻结——用户加载中切走
  //   再回来，渐现永远停在骨架态（用户实测「一直等待最后完整切换没有了」即此）。
  //   rAF 管前台帧同步；setInterval 兜底（后台节流 ~1s 也能走完，时间基准幂等）。
  // ★ 后台回前台立即追平（2026-09-26）：rAF 在后台冻结、setInterval 被钳制到
  //   1s~1min——切走再回来要等下一次 tick 才追上（节能冻结时最长 1 分钟）。
  //   渐现是时间驱动（k 按 now 算），回来那一刻立即补一步即到位。rampDone 后摘除。
  // ── 渐现驱动（2026-09-25 双通道；2026-09-26 补后台回前台立即追平）──
  // rAF 管前台帧同步；setInterval(400) 兜后台（后台钳制 ~1s 也走完，时间基准幂等）。
  // ★ 完成后统一摘除（P1：此前 completed 走 rAF/定时器路径时不摘 visibilitychange 监听，
  //   每次加载累积一个 → 跨模型切换线性泄漏；现两条到达完成的路径都走 cleanup）
  let onVisRamp: (() => void) | null = null;
  const cleanupRamp = (): void => {
    clearInterval(tid);
    if (onVisRamp) document.removeEventListener('visibilitychange', onVisRamp);
  };
  const rampTick = (): boolean => {
    const done = stepRamp();
    if (done) cleanupRamp();
    return done;
  };
  const loopRaf = (): void => { if (!rampTick()) requestAnimationFrame(loopRaf); };
  requestAnimationFrame(loopRaf);
  const tid = setInterval(rampTick, 400);
  // ★ 后台回前台立即追平：rAF 冻结 + setInterval 钳制（1s，5 分钟后 1/min，节能冻结）下，
  //   切走再回来要等下一次 tick 才追上。渐现是时间驱动（k 按 now 算），
  //   回来那一刻立即补一步即到位。完成后自摘。
  onVisRamp = (): void => {
    if (document.visibilityState !== 'visible') return;   // 仅处理「回前台」
    if (!stepRamp()) return;                              // 未完成：补一步后继续监听
    cleanupRamp();
  };
  document.addEventListener('visibilitychange', onVisRamp);
  return splat;
}

async function bitmapOf(data: Uint8Array | undefined): Promise<ImageBitmap | HTMLImageElement> {
  if (!data) throw new Error('SOG 数据文件缺失');
  const blob = new Blob([data.slice().buffer as ArrayBuffer], { type: 'image/webp' });
  try {
    // ★ premultiplyAlpha/colorSpaceConversion 必须禁用（PlayCanvas 同款）：SOG 的 webp 是
    //   编码数据容器而非自然图像，浏览器默认的 alpha 预乘与色彩空间转换会污染像素值
    //   （sh0 的 RGB=codebook 索引、A=opacity，任何变换都会破坏解码精度）
    return await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  } catch {
    // ★ 兜底：个别环境 createImageBitmap 对大 webp 失败 → <img> 解码（drawImage 两者通吃）
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

