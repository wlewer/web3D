#!/usr/bin/env node
/**
 * build-multi-lod-v4.mjs
 * 生成「建造过程」多层级 LOD（PlayCanvas octree 标准格式）
 *
 * 输入：模型目录（包含 output.ply 或任意 .ply）
 * 输出（在模型目录下）：
 *   - lod-meta.json           (PlayCanvas octree 索引)
 *   - 0_0/meta.json, ...      (LOD0 - 轮廓 25%)
 *   - 1_0/meta.json, ...      (LOD1 - 中等 60%)
 *   - 2_0/meta.json, ...      (LOD2 - 完整 100%)
 *
 * 依赖: @playcanvas/splat-transform
 * supersplat-viewer26 的 GSplatOctreeParser 直接解析此格式。
 */

import { open, stat as fstat, rename } from 'node:fs/promises';
import { join, resolve, dirname, basename } from 'node:path';
import { existsSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import {
  ReadStream, BufferedReadStream,
  readPly, decimateSource, stackLods, writeLodSource, createChunkDataPool,
  materializeToDataTable, dataTableToChunkSource,
} from '@playcanvas/splat-transform';

const __dirname = dirname(fileURLToPath(import.meta.url));

const SH_ITERS = 3;
const CHUNK_K = 256;
const CHUNK_EXTENT = 16;   // 官方 CLI --lod-chunk-extent 默认值（世界单位/米）
const RATIOS = [0.25, 0.60, 1.0];

// ── 可选参数（默认全部等同历史行为，后台可通过转换配置下发；不带参数时产物完全不变）──

/** 读取 --name=<number> 数值参数，缺省/非法一律回退默认（保证向后兼容） */
function numArg(name, def) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!hit) return def;
  const v = Number(hit.slice(name.length + 3));
  return Number.isFinite(v) && v > 0 ? v : def;
}

/** 读取 --ratios=0.25,0.6,1 比例列表；非法项过滤，全非法回退默认 */
function ratiosArg(def) {
  const hit = process.argv.find((a) => a.startsWith('--ratios='));
  if (!hit) return def;
  const arr = hit
    .slice('--ratios='.length)
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0 && n <= 1);
  return arr.length ? arr : def;
}

function log(kind, msg, data = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), kind, message: msg, ...data }));
}
function fm(p) { try { return Number((statSync(p).size / 1048576).toFixed(2)); } catch { return 0; } }

/** NodeReadStream: 分段读取磁盘文件（extends ReadStream） */
class NodeReadStream extends ReadStream {
  fileHandle; position; end; closed = false;
  constructor(fileHandle, start, end) {
    super(end - start);
    this.fileHandle = fileHandle;
    this.position = start;
    this.end = end;
  }
  async pull(target) {
    if (this.closed) return 0;
    const remaining = this.end - this.position;
    if (remaining <= 0) return 0;
    const bytesToRead = Math.min(target.length, remaining);
    const { bytesRead } = await this.fileHandle.read(target, 0, bytesToRead, this.position);
    this.position += bytesRead;
    this.bytesRead += bytesRead;
    return bytesRead;
  }
  close() { this.closed = true; }
}

/** NodeReadSource: seekable 磁盘文件源 */
class NodeReadSource {
  size; seekable = true; fileHandle; closed = false;
  constructor(fileHandle, size) { this.fileHandle = fileHandle; this.size = size; }
  read(start = 0, end = this.size) {
    if (this.closed) throw new Error('Source closed');
    const cs = Math.max(0, Math.min(start, this.size));
    const ce = Math.max(cs, Math.min(end, this.size));
    return new BufferedReadStream(new NodeReadStream(this.fileHandle, cs, ce), 4 * 1024 * 1024);
  }
  close() { this.closed = true; this.fileHandle.close(); }
}

/** NodeReadFileSystem */
class NodeReadFileSystem {
  async createSource(filename) {
    const st = await fstat(filename);
    const fh = await open(filename, 'r');
    return new NodeReadSource(fh, st.size);
  }
}

/** NodeDiskFileSystem: 磁盘写入 */
class NodeDiskFileSystem {
  async createWriter(filename) {
    const d = dirname(filename);
    if (!existsSync(d)) mkdirSync(d, { recursive: true });
    const bn = basename(filename);
    const tmp = join(d, `.${bn}.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}.tmp`);
    const fh = await open(tmp, 'wx');
    let written = 0;
    return {
      async write(data) {
        if (typeof data === 'string') data = new TextEncoder().encode(data);
        const { bytesWritten } = await fh.write(data, 0, data.byteLength);
        written += bytesWritten;
      },
      async close() { await fh.sync(); await fh.close(); await rename(tmp, filename); },
      get bytesWritten() { return written; },
    };
  }
  async mkdir(path) { if (!existsSync(path)) mkdirSync(path, { recursive: true }); }
}

function cleanOld(modelDir) {
  for (const n of ['lod-meta.json', 'lod-build-info.json', 'lod0.sog', 'lod1.sog', 'lod2.sog']) {
    try { rmSync(join(modelDir, n), { force: true }); } catch {}
  }
  for (const d of readdirSync(modelDir).filter(d => /^\d+_\d+$/.test(d))) {
    try { rmSync(join(modelDir, d), { recursive: true, force: true }); } catch {}
  }
}

async function build(modelDir) {
  const t0 = Date.now();
  modelDir = resolve(modelDir);
  log('start', '建造过程 (octree)', { dir: modelDir });

  // 1. 找 PLY
  let ply = join(modelDir, 'output.ply');
  if (!existsSync(ply)) {
    const plies = readdirSync(modelDir).filter(f => f.endsWith('.ply')).map(f => join(modelDir, f));
    if (!plies.length) throw new Error(`无 PLY: ${modelDir}`);
    ply = plies[0];
  }
  if (!existsSync(ply)) throw new Error(`不存在: ${ply}`);
  const srcMB = fm(ply);
  log('input', basename(ply), { sizeMB: srcMB });

  // 2. 清理
  cleanOld(modelDir);

  // 3. 先读一次获取 splat 总数
  log('progress', '读取 PLY...');
  const nfs = new NodeReadFileSystem();
  const pool = createChunkDataPool();
  const probeSrc = await nfs.createSource(ply);
  const probe = await readPly(probeSrc, pool);
  const total = probe.meta?.numGaussians ?? 0;
  log('progress', `读取完成: ${total} splats`);

  // 4. Decimate 3 个 LOD（25%, 60%, 100%）
  // 注意：decimateSource 产生流式源（单次读取），需要 materializeToDataTable
  // 转成 seekable DataTable，才能被 writeLodSource 多次读取。
  const ratios = ratiosArg(RATIOS);
  const descs = ratios.map((r) =>
    r >= 1 ? '完整 100%' : r < 0.5 ? `轮廓 ${Math.round(r * 100)}%` : `中等 ${Math.round(r * 100)}%`
  );
  const lodSources = [];
  for (let i = 0; i < ratios.length; i++) {
    const src = await nfs.createSource(ply);
    let src2 = await readPly(src, pool);
    if (ratios[i] < 1) {
      const targetCount = Math.max(1, Math.floor(total * ratios[i]));
      src2 = await decimateSource(src2, pool, { targetCount, createDevice: null });
    }
    const ratioText = `${Math.round(ratios[i] * 100)}%`;
    // Materialize 为 seekable source
    // ★ level/total 供后端进度解析：此前日志不带 level，后台进度条会一直停在 10%
    // 注：字段叫 levels（总级数）而非 total —— 外层 total 已用于「总点数」，同名会严重误读
    log('progress', `LOD${i} ${descs[i]} 数据物化...`, { level: i, levels: ratios.length, ratio: ratioText });
    const dt = await materializeToDataTable(src2, pool);
    await src2.close();
    const seekable = dataTableToChunkSource(dt, pool?.chunkSize ?? 0);
    lodSources.push(seekable);
    // count 与 splats 同值：后端历史代码读的是 count，保持双字段兼容
    const splats = seekable.meta?.numGaussians ?? 0;
    log('progress', `LOD${i} ${descs[i]} 就绪`, { level: i, levels: ratios.length, ratio: ratioText, splats, count: splats });
  }

  // 5. Stack
  log('progress', 'stackLods...');
  const stacked = await stackLods(lodSources);
  log('progress', `stackLods: ${stacked.meta?.numLods} LODs, ${stacked.meta?.numGaussians} splats`);

  // 6. writeLodSource → 磁盘
  log('progress', 'writeLodSource...');
  const outPath = join(modelDir, 'lod-meta.json');
  const dfs = new NodeDiskFileSystem();
  const iterations = numArg('iterations', SH_ITERS);
  const chunkCount = numArg('chunk-count', CHUNK_K);
  const chunkExtent = numArg('chunk-extent', CHUNK_EXTENT);
  await writeLodSource({
    mainSource: stacked,
    filename: outPath,
    iterations: Math.round(iterations),
    chunkCount: Math.round(chunkCount),  // 单位 K：每块约 N*1024 个 Gaussian（官方 CLI 默认 512）
    chunkExtent: chunkExtent,             // 世界单位（米），官方 CLI 默认 16
    createDevice: null,
  }, dfs);

  // 7. 统计
  let totalMB = fm(outPath);
  const subdirs = readdirSync(modelDir).filter(d => /^\d+_\d+$/.test(d));
  for (const d of subdirs) for (const f of readdirSync(join(modelDir, d))) totalMB += fm(join(modelDir, d, f));
  totalMB = Number(totalMB.toFixed(2));

  const dur = Math.round((Date.now() - t0) / 1000);
  const info = {
    version: '4.0', format: 'playcanvas-octree', generatedAt: new Date().toISOString(),
    source: { path: ply, sizeMB: srcMB },
    levels: lodSources.map((s, i) => {
      const n = s.meta?.numGaussians ?? 0;
      return { level: i, desc: descs[i], ratio: `${Math.round(ratios[i] * 100)}%`, splats: n, count: n };
    }),
    // 记录本次生效参数，便于后台/运维审计产物差异
    params: { iterations, chunkCount, chunkExtent, ratios },
    totalSizeMB: totalMB, subdirs, durationSec: dur,
  };
  writeFileSync(join(modelDir, 'lod-build-info.json'), JSON.stringify(info, null, 2));
  log('complete', '建造完成', info);
  return info;
}

// ==== 入口 ====
// 目录取第一个非 --xxx 参数，兼容「目录 + 可选参数」两种调用形式
const dir = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!dir) {
  console.error('用法: node build-multi-lod-v4.mjs <模型目录> [--chunk-count=256] [--chunk-extent=16] [--ratios=0.25,0.6,1] [--iterations=3]');
  process.exit(1);
}
try { await build(dir); process.exit(0); } catch (e) { log('error', e.message, { stack: e.stack }); process.exit(1); }
