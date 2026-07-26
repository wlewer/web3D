import { readPly, sortMortonOrder, stackLods, writeLodSource } from '@playcanvas/splat-transform';
import { resolve } from 'path';
const d = process.argv[2] || 'models/supersplat/05f8e1af';

console.log('[1] Loading PLY...');
const p = await readPly(resolve(d, 'output.ply'));
console.log('  ' + p.count + ' splats');

const withScale = p.splats.map((s, i) => ({ i, scale: (s.scaleX || 0) + (s.scaleY || 0) + (s.scaleZ || 0) }));
withScale.sort((a, b) => b.scale - a.scale);
const t = p.splats.length, t0 = Math.floor(t * .25), t1 = Math.floor(t * .6);
for (let j = 0; j < t0; j++) p.splats[withScale[j].i].lod = 0;
for (let j = t0; j < t1; j++) p.splats[withScale[j].i].lod = 1;
for (let j = t1; j < t; j++) p.splats[withScale[j].i].lod = 2;
let c = [0,0,0]; for (const s of p.splats) c[s.lod]++;
console.log('  LOD: 0=' + c[0] + ' 1=' + c[1] + ' 2=' + c[2]);

console.log('[2] Morton sort...');
await sortMortonOrder(p);
console.log('[3] Stack LODs...');
const stacked = await stackLods(p, { lodRange: [0, 2] });
console.log('  levels=' + stacked.lodLevels);
console.log('[4] Write lod-meta.json...');
await writeLodSource(stacked, resolve(d, 'lod-meta.json'), { chunkCount: 256, chunkExtent: 16 });
console.log('✅ Done!');
process.exit(0);
