import * as THREE from 'three';

/**
 * ★ PLY / .splat 布局解析（2026-09-26 从 pointCloudSkeleton.ts 拆出，纯函数）
 *
 * 自描述字节流 → PointLayout（点数/步长/坐标与颜色读取器）。骨架「边下边解析」的地基：
 * 公式错一处全链偏移，故独立成模块 + 单测锁死。
 */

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
export const bboxTmp = new THREE.Vector3();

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

/**
 * ★ 判定 PLY 头是否为「3DGS 高斯点云」（2026-10-01 修「-new.ply 不显示」）：
 * 以前调用方靠**文件名关键词白名单**（dragon/scene/butterfly）区分高斯/标准 PLY——
 * 真实上传的文件名（如 7b095e088055.ply）永远猜不中 ⇒ 高斯 PLY 走 THREE.PLYLoader，
 * chunk 元素高斯格式被解析成 NaN 顶点 + 丢颜色 ⇒ 渲染不可见。
 * 现改为**按头内容判定**（纯函数，单测锁死）：
 *   ① 有 `element chunk`（压缩/分块高斯 PLY，splat-transform/Postshot 导出）；或
 *   ② 有 3DGS 标志性属性 `f_dc_0`（SH DC 系数）；或
 *   ③ 同时有 `opacity` + `scale_0`（无 chunk 的 INRIA v1 高斯 PLY）。
 * 只看头文本（调用方抓首块即可），与 parsePlyLayout 同一判据家族。
 */
export function isGaussianPlyHeader(headerText: string): boolean {
  if (!/^ply\b/i.test(headerText.trimStart())) return false;
  if (/element\s+chunk\s+\d+/i.test(headerText)) return true;
  if (/property\s+\w+\s+f_dc_0\b/i.test(headerText)) return true;
  return /property\s+\w+\s+opacity\b/i.test(headerText) && /property\s+\w+\s+scale_0\b/i.test(headerText);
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
