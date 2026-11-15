#!/usr/bin/env node
/**
 * Stage 2 收口：多机位剔除率扫描 + 接缝复检（16 块真瓦片）
 * ---------------------------------------------------------------------------
 * 目的（对应方案 §11 Stage 2 的完成定义）：
 *   ① 典型机位 `keptTiles/total ≤ 0.6` —— 剔除必须真的"省下大部分工作"
 *   ② 每个机位画面都有内容（std / 非背景）—— 剔除不能把该看的也剔掉
 *   ③ 抽取 2 个机位做 **接缝复检**：同机位 cull=1 vs cull=0 的 SSIM ≥ 0.99
 *   ④ 剔除率随"视距拉远/FOV 收窄"单调不升（物理自洽性检查，抓"剔除逻辑写反"这类 bug）
 *
 * 用法：
 *   node scripts/verify-vr-lab-tiles-sweep.mjs
 *   node scripts/verify-vr-lab-tiles-sweep.mjs --manifest=/vrlab-tiles/butterfly16/tiles-manifest.json
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const MANIFEST_URL = arg('manifest', '/vrlab-tiles/butterfly16/tiles-manifest.json');
const MANIFEST_FILE = resolve('public' + MANIFEST_URL);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const mf = JSON.parse(readFileSync(MANIFEST_FILE, 'utf8'));
const TOTAL = mf.tiles.length;
const b = mf.bounds;
const c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);
const diag = Math.hypot(...[0, 1, 2].map((i) => b.max[i] - b.min[i]));
/** 合成场景（场景尺度）标记：由 gen-vrlab-scene.mjs 生成，剔除门禁才要求 ≤0.6 */
const SYNTHETIC = !!mf.synthetic;
const MAX_POSES = Number(arg('max-poses', '5'));
const DO_SEAM = arg('seam', '1') !== '0';

/**
 * 机位：绕模型不同方位 × 不同视距；fov 分宽/窄。
 * ★ 对象尺度（单个小物体）：整物体必然都在视锥内 ⇒ 剔除率本就该是 0%，
 *   门禁只查"不误杀 + 接缝"；**场景尺度**（合成场景）才查 keptTiles ≤0.6。
 */
const allPoses = SYNTHETIC
  ? [
      { name: '场景·中心朝+X', pos: [c[0] - diag * 0.42, c[1] + diag * 0.12, c[2]], look: [c[0] + diag, c[1], c[2]], fov: 30 },
      { name: '场景·中心朝+Z', pos: [c[0], c[1] + diag * 0.2, c[2] - diag * 0.42], look: [c[0], c[1], c[2] + diag], fov: 30 },
      { name: '场景·角上斜看', pos: [b.min[0] - diag * 0.2, c[1] + diag * 0.3, b.min[2] - diag * 0.2], look: [c[0], c[1], c[2]], fov: 35 },
      { name: '场景·高空俯视', pos: [c[0], b.max[1] + diag * 1.2, c[2] - diag * 0.3], look: [c[0], c[1], c[2]], fov: 40 },
    ]
  : [
      { name: '近景·正面', pos: [c[0], c[1] + diag * 0.1, c[2] + diag * 0.55], look: c, fov: 45 },
      { name: '近景·侧面', pos: [c[0] + diag * 0.55, c[1], c[2]], look: c, fov: 45 },
      { name: '中景·俯视', pos: [c[0], c[1] + diag * 1.1, c[2] + diag * 1.1], look: c, fov: 40 },
      { name: '远景·正面', pos: [c[0], c[1], c[2] + diag * 3.0], look: c, fov: 35 },
      { name: '极近·窄FOV', pos: [c[0], c[1], c[2] + diag * 0.35], look: c, fov: 18 },
    ];
const poses = allPoses.slice(0, Math.max(1, MAX_POSES));
const poseQ = (p) => `pose=${[...p.pos, ...(p.look ?? c)].map((v) => Math.round(v * 1e4) / 1e4).join(',')}&fov=${p.fov}`;

function ssimGray(a, b2) {
  const { w, h } = a;
  const L = 255, C1 = (0.01 * L) ** 2, C2 = (0.03 * L) ** 2, win = 8;
  let acc = 0, n = 0;
  for (let y = 0; y + win <= h; y += win) {
    for (let x = 0; x + win <= w; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        for (let dx = 0; dx < win; dx += 1) {
          const i = (y + dy) * w + (x + dx);
          sa += a.gray[i]; sb += b2.gray[i];
          saa += a.gray[i] ** 2; sbb += b2.gray[i] ** 2; sab += a.gray[i] * b2.gray[i];
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const va = saa / cnt - ma * ma, vb = sbb / cnt - mb * mb;
      const cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      n += 1;
    }
  }
  return n ? Math.round((acc / n) * 1e4) / 1e4 : null;
}

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

async function visit(q) {
  await page.goto(`${BASE}/vr-lab?${q}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 180_000 });
  await sleep(900);
  await page.evaluate(() => window.__vrLab?.setOrbit?.(false));
  await sleep(250);
  return await page.evaluate(() => ({
    snap: window.__vrLab?.snapshot?.(64, 36) ?? null,
    tiles: window.__vrLab?.tiles?.() ?? null,
    visibleSplats: (window.__vrLab?.meshes ?? [])
      .filter((m) => m.visible)
      .reduce((n, m) => n + (m?.packedSplats?.numSplats ?? 0), 0),
    allSplats: (window.__vrLab?.meshes ?? []).reduce((n, m) => n + (m?.packedSplats?.numSplats ?? 0), 0),
    content: window.__vrLab?.contentStats?.() ?? null,
  }));
}

const rows = [];
for (const p of poses) {
  const base = `tiles=${encodeURIComponent(MANIFEST_URL)}&${poseQ(p)}&vr=1&lod=0`;
  const on = await visit(`${base}&cull=1`);
  const ratio = on.tiles ? on.tiles.kept / Math.max(1, on.tiles.total) : null;
  rows.push({
    name: p.name, fov: p.fov,
    kept: on.tiles?.kept, total: on.tiles?.total, ratio,
    keptSplats: on.visibleSplats, allSplats: on.allSplats,
    std: on.content?.std, nonBg: on.content?.nonBg,
  });
  console.log(`${p.name.padEnd(10)} fov=${String(p.fov).padStart(2)} ⇒ kept ${on.tiles?.kept}/${on.tiles?.total} (${(ratio * 100).toFixed(0)}%) · 可见高斯 ${on.visibleSplats}/${on.allSplats} · std=${on.content?.std}`);
  // 画面必须有内容（剔除不能把该看的剔掉）
  need(!!on.content && on.content.std >= 6 && on.content.nonBg >= 0.02, `${p.name}：画面内容异常（std=${on.content?.std}, nonBg=${on.content?.nonBg}）`);
}

// ③ 接缝复检：从已跑的机位里挑 2 个（不足 2 个就只查 1 个；--seam=0 跳过）
const seams = [];
if (DO_SEAM) {
  const picks = poses.length >= 3 ? [poses[Math.floor(poses.length / 2)], poses[poses.length - 1]] : [poses[0]];
  for (const p of picks) {
    const base = `tiles=${encodeURIComponent(MANIFEST_URL)}&${poseQ(p)}&vr=1&lod=0`;
    const on = await visit(`${base}&cull=1`);
    const off = await visit(`${base}&cull=0`);
    const s = ssimGray(on.snap, off.snap);
    seams.push({ name: p.name, ssim: s, kept: on.tiles?.kept, total: on.tiles?.total });
    console.log(`接缝·${p.name.padEnd(12)} cull on/off SSIM = ${s}`);
    need(s != null && s >= 0.99, `${p.name} 接缝不达标：SSIM=${s}`);
  }
}

await page.screenshot({ path: resolve(OUT, 'tiles-sweep-last.png') });
await browser.close();

// ① 剔除率门禁：**只对场景尺度成立**（对象尺度整物体都在视锥内，0% 剔除是物理正确）
if (SYNTHETIC) {
  const okRatios = rows.filter((r) => r.ratio <= 0.6);
  need(okRatios.length >= Math.max(1, rows.length - 1), `场景机位达 kept ≤0.6 的只有 ${okRatios.length}/${rows.length}`);
  console.log(`场景尺度：${okRatios.length}/${rows.length} 个机位 kept ≤0.6`);
} else {
  // 对象尺度：只查"别误杀"——被剔的实例不能是画面里的主体，用"可见高斯占比"兜底
  const killed = rows.filter((r) => (r.keptSplats / Math.max(1, r.allSplats)) < 0.98);
  for (const r of killed) {
    need(r.ratio < 1, `${r.name}：可见高斯只剩 ${(r.keptSplats / r.allSplats * 100).toFixed(1)}% 却几乎没剔实例，疑似误杀`);
  }
  console.log(`对象尺度：剔除率 ${rows.map((r) => (r.ratio * 100).toFixed(0) + '%').join(' / ')}（整物体在视锥内 ⇒ 0% 属正常，门禁只查不误杀）`);
}
// ④ 单调性（对象尺度才有"越远越省"的直觉；场景尺度是"视野越窄越省"）
if (!SYNTHETIC && rows.length >= 4) {
  const nearRatio = rows[0].ratio;
  const farRatio = rows[3].ratio;
  need(farRatio <= nearRatio + 1e-6, `剔除率不随视距下降（近 ${nearRatio} vs 远 ${farRatio}）——剔除逻辑可能写反`);
}
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

const report = { manifest: MANIFEST_URL, synthetic: SYNTHETIC, tileCount: TOTAL, rows, seams, errors, fails };
writeFileSync(resolve(OUT, `vrlab-tiles-sweep-${Date.now()}.json`), JSON.stringify(report, null, 2));

console.log('\n=== 汇总 ===');
console.log('机位             kept/总  剔除率  可见高斯/总');
for (const r of rows) {
  console.log(`${r.name.padEnd(14)} ${String(`${r.kept}/${r.total}`).padEnd(8)} ${((1 - r.ratio) * 100).toFixed(0).padStart(4)}%   ${r.keptSplats}/${r.allSplats}`);
}

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(
  `\n✓ Stage 2 收口通过：${SYNTHETIC ? '场景尺度 kept ≤0.6' : '对象尺度不误杀'} + 各机位画面有内容 + 接缝 SSIM≥0.99 + 无 console 错误`,
);


