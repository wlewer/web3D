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
  const ratios = [0.25, 0.60, 1.0];
  const descs  = ['轮廓 25%', '中等 60%', '完整 100%'];
  const lodSources = [];
  for (let i = 0; i < 3; i++) {
    const src = await nfs.createSource(ply);
    let src2 = await readPly(src, pool);
    if (ratios[i] < 1) {
      const targetCount = Math.max(1, Math.floor(total * ratios[i]));
      src2 = await decimateSource(src2, pool, { targetCount, createDevice: null });
    }
    // Materialize 为 seekable source
    log('progress', `LOD${i} ${descs[i]} 数据物化...`);
    const dt = await materializeToDataTable(src2, pool);
    await src2.close();
    const seekable = dataTableToChunkSource(dt, pool?.chunkSize ?? 0);
    lodSources.push(seekable);
    log('progress', `LOD${i} ${descs[i]} 就绪`, { splats: seekable.meta?.numGaussians ?? '?' });
  }

  // 5. Stack
  log('progress', 'stackLods...');
  const stacked = await stackLods(lodSources);
  log('progress', `stackLods: ${stacked.meta?.numLods} LODs, ${stacked.meta?.numGaussians} splats`);

  // 6. writeLodSource → 磁盘
  log('progress', 'writeLodSource...');
  const outPath = join(modelDir, 'lod-meta.json');
  const dfs = new NodeDiskFileSystem();
  await writeLodSource({
    mainSource: stacked,
    filename: outPath,
    iterations: SH_ITERS,
    chunkCount: CHUNK_K,
    chunkExtent: 16,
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
    levels: lodSources.map((s, i) => ({ level: i, desc: descs[i], ratio: `${Math.round(ratios[i]*100)}%`, splats: s.meta?.numGaussians ?? null })),
    totalSizeMB: totalMB, subdirs, durationSec: dur,
  };
  writeFileSync(join(modelDir, 'lod-build-info.json'), JSON.stringify(info, null, 2));
  log('complete', '建造完成', info);
  return info;
}

// ==== 入口 ====
const dir = process.argv[2];
if (!dir) { console.error('用法: node build-multi-lod-v4.mjs <模型目录>'); process.exit(1); }
try { await build(dir); process.exit(0); } catch (e) { log('error', e.message, { stack: e.stack }); process.exit(1); }
