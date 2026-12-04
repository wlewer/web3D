#!/usr/bin/node
/**
 * VRLab 真瓦片产物生成器（Stage 2 用）
 * ---------------------------------------------------------------------------
 * 为什么需要：Stage 2 的验收（`keptTiles ≤0.6`、接缝零缺像素）必须跑在**真实空间分块**上，
 * 不能再用 `?grid=N`（同资产复制格阵）。而 Spark 主线不读 PlayCanvas 的 `lod-meta.json`，
 * 所以这里把「空间分块」拆成 Spark 能吃的**每块一个 .spz**。
 *
 * 流程（全部复用 @playcanvas/splat-transform，不自研切分器）：
 *   ① 输入若为 spz/sog → 先转 PLY（lod-meta 输出只接受 PLY 输入）
 *   ② PLY → Streamed SOG（--lod-chunk-count / -extent / -min 控制切块）
 *   ③ 每个 chunk 目录 `…/<i_j>/meta.json` → 单文件 `.spz`（Spark 可加载）
 *   ④ 从 lod-meta.json 的树里算出**每块 bbox 与点数**，写 `tiles-manifest.json`
 *
 * 用法：
 *   node scripts/gen-vrlab-tiles.mjs --in=../../models/butterfly-ai.spz --name=butterfly \
 *        --chunk=50 --extent=2 --min=20
 *   产物：public/vrlab-tiles/<name>/{tiles/tile_*.spz, tiles-manifest.json}
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const IN = arg('in', '../../models/butterfly-ai.spz');
const NAME = arg('name', 'butterfly');
const CHUNK = arg('chunk', '50');       // 每块目标点数（K）
const EXTENT = arg('extent', '2');      // 每块世界尺寸（m，整数）
const MIN = arg('min', '20');           // 低于该点数（K）不再按 extent 切
const LEVELS = (arg('levels', '')).split(',').map((s) => Number(s.trim())).filter((n) => n > 0 && n < 100); // 每块的额外清晰度档（如 50,25）
const OUT_ROOT = resolve(arg('out', 'public/vrlab-tiles'));
const OUT = join(OUT_ROOT, NAME);
const WORK = join(OUT, '.work');

/** @playcanvas/splat-transform 的 CLI 绝对路径（脚本位于 src/web-frontend/scripts → 仓库根在 ../../../） */
const CLI = fileURLToPath(new URL('../../../node_modules/@playcanvas/splat-transform/bin/cli.mjs', import.meta.url));

mkdirSync(OUT, { recursive: true });
if (existsSync(WORK)) rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });

const st = (args, label) => {
  process.stdout.write(`\n▶ ${label}\n`);
  execFileSync(process.execPath, [CLI, ...args], { stdio: 'inherit' });
};

// ① 统一成 PLY
const srcAbs = resolve(IN);
let plyPath = srcAbs;
if (!/\.ply$/i.test(srcAbs)) {
  plyPath = join(WORK, 'src.ply');
  st([srcAbs, plyPath, '--max-workers=0', '-w'], `转 PLY：${IN}`);
}

// ② PLY → Streamed SOG（空间分块）
const lodsPath = join(WORK, 'lod-meta.json');
st([plyPath, lodsPath, `--lod-chunk-count=${CHUNK}`, `--lod-chunk-extent=${EXTENT}`, `--lod-chunk-min=${MIN}`, '--max-workers=0', '-w'], `空间分块（${CHUNK}K/块，${EXTENT}m）`);

const lods = JSON.parse(readFileSync(lodsPath, 'utf8'));
const files = lods.filenames || [];

// ③ 每个 chunk → 单文件 .spz
const tilesDir = join(OUT, 'tiles');
if (existsSync(tilesDir)) rmSync(tilesDir, { recursive: true, force: true }); // 幂等：每次重建
mkdirSync(tilesDir, { recursive: true });
const tiles = [];
for (let i = 0; i < files.length; i += 1) {
  const chunkMeta = join(WORK, files[i]);
  const spz = join(tilesDir, `tile_${i}.spz`);
  // ★ Spark 2.2 只认 SPZ v3（v4 报 "Unsupported SPZ version: 4"）；且本项目的 .spz 是 gzip 包裹
  st([chunkMeta, spz, '--spz-version=3', '--max-workers=0'], `chunk[${i}] → tile_${i}.spz`);
  // ★ 本项目/Spark 期望的 .spz 是 **gzip 包裹**（原 models/*.spz 魔数 1f 8b）；
  //   splat-transform 写的是裸 SPZ（魔数 'NGSP'）⇒ Spark worker 报 "Invalid gzip header"。
  //   这里统一补一层 gzip，保证与既有资产同格式（2026-10-30 实测）。
  const raw = readFileSync(spz);
  const magic = raw.subarray(0, 2).toString('hex');
  if (magic === '4e47') {
    writeFileSync(spz, gzipSync(raw, { level: 6 }));
  }
  const baseBytes = statSync(spz).size;
  const levels = [{ ratio: 100, url: `tiles/tile_${i}.spz`, bytes: baseBytes }];

  // ★ 每块多级金字塔（--levels=50,25）：把这一块单独抽稀成更轻的档。
  //   为什么"每块"而不是"整包"：只有同一块的多档才能按屏幕占比逐块选层（地图 z/x/y 的语义），
  //   整包抽稀只能做"全局换档"（那已经用 ?tiers= 实现了）。
  if (LEVELS.length) {
    // ★ 源 PLY 只转一次：splat-transform 拒绝覆盖已存在的输出文件，
    //   放在循环里第二次会静默失败（实测 25% 档因此丢失）。
    const srcPly = join(WORK, `tile_${i}-src.ply`);
    try {
      st([spz, srcPly, '--max-workers=0'], `tile_${i} → PLY`);
    } catch (e) {
      console.warn(`⚠ tile_${i} 转 PLY 失败，跳过全部额外档：${e instanceof Error ? e.message.split('\n')[0] : e}`);
    }
    for (const ratio of LEVELS) {
      const decPly = join(WORK, `tile_${i}-d${ratio}.ply`);
      const lvlSpz = join(tilesDir, `tile_${i}-d${ratio}.spz`);
      try {
        st([srcPly, '-d', `${ratio}%`, decPly, '--max-workers=0'], `tile_${i} 抽稀 ${ratio}%`);
        st([decPly, lvlSpz, '--spz-version=3', '--max-workers=0'], `tile_${i}-d${ratio} → SPZ`);
        const rawLvl = readFileSync(lvlSpz);
        if (rawLvl.subarray(0, 2).toString('hex') === '4e47') writeFileSync(lvlSpz, gzipSync(rawLvl, { level: 6 }));
        levels.push({ ratio, url: `tiles/tile_${i}-d${ratio}.spz`, bytes: statSync(lvlSpz).size });
      } catch (e) {
        console.warn(`⚠ tile_${i} 的 ${ratio}% 档生成失败（跳过）：${e instanceof Error ? e.message.split('\n')[0] : e}`);
      }
    }
  }

  tiles.push({ index: i, url: `tiles/tile_${i}.spz`, bytes: baseBytes, levels });
}

// ④ 从树里算每块的 bbox / 点数（叶子节点 → file 索引）
const boxOf = (b) => ({ min: b.min, max: b.max });
const acc = new Map(); // fileIndex → {min:[..],max:[..],count}
const walk = (node) => {
  if (!node) return;
  const kids = node.children || [];
  if (kids.length) { kids.forEach(walk); return; }
  const lodsMap = node.lods || {};
  for (const k of Object.keys(lodsMap)) {
    const e = lodsMap[k];
    const f = Number(e.file);
    const b = node.bound;
    if (!b) continue;
    const cur = acc.get(f) || { min: [...b.min], max: [...b.max], count: 0 };
    cur.min = cur.min.map((v, j) => Math.min(v, b.min[j]));
    cur.max = cur.max.map((v, j) => Math.max(v, b.max[j]));
    cur.count += Number(e.count) || 0;
    acc.set(f, cur);
  }
};
walk(lods.tree);

let sumCount = 0;
for (const t of tiles) {
  const a = acc.get(t.index);
  if (!a) { console.warn(`⚠ tile_${t.index} 在树里找不到对应节点（bbox 缺失）`); continue; }
  t.count = a.count;
  t.bbox = { min: a.min.map((v) => Math.round(v * 1e5) / 1e5), max: a.max.map((v) => Math.round(v * 1e5) / 1e5) };
  sumCount += a.count;
}

const manifest = {
  version: 1,
  name: NAME,
  source: IN,
  generator: 'gen-vrlab-tiles.mjs + splat-transform',
  chunkGaussians: lods.asset?.chunkGaussians ?? null,
  total: lods.count,
  sumCount,
  tiles,
  bounds: lods.tree?.bound ? boxOf(lods.tree.bound) : null,
  createdAt: new Date().toISOString(),
};
writeFileSync(join(OUT, 'tiles-manifest.json'), JSON.stringify(manifest, null, 2));

console.log('\n=== 产物摘要 ===');
console.log(`总点数 ${manifest.total}（树内合计 ${sumCount}）｜块数 ${tiles.length}｜目录 ${OUT}`);
for (const t of tiles) console.log(`  ${t.url}  ${t.count ?? '?'} 点  ${(t.bytes / 1024).toFixed(1)} KB  bbox=${t.bbox ? JSON.stringify(t.bbox.min) + '→' + JSON.stringify(t.bbox.max) : '—'}`);
if (sumCount !== manifest.total) {
  console.error(`✗ 点数不守恒：${sumCount} ≠ ${manifest.total}`);
  process.exit(1);
}
console.log('✓ tiles-manifest.json 已写出（点数守恒）');

