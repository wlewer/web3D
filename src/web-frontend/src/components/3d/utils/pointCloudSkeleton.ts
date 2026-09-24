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
 * 骨架统一接口：PointCloudSkeleton（交错布局 PLY/.splat）与 SpzSkeleton（块状布局 SPZ）共用，
 * 调用方（Base3DViewer/ModelLoader/demo）只面向此接口编程。
 */
export interface SkeletonLike {
  readonly points: THREE.Points;
  readonly parsedCount: number;
  readonly totalCount: number;
  readonly isDisposed: boolean;
  getBBox(): THREE.Box3;
  fadeOutAndDispose(splat: { opacity: number }, durationMs?: number): void;
  disposeNow(): void;
}

/** 交叉淡化共用实现：splat 淡入 + 骨架淡出 → 移除释放 */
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
    splat.opacity = k;
    mat.opacity = 0.92 * (1 - k);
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
 * 骨架点云控制器：增量喂字节 → Points 渐进充实；交叉淡化退场。
 * 生命周期：create → pushBytes×N →（SplatMesh.initialized 后）fadeOutAndDispose
 * 或异常路径 disposeNow。points 可被调用方 add 到任意场景（移除由本类负责）。
 */
export class PointCloudSkeleton implements SkeletonLike {
  readonly points: THREE.Points;
  private readonly layout: PointLayout;
  private readonly posArr: Float32Array;
  private readonly colArr: Float32Array | null;
  private readonly bbox = new THREE.Box3();
  private parsed = 0;
  private carry: Uint8Array = new Uint8Array(0);
  private lastFlush = 0;
  private disposed = false;
  private fading = false;

  constructor(layout: PointLayout, opts?: { color?: number }) {
    this.layout = layout;
    this.posArr = new Float32Array(Math.max(1, layout.count) * 3);
    // 布局层已判定颜色字段是否存在（f_dc_*/red-green-blue）；单顶点数值异常在 pushBytes 容错
    const hasColor = layout.readRGB !== null;
    this.colArr = hasColor ? new Float32Array(Math.max(1, layout.count) * 3) : null;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3));
    if (this.colArr) geom.setAttribute('color', new THREE.BufferAttribute(this.colArr, 3));
    geom.setDrawRange(0, 0);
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

  /** 是否已释放（轮询循环的退出条件之一） */
  get isDisposed(): boolean {
    return this.disposed;
  }

  /** 解析期实时包围盒（LoD 模式下 Spark 内部盒不可读，这是取景的可靠来源） */
  getBBox(): THREE.Box3 {
    return this.bbox;
  }

  /** 增量喂入顶点数据字节（可含跨块残缺记录，内部自动拼接） */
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
    const before = this.parsed;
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
          this.colArr[vi * 3] = c[0];
          this.colArr[vi * 3 + 1] = c[1];
          this.colArr[vi * 3 + 2] = c[2];
        }
      }
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        this.bbox.expandByPoint(new THREE.Vector3(x, y, z));
      }
    }
    this.parsed += nv;
    this.carry = avail.length > nv * layout.stride ? avail.slice(nv * layout.stride) : new Uint8Array(0);

    // 节流刷新（~160ms）：GPU 只画 drawRange 内的点
    const now = performance.now();
    if (now - this.lastFlush > 160) {
      this.lastFlush = now;
      this.flush();
      // 首次上屏自动定标点尺寸（用实时盒对角线），此后不再改
      if (before === 0 && this.parsed > 0 && !this.bbox.isEmpty()) {
        const diag = this.bbox.getSize(new THREE.Vector3()).length();
        (this.points.material as THREE.PointsMaterial).size = Math.max(0.01, diag * 0.0058);
      }
    }
  }

  /** 下载结束后的最终刷新（丢弃不足一个 stride 的残尾） */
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

  /**
   * 交叉淡化退场：splat 淡入（opacity 0→1）+ 骨架淡出，完成后自行从场景移除并 dispose。
   * @param splat 已就绪的 SplatMesh（其 opacity 由本方法接管；调用方无需再设置）
   */
  fadeOutAndDispose(splat: { opacity: number }, durationMs = 900): void {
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
        this.bbox.expandByPoint(new THREE.Vector3(this.posArr[i * 3], this.posArr[i * 3 + 1], this.posArr[i * 3 + 2]));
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
        const diag = this.bbox.getSize(new THREE.Vector3()).length();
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

  fadeOutAndDispose(splat: { opacity: number }, durationMs = 900): void {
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
  /** Spark fileType（.splat 必传 SPLAT；PLY 可省略让 Spark 自识别） */
  fileType?: unknown;
  /** 运行时 LoD（WebWorker tiny-lod 建树，后台不阻塞渲染） */
  lod?: boolean;
  /** 骨架启用的最小文件体积（字节）；content-length 小于它走直载不建骨架。默认 10MB */
  minSkeletonBytes?: number;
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
  const resp = await fetch(url);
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
    const resp = await fetch(url);
    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
    const total = Number(resp.headers.get('content-length') || 0);
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    // ── Phase 1：读到头布局（PLY）或判定放弃 ──
    let layout: PointLayout | 'pending' | null = null;
    let headBuf: Uint8Array = new Uint8Array(0);
    for (;;) {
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
      opts.onSkeleton?.(skeleton);
      if (headBuf.length > layout.dataStart) skeleton.pushBytes(headBuf.subarray(layout.dataStart));
    }

    // ── Phase 2：继续下载 + 增量解析 ──
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        chunks.push(value);
        received += value.length;
        if (total > 0) opts.onProgress?.(Math.round((received / total) * 100));
        skeleton?.pushBytes(value);
      }
      if (done) break;
    }
    skeleton?.finalize();
    const bytes = concatU8All(chunks);

    // ── SplatMesh 构建（fileBytes；.splat 显式 fileType，PLY 由 Spark 自识别）──
    const splat = new (await getSplatMeshCtor())({
      fileBytes: bytes.buffer,
      ...(opts.fileType ? { fileType: opts.fileType } : {}),
      ...(opts.lod ? { lod: true } : {}),
    } as never) as SplatMeshLike;
    await splat.initialized;

    // ── 交叉淡化退场（骨架淡出、泼溅淡入）；无骨架时无操作 ──
    if (skeleton) {
      skeleton.fadeOutAndDispose(splat);
      opts.onSkeleton?.(null);   // 通知调用方清除引用（移除由本类完成）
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

/** 懒取 SplatMesh 构造器（避免 utils 层顶层 import Spark 造成循环依赖） */
let splatMeshCtor: (new (o: never) => SplatMeshLike) | null = null;
async function getSplatMeshCtor(): Promise<new (o: never) => SplatMeshLike> {
  if (!splatMeshCtor) {
    const mod = await import('@sparkjsdev/spark');
    splatMeshCtor = mod.SplatMesh as unknown as new (o: never) => SplatMeshLike;
  }
  return splatMeshCtor;
}
