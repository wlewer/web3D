#!/usr/bin/env node
/**
 * 给**已切好的瓦片**补"每块多档金字塔"（比从源 PLY 重新切块快得多）
 * ---------------------------------------------------------------------------
 * 为什么需要：`gen-vrlab-tiles` 只有在带 `--levels=` 时才产多档；老产物（如 euro-living）
 * 没有金字塔 ⇒ 渐进首屏 / SSE 选层 / 换档防抖**全部失效**（实测 fpr=25 首屏仍是 100% 档）。
 *
 * 做法：对每块 `tile_i.spz`：spz → ply → `-d r%` → spz(v3) → gzip，
 *      然后把 `levels: [{ratio,url,bytes}]` 写回 tiles-manifest.json（100% 档即原文件）。
 *
 * 用法：
 *   node scripts/gen-vrlab-tile-levels.mjs --name=euro-living --levels=50,25
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const NAME = arg('name', '');
const LEVELS = arg('levels', '50,25').split(',').map((s) => Number(s.trim())).filter((n) => n > 0 && n < 100);
if (!NAME) {
  console.error('缺少 --name=（public/vrlab-tiles/<name>/tiles-manifest.json）');
  process.exit(1);
}
const CLI = fileURLToPath(new URL('../../../node_modules/@playcanvas/splat-transform/bin/cli.mjs', import.meta.url));
const ROOT = resolve('public/vrlab-tiles', NAME);
const MF = join(ROOT, 'tiles-manifest.json');
const WORK = join(ROOT, '.work-levels');
if (!existsSync(MF)) {
  console.error(`找不到 ${MF}`);
  process.exit(1);
}
mkdirSync(WORK, { recursive: true });

const st = (args, label) => {
  process.stdout.write(`  ▸ ${label}\n`);
  execFileSync(process.execPath, [CLI, ...args], { stdio: 'inherit' });
};

const mf = JSON.parse(readFileSync(MF, 'utf8'));
let done = 0;
for (const t of mf.tiles) {
  const baseName = t.url.split('/').pop().replace(/\.spz$/i, '');
  const srcSpz = join(ROOT, t.url);
  if (!existsSync(srcSpz)) {
    console.warn(`⚠ 缺文件 ${srcSpz}`);
    continue;
  }
  const levels = [{ ratio: 100, url: t.url, bytes: statSync(srcSpz).size }];
  const srcPly = join(WORK, `${baseName}.ply`);
  if (!existsSync(srcPly)) st([srcSpz, srcPly, '--max-workers=0'], `${baseName} → PLY`);
  for (const r of LEVELS) {
    const outSpz = join(ROOT, 'tiles', `${baseName}-d${r}.spz`);
    const decPly = join(WORK, `${baseName}-d${r}.ply`);
    try {
      if (!existsSync(decPly)) st([srcPly, '-d', `${r}%`, decPly, '--max-workers=0'], `${baseName} 抽稀 ${r}%`);
      st([decPly, outSpz, '--spz-version=3', '--max-workers=0', '-w'], `${baseName}-d${r} → SPZ`);
      const raw = readFileSync(outSpz);
      if (raw.subarray(0, 2).toString('hex') === '4e47') writeFileSync(outSpz, gzipSync(raw, { level: 6 }));
      levels.push({ ratio: r, url: `tiles/${baseName}-d${r}.spz`, bytes: statSync(outSpz).size });
    } catch (e) {
      console.warn(`⚠ ${baseName} 的 ${r}% 档失败：${e instanceof Error ? e.message.split('\n')[0] : e}`);
    }
  }
  t.levels = levels;
  done += 1;
  console.log(`✓ ${baseName}: ${levels.map((l) => `${l.ratio}%=${(l.bytes / 1024).toFixed(0)}KB`).join(' · ')}`);
}
mf.generatedLevels = { ratios: LEVELS, at: new Date().toISOString() };
writeFileSync(MF, JSON.stringify(mf, null, 2));
rmSync(WORK, { recursive: true, force: true });
console.log(`\n✓ 完成 ${done} 块的档位生成，已写回 ${MF}`);
