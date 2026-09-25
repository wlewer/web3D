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

/** PLY 标量类型的字节宽与 DataView 读取器 */
const PLY_TYPES: Record<string, { size: number; get: (dv: DataView, o: number, le: boolean) => number }> = {
  char: { size: 1, get: (dv, o) => dv.getInt8(o) },
  int8: { size: 1, get: (dv, o) => dv.getInt8(o) },
  uchar: { size: 1, get: (dv, o) => dv.getUint8(o) },
  uint8: { size: 1, get: (dv, o) => dv.getUint8(o) },
  short: { size: 2, get: (dv, o, le) => dv.getInt16(o, le) },
  int16: { size: 2, get: (dv, o, le) => dv.getInt16(o, le) },
  ushort: { size: 2, get: (dv, o, le) => dv.getUint16(o, le) },
  uint16: { size: 2, get: (dv, o, le) => dv.getUint16(o, le) },
  int: { size: 4, get: (dv, o, le) => dv.getInt32(o, le) },
  int32: { size: 4, get: (dv, o, le) => dv.getInt32(o, le) },
  uint: { size: 4, get: (dv, o, le) => dv.getUint32(o, le) },
  uint32: { size: 4, get: (dv, o, le) => dv.getUint32(o, le) },
  float: { size: 4, get: (dv, o, le) => dv.getFloat32(o, le) },
  float32: { size: 4, get: (dv, o, le) => dv.getFloat32(o, le) },
  double: { size: 8, get: (dv, o, le) => dv.getFloat64(o, le) },
  float64: { size: 8, get: (dv, o, le) => dv.getFloat64(o, le) },
};

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** bbox 展开用复用向量（单线程：set 后立即消费；500 万级点循环避免每点分配） */
const bboxTmp = new THREE.Vector3();

/** 点坐标 + 颜色的字节布局（骨架渐进解析的依据） */
export interface PointLayout {
  count: number;
  stride: number;
  little: boolean;
  dataStart: number;
  readX: (dv: DataView, base: number) => number;
  readY: (dv: DataView, base: number) => number;
  readZ: (dv: DataView, base: number) => number;
  /** 颜色读取（归一化 0~1）；布局里没有颜色字段时为 null（骨架用单色） */
  readRGB: ((dv: DataView, base: number) => [number, number, number]) | null;
}

/**
 * 解析 PLY 头 → 点布局。
 * 头未到齐返回 'pending'（调用方继续喂字节）；非二进制 PLY / 无坐标返回 null。
 */
export function parsePlyLayout(bytes: Uint8Array): PointLayout | 'pending' | null {
  try {
    const headText = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 128 * 1024)));
    if (!headText.startsWith('ply')) return null;
    const endIdx = headText.indexOf('end_header');
    if (endIdx < 0) return 'pending';
    const header = headText.slice(0, endIdx);
    if (/format\s+ascii/i.test(header)) return null;
    const little = !/format\s+binary_big_endian/i.test(header);

    const vm = header.match(/element\s+vertex\s+(\d+)/i);
    if (!vm) return null;
    const count = Number(vm[1]);

    // vertex 元素的 property 列表（顺序即字节布局；list 属性放弃——顶点不会用）
    const lines = header.split(/\r?\n/).map((l) => l.trim());
    const vIdx = lines.findIndex((l) => /^element\s+vertex/i.test(l));
    if (vIdx < 0) return null;
    const props: Array<{ name: string; size: number; get: (dv: DataView, o: number, le: boolean) => number }> = [];
    for (let i = vIdx + 1; i < lines.length; i += 1) {
      if (/^element\s|^end_header/i.test(lines[i])) break;
      const pm = lines[i].match(/^property\s+(\w+)\s+(\w+)/i);
      if (!pm) break;
      const t = PLY_TYPES[pm[1].toLowerCase()];
      if (!t) return null;
      props.push({ name: pm[2].toLowerCase(), size: t.size, get: t.get });
    }
    const stride = props.reduce((s, p) => s + p.size, 0);
    // ★ 按名捕获「字节偏移 + getter」——严禁用偏移当 props 数组下标（2026-09-24 单测抓出的真 bug：
    //   属性宽窄不一时 props[字节偏移] 会取到错误的 getter 甚至 undefined，颜色/坐标全错）
    const find = (name: string): { o: number; size: number; get: (dv: DataView, o: number, le: boolean) => number } | null => {
      let o = 0;
      for (const p of props) {
        if (p.name === name) return { o, size: p.size, get: p.get };
        o += p.size;
      }
      return null;
    };
    const fx = find('x');
    const fy = find('y');
    const fz = find('z');
    if (!fx || !fy || !fz || stride <= 0) return null;

    // 数据区起点：end_header 之后的换行结束处（\r\n 或 \n）
    let dataStart = endIdx + 'end_header'.length;
    if (bytes[dataStart] === 13 && bytes[dataStart + 1] === 10) dataStart += 2;
    else if (bytes[dataStart] === 10 || bytes[dataStart] === 13) dataStart += 1;

    // 颜色：3DGS PLY 惯例 f_dc_0..2（SH DC 系数）→ rgb = 0.5 + 0.282095·v；退路 red/green/blue
    const dc0 = find('f_dc_0');
    const dc1 = find('f_dc_1');
    const dc2 = find('f_dc_2');
    const cr = find('red');
    const cg = find('green');
    const cb = find('blue');
    let readRGB: PointLayout['readRGB'] = null;
    if (dc0 && dc1 && dc2) {
      readRGB = (dv, base) => [
        clamp01(0.5 + 0.282095 * dc0.get(dv, base + dc0.o, little)),
        clamp01(0.5 + 0.282095 * dc1.get(dv, base + dc1.o, little)),
        clamp01(0.5 + 0.282095 * dc2.get(dv, base + dc2.o, little)),
      ];
    } else if (cr && cg && cb) {
      const isByte = cr.size === 1;
      readRGB = (dv, base) => {
        const r = cr.get(dv, base + cr.o, little);
        const g = cg.get(dv, base + cg.o, little);
        const b = cb.get(dv, base + cb.o, little);
        return isByte ? [r / 255, g / 255, b / 255] : [clamp01(r), clamp01(g), clamp01(b)];
      };
    }

    return {
      count,
      stride,
      little,
      dataStart,
      readX: (dv, base) => fx.get(dv, base + fx.o, little),
      readY: (dv, base) => fy.get(dv, base + fy.o, little),
      readZ: (dv, base) => fz.get(dv, base + fz.o, little),
      readRGB,
    };
  } catch {
    return null;
  }
}

/** .splat 固定布局：32B/点 = f32 x/y/z + f32 scales + quaternion + f32 opacity + u8 rgba */
export function splatLayout(count: number): PointLayout {
  const f = (o: number) => (dv: DataView, base: number) => dv.getFloat32(base + o, true);
  return {
    count,
    stride: 32,
    little: true,
    dataStart: 0,
    readX: f(0),
    readY: f(4),
    readZ: f(8),
    readRGB: (dv, base) => [dv.getUint8(base + 28) / 255, dv.getUint8(base + 29) / 255, dv.getUint8(base + 30) / 255],
  };
}

const concatU8 = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

/** 软圆点纹理（径向渐变，模块级单例）：方形硬点观感廉价且与泼溅落差大——
 *  软圆点让骨架观感贴近最终高斯，交叉淡化近乎无缝（2026-09-24 审查升级）。
 *  非浏览器环境（单测）返回 null → 无 map 回退方点，仅影响观感不影响数据。 */
let dotTexture: THREE.Texture | null | undefined;
function getDotTexture(): THREE.Texture | null {
  if (dotTexture === undefined) {
    if (typeof document === 'undefined') {
      dotTexture = null;
      return dotTexture;
    }
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.8)');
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
 * ★ 密集域包围盒（离群泼溅鲁棒，2026-09-25）：
 * 3DGS 模型普遍有 <2% 的离群 floaters（训练噪声泼溅），把 min/max 盒撑爆几个量级——
 * 实测「西红柿首富」SOG：密集内容紧凑成团，min/max 盒却跨 ±17362（对角线 2.3 万单位）
 * → 自动取景按全盒拉远 → 内容缩成"一坨"（用户截图原话：萎缩一坨没法看），
 * 好端端的库机位（距离 327，与密集域同量级）也被尺度校验误杀回退。
 * 解法：逐轴取 [2%,98%] 分位的"密集盒"供取景/机位校验/点径定标；
 * min/max 盒仍保留（far 平面等需要全量域的场景用）。
 */
const DENSE_BBOX_SAMPLE = 40_000;   // 每轴抽样排序上限（~毫秒级）
const denseBBoxWork = new THREE.Box3();

function computeDenseBBox(
  getPosition: (k: number, out: Float32Array) => void,
  total: number,
  out: THREE.Box3,
): boolean {
  if (total < 8) return false;
  const step = Math.max(1, Math.floor(total / DENSE_BBOX_SAMPLE));
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const p = new Float32Array(3);
  let n = 0;
  for (let k = 0; k < total; k += step) {
    getPosition(k, p);
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) continue;
    xs.push(p[0]); ys.push(p[1]); zs.push(p[2]);
    n += 1;
  }
  if (n < 8) return false;
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const lo = Math.max(0, Math.floor(n * 0.02));
  const hi = Math.min(n - 1, Math.ceil(n * 0.98) - 1);
  if (hi <= lo) return false;
  out.min.set(xs[lo], ys[lo], zs[lo]);
  out.max.set(xs[hi], ys[hi], zs[hi]);
  return true;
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
  fadeOutAndDispose(splat: { opacity: number }, durationMs?: number): void;
  disposeNow(): void;
}

/** 交叉淡化共用实现：splat 淡入 + 骨架淡出 → 移除释放。
 *  ★ 无缝衔接（2026-09-24 用户定稿）：这不是「切换完整模型」——泼溅用全时长缓入浮上，
 *  骨架前 40% 时间保持全显（泼溅在其上充分显形），之后才让位退场。全程无「换模型」跳变感。 */
function fadeOutPoints(
  points: THREE.Points,
  splat: { opacity: number },
  durationMs: number,
  isDisposed: () => boolean,
  disposeNow: () => void,
): void {
  splat.opacity = 0;
  const mat = points.material as THREE.PointsMaterial;
  const t0 = performance.now();
  const step = () => {
    if (isDisposed()) return;
    const k = Math.min(1, (performance.now() - t0) / durationMs);
    const e = k * k * (3 - 2 * k);   // smoothstep：缓入缓出
    splat.opacity = e;
    mat.opacity = 0.92 * (1 - Math.max(0, (k - 0.4) / 0.6));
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
 * ★ 骨架剪影上色（2026-09-24 七轮定稿，真凶=二次伽马）：
 * 实测 4aa7e495 雕像 PLY 真实亮度中位仅 0.21（深色铜像），上屏却白成一片——
 * renderer.outputColorSpace=SRGB 时顶点色被当作【线性工作空间】、输出时再转 sRGB，
 * 直接写 sRGB 观感值会被二次提亮（0.21 → sRGB(0.21)≈0.49，中灰翻倍）。
 * 五/六轮在错误管线上调提亮系数（0.38 线性 screen→0.55 二次）都必然偏白。
 * 正解：先轻微暗部提升（黑底可辨），再 sRGB→linear 线性化写入——屏幕显示≈真实色。
 * 仅作用于骨架点云的显示缓冲（SplatMesh 写实仍是真实色彩）。
 */
const SKELETON_LIFT_DARK = 0.2;
const srgbToLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const liftColor = (c: number): number => {
  const lifted = c + (1 - c) * (1 - c) * SKELETON_LIFT_DARK;
  return srgbToLinear(lifted);
};

/**
 * ★★ 结构感知剪影（2026-09-25「立体轮廓」定稿）：
 * 均匀抽样剪影在俯视大场景下读作「彩色糖霜」——屋顶/树冠/路面按真实点密度同权出现，
 * 眼睛读出颜色噪声、读不出几何。剪影的可读性来自【对比】：边缘（屋脊/楼顶/结构顶）亮而大，
 * 内部（平面/地面）暗而小 → 先见体块，填充时「先描边、再填肉」。
 *
 * 三件套（三个骨架类共用，SPZ 顺序单色骨架不参与）：
 * - StructureIndex：XZ 列高度统计（256×256 网格，reservoir 式全局样本定标）——
 *   列高差 > 阈值 的列是「结构柱」，其顶部点 = 屋脊/楼顶 → 边缘点。O(1)/点，无第二遍解码。
 * - VoxelSet：剪影期 3D 体素去重（每体素只留 1 个代表点）→ 表面均匀覆盖、消除窗口采样斑块。
 * - 着色器补丁：PointsMaterial 注入逐点 aPtSize/aPtShade（单 draw call 实现双层观感）。
 */
const STRUCT_GRID_N = 256;
/** 结构定标所需的全局样本数（Range 窗口/SOG 抽样点天然全模型均匀分布） */
const STRUCT_INIT_SAMPLES = 32768;
/** init 前顺序流观测的暂存上限（Morton 文件头是局部区域，不能拿它定标，但列统计别缺） */
const STRUCT_PREINIT_CAP = 400_000;
/** 结构柱判定：列顶往下这个比例带内的点算边缘（屋脊/楼顶/结构顶） */
const STRUCT_EDGE_BAND = 0.25;
/** 填充期「先描边」：节奏前这个比例的时间窗内按比例放行边缘点 */
export const EDGE_FILL_LEAD = 0.15;

/** 剪影样式：内部点暗而小（退后），边缘点亮而大（结构线浮出） */
export const SILH_INTERIOR_SIZE = 0.75;
export const SILH_INTERIOR_SHADE = 0.55;
export const SILH_EDGE_SIZE = 1.8;
/** 填充态边缘样式（比剪影期收敛，随密度增长自然融入） */
export const FILL_EDGE_SIZE = 1.3;

/**
 * XZ 列高度统计索引：observe 全量点（列 min/max/count），classify 判「结构顶边缘」。
 * - 定标：前 initNeed 个【全局样本】（Range 窗口/SOG 抽样，天然全模型均匀）做密集盒 →
 *   cellSize=对角线/230、网格恰覆盖密集域；init 前的顺序流观测进暂存池（init 后补记）。
 * - 判定：列高差 > max(2·cell, 场景高×6%) 的列是结构柱，顶部 25% 带内的点 = 边缘。
 */
export class StructureIndex {
  inited = false;
  private readonly initNeed: number;
  private sN = 0;
  private sPts: Float32Array = new Float32Array(0);
  private preBuf = new Float32Array(0);
  private preN = 0;
  private minX = 0;
  private minZ = 0;
  private cell = 1;
  private tSpan = 1;
  private colN = new Uint16Array(STRUCT_GRID_N * STRUCT_GRID_N);
  private colMin = new Float32Array(STRUCT_GRID_N * STRUCT_GRID_N);
  private colMax = new Float32Array(STRUCT_GRID_N * STRUCT_GRID_N);

  constructor(initSamples = STRUCT_INIT_SAMPLES) {
    this.initNeed = Math.max(16, initSamples);
  }

  /** 剪影体素去重用的体素边长（未定标 = 0 → 去重自动放行） */
  get voxelCell(): number {
    return this.inited ? this.cell : 0;
  }

  /** 记录一个点；globalSample=来自全模型均匀采样（Range 窗口/SOG 抽样），用于定标 */
  observe(x: number, y: number, z: number, globalSample = false): void {
    if (!this.inited) {
      if (globalSample) {
        if (this.sN === 0) this.sPts = new Float32Array(this.initNeed * 3);
        if (this.sN < this.initNeed) {
          this.sPts[this.sN * 3] = x;
          this.sPts[this.sN * 3 + 1] = y;
          this.sPts[this.sN * 3 + 2] = z;
          this.sN += 1;
          if (this.sN >= this.initNeed) this.initFromSamples();
        }
      } else if (this.preN < STRUCT_PREINIT_CAP) {
        if (this.preN === 0) this.preBuf = new Float32Array(STRUCT_PREINIT_CAP * 3);
        this.preBuf[this.preN * 3] = x;
        this.preBuf[this.preN * 3 + 1] = y;
        this.preBuf[this.preN * 3 + 2] = z;
        this.preN += 1;
      }
      if (this.inited) this.addColumn(x, y, z);
      return;
    }
    this.addColumn(x, y, z);
  }

  private initFromSamples(): void {
    if (!computeDenseBBox((k, out) => {
      out[0] = this.sPts[k * 3];
      out[1] = this.sPts[k * 3 + 1];
      out[2] = this.sPts[k * 3 + 2];
    }, this.sN, denseBBoxWork)) return;
    const size = denseBBoxWork.getSize(structVecTmp);
    const diag = size.length();
    if (!(diag > 0)) return;
    this.cell = Math.max(diag / 230, 1e-9);
    this.minX = denseBBoxWork.min.x;
    this.minZ = denseBBoxWork.min.z;
    this.tSpan = Math.max(this.cell * 2, size.y * 0.06);
    this.inited = true;
    for (let k = 0; k < this.sN; k += 1) {
      this.addColumn(this.sPts[k * 3], this.sPts[k * 3 + 1], this.sPts[k * 3 + 2]);
    }
    for (let k = 0; k < this.preN; k += 1) {
      this.addColumn(this.preBuf[k * 3], this.preBuf[k * 3 + 1], this.preBuf[k * 3 + 2]);
    }
    this.sPts = new Float32Array(0);
    this.preBuf = new Float32Array(0);
  }

  private addColumn(x: number, y: number, z: number): void {
    const gx = Math.floor((x - this.minX) / this.cell);
    const gz = Math.floor((z - this.minZ) / this.cell);
    if (gx < 0 || gx >= STRUCT_GRID_N || gz < 0 || gz >= STRUCT_GRID_N) return;
    const ci = gz * STRUCT_GRID_N + gx;
    const n = this.colN[ci];
    this.colN[ci] = n >= 65535 ? 65535 : n + 1;
    if (n === 0) {
      this.colMin[ci] = y;
      this.colMax[ci] = y;
    } else {
      if (y < this.colMin[ci]) this.colMin[ci] = y;
      if (y > this.colMax[ci]) this.colMax[ci] = y;
    }
  }

  /** 是否「结构顶边缘」点（列高差达标 + 位于列顶部边缘带内）；未定标 → false（中性） */
  classify(x: number, y: number, z: number): boolean {
    if (!this.inited) return false;
    const gx = Math.floor((x - this.minX) / this.cell);
    const gz = Math.floor((z - this.minZ) / this.cell);
    if (gx < 0 || gx >= STRUCT_GRID_N || gz < 0 || gz >= STRUCT_GRID_N) return false;
    const ci = gz * STRUCT_GRID_N + gx;
    if (this.colN[ci] === 0) return false;
    const t = this.colMax[ci] - this.colMin[ci];
    if (t <= this.tSpan) return false;
    return y >= this.colMax[ci] - this.tSpan * STRUCT_EDGE_BAND;
  }
}

/** 剪影期 3D 体素去重：每体素只放行第一个点（first-wins），cell≤0 时全部放行 */
export class VoxelSet {
  private map = new Map<number, number>();

  tryAdmit(x: number, y: number, z: number, cell: number): boolean {
    if (!(cell > 0)) return true;
    const gx = Math.floor(x / cell);
    const gy = Math.floor(y / cell);
    const gz = Math.floor(z / cell);
    let h = (Math.imul(gx, 73856093) ^ Math.imul(gy, 19349663) ^ Math.imul(gz, 83492791)) | 0;
    if (h < 0) h = -h;
    if (this.map.has(h)) return false;
    this.map.set(h, 1);
    return true;
  }
}

/**
 * ★★ 屏幕空间深度边缘检测（视角无关轮廓，2026-09-25）
 *
 * 为什么需要它：StructureIndex 的「XZ 列高差」是**世界空间**判定，依赖垂直落差。
 * 航拍俯视机位下楼顶与地面在屏幕上的深度差被压扁，列高再准也投不出可读轮廓
 * ——实测港科大 SOG 剪影期就是「密点铺满」而非「体块描边」。
 *
 * 做法（经典 depth-discontinuity silhouette，适配点云）：
 *   1) 把参与点按相机深度填进降采样屏幕格，每格只留**最小深度**（近表面）；
 *   2) 邻域（R=2 格）扫描：找出「最大落差」方向，与**其余方向的均值**比；
 *   3) 最大落差 > 其余均值 × 3.5，且超过绝对下限 → **靠相机更近的那一格**标为边缘
 *      （近侧表面压在背景前 → 那一圈正是建筑朝向观察者的轮廓线）；
 *   4) 回写逐点 out[]，由 skeleton 融合进边缘样式（亮而大）。
 *
 * ★★ 判据为什么是「局部比值」而不是「全局阈值」（2026-09-25 实测推翻了全局阈值）：
 *   早先写死「阈值 = 邻格深度差 P75 × K」。放进真实体块场景一量就发现路走不通：
 *      · 地面是斜平面，它**自身的透视梯度**已经是 P90 = 18.3；
 *      · 而楼高 12、相机仰角 32° 时，屋顶与地面的真实深度落差只有 6.3
 *        （落差 ≈ 楼高 × sin(相机仰角)，视角越低越小）。
 *    两者差 3 倍之内 → 全局阈值压到 6.3 以下就满屏轮廓，压到 6.3 以上一条边都勾不出。
 *   改成局部比值后（平地基线实测 P50≈2.05 / max≈2.66，体块处 P99≈15.9），
 *   分离度立刻拉开，且纯地面误判为 0 —— 判据是「落差相对周围梯度是否离群」，
 *   天然尺度无关，斜平面自己就免疫。
 *
 * 结果只与「相机 + 已上屏点」有关，任何机位都成立；相机不动时结果稳定。
 */
const DEPTH_EDGE_GRID = 320;   // 屏幕格分辨率（1280 宽下每格约 4px）
const DEPTH_EDGE_RATIO = 3.5;  // 判据：最大落差 > 其余方向均值 × 此倍率（实测平地基线 2.66）
const DEPTH_EDGE_ABS = 0.005;  // 绝对下限（×场景尺度）：退化数据（如纯平面）防过度敏感
const DEPTH_EDGE_MIN = 1e-4;   // 退化保护：跨度过小时也别判成全边缘
const DEPTH_EDGE_RING = 8;     // 邻域有效格下限：样本太少时比值统计不可靠
/**
 * 邻域半径 R=2 格（而非 1 格）：格要细才能分辨小结构，但格细了直接邻格常常是空的
 * （骨架期点少），1 格邻域会「无数据可比」→ 轮廓断成虚线。半径 2 让稀疏处也能命中。
 */
const DEPTH_EDGE_R = 2;
const EDGE_DIRS_RING: readonly [number, number][] = buildEdgeDirs();

function buildEdgeDirs(): [number, number][] {
  const out: [number, number][] = [];
  for (let dy = -DEPTH_EDGE_R; dy <= DEPTH_EDGE_R; dy += 1) {
    for (let dx = -DEPTH_EDGE_R; dx <= DEPTH_EDGE_R; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      out.push([dx, dy]);
    }
  }
  return out;
}
const DEPTH_EDGE_INTERVAL = 240; // 调用方节流基准（ms）

export class DepthEdgeDetector {
  /** 逐点判定结果（长度 = cap，与 scan 的 count 对齐） */
  readonly out: Uint8Array;
  /** 上一轮判出的边缘点数（诊断用） */
  edgeCount = 0;

  /** 当前格分辨率（随点数自适应：格数≈√(点数/4)，保证每格有几个点、邻域不空） */
  private g = DEPTH_EDGE_GRID;
  private depth = new Float32Array(DEPTH_EDGE_GRID * DEPTH_EDGE_GRID);
  private edge = new Uint8Array(DEPTH_EDGE_GRID * DEPTH_EDGE_GRID);
  private readonly ptCell: Int32Array;

  constructor(cap: number) {
    const n = Math.max(1, cap | 0);
    this.out = new Uint8Array(n);
    this.ptCell = new Int32Array(n);
  }

  /**
   * 对前 count 个点做一次屏幕空间深度边缘扫描。
   * @param pos 世界坐标 xyz 连续数组
   * @param idx 非 null 时第 k 个参与点的全局下标取 idx[k]（SOG 显示索引表）
   * @param mView camera.matrixWorldInverse
   * @param mProj camera.projectionMatrix
   * @param sceneScale 场景尺度（密集盒对角线）：阈值绝对下限，尺度自适应防过度敏感
   *
   * ★ 本方法**恒定全量重算**，不接受「增量叠加」开关（2026-09-25 实测定论）：
   *   曾经留过 `reset=false` 增量模式，实际从未被启用（两处调用方都不传）；更关键的是
   *   **增量在本架构下不成立**——即使只投影新增点，末尾 `out[]` 回填仍必须遍历全部参与点，
   *   而相机一动深度图就得重铺；省不掉任何 O(n)。实测成本随点数线性增长
   *   （1 万点 1.21ms / 10 万 6.74ms / 50 万 29.3ms / 150 万 61.2ms），
   *   所以真正的收缩手段是**调用侧按 revealed 自适应降频**（见 refreshDepthEdges 的间隔策略），
   *   而不是这里加增量开关。留着只会让人以为「已支持增量」而误用。
   */
  scan(
    pos: Float32Array,
    idx: Uint32Array | null,
    count: number,
    mView: THREE.Matrix4,
    mProj: THREE.Matrix4,
    sceneScale = 0,
  ): void {
    const n = Math.min(Math.max(0, count | 0), this.out.length);
    const G = this.grow(n);
    const depth = this.depth;
    const edge = this.edge;
    depth.fill(Infinity);
    const v = mView.elements;
    const p = mProj.elements;
    let valid = 0;

    for (let k = 0; k < n; k += 1) {
      const g = idx ? idx[k] : k;
      const x = pos[g * 3];
      const y = pos[g * 3 + 1];
      const z = pos[g * 3 + 2];
      const vx = v[0] * x + v[4] * y + v[8] * z + v[12];
      const vy = v[1] * x + v[5] * y + v[9] * z + v[13];
      const vz = v[2] * x + v[6] * y + v[10] * z + v[14];
      const d = -vz;                       // 相机空间深度（>0）
      const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15];
      if (!(d > 0) || cw <= 0) { this.ptCell[k] = -1; continue; }  // 相机后方 / 裁剪外
      const nx = (p[0] * vx + p[4] * vy + p[8] * vz + p[12]) / cw;
      const ny = (p[1] * vx + p[5] * vy + p[9] * vz + p[13]) / cw;
      const gx = Math.floor((nx * 0.5 + 0.5) * G);
      const gy = Math.floor((ny * 0.5 + 0.5) * G);
      if (gx < 0 || gx >= G || gy < 0 || gy >= G) { this.ptCell[k] = -1; continue; }
      const ci = gy * G + gx;
      if (d < depth[ci]) depth[ci] = d;    // 每格留最近表面
      this.ptCell[k] = ci;
      valid += 1;
    }
    if (valid === 0) {
      this.edge.fill(0);
      this.edgeCount = 0;
      return;
    }

    edge.fill(0);
    const dirs = EDGE_DIRS_RING;
    const floor = Math.max(sceneScale * DEPTH_EDGE_ABS, DEPTH_EDGE_MIN);
    for (let gy = 0; gy < G; gy += 1) {
      const row = gy * G;
      for (let gx = 0; gx < G; gx += 1) {
        const ci = row + gx;
        const d0 = depth[ci];
        if (!Number.isFinite(d0)) continue;
        // 邻域统计：最大落差 maxv（带方向 argmax）+ 其余方向均值
        //   —— 平地各方向梯度接近（比值基线 ≈2.7），体块棱线只有一个方向突出（比值 ≈15+）
        let sum = 0;
        let cnt = 0;
        let maxv = 0;
        let argmax = -1;
        for (let d = 0; d < dirs.length; d += 1) {
          const nx2 = gx + dirs[d][0];
          const ny2 = gy + dirs[d][1];
          if (nx2 < 0 || nx2 >= G || ny2 < 0 || ny2 >= G) continue;
          const cn = ny2 * G + nx2;
          const dn = depth[cn];
          if (!Number.isFinite(dn)) continue;
          const ad = Math.abs(d0 - dn);
          sum += ad;
          cnt += 1;
          if (ad > maxv) {
            maxv = ad;
            argmax = cn;
          }
        }
        if (cnt < DEPTH_EDGE_RING || argmax < 0) continue;
        const meanEx = (sum - maxv) / (cnt - 1);
        if (!(maxv > floor) || !(maxv > DEPTH_EDGE_RATIO * meanEx)) continue;
        // ★ 勾在**靠相机更近**的那一侧表面上（近侧表面压在前 → 那圈才是朝向观察者的轮廓线）。
        //   别标成远侧：远侧那圈本来就被物体挡住，画了只会让轮廓变粗一倍、
        //   还会把紧贴物体一圈的地面一起点亮（实测误判 2.6%）。
        if (depth[argmax] < d0) edge[argmax] = 1;
        else edge[ci] = 1;
      }
    }

    const out = this.out;
    let ec = 0;
    for (let k = 0; k < n; k += 1) {
      const ci = this.ptCell[k];
      if (ci < 0) { out[k] = 0; continue; }
      const e = edge[ci] ? 1 : 0;
      out[k] = e;
      ec += e;
    }
    this.edgeCount = ec;
  }

  /**
   * 格分辨率随参与点数自适应：格数 ≈ √(点数/4)。
   * 固定 320² 在 1 万点时会「每格 <1 点」→ 邻格全空，深度突变无从比较；
   * 反过来在 500 点时 320² 也是空场。自适应后每格稳定有几个点，轮廓线不断。
   */
  private grow(n: number): number {
    // ★★ 系数是 1/4 而不是 ×8（2026-09-25 实测纠正）：
    //   G = √(8n) 意味着「每格只有 1/8 个点」——深度图 87% 是空的，
    //   24 格邻域平均只摊到 3 个有效格，「最大落差 vs 其余均值」根本统计不出来，
    //   轮廓断成散点（表现为边界检出率 50%）。
    //   G = √(n/4) 才是「每格 4 个点」：邻域 ~12 个有效格，比值判据站得住；
    //   同时格又足够细（10 万点约 160²≈每格 8px），小结构仍分辨得出。
    const want = Math.max(32, Math.min(DEPTH_EDGE_GRID, Math.round(Math.sqrt(n / 4))));
    if (want !== this.g) {
      this.g = want;
      this.depth = new Float32Array(want * want);
      this.edge = new Uint8Array(want * want);
    }
    return this.g;
  }
}

/** 逐点尺寸/明暗属性（PointsMaterial 单 size 无法逐点 → 着色器补丁注入） */
function attachStructureAttrs(geom: THREE.BufferGeometry, n: number): void {
  geom.setAttribute('aPtSize', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
  geom.setAttribute('aPtShade', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
}

/** 注入逐点 size/shade：锚点经 three 0.180.0 points 模板核对（gl_PointSize = size; / color_fragment） */
function patchStructureMaterial(mat: THREE.PointsMaterial): void {
  mat.customProgramCacheKey = () => 'wb-struct-silhouette-v1';
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPtSize;\nattribute float aPtShade;\nvarying float vPtShade;')
      .replace('gl_PointSize = size;', 'gl_PointSize = size * aPtSize;\n\tvPtShade = aPtShade;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vPtShade;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb *= vPtShade;');
  };
}

const structVecTmp = new THREE.Vector3();
const structSizeTmp = new THREE.Vector3();

function writeStructAttr(geom: THREE.BufferGeometry, i: number, size: number, shade: number): void {
  (geom.getAttribute('aPtSize') as THREE.BufferAttribute).array[i] = size;
  (geom.getAttribute('aPtShade') as THREE.BufferAttribute).array[i] = shade;
}

/**
 * 骨架点云控制器：增量喂字节 → Points 渐进充实；交叉淡化退场。
 * 生命周期：create → pushBytes×N / pushSampleAt×N →（SplatMesh.initialized 后）fadeOutAndDispose
 * 或异常路径 disposeNow。points 可被调用方 add 到任意场景（移除由本类负责）。
 *
 * ★ 索引化显示（2026-09-24「轮廓先行」突破的地基）：显示顺序与点序解耦——
 *   geometry 带索引缓冲，`reveal(i)` 把任意点纳入绘制（drawRange=revealed），
 *   顺序下载的点和 Range 采样的轮廓点同走一条管线，互不干扰。
 */
export class PointCloudSkeleton implements SkeletonLike {
  readonly points: THREE.Points;
  private readonly layout: PointLayout;
  private readonly posArr: Float32Array;
  private readonly colArr: Float32Array | null;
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
  private releasing = false;
  /** ★ 写实填充节奏阀（2026-09-25）：hold 释放时启动，reveal 上限随时间渐进放开（WRITE_FILL_MS） */
  private paceMs = 0;
  private paceT0 = 0;
  /** 首次 flush 定标的点尺寸（<0 = 未定标）；hold 剪影期放大点径增强观赏性 */
  private baseSize = -1;
  /** ★ 密集域包围盒缓存（离群点鲁棒）；denseAt=上次计算时的解析点数（增长 ≥10% 才重算） */
  private denseBbox = new THREE.Box3();
  private denseAt = -1;
  /** ★ 结构感知剪影：列高统计 / 剪影体素去重 / 逐点边缘标记 / 双层样式脏标 */
  private struct = new StructureIndex();
  private vox = new VoxelSet();
  private readonly edgeFlag: Uint8Array;
  private attrDirty = false;
  private silhouetting = false;
  /** 填充期「先描边」队列（release 时按最全统计构建，升序 = 文件序） */
  private edgeQ: Uint32Array = new Uint32Array(0);
  private edgeLen = 0;
  private edgeCursor = 0;
  /** ★ 屏幕空间深度边缘检测器（视角无关轮廓）；构造时按真实点数重设容量 */
  private detector = new DepthEdgeDetector(1);
  private lastEdgeScan = 0;

  constructor(layout: PointLayout, opts?: { color?: number }) {
    this.layout = layout;
    this.detector = new DepthEdgeDetector(Math.max(1, layout.count));
    this.posArr = new Float32Array(Math.max(1, layout.count) * 3);
    // 布局层已判定颜色字段是否存在（f_dc_*/red-green-blue）；单顶点数值异常在 pushBytes 容错
    const hasColor = layout.readRGB !== null;
    this.colArr = hasColor ? new Float32Array(Math.max(1, layout.count) * 3) : null;
    this.idxArr = new Uint32Array(Math.max(1, layout.count));
    this.seen = new Uint8Array(Math.max(1, layout.count));
    this.edgeFlag = new Uint8Array(Math.max(1, layout.count));
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3));
    if (this.colArr) geom.setAttribute('color', new THREE.BufferAttribute(this.colArr, 3));
    geom.setIndex(new THREE.BufferAttribute(this.idxArr, 1));
    geom.setDrawRange(0, 0);
    attachStructureAttrs(geom, Math.max(1, layout.count));
    const dot = getDotTexture();
    const mat = new THREE.PointsMaterial({
      size: 0.026,
      vertexColors: !!this.colArr,
      color: this.colArr ? 0xffffff : opts?.color ?? 0x6ea8ff,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      ...(dot ? { map: dot } : {}),   // ★ 软圆点精灵（观感贴近高斯，淡化过渡无缝）
    });
    patchStructureMaterial(mat);
    this.points = new THREE.Points(geom, mat);
    this.points.frustumCulled = false;   // drawRange 动态增长，包围球不更新会导致误剔除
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
      if (this.colArr && colAttr && layout.readRGB) {
        const c = layout.readRGB(dv, base);
        if (c && Number.isFinite(c[0])) {
          this.colArr[vi * 3] = liftColor(c[0]);
          this.colArr[vi * 3 + 1] = liftColor(c[1]);
          this.colArr[vi * 3 + 2] = liftColor(c[2]);
        }
      }
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        this.bbox.expandByPoint(bboxTmp.set(x, y, z));
        // ★ 结构感知剪影：全量点进列高统计 + 逐点边缘标记（填充期「先描边」的数据地基）
        this.struct.observe(x, y, z);
        this.edgeFlag[vi] = this.struct.classify(x, y, z) ? 1 : 0;
      }
      // ★ hold 期间只解析不显示（数据不丢）；releaseHeld 会把已解析点按节奏补 reveal。
      //   节奏阀生效期（hold 释放后 WRITE_FILL_MS 内）顺序点也受限上屏——由 releaseHeld
      //   的 rAF 循环兜底追赶（reveal 幂等，双路安全）。
      if (!this.hold && this.revealAllowed(vi)) this.reveal(vi);
    }
    this.parsed += nv;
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
    // ★ 剪影期体素去重：每体素只留 1 个代表点 → 表面均匀覆盖、消除窗口采样斑块
    //   （被去重的点不写不显，顺序流到达时照常经 pushBytes 充实）
    this.struct.observe(x, y, z, true);
    if (this.silhouetting && !this.vox.tryAdmit(x, y, z, this.struct.voxelCell)) return;
    this.posArr[pointIdx * 3] = x;
    this.posArr[pointIdx * 3 + 1] = y;
    this.posArr[pointIdx * 3 + 2] = z;
    const colAttr = this.points.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (this.colArr && colAttr && layout.readRGB) {
      const c = layout.readRGB(dv, base);
      if (c && Number.isFinite(c[0])) {
        this.colArr[pointIdx * 3] = liftColor(c[0]);
        this.colArr[pointIdx * 3 + 1] = liftColor(c[1]);
        this.colArr[pointIdx * 3 + 2] = liftColor(c[2]);
      }
    }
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
    this.idxArr[this.revealed] = pointIdx;
    this.revealed += 1;
    this.scatteredSinceFlush = true;   // 散写 → 下次 flush 走全量重传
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
      return;
    }
    // ★ 启动写实填充节奏阀：填充全程 ≥ WRITE_FILL_MS（本地秒下也不瞬间填满）
    this.silhouetting = false;
    this.buildStructFillState();
    this.paceT0 = performance.now();
    this.paceMs = WRITE_FILL_MS;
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
    const BATCH = 200000;   // 单帧上限（防卡顿），正常节奏下每帧远小于此值
    let i = 0;
    const step = () => {
      if (this.disposed || this.fading) return;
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
      const end = Math.min(target, i + BATCH);
      for (; i < end; i += 1) this.reveal(i);
      this.flush();
      if (i < this.parsed || this.edgeCursor < this.edgeLen) {
        requestAnimationFrame(step);   // 节奏未追平 / 顺序流仍在写入，下一帧继续
      } else {
        this.releasing = false;
      }
    };
    requestAnimationFrame(step);
  }

  /** 下载结束后的最终刷新（丢弃不足一个 stride 的残尾） */
  finalize(): void {
    if (this.disposed) return;
    this.flush();
  }

  private flush(): void {
    const geom = this.points.geometry;
    const pos = geom.getAttribute('position') as THREE.BufferAttribute;
    const col = geom.getAttribute('color') as THREE.BufferAttribute | undefined;
    const idx = geom.getIndex() as THREE.BufferAttribute;
    if (this.scatteredSinceFlush) {
      // 轮廓采样散写 → 全量重传（按数组全长：采样点可落在顺序进度之外的任意下标）
      pos.addUpdateRange(0, this.posArr.length);
      if (col) col.addUpdateRange(0, this.colArr!.length);
    } else {
      // 纯顺序追加 → 范围式增量上传（435M 级模型避免每 160ms 重传 50MB+ 数组）
      const pCount = (this.parsed - this.flushParsed) * 3;
      if (pCount > 0) {
        pos.addUpdateRange(this.flushParsed * 3, pCount);
        if (col) col.addUpdateRange(this.flushParsed * 3, pCount);
      }
    }
    const rCount = this.revealed - this.flushRevealed;   // 索引槽恒为顺序追加，范围传即可
    if (rCount > 0) idx.addUpdateRange(this.flushRevealed, rCount);
    pos.needsUpdate = true;
    if (col) col.needsUpdate = true;
    idx.needsUpdate = true;
    // ★ 逐点结构样式（aPtSize/aPtShade）脏上传
    if (this.attrDirty) {
      (geom.getAttribute('aPtSize') as THREE.BufferAttribute).needsUpdate = true;
      (geom.getAttribute('aPtShade') as THREE.BufferAttribute).needsUpdate = true;
      this.attrDirty = false;
    }
    geom.setDrawRange(0, this.revealed);
    this.flushParsed = this.parsed;
    this.flushRevealed = this.revealed;
    this.scatteredSinceFlush = false;

    // ★ 首次 flush 自动定标点尺寸（实时盒对角线）；hold 剪影期放大点径——
    //   稀疏剪影 + 大点径 + 提亮 = 「全模型轮廓」的观赏性（用户 09-24 五轮反馈定稿）
    if (this.baseSize < 0 && !this.bbox.isEmpty()) {
      // ★ 密集盒定标（离群点会把全盒对角线撑爆几个量级 → 点径巨大糊屏/取景拉近后巨块）
      const diag = this.getDenseBBox().getSize(new THREE.Vector3()).length();
      this.baseSize = Math.max(0.01, diag * 0.0058);
    }
    if (this.baseSize > 0) {
      (this.points.material as THREE.PointsMaterial).size =
        this.hold ? this.baseSize * 1.7 : this.baseSize;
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

  constructor(num: number, fractionalBits: number) {
    this.num = num;
    this.fb = fractionalBits;
    this.posArr = new Float32Array(Math.max(1, num) * 3);
    this.colArr = new Float32Array(Math.max(1, num) * 3);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(this.colArr, 3));
    geom.setDrawRange(0, 0);
    const dot = getDotTexture();
    const mat = new THREE.PointsMaterial({
      size: 0.026,
      vertexColors: false,          // colors 块到齐后切换彩色
      color: 0x6ea8ff,              // 坐标期单色
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      ...(dot ? { map: dot } : {}),
    });
    this.points = new THREE.Points(geom, mat);
    this.points.frustumCulled = false;
  }

  get parsedCount(): number { return this.parsed; }
  get totalCount(): number { return this.num; }
  get isDisposed(): boolean { return this.disposed; }
  getBBox(): THREE.Box3 { return this.bbox; }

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
    this.parsed = pCount;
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
      if (before === 0 && !this.bbox.isEmpty()) {
        const diag = this.getDenseBBox().getSize(new THREE.Vector3()).length();
        (this.points.material as THREE.PointsMaterial).size = Math.max(0.01, diag * 0.0058);
      }
    }
  }

  /** 下载结束后的最终刷新 */
  finalize(): void {
    if (this.disposed) return;
    this.flush();
  }

  private flush(): void {
    const geom = this.points.geometry;
    (geom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    const colAttr = geom.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (colAttr) colAttr.needsUpdate = true;
    geom.setDrawRange(0, this.parsed);
  }

  fadeOutAndDispose(splat: { opacity: number }, durationMs = 2200): void {
    if (this.disposed || this.fading) return;
    this.fading = true;
    fadeOutPoints(this.points, splat, durationMs, () => this.disposed, () => this.disposeNow());
  }

  disposeNow(): void {
    if (this.disposed) return;
    this.disposed = true;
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
   * ★ 中止信号（2026-09-24「切换即消掉」定稿）：切换模型时调用方 abort 上一轮加载——
   * 下载流立刻断开、解码/打包循环在批次边界抛 AbortError 停止、中间缓冲随调用栈释放。
   * 未传则行为不变（编辑器等长生命周期调用方零破坏）。
   */
  signal?: AbortSignal;
}

/** abort 检查：已中止则抛 AbortError（调用方 catch 负责清理骨架/泼溅） */
function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('加载已中止（切换模型）', 'AbortError');
}

/** 渐进加载结果 */
export interface ProgressiveLoadResult {
  model: SplatMeshLike;
  /** 骨架是否参与过本次加载（false = 体积小/布局解析失败，走整包） */
  skeletonUsed: boolean;
}

/** Spark SplatMesh 的最小结构面（避免 utils 层直接依赖 @sparkjsdev/spark 类型） */
interface SplatMeshLike {
  initialized: Promise<unknown>;
  opacity: number;
}

/** 懒取 Spark 模块（避免 utils 层顶层 import 造成循环依赖） */
let sparkModule: { SplatMesh: new (o: never) => SplatMeshLike; SplatFileType: Record<string, unknown> } | null = null;
async function getSpark(): Promise<{ SplatMesh: new (o: never) => SplatMeshLike; SplatFileType: Record<string, unknown> }> {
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
async function loadSpzProgressive(url: string, opts: ProgressiveLoadOptions): Promise<ProgressiveLoadResult> {
  if (typeof (globalThis as unknown as { DecompressionStream?: unknown }).DecompressionStream === 'undefined') {
    throw new Error('浏览器不支持 DecompressionStream（需 Chrome 80+ / Safari 16.4+ / Firefox 113+）');
  }
  const resp = await fetch(url, { signal: opts.signal });
  if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
  const total = Number(resp.headers.get('content-length') || 0);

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
        buffering = false;
        return;
      }
      num = buf[8] | (buf[9] << 8) | (buf[10] << 16) | (buf[11] << 24);
      fb = buf[13];
      if (num <= 0) { buffering = false; return; }
      colorEnd = 25 + num * 9 + num + num * 3;
      headerOk = true;
      skeleton = new SpzSkeleton(num, fb);
      opts.onSkeleton?.(skeleton);
      return;
    }
    skeleton!.pushDecompressed(buf.subarray(0, bufLen));
    if (bufLen >= colorEnd) buffering = false;   // 骨架所需数据齐 → 停止解压消费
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
  })();

  const netReader = resp.body.getReader();
  for (;;) {
    throwIfAborted(opts.signal);
    const { done, value } = await netReader.read();
    if (value) {
      rawChunks.push(value);
      rawReceived += value.length;
      if (total > 0) opts.onProgress?.(Math.round((rawReceived / total) * 100));
      if (buffering) await gzWriter.write(value);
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

  // ── SplatMesh 构建（原始 .spz 压缩字节整包解析；骨架交叉淡化退场）──
  const spark = await getSpark();
  const allBytes = concatU8All(rawChunks);
  const splat = new spark.SplatMesh({
    fileBytes: allBytes.buffer,
    fileType: spark.SplatFileType.SPZ,
  } as never) as SplatMeshLike;
  await splat.initialized;
  if (sk) {
    sk.fadeOutAndDispose(splat);
    opts.onSkeleton?.(null);
  }
  return { model: splat, skeletonUsed: !!sk };
}

/**
 * 轮廓采样参数（2026-09-24 五轮定稿：按【点数】定密度 + 观赏性）：
 * - 24 窗均布 Range 采样，目标 12% 总点数（上限 50 万）——配合剪影提亮+大点径，
 *   剪影形状完整清晰（此前按字节定（24×192KB），大 stride 文件只采 1% 点数，散在
 *   巨大场景里看不见，「骨架没显示」；四轮改 8% 后形状可辨但仍偏稀，五轮提至 12%）
 * - 单窗上限 2MB：193 万点×237B 的 435M 大场景 → 单窗顶满 2MB ≈ 20 万点剪影；
 *   本地毫秒级，真实网络首窗 <0.5s
 */
const OUTLINE_WINDOWS = 24;
const OUTLINE_RATIO = 0.12;
const OUTLINE_MAX_POINTS = 500_000;
const OUTLINE_WINDOW_MAX = 2 * 1024 * 1024;

/**
 * ★ 写实填充节奏（2026-09-25「观赏感」定稿）：剪影独占结束后，骨架点云的 reveal 上限
 * 按「parsed × min(1, elapsed/本值)」渐进放开——本地下载再快，填充全程也不少于本时长。
 * 此前 releaseHeld 每帧放 20 万点，193 万模型 ≈10 帧（0.17s）瞬间填满，用户实测
 * 「就一个阶段直接填充了」毫无过程感；真实网络慢时下载本身就是节奏（cap≥parsed 不拖慢）。
 */
const WRITE_FILL_MS = 4000;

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
        chunks.push(value);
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
      // ★ 轮廓先行模式：先 hold 顺序流显示（头内已有的字节同样只解析不上屏），
      //   再启动 Range 采样——剪影独占画面，窗口全部返回后再放开写实
      if (outlineFirst && total > 0) skeleton.setHoldSequence(true);
      if (headBuf.length > layout.dataStart) skeleton.pushBytes(headBuf.subarray(layout.dataStart));
      opts.onSkeleton?.(skeleton);
      if (outlineFirst && total > 0) {
        const outlineStart = performance.now();
        const outlineDone = startOutlineSampling(url, total, layout, skeleton, opts.signal);
        const release = () => {
          skeleton?.setHoldSequence(false);
          opts.onStage?.('🎬 写实充实：点云在骨架上按节奏逐渐加密填充…');
        };
        // 超时保护：Range 挂起/极慢也不能卡死写实（3.5s 强制放行，迟到的窗口照常补点）
        const timer = setTimeout(release, 3500);
        // ★ 剪影最短独占 2s（2026-09-24 用户实测"骨架没显示"）：本地下载太快时 24 窗
        //   几百毫秒就全落定，若立即释放 hold，积压的顺序流点瞬间全上屏把剪影淹没——
        //   视觉上等于没有轮廓。至少让剪影独占画面 2s 再开始写实充实（真实网络慢时
        //   outlineDone 本身就晚，wait≈0 不额外等）。
        const scheduleRelease = () => {
          clearTimeout(timer);
          // ★ 剪影一无所获（服务器非 206 / 窗口全败）→ 没有"轮廓"可独占，立即放行写实
          //   （不空等 2s——否则画面空白约 2s，观感就是"没有轮廓骨架"）
          if (!skeleton || skeleton.revealedCount === 0) {
            opts.onStage?.('⚠️ Range 采样不可用（非 206 或窗口全失败），改为顺序写实');
            release();
            return;
          }
          opts.onStage?.(`⚡ 轮廓剪影 ${(skeleton.revealedCount / 10000).toFixed(1)} 万点已上屏，独占约 2s 后写实充实`);
          // ★ 结构感知剪影：窗口全部落定，列高统计已足够全 → 剪影点重分类刷新双层样式
          //   （admit 时只有统计-so-far；此刻重算后屋脊/楼顶结构线才真正浮出）
          skeleton.reclassifySilhouette();
          const wait = Math.max(0, 2000 - (performance.now() - outlineStart));
          setTimeout(release, wait);
        };
        void outlineDone.then(scheduleRelease, scheduleRelease);
      }
    }

    // ── Phase 2：继续下载 + 增量解析 ──
    for (;;) {
      throwIfAborted(opts.signal);
      const { done, value } = await reader.read();
      if (value) {
        chunks.push(value);
        received += value.length;
        if (total > 0) opts.onProgress?.(Math.round((received / total) * 100));
        skeleton?.pushBytes(value);
      }
      if (done) break;
    }
    throwIfAborted(opts.signal);
    skeleton?.finalize();
    const bytes = concatU8All(chunks);

    // ── SplatMesh 构建（fileBytes；.splat 显式 fileType，PLY 由 Spark 自识别）──
    let splat = new (await getSplatMeshCtor())({
      fileBytes: bytes.buffer,
      ...(opts.fileType ? { fileType: opts.fileType } : {}),
      ...(opts.lod ? { lod: true } : {}),
    } as never) as SplatMeshLike;
    await splat.initialized;
    // ★ 构建完才发现已切换：立即释放（PackedSplats 数百 MB 级，不能等 GC）
    if (opts.signal?.aborted) {
      (splat as unknown as { dispose?: () => void }).dispose?.();
      throw new DOMException('加载已中止（切换模型）', 'AbortError');
    }

    // ★ 解码守卫（2026-09-24）：Spark 解出 0 点 = 解码异常（骨架在屏、泼溅是空的 →
    //   淡出结束必黑屏，用户实测"写实 2 秒后消失"）→ .splat 32B 布局自打包兜底。
    const readCount = (m: SplatMeshLike) =>
      (m as unknown as { packedSplats?: { getNumSplats?: () => number } }).packedSplats?.getNumSplats?.() ?? -1;
    if (readCount(splat) === 0) {
      console.warn('⚠️ SplatMesh 解码 0 点（Spark 解码异常）→ .splat 32B 布局自打包兜底');
      const fallbackSplat = await packSplatsFromBytes(bytes).catch(() => null);
      if (fallbackSplat) splat = fallbackSplat;
    }

    // ── 骨架退场：泼溅确认有点才淡出；0 点则保留骨架点云（黑屏比点云差得多）──
    if (skeleton) {
      if (readCount(splat) === 0) {
        console.warn('⚠️ 泼溅仍为 0 点：保留骨架点云显示（不淡出、不黑屏）');
      } else {
        skeleton.fadeOutAndDispose(splat);
        opts.onSkeleton?.(null);   // 通知调用方清除引用（移除由本类完成）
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

const concatU8All = (chunks: Uint8Array[]): Uint8Array => {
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
 * .splat 32B 记录自打包兜底（2026-09-24）：Spark 解码异常时，用与骨架同一份字节
 * 直接构建 PackedSplats——布局 = 3×f32 位置 + 3×f32 线性缩放 + 4×u8 四元数(±128 编码)
 * + 4×u8 RGBA。不经过 spark wasm 解码器，版本免疫。
 */
async function packSplatsFromBytes(bytes: Uint8Array): Promise<SplatMeshLike | null> {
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
async function getSplatMeshCtor(): Promise<new (o: never) => SplatMeshLike> {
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
  private posWater = 0;        // pos/col 连续前缀已上传水位（点序）
  private posScattered = false; // 抽样超前散写 → 下次 flush 全量重传
  private idxFlushed = 0;      // idxArr 已上传水位
  private disposed = false;
  /** ★ 结构感知剪影：逐点样式脏标（aPtSize/aPtShade） */
  private attrDirty = false;
  /** ★ 当前生效的边缘标志（列高判定 OR 屏幕深度检测并集）——markStructure 与深度刷新共用 */
  private readonly silFlag: Uint8Array;
  /** ★ 当前样式阶段（true=剪影态双层样式，false=填充态中性样式；由 markStructure 同步） */
  private silhouetteMode = true;
  /** ★ 屏幕空间深度边缘检测器（视角无关轮廓）；构造时按真实点数重设容量 */
  private detector = new DepthEdgeDetector(1);
  private lastEdgeScan = 0;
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
      color: colors ? 0xffffff : 0x6ea8ff,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      ...(dot ? { map: dot } : {}),
    });
    patchStructureMaterial(mat);
    this.points = new THREE.Points(geom, mat);
    this.points.frustumCulled = false;
  }

  get parsedCount(): number { return this.revealed; }
  get totalCount(): number { return this._count; }
  get isDisposed(): boolean { return this.disposed; }
  getBBox(): THREE.Box3 { return this.bbox; }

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
    this.posScattered = true;
    this.flushDraw();
  }

  /**
   * ★ 顺序前缀补显示：把 [nextSeq, n) 中未被抽样命中的点补进显示
   * （抽样点已 seen 跳过）。配合分批解码循环 → 点云从剪影逐渐加密到全量。
   */
  reveal(n: number): void {
    if (this.disposed) return;
    const end = Math.min(Math.max(n, this.nextSeq), this._count);
    if (end <= this.nextSeq) return;   // 幂等/回退安全
    for (let i = this.nextSeq; i < end; i += 1) this.admit(i);
    this.nextSeq = end;
    this.flushDraw();
  }

  /** 单点纳入显示（seen 去重 + 增量 bbox） */
  private admit(i: number): void {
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

  /** 场景尺度（密集盒对角线）：深度边缘阈值的绝对下限，盒未就绪时回退包围盒 */
  private structScale(): number {
    const b = this.getDenseBBox();
    if (b.isEmpty()) return 0;
    b.getSize(structSizeTmp);
    return structSizeTmp.length();
  }

  /** GPU 上传：idx 恒范围追加；pos/col 抽样散写走一次全量、顺序推进走范围增量 */
  private flushDraw(): void {
    const geom = this.points.geometry;
    geom.setDrawRange(0, this.revealed);
    const idxAttr = geom.getIndex();
    if (idxAttr && this.revealed > this.idxFlushed) {
      idxAttr.addUpdateRange(this.idxFlushed, this.revealed - this.idxFlushed);
      idxAttr.needsUpdate = true;
      this.idxFlushed = this.revealed;
    }
    // ★ 逐点结构样式脏上传
    if (this.attrDirty) {
      (geom.getAttribute('aPtSize') as THREE.BufferAttribute).needsUpdate = true;
      (geom.getAttribute('aPtShade') as THREE.BufferAttribute).needsUpdate = true;
      this.attrDirty = false;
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
      const mat = this.points.material as THREE.PointsMaterial;
      if (mat.size === 0.02) {   // 占位值 = 尚未定标
        const diag = this.getDenseBBox().getSize(new THREE.Vector3()).length();
        mat.size = Math.max(0.01, diag * 0.0058);
      }
    }
  }

  fadeOutAndDispose(splat: { opacity: number }, durationMs = 2200): void {
    fadeOutPoints(this.points, splat, durationMs, () => this.disposed, () => this.disposeNow());
  }

  disposeNow(): void {
    if (this.disposed) return;
    this.disposed = true;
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
  } = {},
): Promise<SplatMeshLike> {
  const t0 = performance.now();
  const stage = (msg: string) => {
    console.log(`[SogsSplat] ${msg}（+${((performance.now() - t0) / 1000).toFixed(2)}s）`);
    opts.onStage?.(msg);
  };
  /** 重活之间让出主线程一帧：进度条/FPS 持续可读，阶段卡点也一目了然 */
  const yieldUI = () => new Promise<void>((r) => setTimeout(r, 0));
  const isZip = /\.sog($|\?)/i.test(source);
  let files: Record<string, Uint8Array>;
  let meta: any;
  let baseUrl: string;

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
        if (total > 0) opts.onProgress?.(Math.round((received / total) * 88));
      }
      if (done) break;
    }
    const zipBytes = concatU8All(chunks);
    opts.onProgress?.(89);
    stage(`ZIP 下载完成 ${Math.round(zipBytes.length / 1048576)}MB，开始解包…`);
    const { unzipSync } = await import('fflate');
    const unzipped = unzipSync(zipBytes);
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
  } else {
    // ── meta.json 目录：逐文件并行拉取（进度按文件数均分）──
    baseUrl = source.slice(0, source.lastIndexOf('/') + 1);
    const metaResp = await fetch(source, { signal: opts.signal });
    if (!metaResp.ok) throw new Error(`HTTP ${metaResp.status}`);
    meta = await metaResp.json();
    const fetchFile = async (file: string): Promise<Uint8Array> => {
      const r = await fetch(baseUrl + file, { signal: opts.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${file}`);
      return new Uint8Array(await r.arrayBuffer());
    };
    const need = ['means', 'quats', 'scales', 'sh0'];
    const names: string[] = [];
    const jobs: Promise<void>[] = [];
    files = {};
    let doneCount = 0;
    // ★ 按【属性键】取 files 数组（means 有两个文件；此前误用 'means_l' 当键 → means 双文件漏拉）
    for (const key of need) {
      for (const f of (meta?.[key]?.files ?? []) as string[]) {
        if (!f || names.includes(f)) continue;
        names.push(f);
        jobs.push(
          fetchFile(f).then((data) => {
            // ★ 统一按 basename 存取（meta 里 files 可能带子路径）
            files[f.split('/').pop()!] = data;
            doneCount += 1;
            opts.onProgress?.(Math.round((doneCount / names.length) * 88));
          }),
        );
      }
    }
    if (!names.length) throw new Error('meta.json 缺少数据文件列表');
    await Promise.all(jobs);
    stage(`目录文件拉取完成：${names.join(', ')}`);
  }
  opts.onProgress?.(90);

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

  // ── webp → 像素（bitmap 解码快，先全部备好；逐像素浮点换算才慢 → 放进分批渐进循环）──
  const imgL = await bitmapOf(lookup(means.files[0]));
  const imgU = await bitmapOf(lookup(means.files[1]));
  const w = imgL.width;
  if (w * imgL.height < count || imgU.width !== w || imgU.height !== imgL.height) throw new Error('means webp 尺寸与 count 不符');
  const pxL = webpPixels(imgL);
  const pxU = webpPixels(imgU);
  /** 可选属性图（sh0/quats/scales）：缺失/尺寸不符/解码失败一律退 null（安全默认值，不阻断加载） */
  const optionalPixels = async (attr: any): Promise<Uint8ClampedArray | null> => {
    if (!attr?.files?.[0]) return null;
    try {
      const img = await bitmapOf(lookup(attr.files[0]));
      if (img.width !== w || img.height !== imgL.height) {
        console.warn(`⚠️ SOG 属性图尺寸不符（${img.width}×${img.height}，期望 ${w}×${imgL.height}），退默认值`);
        return null;
      }
      return webpPixels(img);
    } catch (e) {
      console.warn('⚠️ SOG 属性图解码失败（退默认值，不阻断）:', e);
      return null;
    }
  };
  const px0 = await optionalPixels(meta.sh0);
  const pxQ = await optionalPixels(meta.quats);
  const pxS = await optionalPixels(meta.scales);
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
  const SK_CAP = 1_500_000;
  const skCount = Math.min(count, SK_CAP);
  // ★ 必须 ceil：floor 会让 count<2×SK_CAP 时步长取整为 1 → 骨架只覆盖「文件前 skCount 个点」，
  //   Morton 排序下尾部整片区域没有骨架点（实测体育馆/画廊轮廓缺一块即此根因）。
  //   ceil 后抽样均匀铺满全文件（末点必被采到）。
  const skStride = Math.max(1, Math.ceil(count / skCount));
  const skPositions = new Float32Array(skCount * 3);
  const skColorsArr = new Float32Array(skCount * 3);
  const skeleton = new SogSkeleton(skCount, skPositions, skColorsArr);
  opts.onSkeleton?.(skeleton);
  stage(`开始渐进解码 ${count} 点（v${isV2 ? 2 : 1}，means 图 ${w}×${imgL.height}）`);
  opts.onProgress?.(90);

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

  /** 解第 i 点的位置+颜色（centers/colors 全量写入供 PackedSplats；抽样点同步写入骨架缓冲） */
  const decodePosColor = (i: number, writeSkel = true) => {
    const o = sogsPixelOffset(i, w);
    // means → 真实位置：n=(bL+256·bU)/65535 → v=mix(mins,maxs,n) → sign(v)·(exp|v|−1)
    for (let c = 0; c < 3; c += 1) {
      const n = (pxL[o + c] + 256 * pxU[o + c]) / 65535;
      const v = mins[c] + (maxs[c] - mins[c]) * n;
      centers[i * 3 + c] = Math.sign(v) * (Math.exp(Math.abs(v)) - 1);
    }
    // sh0 → 颜色 + 透明度（v2 codebook / v1 线性；图缺失退灰白）
    if (px0) {
      if (isV2) {
        colors[i * 4] = clamp01b(0.5 + SOG_SH_C0 * sh0cb[Math.min(sh0cb.length - 1, px0[o])]);
        colors[i * 4 + 1] = clamp01b(0.5 + SOG_SH_C0 * sh0cb[Math.min(sh0cb.length - 1, px0[o + 1])]);
        colors[i * 4 + 2] = clamp01b(0.5 + SOG_SH_C0 * sh0cb[Math.min(sh0cb.length - 1, px0[o + 2])]);
        colors[i * 4 + 3] = px0[o + 3] / 255;
      } else {
        const logit = sh0mn[3] + (sh0mx[3] - sh0mn[3]) * (px0[o + 3] / 255);
        colors[i * 4] = clamp01b(sh0mn[0] + (sh0mx[0] - sh0mn[0]) * (px0[o] / 255));
        colors[i * 4 + 1] = clamp01b(sh0mn[1] + (sh0mx[1] - sh0mn[1]) * (px0[o + 1] / 255));
        colors[i * 4 + 2] = clamp01b(sh0mn[2] + (sh0mx[2] - sh0mn[2]) * (px0[o + 2] / 255));
        colors[i * 4 + 3] = 1 / (1 + Math.exp(-logit));
      }
    } else {
      colors[i * 4] = 0.72; colors[i * 4 + 1] = 0.74; colors[i * 4 + 2] = 0.78; colors[i * 4 + 3] = 1;
    }
    if (writeSkel) {
      const k = Math.floor(i / skStride);
      if (k < skCount) {
        skPositions[k * 3] = centers[i * 3];
        skPositions[k * 3 + 1] = centers[i * 3 + 1];
        skPositions[k * 3 + 2] = centers[i * 3 + 2];
        // ★ 骨架剪影提亮（同 PointCloudSkeleton；暗色场景剪影黑底不可见）——
        //   仅写骨架显示缓冲，colors/PackedSplats 仍为真实色彩
        skColorsArr[k * 3] = liftColor(colors[i * 4]);
        skColorsArr[k * 3 + 1] = liftColor(colors[i * 4 + 1]);
        skColorsArr[k * 3 + 2] = liftColor(colors[i * 4 + 2]);
      }
    }
  };

  // ── Phase A（轮廓先行，outlineFirst 默认 true）：在骨架抽样网格上隔步取点解码位置+颜色
  //    → 稀疏骨架点均匀覆盖全模型 → 剪影瞬时上屏。SOG 数据在 webp 里无法 HTTP Range 采样，
  //    抽样解码即其"Range"。reveal 用骨架索引（0..skCount-1），避免越界访问抽样缓冲。
  //    ★ 结构感知剪影：抽样点天然全模型均匀 → 正好给列高统计定标；剪影体素去重
  //    （每体素 1 代表点，表面均匀无斑块）+ 逐点边缘标记（结构顶亮大/内部暗小）。──
  const outlineFirst = opts.outlineFirst !== false;
  const struct = new StructureIndex();
  const vox = new VoxelSet();
  const edgeSkelFlag = new Uint8Array(skCount);
  const edgeSkelList: number[] = [];   // 升序骨架点（填充期「先描边」队列）
  let lastEdgeK = -1;
  /** 剪影期实际 admit 的骨架点（Phase B 开始时内部点回归中性用） */
  let sparseSkIdxFinal: Int32Array = new Int32Array(0);
  let sn2Final = 0;
  if (outlineFirst) {
    const sn = Math.min(skCount, 500000);   // 剪影目标 ≤50 万骨架点
    const outlineStride = Math.max(1, Math.floor(skCount / sn));
    const sparseSkIdx = new Int32Array(Math.ceil(skCount / outlineStride) + 2);
    let sn2 = 0;
    for (let k = 0; k < skCount; k += outlineStride) {
      // ★ i 钳制到 count-1：ceil 步长下尾部 k×skStride 可能 ≥ count（越界读像素=花点）
      const si = Math.min(k * skStride, count - 1);
      decodePosColor(si, true);   // 全量点 i（实际写入骨架点 ⌊i/skStride⌋）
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
      // ★ 剪影体素去重：被去重的骨架点不进剪影（Phase B 顺序/bitRev 照常补显）
      if (vox.tryAdmit(cx, cy, cz, struct.voxelCell)) {
        skeleton.markStructure(sk, edge, true);
        // ★ reveal 索引必须用【实际写入的骨架点】（钳制后 ≠ k）；重复项由 admit 的 seen 去重
        sparseSkIdx[sn2] = sk;
        sn2 += 1;
      }
      if ((sn2 & 0xffff) === 0) {
        // ★ 剪影边解边上屏（2026-09-25）：86MB SOG 的 means 图解码要数秒，
        //   一次性 revealIndices 期间画布全黑（用户实测"解包太久黑屏"）——
        //   每 6.5 万点增量 reveal 一次，剪影从局部逐渐铺满全模型，黑窗变生长过程
        skeleton.revealIndices(sparseSkIdx.subarray(0, sn2));
        await yieldUI();
        abortCheck();
      }
    }
    skeleton.revealIndices(sparseSkIdx.subarray(0, sn2));
    sparseSkIdxFinal = sparseSkIdx;
    sn2Final = sn2;
    stage(`轮廓先行：稀疏抽样 ${sn2} 点全模型剪影已上屏，开始全量加密写实…`);
    opts.onProgress?.(92);
    await yieldUI();
  }

  // ── Phase B（全量加密写实）：逐批解全部四属性 + 打包 PackedSplats +
  //    skeleton 按 bit-reversal 置换序补显示非抽样点 + 让帧 —— 点云从剪影「处处均匀」
  //    地逐渐加密到全量。此前按文件序 reveal：Morton 空间序数据呈「空间扫掠锋面」
  //    （半边密半边疏，用户截图观感=缺失/半吊子）。解码仍按文件序（缓存友好），
  //    只改显示调度：显示水位跟随解码比例，秩已到但点未解码的进延迟队列自动补显。──
  const BATCH = 60000;
  // ★ 结构感知剪影 → 填充态样式切换：剪影内部点回归中性（暗/小是剪影专属语言），
  //   边缘点统一填充态描边样式（含剪影期被体素去重跳过的边缘点）
  for (let j = 0; j < edgeSkelList.length; j += 1) skeleton.markStructure(edgeSkelList[j], true, false);
  if (outlineFirst) {
    for (let j = 0; j < sn2Final; j += 1) {
      const k = sparseSkIdxFinal[j];
      if (!edgeSkelFlag[k]) skeleton.markStructure(k, false, false);
    }
  }
  // ★ bit-reversal 显示调度状态
  const bitRevPerm = buildBitReversePerm(skCount);
  let revCursor = 0;                 // bitRev 秩水位（perm 下标）
  const bitRevPending: number[] = []; // 秩已过但点未解码的骨架点（等解码后补显）
  /** 推进显示水位到 targetRank：admit 所有「秩 ≤ targetRank 且已解码」的骨架点 */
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
      else bitRevPending[wri] = k, wri += 1;
    }
    bitRevPending.length = wri;
    if (newly.length) skeleton.revealIndices(newly);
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
  for (let start = 0; start < count; start += BATCH) {
    const end = Math.min(count, start + BATCH);
    for (let i = start; i < end; i += 1) {
      decodePosColor(i);
      const o = sogsPixelOffset(i, w);   // quats/scales 像素偏移（decodePosColor 内部已各自计算）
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
      // scales → 缩放（v2 codebook / v1 线性 → exp；图缺失退 0.01 微 splat）
      if (pxS) {
        if (isV2) {
          scales[i * 3] = Math.exp(sccb[Math.min(sccb.length - 1, pxS[o])]);
          scales[i * 3 + 1] = Math.exp(sccb[Math.min(sccb.length - 1, pxS[o + 1])]);
          scales[i * 3 + 2] = Math.exp(sccb[Math.min(sccb.length - 1, pxS[o + 2])]);
        } else {
          scales[i * 3] = Math.exp(scmn[0] + (scmx[0] - scmn[0]) * (pxS[o] / 255));
          scales[i * 3 + 1] = Math.exp(scmn[1] + (scmx[1] - scmn[1]) * (pxS[o + 1] / 255));
          scales[i * 3 + 2] = Math.exp(scmn[2] + (scmx[2] - scmn[2]) * (pxS[o + 2] / 255));
        }
      } else {
        scales[i * 3] = 0.01; scales[i * 3 + 1] = 0.01; scales[i * 3 + 2] = 0.01;
      }
      // 打包 PackedSplats 并进同一循环：解码即打包，不再单独跑全量循环
      spark.utils.setPackedSplat(
        arr, i,
        centers[i * 3], centers[i * 3 + 1], centers[i * 3 + 2],
        scales[i * 3] || 1e-6, scales[i * 3 + 1] || 1e-6, scales[i * 3 + 2] || 1e-6,
        quats[i * 4], quats[i * 4 + 1], quats[i * 4 + 2], quats[i * 4 + 3],
        colors[i * 4 + 3],
        colors[i * 4], colors[i * 4 + 1], colors[i * 4 + 2],
      );
    }
    // ★ 本批点立即上屏：显示水位跟随解码比例 → 已显示点经 bit-reversal 序均匀铺满全场
    //    （「处处均匀加密」的核心一步；skeleton 只持有 skCount 抽样点，避免越界访问缓冲）
    advanceBitRevReveal(Math.floor((end / count) * bitRevPerm.length), end);
    // ★ 先描边：解码进度前 15% 内按比例放行边缘骨架点（结构线先于密度浮出）
    advanceEdgeReveal(end);
    opts.onProgress?.(90 + Math.round((end / count) * 8));
    await yieldUI();
    abortCheck();
  }
  // ★ 收尾：把延迟队列与剩余秩全部放行（此时全量已解码）
  advanceBitRevReveal(bitRevPerm.length, count);
  advanceEdgeReveal(count);
  stage('全部点解码完成，构建泼溅本体…');

  // ── SplatMesh 构建（打包已并入上方分批循环；不经过 spark wasm 解码器，版本免疫）──
  packed.numSplats = count;
  const splat = new spark.SplatMesh({ packedSplats: packed }) as unknown as SplatMeshLike;
  await splat.initialized;
  // ★ 构建完才发现已切换：立即释放（PackedSplats 数百 MB 级，不能等 GC）再抛 AbortError
  if (opts.signal?.aborted) (splat as unknown as { dispose?: () => void }).dispose?.();
  abortCheck();
  opts.onProgress?.(100);
  // ★★ 真高斯渐现（2026-09-25「观赏感」核心突破）：纹理已一次性进显存，此后渐进改
  //   packed.numSplats 是零上传成本的渲染门控（Dyno 每帧重读）——真实高斯按文件序
  //   在骨架上逐渐填充，而非 2200ms opacity 淡化。此前骨架封顶 150 万=全量 13%，
  //   「150 万骨架 → 1116 万本体」的唯一视觉事件就是那次淡化，用户实测
  //   「直接从 100 多万高斯切换到 1000 万高斯，没有过程感」即此。骨架作底衬，
  //   后半程让位退场 → 剪影→骨架加密→真高斯填充全程无跳变。
  const SOG_RAMP_MS = 3800;
  packed.numSplats = 1;   // 调用方 add 前不渲染；从 1 渐现
  stage('🎬 真高斯渐现：泼溅本体在骨架上逐渐填充…');
  const skMat = skeleton.points.material as THREE.PointsMaterial;
  const skBaseOpacity = skMat.opacity;
  const rampT0 = performance.now();
  let rampDone = false;
  const stepRamp = (): boolean => {
    if (rampDone) return true;
    if (opts.signal?.aborted) {
      (splat as unknown as { dispose?: () => void }).dispose?.();
      rampDone = true;
      return true;
    }
    const k = Math.min(1, (performance.now() - rampT0) / SOG_RAMP_MS);
    const e = 1 - (1 - k) * (1 - k);   // easeOut：主体快速成形、尾部精修
    packed.numSplats = Math.max(1, Math.floor(count * e));
    skMat.opacity = skBaseOpacity * (1 - Math.max(0, (k - 0.45) / 0.55));   // 后半程骨架让位
    if (k < 1) return false;
    packed.numSplats = count;
    skeleton.disposeNow();
    opts.onSkeleton?.(null);
    rampDone = true;
    return true;
  };
  // ★ 双通道驱动（2026-09-25）：纯 rAF 在后台标签页会被浏览器冻结——用户加载中切走
  //   再回来，渐现永远停在骨架态（用户实测「一直等待最后完整切换没有了」即此）。
  //   rAF 管前台帧同步；setInterval 兜底（后台节流 ~1s 也能走完，时间基准幂等）。
  const rampTick = () => { if (stepRamp()) clearInterval(tid); };
  const loopRaf = () => { if (rampDone) return; if (stepRamp()) { clearInterval(tid); return; } requestAnimationFrame(loopRaf); };
  requestAnimationFrame(loopRaf);
  const tid = setInterval(rampTick, 400);
  return splat;
}

/**
 * ★ bit-reversal 置换（2026-09-25「处处均匀加密」升级的地基）：
 * perm[j] = j 的 B 位位反转（≥skCount 记 -1）。对 Morton 空间序数据，该序的任意前缀
 * 在空间上均匀铺满全场——按它调度骨架 reveal，填充过程从「空间扫掠锋面（半密半疏）」
 * 变成「全模型同步均匀变密」。解码仍按文件序（缓存友好），只改显示调度。
 */
export function buildBitReversePerm(skCount: number): Int32Array {
  const bits = Math.max(1, 32 - Math.clz32(Math.max(1, skCount - 1)));
  const perm = new Int32Array(1 << bits);
  for (let j = 0; j < perm.length; j += 1) {
    let x = j;
    let r = 0;
    for (let b = 0; b < bits; b += 1) {
      r = (r << 1) | (x & 1);
      x >>>= 1;
    }
    perm[j] = r < skCount ? r : -1;
  }
  return perm;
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
