// ★★★ 纯 API 生成多层级 LOD（Streamed SOG）★★★
// 用法: node --max-old-space-size=8192 scripts/build-multi-lod-v3.mjs models/supersplat/{id}
import { readPly, sortMortonOrder, stackLods, writeLodSource } from '@playcanvas/splat-transform';
import { resolve } from 'path';
import { existsSync, rmSync } from 'fs';

const modelDir = resolve(process.argv[2] || 'models/supersplat/05f8e1af');
const plyFile = resolve(modelDir, 'output.ply');
const lodFile = resolve(modelDir, 'lod-meta.json');

if (!existsSync(plyFile)) { console.error('PLY not found:', plyFile); process.exit(1); }

async function main() {
    // 1. 加载 + 按大小排序分配 LOD
    console.log('[1/4] Loading PLY...');
    const ply = await readPly(plyFile);
    console.log(`  ${ply.count} splats`);

    const withScale = ply.splats.map((s, i) => ({
        i, scale: (s.scaleX || 0) + (s.scaleY || 0) + (s.scaleZ || 0)
    }));
    withScale.sort((a, b) => b.scale - a.scale);

    const total = ply.splats.length;
    const t0 = Math.floor(total * 0.25);
    const t1 = Math.floor(total * 0.60);

    for (let j = 0; j < t0; j++) ply.splats[withScale[j].i].lod = 0;
    for (let j = t0; j < t1; j++) ply.splats[withScale[j].i].lod = 1;
    for (let j = t1; j < total; j++) ply.splats[withScale[j].i].lod = 2;

    const counts = [0, 0, 0];
    for (const s of ply.splats) counts[s.lod]++;
    console.log(`  L0=${counts[0]} L1=${counts[1]} L2=${counts[2]}`);

    // 2. Morton 排序
    console.log('[2/4] Morton ordering...');
    await sortMortonOrder(ply);

    // 3. 堆叠为多层 LOD
    console.log('[3/4] Stacking LODs...');
    const stacked = await stackLods(ply, { lodRange: [0, 2] });
    console.log(`  levels=${stacked.lodLevels}`);

    // 4. 写入 lod-meta.json + SOG 子目录
    console.log('[4/4] Writing lod-meta.json...');
    await writeLodSource(stacked, lodFile, { chunkCount: 256, chunkExtent: 16 });
    console.log('✅ DONE! Multi-LOD ready');
}

main().catch(e => { console.error('❌', e); process.exit(1); });
