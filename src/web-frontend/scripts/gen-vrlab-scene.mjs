#!/usr/bin/env node
/**
 * 合成"场景级"瓦片清单（Stage 2 剔除压力的对照场景）
 * ---------------------------------------------------------------------------
 * 为什么需要：对**单个小物体**做视锥剔除，物理上就该是 0% 收益（整物体都在视锥里）。
 * 要让"剔除"这条通路真正被验证，必须有**场景尺度**：物体分布范围 ≫ 视锥体积。
 * 这里把一份瓦片集按网格复制成 N×N 的"合成城市"（每块带世界偏移），
 * 于是窄视角只能看到其中少数几块 —— 这才是 `keptTiles ≤ 0.6` 该在的场景。
 *
 * 用法：
 *   node scripts/gen-vrlab-scene.mjs --in=/vrlab-tiles/butterfly16/tiles-manifest.json --grid=4 --spacing=1.5 --name=city16
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const IN = arg('in', '/vrlab-tiles/butterfly16/tiles-manifest.json');
const GRID = Math.max(1, Number(arg('grid', '4')));
const SPACING = Number(arg('spacing', '1.5'));
const NAME = arg('name', 'city16');

const inFile = resolve('public' + IN);
const mf = JSON.parse(readFileSync(inFile, 'utf8'));
const dir = dirname(IN).replace(/\\/g, '/');
/** 源瓦片的绝对 URL 前缀（合成清单放在别的目录，相对路径会解析错） */
const urlPrefix = (dir.startsWith('/') ? dir : `/${dir}`).replace(/\/$/, '');

// 原瓦片集在本地网格里复制：每份是一个"建筑"，间距 = spacing（世界单位）
const tiles = [];
let n = 0;
for (let gx = 0; gx < GRID; gx += 1) {
  for (let gz = 0; gz < GRID; gz += 1) {
    for (const t of mf.tiles) {
      tiles.push({
        url: `${urlPrefix}/${t.url}`,
        count: t.count,
        // ★ 体积/档位必须一起复制：运行时的"按 MB 驻留预算"依赖 bytes，缺了就会退化成按块数
        bytes: t.bytes,
        levels: t.levels,
        bbox: t.bbox,
        offset: [gx * SPACING, 0, gz * SPACING],
        copy: [gx, gz],
      });
      n += 1;
    }
  }
}

const size = mf.bounds ? [0, 1, 2].map((i) => mf.bounds.max[i] - mf.bounds.min[i]) : [1, 1, 1];
const spanX = (GRID - 1) * SPACING + size[0];
const spanZ = (GRID - 1) * SPACING + size[2];
const min = mf.bounds ? [mf.bounds.min[0], mf.bounds.min[1], mf.bounds.min[2]] : [-1, -1, -1];
const out = {
  version: 1,
  name: NAME,
  synthetic: true,
  sourceManifest: IN,
  sourceTiles: mf.tiles.length,
  total: (mf.total ?? 0) * GRID * GRID,
  tiles,
  bounds: {
    min: [min[0], min[1], min[2]],
    max: [min[0] + spanX, min[1] + (mf.bounds ? mf.bounds.max[1] - mf.bounds.min[1] : 2), min[2] + spanZ],
  },
  note: `把 ${mf.source ?? 'asset'} 的 ${mf.tiles.length} 块复制成 ${GRID}×${GRID} 个实例（间距 ${SPACING}m），用于场景级剔除压力测试`,
  createdAt: new Date().toISOString(),
};

const outDir = resolve('public' + dir, '..', NAME);
mkdirSync(outDir, { recursive: true });
const outPath = resolve(outDir, 'tiles-manifest.json');
writeFileSync(outPath, JSON.stringify(out, null, 2));

console.log(`✓ 合成场景清单：${outPath}`);
console.log(`  块实例 ${n}（${mf.tiles.length} × ${GRID}×${GRID}）｜跨度 ${spanX.toFixed(2)} × ${spanZ.toFixed(2)} m｜总点数 ${out.total}`);
console.log(`  访问：?tiles=${dir}/../${NAME}/tiles-manifest.json`.replace('/../', '/'));

