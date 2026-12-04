#!/usr/bin/env node
/**
 * 资产画质抽样（M2/M3 衔接，2026-11-28）
 * ---------------------------------------------------------------------------
 * 目的：给每个已切块的资产生成"画质档案"——在 N 个机位下比较
 *       「按需瓦片」与「全量加载」的同机位画面差异（SSIM/PSNR/带宽比），
 *       结果写进 `tile-manifest.v2.json` 的 `quality`，供产品灰度与门禁引用。
 *
 * 机位策略：从 manifest bounds 推世界坐标（本项目默认翻转 Z180：world y=-y, z=-z），
 *   绕场景中心取 N 个环视机位；若某机位实测覆盖 <8%（推偏了），退回"页面默认取景"。
 *
 * 用法：
 *   HEADFUL=1 node scripts/sample-tiles-quality.mjs --asset=核桃
 *   HEADFUL=1 node scripts/sample-tiles-quality.mjs --all   # 遍历 _vrlab-assets 下所有资产
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, imageStats } from './lib/png.mjs';
import { toGray, crop, ssim, psnr } from './lib/ssim.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '..');
const REPO = resolve(WEB, '../..');
const ASSETS = resolve(REPO, 'backend/static/_vrlab-assets');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const HEADFUL = process.env.HEADFUL === '1';
const VIEWS = Number(process.env.VIEWS || 3);
const SSIM_MIN = Number(process.env.SSIM_MIN || 0.985);
const OUT = resolve(WEB, 'test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || `--${k}=${d}`).split('=')[1];
const urlFor = (slug) => `/app/_vrlab-assets/${encodeURIComponent(slug)}/tiles-manifest.json`;

function listAssets() {
  if (!existsSync(ASSETS)) return [];
  return readdirSync(ASSETS, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .filter((name) => existsSync(join(ASSETS, name, 'tiles-manifest.json')));
}

/** 由 manifest bounds 生成环视机位（世界坐标：默认翻转 Z180） */
function posesFromBounds(bounds) {
  const mn = bounds.min, mx = bounds.max;
  // 世界坐标 = 局部 (x, -y, -z)
  const wmin = [mn[0], -mx[1], -mx[2]];
  const wmax = [mx[0], -mn[1], -mn[2]];
  const c = [0, 1, 2].map((i) => (wmin[i] + wmax[i]) / 2);
  const size = [0, 1, 2].map((i) => wmax[i] - wmin[i]);
  const diag = Math.hypot(...size) || 1;
  const eyeY = c[1] + size[1] * 0.1;
  const r = diag * 0.45;
  const out = [];
  for (let i = 0; i < VIEWS; i += 1) {
    const a = (Math.PI * 2 * i) / VIEWS + Math.PI / 6;
    const x = c[0] + Math.cos(a) * r;
    const z = c[2] + Math.sin(a) * r;
    out.push(`${x.toFixed(2)},${eyeY.toFixed(2)},${z.toFixed(2)},${c[0].toFixed(2)},${c[1].toFixed(2)},${c[2].toFixed(2)}`);
  }
  out.push(null); // 默认取景作为兜底机位
  return out;
}

async function capture(ctx, tilesUrl, pose, stream) {
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 100)));
  let bytes = 0;
  p.on('response', async (r) => {
    if (!/\.spz(\?|$)/.test(r.url())) return;
    try { bytes += (await r.body()).length; } catch { /* ignore */ }
  });
  // auto=0：抽样是画质比对，必须固定档位（闭环调度会按帧时间降档）
  const qs = [`tiles=${encodeURIComponent(tilesUrl)}`, 'hud=1', 'orbit=0', 'auto=0', `stream=${stream}`];
  if (pose) qs.push(`pose=${pose}`);
  await p.goto(`${BASE}/vr-lab?${qs.join('&')}`, { waitUntil: 'domcontentloaded', timeout: 240_000 }).catch(() => {});
  for (let i = 0; i < 150; i += 1) {
    await sleep(600);
    const t = await p.evaluate(() => document.body.innerText).catch(() => '');
    if (/就绪\s*·/.test(t)) break;
  }
  // 收敛等待：无"待 N"且参与高斯连续 2 次稳定
  let prev = -1, stable = 0, hud = '';
  for (let i = 0; i < 60; i += 1) {
    await sleep(700);
    hud = await p.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ')).catch(() => '');
    const pending = (hud.match(/待\s*(\d+)/) || [])[1];
    const splats = Number(((hud.match(/参与高斯[^\d]*([\d,]+)/) || [])[1] || '0').replace(/,/g, ''));
    if ((pending === undefined || Number(pending) === 0) && splats > 0 && Math.abs(splats - prev) / splats < 0.01) stable += 1;
    else stable = 0;
    prev = splats;
    if (stable >= 2) break;
  }
  await sleep(1200);
  const fps = await p.evaluate(() => new Promise((res) => {
    let n = 0; const t = performance.now();
    const tick = () => { n += 1; if (performance.now() - t < 2000) requestAnimationFrame(tick); else res(Math.round(n / ((performance.now() - t) / 1000))); };
    requestAnimationFrame(tick);
  })).catch(() => 0);
  const shot = await p.screenshot({ type: 'png' });
  const hudF = await p.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ')).catch(() => '');
  await p.close();
  return { img: decodePng(shot), bytes, fps, errs, hud: hudF };
}

const REG = { x0: 340, y0: 100, x1: 1280 - 20, y1: 820 - 50 };
function grayRegion(img) {
  const g = crop(toGray(img), REG.x0, REG.y0, REG.x1, REG.y1);
  // 遮罩右上角 HUD（文字逐帧变化）
  const { g: arr, W, H } = g;
  const x0 = Math.max(0, W - 220), y1 = Math.min(H, 200);
  for (let y = 0; y < y1; y += 1) for (let x = x0; x < W; x += 1) arr[y * W + x] = 0.5;
  return g;
}

async function sampleAsset(ctx, slug) {
  const dir = join(ASSETS, slug);
  const mfPath = join(dir, 'tiles-manifest.json');
  const mf = JSON.parse(readFileSync(mfPath, 'utf8'));
  const poses = posesFromBounds(mf.bounds);
  const tilesUrl = urlFor(slug);
  const samples = [];
  for (const pose of poses) {
    const on = await capture(ctx, tilesUrl, pose, 1);
    const cov = imageStats(on.img).coverage;
    if (cov < 0.08) { continue; }   // 机位推偏（画面空）→ 跳过
    const off = await capture(ctx, tilesUrl, pose, 0);
    const s = ssim(grayRegion(on.img), grayRegion(off.img), 8);
    const p = psnr(grayRegion(on.img), grayRegion(off.img));
    const ratio = off.bytes > 0 ? on.bytes / off.bytes : 1;
    samples.push({
      pose: pose || '默认取景',
      benefit: ratio < 0.8,
      lowFps: on.fps < 30,
      ssim: +s.toFixed(4), psnr: +p.toFixed(2),
      bytesOn: on.bytes, bytesOff: off.bytes, bytesRatio: +ratio.toFixed(3),
      fpsOn: on.fps, coverage: +cov.toFixed(3),
      errors: on.errs.length + off.errs.length,
    });
    console.log(`    ${pose ? '环视' : '默认'} · SSIM ${s.toFixed(4)} · 带宽比 ${(ratio * 100).toFixed(0)}% · fps ${on.fps} · 覆盖 ${(cov * 100).toFixed(0)}%`);
    if (samples.length >= VIEWS) break;
  }
  const ok = samples.filter((x) => x.errors === 0);
  const meanSsim = ok.length ? ok.reduce((n, x) => n + x.ssim, 0) / ok.length : null;
  const minSsim = ok.length ? Math.min(...ok.map((x) => x.ssim)) : null;
  const meanRatio = ok.length ? ok.reduce((n, x) => n + x.bytesRatio, 0) / ok.length : null;
  const benefit = ok.length ? ok.filter((x) => x.benefit).length / ok.length : 0;
  const lowFps = ok.filter((x) => x.lowFps).length;

  // 写入 v2 manifest
  const v2Path = join(dir, 'tile-manifest.v2.json');
  if (existsSync(v2Path)) {
    const v2 = JSON.parse(readFileSync(v2Path, 'utf8'));
    v2.quality = {
      sampled: samples,
      meanSsim, minSsim, meanBytesRatio: meanRatio,
      /** 有带宽收益的机位比例（<80% 才算）；单块/小块资产会偏低甚至为 0 */
      benefitRatio: +benefit.toFixed(2),
      /** 低于 30fps 的机位数（近景/大覆盖时需要预算调优） */
      lowFpsViews: lowFps,
      pass: minSsim != null && minSsim >= SSIM_MIN,
      threshold: SSIM_MIN,
      sampledAt: new Date().toISOString(),
      note: '瓦片(按需) vs 全量，同机位；视口 1280×820；orbit=0',
    };
    writeFileSync(v2Path, JSON.stringify(v2, null, 2));
  }
  return { slug, tiles: mf.tiles.length, samples, meanSsim, minSsim, meanRatio, benefit, lowFps };
}

// ── 主流程 ────────────────────────────────────────────────────────────────
const which = arg('asset', '');
let slugs = listAssets();
if (which) slugs = slugs.filter((x) => x.includes(which));
if (process.argv.includes('--all')) slugs = listAssets();
if (!slugs.length) { console.error('没有可抽样资产（先跑 build-all-assets）'); process.exit(1); }

const browser = await pw.chromium.launch({ channel: 'chrome', headless: !HEADFUL, args: ['--enable-unsafe-webgpu'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1 });
const rows = [];
for (const slug of slugs) {
  console.log(`\n▶ ${slug}`);
  try {
    const r = await sampleAsset(ctx, slug);
    rows.push(r);
    console.log(`  → 平均 SSIM ${r.meanSsim?.toFixed(4) ?? '—'} · 最低 ${r.minSsim?.toFixed(4) ?? '—'} · 平均带宽比 ${r.meanRatio != null ? (r.meanRatio * 100).toFixed(0) + '%' : '—'}`);
    if (r.benefit != null && r.benefit < 0.5) console.log('    ⚠ 带宽收益不足（块数/场景太小，按需与全量几乎同量）');
    if (r.lowFps) console.log(`    ⚠ ${r.lowFps} 个机位 fps<30（近景大覆盖，需预算调优）`);
  } catch (e) {
    rows.push({ slug, error: String(e.message || e).slice(0, 120) });
    console.log('  ✗ ' + String(e.message || e).slice(0, 120));
  }
}
await browser.close();

const lines = [
  '# 资产画质抽样',
  '',
  `> 时间：${new Date().toISOString()} · 门槛 SSIM ≥ ${SSIM_MIN} · 视口 1280×820 · orbit=0`,
  '',
  '| 资产 | 块数 | 采样 | 平均 SSIM | 最低 SSIM | 平均带宽比 | 判定 |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  ...rows.map((r) => r.error
    ? `| ${r.slug} | — | — | — | — | — | ❌ ${r.error} |`
    : `| ${r.slug} | ${r.tiles} | ${r.samples.length} | ${r.meanSsim?.toFixed(4) ?? '—'} | ${r.minSsim?.toFixed(4) ?? '—'} | ${r.meanRatio != null ? (r.meanRatio * 100).toFixed(0) + '%' : '—'} | ${r.minSsim != null && r.minSsim >= SSIM_MIN ? '✅' : '❌'} |`),
  '',
].join('\n');
writeFileSync(join(OUT, `tiles-quality-samples-${Date.now()}.md`), lines);
console.log('\n' + lines);
const bad = rows.filter((r) => !r.error && (r.minSsim == null || r.minSsim < SSIM_MIN));
console.log(`判定：${rows.length - bad.length}/${rows.length} 达标（SSIM ≥ ${SSIM_MIN}）`);
process.exit(bad.length ? 1 : 0);
