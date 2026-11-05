#!/usr/bin/env node
/**
 * 一条命令产"可上手机"的资产包（分块 + 移动档 + 清单）
 * ---------------------------------------------------------------------------
 * 为什么需要它：我们已经有三个独立工具（抽稀档位 / 空间分块 / 合成场景），
 * 但**真实大资产**要的是"一条命令出齐、且清单自洽"，
 * 否则每次都要手工拼参数，容易产出"分块与档位不匹配"的包（踩过一次）。
 *
 * 产出（public/vrlab-assets/<name>/ 与 public/vrlab-tiles/<name>-d<ratio>/）：
 *   <name>-d100.spz / d50 / d25        资产档位（单模型路径用）
 *   <name>-d<r>/tiles-manifest.json    分块清单（流式 + 剔除路径用）
 *   pipeline.json                      总清单：档位、块数、点数、体积、耗时
 *
 * 用法：
 *   node scripts/build-vrlab-asset.mjs --in=../../models/ztx/10-29/延积胤好9号包厢.sog \
 *        --name=baoxiang --ratios=100,50,25 --tileRatios=100,25 --chunk=32
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const IN = arg('in', '../../models/ztx/10-29/延积胤好9号包厢.sog');
const NAME = arg('name', 'baoxiang');
const RATIOS = arg('ratios', '100,50,25');
const TILE_RATIOS = arg('tileRatios', '100');
const CHUNK = arg('chunk', '32');
const EXTENT = arg('extent', '2');
const MIN = arg('min', '20');

const run = (script, extra) => {
  const t0 = Date.now();
  process.stdout.write(`\n▶ ${script} ${extra}\n`);
  execFileSync(process.execPath, [resolve('scripts', script), ...extra], { stdio: 'inherit' });
  return Date.now() - t0;
};

const steps = [];
const tAll = Date.now();

// ① 档位（100/50/25）
steps.push({ step: 'tiers', ms: run('gen-vrlab-mobile-assets.mjs', [`--in=${IN}`, `--name=${NAME}`, `--ratios=${RATIOS}`]) });

// ② 分块（对指定档位各切一套：手机上通常是"低档 + 分块流式"）
const tileManifests = [];
for (const r of TILE_RATIOS.split(',').map((s) => s.trim()).filter(Boolean)) {
  const srcSpz = resolve(`public/vrlab-assets/${NAME}/${NAME}-d${r}.spz`);
  if (!existsSync(srcSpz)) {
    console.warn(`⚠ 跳过 d${r}：找不到 ${srcSpz}（先确认 --ratios 里包含 ${r}）`);
    continue;
  }
  const tileName = `${NAME}-d${r}`;
  const ms = run('gen-vrlab-tiles.mjs', [`--in=${srcSpz}`, `--name=${tileName}`, `--chunk=${CHUNK}`, `--extent=${EXTENT}`, `--min=${MIN}`]);
  const mfPath = resolve(`public/vrlab-tiles/${tileName}/tiles-manifest.json`);
  const mf = JSON.parse(readFileSync(mfPath, 'utf8'));
  const bytes = mf.tiles.reduce((n, t) => {
    const p = resolve(`public/vrlab-tiles/${tileName}`, t.url);
    return n + (existsSync(p) ? statSync(p).size : 0);
  }, 0);
  tileManifests.push({
    ratio: Number(r),
    name: tileName,
    manifest: `/vrlab-tiles/${tileName}/tiles-manifest.json`,
    tiles: mf.tiles.length,
    splats: mf.total ?? null,
    bytes,
    ms,
  });
  steps.push({ step: `tiles d${r}`, ms });
}

// ③ 清单
const tiersMf = JSON.parse(readFileSync(resolve(`public/vrlab-assets/${NAME}/mobile-manifest.json`), 'utf8'));
const pipeline = {
  version: 1,
  name: NAME,
  source: IN,
  generator: 'build-vrlab-asset.mjs（tiers + tiles 一条命令）',
  tiers: tiersMf.tiers.map((t) => ({ ...t, tiles: tileManifests.find((x) => x.ratio === t.ratio) ?? null })),
  tileSets: tileManifests,
  steps,
  totalMs: Date.now() - tAll,
  createdAt: new Date().toISOString(),
};
writeFileSync(resolve(`public/vrlab-assets/${NAME}/pipeline.json`), JSON.stringify(pipeline, null, 2));

console.log('\n=== 资产包（可上手机） ===');
console.log('档位   体积      分块            访问方式');
for (const t of pipeline.tiers) {
  const tiles = t.tiles ? `${t.tiles.tiles} 块 / ${(t.tiles.bytes / 1024 / 1024).toFixed(2)}MB` : '—';
  console.log(`${t.label.padEnd(6)} ${(t.bytes / 1024 / 1024).toFixed(2)}MB  ${tiles.padEnd(16)} ${t.tiles ? t.tiles.manifest : t.url}`);
}
console.log(`\n总耗时 ${(pipeline.totalMs / 1000).toFixed(1)}s · 清单 public/vrlab-assets/${NAME}/pipeline.json`);
console.log(`\n试跑：/vr-lab?tiles=${pipeline.tileSets[0]?.manifest ?? ''}&streamInit=8`);
