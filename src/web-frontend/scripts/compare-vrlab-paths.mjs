#!/usr/bin/env node
/**
 * 真实入口 A/B 画质对比：/vr-lab（WebGL2 + Spark）vs /vr-lab?gpu=1（WebGPU）
 * ---------------------------------------------------------------------------
 * 用户要求："在真实入口界面里验证画质"。
 * 做法：同一个 `/vr-lab` 入口、同一套瓦片、同一个保存机位，
 *   ① WebGL 路径截图  ② GPU 路径截图
 *   ③ 把两张 PNG 重新载入浏览器解码成像素，做**客观对比**：
 *      - 亮度 / 梯度锐利度 / 非背景覆盖率（各自质量）
 *      - 两图之间的平均绝对差（MAD）与结构一致性（简化的相关系数）
 * 这样"画质好不好"就不靠肉眼，而有可比数字。
 *
 * 用法：HEADFUL=1 node scripts/compare-vrlab-paths.mjs
 */
import { createRequire } from 'node:module';
import { openMaximized, waitStableFps } from './lib/stable.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HEADFUL = process.env.HEADFUL === '1';

const TILES = '/vrlab-tiles/euro-living/tiles-manifest.json';
const POSE = '1.35,1.51,4.59,4.49,1.51,-1.72';
const W = 1100;
const H = 700;

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

async function shot(label, url, waitFn) {
  // 最大化窗口（视口 = 窗口尺寸，不用固定小视口）；面板由下面的 &hud=0 隐藏
const page = await browser.newPage({ viewport: null });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  const withHud = url.includes('hud=') ? url : `${url}&hud=0`; // 隐藏指标/参数面板，避免遮挡画面
await page.goto(withHud, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  const t0 = Date.now();
  try {
    await page.waitForFunction(waitFn, undefined, { timeout: 150_000, polling: 300 });
  } catch { errs.push('WAIT_TIMEOUT'); }
  const ready = Date.now() - t0;
  await sleep(12_000); // 让细化跑完（不在 3~5 秒就下结论）
const fpsInfo = await waitStableFps(page, { winMs: 900, tol: 0.1, maxWaitMs: 30_000 });
console.log(`帧率稳定判定：${fpsInfo.stable ? '已稳定' : '未完全稳定'} · 样本 ${fpsInfo.samples.join('/')} · 中位 ${fpsInfo.fpsMedian}`);
  const file = resolve(OUT, `cmp-${label}-${Date.now()}.png`);
  // 只截渲染画布（不含 UI 面板），两条路径同口径
  try {
    const frame = page.frames().find((f) => f !== page.mainFrame());
    const target = frame ? frame.locator('canvas').first() : page.locator('canvas').first();
    await target.screenshot({ path: file, timeout: 30_000 });
  } catch {
    await page.screenshot({ path: file });
  }
  const info = await page.evaluate(() => {
    const f = document.querySelector('iframe');
    const w = f?.contentWindow ?? window;
    const g = w.__wgStats ?? null;
    return { viaIframe: !!f, splats: w.__splatDemo?.splats ?? null, levelDist: g?.levelDist ?? null, canvases: document.querySelectorAll('canvas').length };
  });
  await page.close();
  return { label, url, file, readyMs: ready, errs, info };
}

const webgl = await shot(
  'webgl',
  `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&pose=${POSE}&vr=1&t=${Date.now()}`,
  () => {
    const l = window.__vrLab;
    return !!l && (l.meshes?.length ?? 0) > 0 && ((l.contentStats?.()?.nonBg ?? 0) > 0.05);
  },
);

const PRESENT = process.env.PRESENT ? `&present=${process.env.PRESENT}` : '';
const SOFT = process.env.SOFT ? `&soft=${process.env.SOFT}` : '';
const LAH = process.env.LAH ? `&lah=${process.env.LAH}` : '';
const LAL = process.env.LAL ? `&lal=${process.env.LAL}` : '';
const TRUNC = (process.env.TRUNC ? `&trunc=${process.env.TRUNC}` : '') + (process.env.AC ? `&ac=${process.env.AC}` : '');
const webgpu = await shot(
  'webgpu',
  `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&pose=${POSE}&vr=1&gpu=1${TRUNC}${PRESENT}${LAH}${LAL}${SOFT}&drs=0&t=${Date.now()}`,
  () => {
    const f = document.querySelector('iframe');
    const w = f?.contentWindow;
    return w?.__splatReady === true;
  },
);

// ── 在浏览器里解码两张 PNG 并做客观对比 ──
const an = await browser.newPage();
const stats = await an.evaluate(async ({ a, b }) => {
  const load = (dataUrl) => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = dataUrl;
  });
  const grab = (img) => {
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    return { g, w: c.width, h: c.height };
  };
  const s1 = grab(await load(a));
  const s2 = grab(await load(b));
  const measure = ({ g, w, h }) => {
    const d = g.getImageData(0, 0, w, h).data;
    let sum = 0, n = 0, grad = 0, nonBg = 0;
    const gray = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const v = (d[o] * 0.299 + d[o + 1] * 0.587 + d[o + 2] * 0.114) / 255;
      gray[y * w + x] = v; sum += v; n += 1;
      if (v > 0.06) nonBg += 1;
      if (x + 1 < w) grad += Math.abs(gray[y * w + x] - ((d[o + 4] * 0.299 + d[o + 5] * 0.587 + d[o + 6] * 0.114) / 255));
      if (y + 1 < h) { const o2 = ((y + 1) * w + x) * 4; grad += Math.abs(v - ((d[o2] * 0.299 + d[o2 + 1] * 0.587 + d[o2 + 2] * 0.114) / 255)); }
    }
    return { luma: sum / n, grad: grad / n, coverage: nonBg / n, gray, w, h };
  };
  const m1 = measure(s1);
  const m2 = measure(s2);
  // 两图差异（尺寸一致时）
  let mad = 0, corrNum = 0, ma = 0, mb = 0;
  const n = Math.min(m1.w * m1.h, m2.w * m2.h);
  for (let i = 0; i < n; i++) { mad += Math.abs(m1.gray[i] - m2.gray[i]); ma += m1.gray[i]; mb += m2.gray[i]; }
  mad /= n; ma /= n; mb /= n;
  let va = 0, vb = 0;
  for (let i = 0; i < n; i++) { va += (m1.gray[i] - ma) ** 2; vb += (m2.gray[i] - mb) ** 2; corrNum += (m1.gray[i] - ma) * (m2.gray[i] - mb); }
  const corr = corrNum / Math.sqrt((va || 1) * (vb || 1));

  // ── 翻转/镜像假设检验（判断两路是否朝向/镜像错位）──
  const psnrOf = (A, B) => { let e = 0; for (let i = 0; i < A.length; i++) { const d = (A[i] - B[i]) * 255; e += d * d; } e /= A.length; return e > 1e-12 ? +(10 * Math.log10((255 * 255) / e)).toFixed(2) : 99; };
  const W2 = Math.min(m1.w, m2.w), H2 = Math.min(m1.h, m2.h);
  const flipH = (A) => { const o = new Float32Array(A.length); for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) o[y * W2 + x] = A[y * W2 + (W2 - 1 - x)]; return o; };
  const flipV = (A) => { const o = new Float32Array(A.length); for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) o[y * W2 + x] = A[(H2 - 1 - y) * W2 + x]; return o; };
  const flips = {
    original: psnrOf(m1.gray, m2.gray),
    flipH: psnrOf(m1.gray, flipH(m2.gray)),
    flipV: psnrOf(m1.gray, flipV(m2.gray)),
    flipHV: psnrOf(m1.gray, flipV(flipH(m2.gray))),
  };

  // ── 色调假设检验：拟合 gb ≈ a·ga + b（最小二乘）后 PSNR ──
  // 若 PSNR 大幅回升 ⇒ 差异主要是"全局亮度/对比/色调"；否则是"结构/光栅化"差异
  let sab = 0, saa = 0;
  for (let i = 0; i < n; i++) { const x = m1.gray[i] - ma, y = m2.gray[i] - mb; sab += x * y; saa += x * x; }
  const aFit = saa > 1e-9 ? sab / saa : 1;
  const bFit = mb - aFit * ma;
  let mseFit = 0;
  for (let i = 0; i < n; i++) { const pred = aFit * m1.gray[i] + bFit; const d = (pred - m2.gray[i]) * 255; mseFit += d * d; }
  mseFit /= n;
  const psnrTone = mseFit > 1e-12 ? +(10 * Math.log10((255 * 255) / mseFit)).toFixed(2) : 99;
  const affine = { a: +aFit.toFixed(3), b: +bFit.toFixed(3), psnrAfterGain: psnrTone };

  // ── PSNR（灰度，0-255 域）──
  let mse = 0;
  for (let i = 0; i < n; i++) { const d = (m1.gray[i] - m2.gray[i]) * 255; mse += d * d; }
  mse /= n;
  const psnr = mse > 1e-12 ? +(10 * Math.log10((255 * 255) / mse)).toFixed(2) : 99;

  // ── SSIM（灰度，8×8 窗口，取均值）──
  const ssimOf = (A, B, w, h, win) => {
    const C1 = (0.01 * 1) ** 2, C2 = (0.03 * 1) ** 2;
    let acc = 0, cnt = 0;
    for (let y0 = 0; y0 + win <= h; y0 += win) {
      for (let x0 = 0; x0 + win <= w; x0 += win) {
        let ma = 0, mb = 0;
        for (let y = y0; y < y0 + win; y++) for (let x = x0; x < x0 + win; x++) { ma += A[y * w + x]; mb += B[y * w + x]; }
        const k = win * win; ma /= k; mb /= k;
        let va2 = 0, vb2 = 0, cov = 0;
        for (let y = y0; y < y0 + win; y++) for (let x = x0; x < x0 + win; x++) {
          const da = A[y * w + x] - ma, db = B[y * w + x] - mb;
          va2 += da * da; vb2 += db * db; cov += da * db;
        }
        va2 /= k; vb2 /= k; cov /= k;
        acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va2 + vb2 + C2));
        cnt += 1;
      }
    }
    return cnt ? acc / cnt : 0;
  };
  const w = Math.min(m1.w, m2.w), h = Math.min(m1.h, m2.h);
  const ssim = +ssimOf(m1.gray, m2.gray, w, h, 8).toFixed(4);

  return {
    webgl: { luma: +m1.luma.toFixed(4), grad: +m1.grad.toFixed(5), coverage: +m1.coverage.toFixed(4) },
    webgpu: { luma: +m2.luma.toFixed(4), grad: +m2.grad.toFixed(5), coverage: +m2.coverage.toFixed(4) },
    mad: +mad.toFixed(4),
    corr: +corr.toFixed(4),
    flips,
    affine,
    psnr,
    ssim,
  };
}, { a: 'data:image/png;base64,' + readFileSync(webgl.file).toString('base64'), b: 'data:image/png;base64,' + readFileSync(webgpu.file).toString('base64') });
await an.close();
await browser.close();

console.log('\n=== 真实入口 /vr-lab 画质 A/B ===');
console.log(`WebGL2+Spark：亮度 ${stats.webgl.luma} · 锐利度 ${stats.webgl.grad} · 覆盖 ${(stats.webgl.coverage * 100).toFixed(1)}% · 就绪 ${webgl.readyMs}ms`);
console.log(`WebGPU 路径  ：亮度 ${stats.webgpu.luma} · 锐利度 ${stats.webgpu.grad} · 覆盖 ${(stats.webgpu.coverage * 100).toFixed(1)}% · 就绪 ${webgpu.readyMs}ms`);
console.log(`翻转检验：${JSON.stringify(stats.flips)}`);
console.log(`色调检验：${JSON.stringify(stats.affine)}（PSNR 若大幅回升 ⇒ 主要是亮度/色调差异）`);
console.log(`一致性：MAD ${stats.mad} · 相关 ${stats.corr} · PSNR ${stats.psnr}dB · SSIM ${stats.ssim}`);
console.log(`截图：${webgl.file}`);
console.log(`      ${webgpu.file}`);
if (webgl.errs.length) console.log('WebGL 侧错误：', webgl.errs.slice(0, 2));
if (webgpu.errs.length) console.log('WebGPU 侧错误：', webgpu.errs.slice(0, 2));
writeFileSync(resolve(OUT, `cmp-${Date.now()}.json`), JSON.stringify({ webgl, webgpu, stats }, null, 2));
