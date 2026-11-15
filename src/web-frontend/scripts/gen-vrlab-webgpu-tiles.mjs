#!/usr/bin/env node
/**
 * 为 WebGPU demo 生成"每块每档"的 bundle（用于验证 按需加载 ∧ GPU 排序 的合流）
 * ---------------------------------------------------------------------------
 * 输入：public/vrlab-tiles/<scene>/tiles-manifest.json（含每块 bbox 与 levels[{ratio,url}]）
 * 输出：public/vrlab-tiles/<scene>/webgpu/{tile}_d{ratio}.bin + webgpu-tiles.json
 *   每个 bin 与 gen-vrlab-webgpu-bundle.mjs 同格式：[u32 count][u32 14][每颗 14×f32]
 *
 * 为什么不做"运行时随机抽稀"：那是假档位。这里用的是**真实工程产物**（tile_i / tile_i-d50 / tile_i-d25），
 * 与实验台加载的完全同一批文件，只是转成了 WebGPU 可直读的定长格式。
 *
 * 用法：node scripts/gen-vrlab-webgpu-tiles.mjs --name=euro-living
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readSync, openSync, closeSync, writeFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const NAME = arg('name', '');
if (!NAME) {
  console.error('缺少 --name=（public/vrlab-tiles/<name>/tiles-manifest.json）');
  process.exit(1);
}
const CLI = fileURLToPath(new URL('../../../node_modules/@playcanvas/splat-transform/bin/cli.mjs', import.meta.url));
const ROOT = resolve('public/vrlab-tiles', NAME);
const MF = join(ROOT, 'tiles-manifest.json');
const OUTD = join(ROOT, 'webgpu');
const TMP = join(ROOT, '.work-webgpu');
if (!existsSync(MF)) {
  console.error(`找不到 ${MF}`);
  process.exit(1);
}
mkdirSync(OUTD, { recursive: true });
mkdirSync(TMP, { recursive: true });

const SH_C0 = 0.28209479177387814;
const SHDEG = Number((process.argv.find((a) => a.startsWith('--shdeg=')) || '--shdeg=1').split('=')[1]);

/** PLY（3DGS 标准属性）→ bundle Buffer */
function plyToBundle(plyPath) {
  const fd = openSync(plyPath, 'r');
  const headBuf = Buffer.alloc(1 << 16);
  const headLen = readSync(fd, headBuf, 0, headBuf.length, 0);
  const headText = headBuf.subarray(0, headLen).toString('latin1');
  const headerEnd = headText.indexOf('end_header') + 'end_header'.length + 1;
  const count = Number(/element vertex (\d+)/.exec(headText)?.[1] ?? 0);
  const props = [...headText.matchAll(/property float (\w+)/g)].map((m) => m[1]);
  const strideFloats = props.length;
  const strideBytes = strideFloats * 4;
  const idx = (n) => props.indexOf(n);
  const I = {
    x: idx('x'), y: idx('y'), z: idx('z'),
    r0: idx('rot_0'), r1: idx('rot_1'), r2: idx('rot_2'), r3: idx('rot_3'),
    s0: idx('scale_0'), s1: idx('scale_1'), s2: idx('scale_2'),
    op: idx('opacity'), d0: idx('f_dc_0'), d1: idx('f_dc_1'), d2: idx('f_dc_2'),
  };
  const STRIDE = SHDEG >= 2 ? 38 : 23; // 14 + (SH1:9 | SH1+SH2:24)
  const out = new Float32Array(2 + count * STRIDE);
  const u32 = new Uint32Array(out.buffer);
  u32[0] = count;
  u32[1] = STRIDE;
  const CHUNK = 20000;
  const buf = Buffer.alloc(Math.min(CHUNK, Math.max(1, count)) * strideBytes);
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
      out[o++] = -f[b + I.x];
      out[o++] = -f[b + I.y];
      out[o++] = f[b + I.z];
      out[o++] = Math.exp(f[b + I.s0]);
      out[o++] = Math.exp(f[b + I.s1]);
      out[o++] = Math.exp(f[b + I.s2]);
      const w = f[b + I.r0], qx = f[b + I.r1], qy = f[b + I.r2], qz = f[b + I.r3];
      const inv = 1 / (Math.hypot(w, qx, qy, qz) || 1);
      out[o++] = qx * inv; out[o++] = qy * inv; out[o++] = qz * inv; out[o++] = w * inv;
      out[o++] = Math.min(1, Math.max(0, 0.5 + SH_C0 * f[b + I.d0]));
      out[o++] = Math.min(1, Math.max(0, 0.5 + SH_C0 * f[b + I.d1]));
      out[o++] = Math.min(1, Math.max(0, 0.5 + SH_C0 * f[b + I.d2]));
      out[o++] = 1 / (1 + Math.exp(-f[b + I.op])); // alpha = sigmoid(opacity)
      // SH：8 个系数 × 3 通道（系数优先，与本资产 PLY 一致）
      const coefCount = SHDEG >= 2 ? 8 : 3;
    for (let coef = 0; coef < coefCount; coef += 1) {
        const base = 3 * coef;
        out[o++] = f[b + idx('f_rest_' + base)];
        out[o++] = f[b + idx('f_rest_' + (base + 1))];
        out[o++] = f[b + idx('f_rest_' + (base + 2))];
      }
    }
    written += n;
  }
  closeSync(fd);
  // ── v3 量化（33B/高斯）──
  const rec = 33;
  let bmnx = Infinity, bmny = Infinity, bmnz = Infinity, bmxx = -Infinity, bmxy = -Infinity, bmxz = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const o = 2 + i * STRIDE;
    const x = out[o], y = out[o + 1], z = out[o + 2];
    if (x < bmnx) bmnx = x; if (y < bmny) bmny = y; if (z < bmnz) bmnz = z;
    if (x > bmxx) bmxx = x; if (y > bmxy) bmxy = y; if (z > bmxz) bmxz = z;
  }
  const head = Buffer.alloc(40);
  head.write('VGS3', 0, 'ascii');
  head.writeUInt32LE(count, 4);
  head.writeUInt32LE(STRIDE, 8);
  head.writeUInt32LE(1, 12);
  head.writeFloatLE(bmnx, 16); head.writeFloatLE(bmny, 20); head.writeFloatLE(bmnz, 24);
  head.writeFloatLE(bmxx, 28); head.writeFloatLE(bmxy, 32); head.writeFloatLE(bmxz, 36);
  const qp = (v, mn, mx) => Math.max(-32767, Math.min(32767, Math.round(((v - mn) / Math.max(1e-9, mx - mn)) * 65534 - 32767)));
  const body = Buffer.alloc(count * rec);
  let bo = 0, oi = 2;
  for (let i = 0; i < count; i += 1) {
    body.writeInt16LE(qp(out[oi], bmnx, bmxx), bo); bo += 2;
    body.writeInt16LE(qp(out[oi + 1], bmny, bmxy), bo); bo += 2;
    body.writeInt16LE(qp(out[oi + 2], bmnz, bmxz), bo); bo += 2;
    for (let k = 0; k < 3; k += 1) body.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round((Math.log(Math.max(1e-8, out[oi + 3 + k])) + 12) * (32767 / 12)))), bo + k * 2);
    bo += 6;
    for (let k = 0; k < 4; k += 1) body.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(out[oi + 6 + k] * 32767))), bo + k * 2);
    bo += 8;
    for (let k = 0; k < 3; k += 1) body.writeUInt8(Math.max(0, Math.min(255, Math.round(out[oi + 10 + k] * 255))), bo + k);
    bo += 3;
    body.writeUInt8(Math.max(0, Math.min(255, Math.round(out[oi + 13] * 255))), bo); bo += 1;
    for (let k = 0; k < 9; k += 1) body.writeInt8(Math.max(-127, Math.min(127, Math.round(out[oi + 14 + k] * 254))), bo + k);
    bo += 9;
    oi += STRIDE;
  }
  return { buf: Buffer.concat([head, body]), count };
}

/** bundle 内位置做了 180° 绕 Z（x→-x, y→-y）⇒ bbox 同步翻转，保持与 splat 数据同一坐标系 */
function flipBbox(b) {
  if (!b || !b.min || !b.max) return b;
  const [x0, y0, z0] = b.min, [x1, y1, z1] = b.max;
  return { min: [-x1, -y1, z0], max: [-x0, -y0, z1] };
}

const mf = JSON.parse(readFileSync(MF, 'utf8'));
const out = { version: 1, name: NAME, bounds: flipBbox(mf.bounds), tiles: [] };
let totalBytes = 0;
for (const t of mf.tiles) {
  const base = t.url.split('/').pop().replace(/\.spz$/i, '');
  const levels = [];
  const lv = Array.isArray(t.levels) && t.levels.length ? t.levels : [{ ratio: 100, url: t.url }];
  for (const l of lv) {
    const spz = join(ROOT, l.url);
    if (!existsSync(spz)) continue;
    const ply = join(TMP, `${base}-d${l.ratio}.ply`);
    const bin = join(OUTD, `${base}_d${l.ratio}.bin`);
    try {
      if (!existsSync(ply)) execFileSync(process.execPath, [CLI, spz, ply, '--max-workers=0'], { stdio: 'ignore' });
      const { buf, count } = plyToBundle(ply);
      writeFileSync(bin, buf);
      totalBytes += buf.length;
      levels.push({ ratio: l.ratio, url: `webgpu/${base}_d${l.ratio}.bin`, count, bytes: statSync(bin).size });
    } catch (e) {
      console.warn(`⚠ ${base} d${l.ratio} 失败：${e instanceof Error ? e.message.split('\n')[0] : e}`);
    }
  }
  out.tiles.push({ index: t.index, bbox: flipBbox(t.bbox), offset: [0, 0, 0], levels });
  process.stdout.write(`  ${base}: ${levels.map((x) => `${x.ratio}%=${x.count}`).join(' · ')}\n`);
}
writeFileSync(join(ROOT, 'webgpu-tiles.json'), JSON.stringify(out, null, 2));
console.log(`✓ 写出 ${join(ROOT, 'webgpu-tiles.json')} · 共 ${(totalBytes / 1024 / 1024).toFixed(1)}MB`);
void dirname;
