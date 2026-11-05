#!/usr/bin/env node
/**
 * 规模化夹具生成器（验证"按需加载"能否支撑千万~十亿级资产）
 * ---------------------------------------------------------------------------
 * 核心主张（方案设计核心）：**帧成本与常驻内存只取决于"可视范围内的瓦片"**，
 * 与资产总量无关。要证明这件事，必须有"总量很大、但只加载一小部分"的真实夹具。
 *
 * 做法：把现有瓦片集（欧式客厅 11 块 / 75 万高斯）按 N×M 网格复制成"超大城市"，
 * 每份副本带世界偏移、共享同一批 bundle 文件（磁盘不膨胀，但**索引与调度层面**是真实的 N×M 个瓦片）。
 *
 * 产出：public/vrlab-tiles/<name>-scale/webgpu-tiles.json
 *   - tiles: gridX × gridZ × 11，每块带 bbox（已按 offset 平移）与 levels
 *   - totalSplats 字段给出"资产总量"，便于报告
 *
 * 用法：node scripts/gen-vrlab-scale-fixture.mjs --name=euro-living --gx=10 --gz=10
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || `--${k}=${d}`).split('=')[1];
const NAME = arg('name', 'euro-living');
const GX = Number(arg('gx', 10));
const GZ = Number(arg('gz', 10));

const SRC = resolve('public/vrlab-tiles', NAME, 'webgpu-tiles.json');
if (!existsSync(SRC)) {
  console.error(`找不到 ${SRC}（先生成基础瓦片集）`);
  process.exit(1);
}
const base = JSON.parse(readFileSync(SRC, 'utf8'));
const OUT_DIR = resolve('public/vrlab-tiles', `${NAME}-scale`);
mkdirSync(OUT_DIR, { recursive: true });

// 单块集合的包围盒尺寸 → 副本间距（留 20% 间隙，避免视觉粘连）
const b = base.bounds;
const sx = (b.max[0] - b.min[0]) * 1.2;
const sz = (b.max[2] - b.min[2]) * 1.2;

const tiles = [];
let totalSplats = 0;
for (let ix = 0; ix < GX; ix += 1) {
  for (let iz = 0; iz < GZ; iz += 1) {
    const wx = (ix - (GX - 1) / 2) * sx;
    const wz = (iz - (GZ - 1) / 2) * sz;
    for (const t of base.tiles) {
      const lv = t.levels.map((l) => ({
        ratio: l.ratio,
        // 复用同一份文件（磁盘不膨胀）；相对路径按新目录写
        url: relative(OUT_DIR, resolve('public/vrlab-tiles', NAME, l.url)),
        count: l.count,
      }));
      tiles.push({
        index: tiles.length,
        bbox: { min: [t.bbox.min[0], t.bbox.min[1], t.bbox.min[2]], max: [t.bbox.max[0], t.bbox.max[1], t.bbox.max[2]] },
        offset: [wx, 0, wz],
        levels: lv,
        // 便于报告：这块的 100% 档高斯数
        count100: t.levels.find((l) => l.ratio === 100)?.count ?? 0,
      });
      totalSplats += t.levels.find((l) => l.ratio === 100)?.count ?? 0;
    }
  }
}

const out = {
  version: 2,
  name: `${NAME}-scale`,
  note: '规模化夹具：瓦片文件共享，索引/调度是真实的 N×M 个瓦片',
  grid: [GX, GZ],
  bounds: {
    min: [b.min[0] - (GX / 2) * sx, b.min[1], b.min[2] - (GZ / 2) * sz],
    max: [b.max[0] + (GX / 2) * sx, b.max[1], b.max[2] + (GZ / 2) * sz],
  },
  totalSplats,
  tiles,
};
const file = join(OUT_DIR, 'webgpu-tiles.json');
writeFileSync(file, JSON.stringify(out));
console.log(`✓ ${file}`);
console.log(`  瓦片 ${tiles.length}（${GX}×${GZ} 网格 × ${base.tiles.length}）· 资产总量 ${(totalSplats / 1e6).toFixed(1)}M 高斯`);
console.log(`  单块集合间距 ${sx.toFixed(1)} × ${sz.toFixed(1)} 世界单位 · 磁盘不膨胀（共享 bundle）`);
void dirname;
