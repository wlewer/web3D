#!/usr/bin/env node
/**
 * 把 3DGS 的 PLY 转成 WebGPU demo 用的紧凑二进制 bundle
 * ---------------------------------------------------------------------------
 * 为什么需要：WebGPU 那条链路要验证"**真实资产**"而不是合成球壳。
 * PLY 太大（675MB 全量 / 169MB 抽稀后），逐条属性解析也慢 ⇒ 预转成定长记录。
 *
 * 输入：3DGS 标准 PLY（binary_little_endian，属性 x,y,z,rot_0..3,scale_0..2,opacity,f_dc_0..2,…）
 * 输出：<out>.bin
 *   [u32 count][u32 strideFloats]
 *   每条记录 14 个 f32：px,py,pz, sx,sy,sz, qx,qy,qz,qw, r,g,b,a
 *
 * 换算（3DGS 约定）：
 *   color = 0.5 + SH_C0 * f_dc      （SH_C0 = 0.28209479）
 *   alpha = sigmoid(opacity)
 *   scale = exp(scale_i)
 *   四元数 PLY 顺序是 (w,x,y,z) → 输出 (x,y,z,w)
 *   位置做 180° 绕 Z 翻转（与实验台 DEFAULT_GAUSSIAN_FLIP 一致，避免模型倒立）
 *
 * 用法：node scripts/gen-vrlab-webgpu-bundle.mjs --in=%TEMP%/euro-small.ply --out=public/vrlab-assets/euro-living/webgpu-bundle.bin
 */
import { openSync, readSync, closeSync, writeFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const IN = resolve(arg('in', ''));
const OUT = resolve(arg('out', 'public/vrlab-assets/euro-living/webgpu-bundle.bin'));
if (!IN) {
  console.error('缺少 --in=<ply>');
  process.exit(1);
}

// ── 读 PLY 头 ──
const fd = openSync(IN, 'r');
const headBuf = Buffer.alloc(1 << 16);
const headLen = readSync(fd, headBuf, 0, headBuf.length, 0);
const headText = headBuf.subarray(0, headLen).toString('latin1');
const headerEnd = headText.indexOf('end_header') + 'end_header'.length + 1; // +换行
const count = Number(/element vertex (\d+)/.exec(headText)?.[1] ?? 0);
const props = [...headText.matchAll(/property float (\w+)/g)].map((m) => m[1]);
const strideFloats = props.length;
const strideBytes = strideFloats * 4;
if (!/format binary_little_endian/.test(headText)) {
  console.error('只支持 binary_little_endian');
  process.exit(1);
}
console.log(`顶点 ${count.toLocaleString()} · 属性 ${strideFloats} 个 · 每顶点 ${strideBytes} 字节`);

const idx = (name) => {
  const i = props.indexOf(name);
  if (i < 0) throw new Error(`缺少属性 ${name}`);
  return i;
};
const I = {
  x: idx('x'), y: idx('y'), z: idx('z'),
  r0: idx('rot_0'), r1: idx('rot_1'), r2: idx('rot_2'), r3: idx('rot_3'),
  s0: idx('scale_0'), s1: idx('scale_1'), s2: idx('scale_2'),
  op: idx('opacity'),
  d0: idx('f_dc_0'), d1: idx('f_dc_1'), d2: idx('f_dc_2'),
  // SH band1 的 9 个槽位（映射由 --shmap 决定）
  // SH 系数 1..8（系数优先布局：第 k 个系数占 f_rest_[3(k-1) .. 3(k-1)+2]）
  ...Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`f${i}`, idx('f_rest_' + i)])),
};
// 断言：任何属性缺失就立刻报错（之前静默 NaN 就是因为这里少了键）
for (const [k, v] of Object.entries(I)) {
  if (typeof v !== 'number' || v < 0) throw new Error('属性索引缺失: ' + k);
}

const SH_C0 = 0.28209479177387814;
const FORMAT = (process.argv.find((a) => a.startsWith('--format=')) || '--format=v3').split('=')[1];
const SHDEG = Number((process.argv.find((a) => a.startsWith('--shdeg=')) || '--shdeg=1').split('=')[1]);
const SHMAP = (process.argv.find((a) => a.startsWith('--shmap=')) || '--shmap=ch').split('=')[1];
const STRIDE = SHDEG >= 2 ? 38 : 23; // 14 + (SH1:9 | SH1+SH2:24)
const out = new Float32Array(2 + count * STRIDE);
const u32 = new Uint32Array(out.buffer);
u32[0] = count;
u32[1] = STRIDE;

// 分块读，避免一次 169MB×N
const CHUNK = 20000;
const buf = Buffer.alloc(CHUNK * strideBytes);
let written = 0;
let offset = headerEnd;
let o = 2;
while (written < count) {
  const n = Math.min(CHUNK, count - written);
  const bytes = n * strideBytes;
  readSync(fd, buf, 0, bytes, offset);
  offset += bytes;
  const f = new Float32Array(buf.buffer, buf.byteOffset, n * strideFloats);
  for (let i = 0; i < n; i += 1) {
    const b = i * strideFloats;
    const px = f[b + I.x];
    const py = f[b + I.y];
    const pz = f[b + I.z];
    // 180° 绕 Z：x→-x, y→-y
    out[o++] = -px;
    out[o++] = -py;
    out[o++] = pz;
    out[o++] = Math.exp(f[b + I.s0]);
    out[o++] = Math.exp(f[b + I.s1]);
    out[o++] = Math.exp(f[b + I.s2]);
    // PLY 四元数 (w,x,y,z) → (x,y,z,w)
    const w = f[b + I.r0], qx = f[b + I.r1], qy = f[b + I.r2], qz = f[b + I.r3];
    const inv = 1 / (Math.hypot(w, qx, qy, qz) || 1);
    out[o++] = qx * inv;
    out[o++] = qy * inv;
    out[o++] = qz * inv;
    out[o++] = w * inv;
    // 颜色：**保留未 clamp 的 DC 值**（最终 clamp 放到着色器里，和 3DGS 参考实现一致）
    out[o++] = 0.5 + SH_C0 * f[b + I.d0];
    out[o++] = 0.5 + SH_C0 * f[b + I.d1];
    out[o++] = 0.5 + SH_C0 * f[b + I.d2];
    // alpha
    const opv = f[b + I.op];
    out[o++] = 1 / (1 + Math.exp(-opv)); // alpha = sigmoid(opacity)，不再 ×2
    // SH：按"系数优先"写出 8 个系数 × 3 通道 = 24 个 float
    // 系数顺序：1=Y1(y) 2=Z1(z) 3=X1(x) 4=XY 5=YZ 6=(3z²-1) 7=XZ 8=(x²-y²)
    const coefCount = SHDEG >= 2 ? 8 : 3;
    for (let coef = 0; coef < coefCount; coef += 1) {
      const base = 3 * coef;
      out[o++] = f[b + I['f' + base]];
      out[o++] = f[b + I['f' + (base + 1)]];
      out[o++] = f[b + I['f' + (base + 2)]];
    }
  }
  written += n;
  if (written % 100000 === 0) process.stdout.write(`  ${written.toLocaleString()}/${count.toLocaleString()}\n`);
}
closeSync(fd);
if (FORMAT === 'v3') {
  // ── v3 量化格式 ──
  // 头：magic 'VGS3' | u32 count | u32 strideFloats(兼容字段) | u32 flags
  // 每条：pos 3×i16(6B，按 bbox 量化) + scale 3×i16(6B) + quat 4×i16(8B) + rgb 3×u8 + alpha u8 + SH1 9×i8 = 33B
  const rec = 6 + 6 + 8 + 3 + 1 + 9; // pos 3×i16(6B) + scale 3×i16 + quat 4×i16 + rgb3 + alpha1 + sh9 = 33B
  const head = Buffer.alloc(40); // magic+count+stride+shdeg+bbox(6×f32)
  head.write('VGS3', 0, 'ascii');
  head.writeUInt32LE(count, 4);
  head.writeUInt32LE(STRIDE, 8);
  head.writeUInt32LE(SHDEG, 12);
  // bbox（位置量化用）
  let bmnx = Infinity, bmny = Infinity, bmnz = Infinity, bmxx = -Infinity, bmxy = -Infinity, bmxz = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const o2 = 2 + i * STRIDE;
    const x = out[o2], y = out[o2 + 1], z = out[o2 + 2];
    if (x < bmnx) bmnx = x; if (y < bmny) bmny = y; if (z < bmnz) bmnz = z;
    if (x > bmxx) bmxx = x; if (y > bmxy) bmxy = y; if (z > bmxz) bmxz = z;
  }
  head.writeFloatLE(bmnx, 16); head.writeFloatLE(bmny, 20); head.writeFloatLE(bmnz, 24);
  head.writeFloatLE(bmxx, 28); head.writeFloatLE(bmxy, 32); head.writeFloatLE(bmxz, 36);
  const qp = (v, mn, mx) => Math.max(-32767, Math.min(32767, Math.round(((v - mn) / Math.max(1e-9, mx - mn)) * 65534 - 32767)));
  const body = Buffer.alloc(count * rec);
  let bo = 0, oi = 2; // oi: out 数组里的 float 索引
  const clampI8 = (v) => Math.max(-127, Math.min(127, Math.round(v)));
  for (let i = 0; i < count; i += 1) {
    body.writeInt16LE(qp(out[oi], bmnx, bmxx), bo); bo += 2;
    body.writeInt16LE(qp(out[oi + 1], bmny, bmxy), bo); bo += 2;
    body.writeInt16LE(qp(out[oi + 2], bmnz, bmxz), bo); bo += 2;
    // scale：log 空间 [-12, 0] → i16（步长 ~0.00037，量化误差 ~0.02%）
    for (let k = 0; k < 3; k += 1) {
      const q = Math.max(-32767, Math.min(32767, Math.round((Math.log(Math.max(1e-8, out[oi + 3 + k])) + 12) * (32767 / 12))));
      body.writeInt16LE(q, bo); bo += 2;
    }
    // quat：4 个分量量化成 i16（朝向误差 ~0.00003，避免椭圆朝向抖动）
    for (let k = 0; k < 4; k += 1) { body.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(out[oi + 6 + k] * 32767))), bo); bo += 2; }
    // rgb / alpha
    for (let k = 0; k < 3; k += 1) { body.writeUInt8(Math.max(0, Math.min(255, Math.round(out[oi + 10 + k] * 255))), bo); bo += 1; }
    body.writeUInt8(Math.max(0, Math.min(255, Math.round(out[oi + 13] * 255))), bo); bo += 1;
    // SH1（9 个）：±0.5 映射到 i8（步长 ~0.004）
    for (let k = 0; k < 9; k += 1) { body.writeInt8(clampI8(out[oi + 14 + k] * 254), bo); bo += 1; }
    oi += STRIDE;
  }
  writeFileSync(OUT, Buffer.concat([head, body]));
} else {
  writeFileSync(OUT, Buffer.from(out.buffer));
}
const mb = statSync(OUT).size / 1024 / 1024;
console.log(`✓ shmap=${SHMAP} format=${FORMAT} 写出 ${OUT}（${count.toLocaleString()} 颗 · ${mb.toFixed(1)}MB · ${((mb * 1048576) / count).toFixed(1)}B/高斯）`);
