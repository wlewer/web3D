#!/usr/bin/env node
/**
 * 受控画质-性能对比：同一渲染器（WebGPU 路径）下 "参考画质" vs "快速档"
 * ---------------------------------------------------------------------------
 * 为什么需要：与 Spark 对比会混入两台渲染器不同的色彩/色调映射差异（PSNR 只有 ~15dB，
 * 不能说明我们画质差多少）。要回答"我们的画质到底什么水平"，必须做**受控实验**：
 *   A. 参考画质：trunc=3.0（完整高斯）+ dpr=2（超采样）
 *   B. 快速档  ：trunc=1.6（默认）+ dpr=1
 * 同一机位、同一资产，用 PSNR / SSIM 量化"为了性能牺牲了多少画质"。
 * 国际通用判据：PSNR ≥30dB / SSIM ≥0.90 通常视为"肉眼难辨"。
 *
 * 用法：HEADFUL=1 node scripts/compare-gpu-quality.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { measureFps } from './lib/fps.mjs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HEADFUL = process.env.HEADFUL === '1';

const MF = '/vrlab-tiles/euro-living/webgpu-tiles.json';
const CAM = 'cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75';
const VARIANTS = [
  { label: 'ref', q: '&trunc=3.0&dpr=2&gpuprof=1', desc: '参考画质 trunc=3σ + dpr=2' },
  { label: 'fast', q: '&trunc=1.6&dpr=1&gpuprof=1', desc: '快速档 trunc=1.6σ + dpr=1' },
];

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

const shots = [];
for (const v of VARIANTS) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
  await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&${CAM}${v.q}&t=${Date.now()}`,
    { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
  await sleep(14_000);
  // 先测帧率（探针自身会短暂阻塞）
  const fpsM = await measureFps(page, { windows: 5, ms: 1500 });
  const fps = fpsM.best;
  const prof = await page.evaluate(() => window.__splatProf?.() ?? null);
  void fpsM;
  const file = resolve(OUT, `gq-${v.label}-${Date.now()}.png`);
  await page.locator('canvas').first().screenshot({ path: file, timeout: 30_000 });
  shots.push({ ...v, file, fps, prof });
  await page.close();
}

// 参考图按快速档尺寸归一后比较（浏览器内解码）
const metrics = await (async () => {
  const p = await browser.newPage();
  const m = await p.evaluate(async ({ a, b }) => {
    const load = (u) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = u; });
    const grab = async (u, w, h) => {
      const img = await load(u);
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, w, h);
      return g.getImageData(0, 0, w, h);
    };
    const imgB = await load(b);
    const W = imgB.width, H = imgB.height;
    const A = await grab(a, W, H);
    const B = await grab(b, W, H);
    const gray = (d) => { const out = new Float32Array(W * H); for (let i = 0; i < W * H; i++) out[i] = (d.data[i*4]*0.299 + d.data[i*4+1]*0.587 + d.data[i*4+2]*0.114) / 255; return out; };
    const ga = gray(A), gb = gray(B);
    let mse = 0; for (let i = 0; i < ga.length; i++) { const d = (ga[i] - gb[i]) * 255; mse += d * d; }
    mse /= ga.length;
    const psnr = mse > 1e-12 ? +(10 * Math.log10((255 * 255) / mse)).toFixed(2) : 99;
    // SSIM 8×8
    const win = 8, C1 = 1e-4, C2 = 9e-4;
    let acc = 0, cnt = 0;
    for (let y0 = 0; y0 + win <= H; y0 += win) for (let x0 = 0; x0 + win <= W; x0 += win) {
      let ma = 0, mb = 0;
      for (let y = y0; y < y0 + win; y++) for (let x = x0; x < x0 + win; x++) { ma += ga[y*W+x]; mb += gb[y*W+x]; }
      const k = win * win; ma /= k; mb /= k;
      let va = 0, vb = 0, cov = 0;
      for (let y = y0; y < y0 + win; y++) for (let x = x0; x < x0 + win; x++) {
        const da = ga[y*W+x]-ma, db = gb[y*W+x]-mb; va += da*da; vb += db*db; cov += da*db;
      }
      va /= k; vb /= k; cov /= k;
      acc += ((2*ma*mb + C1) * (2*cov + C2)) / ((ma*ma + mb*mb + C1) * (va + vb + C2));
      cnt += 1;
    }
    let la = 0, lb = 0; for (let i = 0; i < ga.length; i++) { la += ga[i]; lb += gb[i]; }
    return { psnr, ssim: +(acc / Math.max(1, cnt)).toFixed(4), lumaRef: +(la/ga.length).toFixed(4), lumaFast: +(lb/gb.length).toFixed(4), W, H };
  }, { a: 'data:image/png;base64,' + readFileSync(shots[0].file).toString('base64'), b: 'data:image/png;base64,' + readFileSync(shots[1].file).toString('base64') });
  await p.close();
  return m;
})();
await browser.close();

for (const s of shots) console.log(`${s.label.padEnd(5)} ${s.desc.padEnd(26)} fps(best)=${s.fps}  绘制=${s.prof?.render}ms 总=${s.prof?.total}ms`);
console.log(`\n参考 vs 快速：PSNR ${metrics.psnr} dB · SSIM ${metrics.ssim} · 亮度 ${metrics.lumaRef} / ${metrics.lumaFast}（${metrics.W}×${metrics.H}）`);
console.log('判据参考：PSNR ≥30dB 且 SSIM ≥0.90 视为"肉眼难辨"；20–30dB 属"可见但可接受"；<20dB 明显差异');
writeFileSync(resolve(OUT, `gq-${Date.now()}.json`), JSON.stringify({ shots, metrics }, null, 2));
