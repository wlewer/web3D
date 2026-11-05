#!/usr/bin/env node
/**
 * 压缩格式保真度对比：v2（f32 原始）vs v3（32B/高斯量化）
 * ---------------------------------------------------------------------------
 * 同一渲染器、同一机位、同一资产，只换 bundle 格式：
 *   - 记录文件体积、载入耗时（fetch+decode）
 *   - 截 canvas，算 PSNR / SSIM（≥40dB 通常视为量化不可见；≥30dB 肉眼难辨）
 *
 * 用法：HEADFUL=1 node scripts/compare-bundle-formats.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HEADFUL = process.env.HEADFUL === '1';

const CAM = 'cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75&dpr=1';
const SELF = process.env.SELF === '1';
const CASES = SELF
  ? [
      { label: 'v2a', url: '/vrlab-assets/euro-living/webgpu-bundle.bin', desc: 'f32 原始(对照A)' },
      { label: 'v2b', url: '/vrlab-assets/euro-living/webgpu-bundle.bin', desc: 'f32 原始(对照B)' },
    ]
  : [
      { label: 'v2', url: '/vrlab-assets/euro-living/webgpu-bundle.bin', desc: 'f32 原始 92B' },
      { label: 'v3', url: '/vrlab-assets/euro-living/v3-test.bin', desc: '量化 33B/高斯' },
    ];

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

const got = [];
for (const c of CASES) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
  const t0 = Date.now();
  await page.goto(`${BASE}/gpu-lab?bundle=${encodeURIComponent(c.url)}&${CAM}&t=${Date.now()}`,
    { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
  const readyMs = Date.now() - t0;
  await sleep(9000);
  const info = await page.evaluate(async () => {
    const d = window.__splatDemo;
    const f1 = d.frames, t1 = performance.now();
    await new Promise((r) => setTimeout(r, 1500));
    const f2 = d.frames, t2 = performance.now();
    return { fps: +((f2 - f1) / ((t2 - t1) / 1000)).toFixed(1), splats: d.splats, px: await window.__splatCountPixels(4) };
  });
  const file = resolve(OUT, `fmt-${c.label}-${Date.now()}.png`);
  await page.locator('canvas').first().screenshot({ path: file, timeout: 30_000 });
  await page.close();
  const bytes = statSync(resolve('public', c.url.replace(/^\//, ''))).size;
  got.push({ ...c, file, readyMs, info, bytes, Bps: +(bytes / (info.splats || 1)).toFixed(1) });
}

const m = await (async () => {
  const p = await browser.newPage();
  const r = await p.evaluate(async ({ a, b }) => {
    const load = (u) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = u; });
    const grab = async (u) => {
      const img = await load(u);
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, c.width, c.height);
    };
    const A = await grab(a); const B = await grab(b);
    const W = A.width, H = A.height;
    const gray = (d) => { const o = new Float32Array(W * H); for (let i = 0; i < W * H; i++) o[i] = (d.data[i*4]*0.299 + d.data[i*4+1]*0.587 + d.data[i*4+2]*0.114) / 255; return o; };
    const ga = gray(A), gb = gray(B);
    let mse = 0; for (let i = 0; i < ga.length; i++) { const d = (ga[i]-gb[i])*255; mse += d*d; }
    mse /= ga.length;
    const psnrRaw = mse > 1e-12 ? +(10*Math.log10((255*255)/mse)).toFixed(2) : 99;
    // 位移对齐：在 ±2 像素内搜索使 MSE 最小的平移（消除画布尺寸/亚像素造成的整体位移）
    let best = mse, bestShift = [0, 0];
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        let e = 0, cnt2 = 0;
        for (let y = Math.max(0, dy); y < H + Math.min(0, dy); y += 1) {
          for (let x = Math.max(0, dx); x < W + Math.min(0, dx); x += 1) {
            const d = (ga[y*W+x] - gb[(y-dy)*W + (x-dx)]) * 255; e += d*d; cnt2 += 1;
          }
        }
        e /= Math.max(1, cnt2);
        if (e < best) { best = e; bestShift = [dx, dy]; }
      }
    }
    const psnr = best > 1e-12 ? +(10*Math.log10((255*255)/best)).toFixed(2) : 99;
    const win = 8, C1 = 1e-4, C2 = 9e-4;
    let acc = 0, cnt = 0;
    for (let y0 = 0; y0 + win <= H; y0 += win) for (let x0 = 0; x0 + win <= W; x0 += win) {
      let ma = 0, mb = 0;
      for (let y = y0; y < y0+win; y++) for (let x = x0; x < x0+win; x++) { ma += ga[y*W+x]; mb += gb[y*W+x]; }
      const k = win*win; ma /= k; mb /= k;
      let va = 0, vb = 0, cov = 0;
      for (let y = y0; y < y0+win; y++) for (let x = x0; x < x0+win; x++) {
        const da = ga[y*W+x]-ma, db = gb[y*W+x]-mb; va += da*da; vb += db*db; cov += da*db;
      }
      va /= k; vb /= k; cov /= k;
      acc += ((2*ma*mb + C1)*(2*cov + C2)) / ((ma*ma + mb*mb + C1)*(va + vb + C2)); cnt++;
    }
    let la = 0, lb = 0; for (let i = 0; i < ga.length; i++) { la += ga[i]; lb += gb[i]; }
    return { psnr, psnrRaw, shift: bestShift, ssim: +(acc/cnt).toFixed(4), lumaV2: +(la/ga.length).toFixed(4), lumaV3: +(lb/gb.length).toFixed(4) };
  }, { a: 'data:image/png;base64,' + readFileSync(got[0].file).toString('base64'), b: 'data:image/png;base64,' + readFileSync(got[1].file).toString('base64') });
  await p.close();
  return r;
})();
await browser.close();

for (const g of got) {
  console.log(`${g.label} ${g.desc.padEnd(12)} ${(g.bytes / 1048576).toFixed(1)}MB (${g.Bps}B/高斯) · 载入 ${g.readyMs}ms · fps ${g.info.fps} · 亮度 ${g.info.px.meanLuma}`);
}
console.log(`\n保真度：PSNR(原始) ${m.psnrRaw} dB · PSNR(位移对齐) ${m.psnr} dB（位移 ${JSON.stringify(m.shift)}）· SSIM ${m.ssim} · 亮度 ${m.lumaV2} → ${m.lumaV3}`);
console.log('判据：≥40dB 量化不可见；≥30dB 肉眼难辨；<25dB 可见差异');
writeFileSync(resolve(OUT, `fmt-${Date.now()}.json`), JSON.stringify({ got, m }, null, 2));
