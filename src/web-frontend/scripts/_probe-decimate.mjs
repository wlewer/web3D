#!/usr/bin/env node
/**
 * 临时取证：**资产侧减量** 能否成为"最有效果"的路线？
 * ---------------------------------------------------------------------------
 * 背景：桌面 6× 降频实测已证明——单模型（868k 高斯）上"节流/锥/剔除"拿不到 p90 改善，
 * 唯一能砍 N 的 LoD 画质崩（SSIM 0.53）。于是验证第三条路：**离线抽稀（uniform decimate 40%）**。
 *
 * 测三件事：
 *   ① 画质：同一机位下 dec40 相对 full 的 SSIM（用 full 的相机参数锁定机位）
 *   ② 成本：6× CPU 降频下的 frame p90 / 排序带宽 / activeSplats
 *   ③ 结论：若 SSIM ≥0.97 且 p90 明显下降 ⇒ 这是手机上最直接见效的路线
 *
 * 用法：node scripts/_probe-decimate.mjs [--cpu=6]
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CPU = Number((process.argv.find((a) => a.startsWith('--cpu=')) || '--cpu=6').split('=')[1]) || 6;

function ssimGray(a, b) {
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
          sa += a.gray[i]; sb += b.gray[i];
          saa += a.gray[i] ** 2; sbb += b.gray[i] ** 2; sab += a.gray[i] * b.gray[i];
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
const cdp = await page.context().newCDPSession(page);
if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push(String(e)));

async function visit(query, measureMs = 0) {
  await page.goto(`${BASE}/vr-lab?${query}`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 240_000 });
  await sleep(1200);
  await page.evaluate(() => window.__vrLab?.setOrbit?.(false));
  await sleep(300);
  const snap = await page.evaluate(() => window.__vrLab.snapshot(64, 36));
  const info = await page.evaluate(() => window.__vrLab.cameraInfo());
  const splats = await page.evaluate(() =>
    (window.__vrLab.meshes ?? []).reduce((n, m) => n + (m?.packedSplats?.numSplats ?? 0), 0));
  let perf = null;
  if (measureMs) {
    await page.evaluate(() => { window.__vrLab.setOrbit(true); window.__vrReset?.(); });
    await sleep(measureMs);
    perf = await page.evaluate(() => window.__vrSummary());
  }
  return { snap, info, splats, perf };
}

// ① full：取相机参数 + 6× 降频成本
const full = await visit('model=/vrlab-assets/pusa-full.spz&vr=1&lod=0&orbit=1', 5000);
const poseStr = [...full.info.position, ...full.info.target].join(',');
console.log(`full：高斯 ${full.splats} · p90 ${full.perf?.frame.p90}ms · bandwidth ${full.perf?.sortBandwidthMBps}MB/s`);

// ② dec40：锁同一机位
const dec = await visit(`model=/vrlab-assets/pusa-dec40.spz&vr=1&lod=0&orbit=1&pose=${encodeURIComponent(poseStr)}&fov=${full.info.fov}`, 5000);
const ssim = ssimGray(full.snap, dec.snap);
console.log(`dec40：高斯 ${dec.splats} · p90 ${dec.perf?.frame.p90}ms · bandwidth ${dec.perf?.sortBandwidthMBps}MB/s · SSIM(vs full) = ${ssim}`);

await browser.close();
const report = { cpu: CPU, full: { splats: full.splats, perf: full.perf }, dec: { splats: dec.splats, perf: dec.perf }, ssim, errs };
writeFileSync(resolve(OUT, `decimate-${Date.now()}.json`), JSON.stringify(report, null, 2));

console.log('\n=== 结论 ===');
console.log(`画质点减少：${full.splats} → ${dec.splats}（${(dec.splats / full.splats * 100).toFixed(0)}%）｜SSIM ${ssim}`);
console.log(`帧时间 p90：${full.perf?.frame.p90} → ${dec.perf?.frame.p90} ms（${(((dec.perf?.frame.p90 ?? 0) / (full.perf?.frame.p90 || 1) - 1) * 100).toFixed(0)}%）`);
console.log(`排序带宽：${full.perf?.sortBandwidthMBps} → ${dec.perf?.sortBandwidthMBps} MB/s`);
if (errs.length) console.log('errors:', errs.slice(0, 2));

