#!/usr/bin/env node
/**
 * 批量资产转换：.spz → .sog（单文件）+ lod-meta.json（流式 LOD）
 * ---------------------------------------------------------------------------
 * 背景：升级到官方 supersplat-viewer 1.29 后不再支持 .spz；
 *       本脚本用官方 splat-transform 预先转换，产物官方原生支持，且能顺带生成流式 LOD。
 *
 * 用法：
 *   node scripts/convert-assets.mjs --in=public/vrlab-assets/euro-living --out=public/vrlab-sog
 *   node scripts/convert-assets.mjs --in=<dir> --out=<dir> --lod=1 --shdeg=0 --coarse=15%
 *   node scripts/convert-assets.mjs --in=<dir> --out=<dir> --dry=1
 *
 * 参数：
 *   --in      输入目录（递归扫描 .spz）
 *   --out     输出目录
 *   --lod     1=同时生成两级 Streamed LOD（默认 1）
 *   --shdeg   SH 阶数（默认 0：转换最快；高阶 webp 编码很慢）
 *   --coarse  粗层抽稀比例（默认 15%）
 *   --dry     1=只打印计划不执行
 *
 * 产物：
 *   <out>/<name>.sog                  单文件（官方 sog 解析器）
 *   <out>/<name>/lod-meta.json + 分块  流式 LOD（官方 octree 解析器）
 *   <out>/report.json                 逐文件耗时/体积/状态
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, statSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve, basename, extname } from 'node:path';

const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.split('=').slice(1).join('=') : d;
};

const IN = resolve(arg('in', 'public/vrlab-assets/euro-living'));
const OUT = resolve(arg('out', 'public/vrlab-sog'));
const LOD = arg('lod', '1') === '1';
const SHDEG = Number(arg('shdeg', '0'));
const COARSE = arg('coarse', '15%');
const DRY = arg('dry', '1') === '1';
const CLI = resolve('../node_modules/@playwright/../../node_modules/@playcanvas/splat-transform/bin/cli.mjs');

const findCli = () => {
  const cands = [
    resolve(process.cwd(), '../../node_modules/@playcanvas/splat-transform/bin/cli.mjs'),
    resolve(process.cwd(), 'node_modules/@playcanvas/splat-transform/bin/cli.mjs'),
  ];
  for (const c of cands) if (existsSync(c)) return c;
  return CLI;
};
const CLI_PATH = findCli();

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (extname(p).toLowerCase() === '.spz') out.push(p);
  }
  return out;
}

const run = (args) => execFileSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8', timeout: 60 * 60_000 });

const files = walk(IN);
console.log(`输入 ${IN} ⇒ 找到 ${files.length} 个 .spz`);
console.log(`输出 ${OUT} · LOD=${LOD} · SH=${SHDEG} · 粗层=${COARSE}${DRY ? ' · [试运行]' : ''}`);
console.log('CLI:', CLI_PATH);

if (!DRY) mkdirSync(OUT, { recursive: true });
const report = [];

for (const f of files) {
  const name = basename(f, extname(f));
  const t0 = Date.now();
  const rec = { file: f, name, sog: null, lod: null, sogMs: 0, lodMs: 0, error: null };
  try {
    const sogPath = join(OUT, `${name}.sog`);
    if (DRY) {
      console.log(`  [dry] ${name}.spz → ${name}.sog${LOD ? ` + ${name}/lod-meta.json` : ''}`);
      continue;
    }
    // ① 单文件 SOG
    let t = Date.now();
    run([f, '--filter-harmonics', String(SHDEG), sogPath, '--max-workers=0', '-w']);
    rec.sogMs = Date.now() - t;
    rec.sog = existsSync(sogPath) ? +(statSync(sogPath).size / 1048576).toFixed(2) : null;

    // ② 流式 LOD（需要 PLY 输入）
    if (LOD) {
      t = Date.now();
      const tmp = join(OUT, '.tmp');
      mkdirSync(tmp, { recursive: true });
      const fullPly = join(tmp, `${name}-full.ply`);
      const coarsePly = join(tmp, `${name}-coarse.ply`);
      run([f, '--filter-harmonics', String(SHDEG), fullPly, '-w']);
      run([fullPly, '--decimate', COARSE, coarsePly, '-w']);
      const lodDir = join(OUT, name);
      rmSync(lodDir, { recursive: true, force: true });
      mkdirSync(lodDir, { recursive: true });
      run([fullPly, '--tag-lod', '0', coarsePly, '--tag-lod', '1', join(lodDir, 'lod-meta.json'), '-w']);
      rmSync(fullPly, { force: true });
      rmSync(coarsePly, { force: true });
      try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
      rec.lodMs = Date.now() - t;
      const lm = join(lodDir, 'lod-meta.json');
      rec.lod = existsSync(lm) ? { meta: +(statSync(lm).size / 1024).toFixed(1) } : null;
    }
  } catch (e) {
    rec.error = String(e && e.message ? e.message : e).split('\n')[0].slice(0, 200);
  }
  rec.totalMs = Date.now() - t0;
  report.push(rec);
  console.log(`  ${name}: SOG ${rec.sog ?? '—'}MB (${rec.sogMs}ms) · LOD ${rec.lod ? 'ok' : '—'} (${rec.lodMs}ms)${rec.error ? ' · ✗ ' + rec.error : ''}`);
}

if (!DRY) {
  writeFileSync(join(OUT, 'report.json'), JSON.stringify({ in: IN, out: OUT, lod: LOD, shdeg: SHDEG, coarse: COARSE, report }, null, 2));
  const ok = report.filter((r) => !r.error).length;
  console.log(`\n完成：${ok}/${report.length} 成功 · 报告 ${join(OUT, 'report.json')}`);
}
