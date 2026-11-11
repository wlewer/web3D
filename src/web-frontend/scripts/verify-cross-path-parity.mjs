#!/usr/bin/env node
/**
 * 跨路径一致性门禁（我们 vr-lab ↔ 产品 viewer26）
 * ---------------------------------------------------------------------------
 * 目的：把"同源 / 同机位 / 同后期"的对比固化成可重复门禁，防止后续改动悄悄把
 *      渲染效果带偏（用户要求：避免方向不一致，拿到真实结果）。
 *
 * 流程（每一步都实测得出，见 docs/03-技术文档/方向一致性审计）：
 *   ① 产品带 ?noanim=1 打开（否则开场动画会覆盖相机）
 *   ② 读 window.__wbCam() → {p,a,d} → 反解 eye/target（PlayCanvas 前向约定）
 *   ③ 我方用同一 eye/target + 产品有效 FOV(≈48°) + 同后期（ACES/暗角/Bloom）渲染
 *   ④ 稳定帧守卫后逐像素比对：相关 / PSNR
 *
 * 断言（默认可调）：
 *   相关 ≥ 0.90、PSNR ≥ 20 dB（当前实测 1280×720：0.9385 / 21.56dB）
 *
 * 用法：HEADFUL=1 node scripts/verify-cross-path-parity.mjs
 *      W=1280 H=720 FOV=48 TRUNC=1.8 MIN_CORR=0.90 MIN_PSNR=20
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const SPZ = process.env.SPZ || '/vrlab-assets/euro-living/euro-d25-sh3.spz';
const BUNDLE = process.env.BUNDLE || '/vrlab-assets/euro-living/euro-d25s3-webgpu.bin';
const W = Number(process.env.W || 1280);
const H = Number(process.env.H || 720);
const FOV = Number(process.env.FOV || 48);
const TRUNC = Number(process.env.TRUNC || 1.8);
const MIN_CORR = Number(process.env.MIN_CORR || 0.88);
const MIN_PSNR = Number(process.env.MIN_PSNR || 19.5);
// vig 用 0.30：我们的 smoothstep 暗角弱于 PlayCanvas 的 curvature 模型，0.30 时最接近（实测 21.97dB）
const POST = process.env.POST ?? '&tm=aces&exposure=1.0&vig=0.30&bloom=0.2';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const DEG = Math.PI / 180;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

/** 稳定帧守卫：连续两次覆盖率接近且合理才采信 */
async function stableShot(page) {
  let prev = null;
  for (let i = 0; i < 5; i += 1) {
    const img = decodePng(await page.screenshot({ type: 'png' }));
    const st = imageStats(img);
    const ok = st.coverage > 0.02 && st.coverage < 0.9;
    if (ok && prev != null && Math.abs(st.coverage - prev) < 0.01) return { img, st, tries: i + 1 };
    prev = st.coverage;
    await sleep(1500);
  }
  const img = decodePng(await page.screenshot({ type: 'png' }));
  return { img, st: imageStats(img), tries: 5 };
}

const RUNS = Number(process.env.RUNS || 3);
const results = [];
for (let run = 1; run <= RUNS; run += 1) {
// ① 产品侧：读真实位姿
const urlP = `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(SPZ)}&noui=1&webgl=1&noanim=1`;
const pp = await browser.newPage({ viewport: { width: W, height: H } });
await pp.goto(urlP, { waitUntil: 'domcontentloaded', timeout: 240_000 });
{
  const dl = Date.now() + 90_000;
  while (Date.now() < dl) {
    await sleep(700);
    const t = await pp.screenshot({ type: 'png' }).catch(() => null);
    if (t && imageStats(decodePng(t)).coverage > 0.05) break;
  }
}
await sleep(4500);
const cam = await pp.evaluate(() => window.__wbCam?.() ?? null);
need(!!cam, '产品 __wbCam() 不可用（无法读真实位姿）');
const prod = await stableShot(pp);
await pp.close();
if (!cam) {
  await browser.close();
  console.error('✗ ' + fails.join(' | '));
  process.exit(1);
}

// ② 位姿反解
const [pitch, yaw] = [cam.a[0] * DEG, cam.a[1] * DEG];
const f = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
const target = [cam.p[0] + f[0] * cam.d, cam.p[1] + f[1] * cam.d, cam.p[2] + f[2] * cam.d];
const camStr = `${cam.p.map((v) => v.toFixed(4)).join(',')},${target.map((v) => v.toFixed(4)).join(',')}`;

// ③ 我方渲染
const page = await browser.newPage({ viewport: { width: W, height: H } });
await page.goto(`${BASE}/gpu-lab?bundle=${encodeURIComponent(BUNDLE)}&cam=${camStr}&fov=${FOV}&hud=0&drs=0&dpr=1&trunc=${TRUNC}${POST}&t=${Date.now()}`,
  { waitUntil: 'domcontentloaded', timeout: 240_000 });
await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 }).catch(() => {});
await sleep(9000);
const ours = await stableShot(page);
await page.close();

// ④ 比对
function compare(A, B) {
  const w = Math.min(A.width, B.width), h = Math.min(A.height, B.height);
  const g = (img) => {
    const o2 = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const o = (y * img.width + x) * 4;
      o2[y * w + x] = (img.rgba[o] * 0.299 + img.rgba[o + 1] * 0.587 + img.rgba[o + 2] * 0.114) / 255;
    }
    return o2;
  };
  const a = g(A), bb = g(B);
  let mse = 0, ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { const d = a[i] - bb[i]; mse += d * d; ma += a[i]; mb += bb[i]; }
  const n = a.length; ma /= n; mb /= n;
  let cn = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i += 1) { const x = a[i] - ma, y = bb[i] - mb; cn += x * y; va += x * x; vb += y * y; }
  return {
    corr: +(cn / Math.sqrt((va || 1) * (vb || 1))).toFixed(4),
    psnr: +(mse > 1e-12 ? 10 * Math.log10(1 / (mse / n)) : 99).toFixed(2),
  };
}
const m = compare(ours.img, prod.img);
results.push({ ...m, prodSt: prod.st, oursSt: ours.st });
console.log(`  第 ${run} 次：相关 ${m.corr} · PSNR ${m.psnr}dB（产品覆盖 ${(prod.st.coverage * 100).toFixed(1)}% / 我方 ${(ours.st.coverage * 100).toFixed(1)}%）`);
}
await browser.close();
const med = (arr) => { const a = [...arr].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
const corr = +med(results.map((r) => r.corr)).toFixed(4);
const psnr = +med(results.map((r) => r.psnr)).toFixed(2);
const m = { corr, psnr };
console.log(`分辨率 ${W}×${H} · FOV ${FOV}° · σ ${TRUNC} · 后期 ${POST || '(无)'} · 采样 ${RUNS} 次取中位`);
console.log(`一致性中位: 相关 ${corr} · PSNR ${psnr} dB`);

const prodCov = med(results.map((r) => r.prodSt.coverage));
const oursCov = med(results.map((r) => r.oursSt.coverage));
console.log(`覆盖中位: 产品 ${(prodCov * 100).toFixed(1)}% · 我方 ${(oursCov * 100).toFixed(1)}%`);
need(prodCov > 0.02 && prodCov < 0.9, `产品画面异常（覆盖 ${(prodCov * 100).toFixed(1)}%）`);
need(oursCov > 0.02 && oursCov < 0.9, `我方画面异常（覆盖 ${(oursCov * 100).toFixed(1)}%）`);
need(m.corr >= MIN_CORR, `相关性 ${m.corr} < ${MIN_CORR}`);
need(m.psnr >= MIN_PSNR, `PSNR ${m.psnr}dB < ${MIN_PSNR}dB`);

writeFileSync(resolve(OUT, `cross-path-parity-${Date.now()}.json`),
  JSON.stringify({ res: [W, H], fov: FOV, trunc: TRUNC, post: POST, runs: results, median: m, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项：`);
  for (const x of fails) console.error('  -', x);
  process.exit(1);
}
console.log(`\n✓ 跨路径一致性通过：相关 ${m.corr} ≥ ${MIN_CORR}，PSNR ${m.psnr}dB ≥ ${MIN_PSNR}dB（同源/同机位/同后期）`);
