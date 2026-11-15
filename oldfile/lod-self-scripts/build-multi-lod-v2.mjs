/**
 * 纯 API 版本：用 splat-transform JS API 生成多层级 LOD
 * 绕过 CLI 的 Node v24 parseArgs 兼容性问题
 */
import { existsSync, rmSync } from 'fs';
import { resolve } from 'path';

const dir = resolve(process.argv[2]);
if (!dir || !existsSync(resolve(dir, 'output.ply'))) {
  console.error('Usage: node build-multi-lod-v2.mjs <model_dir>');
  process.exit(1);
}

const { readPly, sortMortonOrder, stackLods, writeLodSource } = await import('@playcanvas/splat-transform');

console.log('[1/5] Loading PLY...');
const ply = await readPly(resolve(dir, 'output.ply'));
console.log(`  ${ply.count} splats loaded`);

// 按大小排序分配 LOD
console.log('[2/5] Assigning LOD levels by scale...');
const withScale = ply.splats.map((s, i) => ({
  i,
  scale: (s.scaleX || 0) + (s.scaleY || 0) + (s.scaleZ || 0),
}));
withScale.sort((a, b) => b.scale - a.scale);
const total = ply.splats.length;
const t0 = Math.floor(total * 0.25);
const t1 = Math.floor(total * 0.60);
for (let j = 0; j < t0; j++) ply.splats[withScale[j].i].lod = 0;
for (let j = t0; j < t1; j++) ply.splats[withScale[j].i].lod = 1;
for (let j = t1; j < total; j++) ply.splats[withScale[j].i].lod = 2;

// Count per LOD
const counts = [0,0,0];
for (const s of ply.splats) counts[s.lod]++;
console.log(`  LOD 0: ${counts[0]} (轮廓) | LOD 1: ${counts[1]} (中等) | LOD 2: ${counts[2]} (细节)`);

// Morton sort for spatial coherence
console.log('[3/5] Morton sorting...');
await sortMortonOrder(ply);

// Stack LODs
console.log('[4/5] Stacking LODs...');
const stacked = await stackLods(ply, { lodRange: [0, 2] });
console.log(`  stacked: ${stacked.lodLevels} levels`);

// Write
console.log('[5/5] Writing lod-meta.json...');
await writeLodSource(stacked, resolve(dir, 'lod-meta.json'), { chunkCount: 256, chunkExtent: 16 });

// Cleanup old
for (const f of ['0_0', 'lod0.ply', 'lod1.ply', 'lod2.ply']) {
  const p = resolve(dir, f);
  if (existsSync(p)) try { rmSync(p, { recursive: true, force: true }); } catch {}
}

console.log('\n✅ Multi-LOD ready!');
console.log(`  ${dir}/lod-meta.json`);
console.log(`  3 levels: 轮廓(25%) → 中等(60%) → 完整(100%)`);
