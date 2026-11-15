/**
 * scene-composer 编辑器画质取证探针（2026-10-28）
 *
 * 目的：用「同帧内控制变量」定位底模白条纹/发糊的真凶，而不是靠猜。
 * 做法：加载完成 → 逐个改 SparkRenderer live uniform → 每次截图 + 算清晰度/亮斑指标。
 *      每个候选都带「还原基线」做阴性对照（改回原值指标必须回到基线，否则指标不可信）。
 *
 * 用法：node tests/_diag_composer_quality.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-quality';
fs.mkdirSync(OUT, { recursive: true });

const t0 = Date.now();
const stamp = () => `+${((Date.now() - t0) / 1000).toFixed(2)}s`;

const browser = await chromium.launch({
  args: [
    '--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox',
  ],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });

// ★ 取证铁律（#195）：读 WebGL 画布像素必须在加载前包装 getContext 强制 preserveDrawingBuffer
await page.addInitScript(() => {
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl2' || type === 'webgl') {
      return orig.call(this, type, Object.assign({}, attrs, { preserveDrawingBuffer: true }));
    }
    return orig.call(this, type, attrs);
  };
});

const sogsLog = [];
page.on('console', (m) => {
  const t = m.text();
  if (/SogsSplat|ModelLoader|写实|渐现|真高斯|骨架/.test(t)) sogsLog.push(`${stamp()} ${t.slice(0, 160)}`);
});

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(2500);
const quick = page.getByRole('button', { name: /快速登录/ });
if (await quick.count()) {
  await quick.first().click();
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(500);
    if (!page.url().includes('/admin/login')) break;
  }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}

// ── 等终态：日志出现「真高斯渐现完成」或超时 180s ──
const loadStart = Date.now();
let doneAt = null;
for (let i = 0; i < 360; i++) {
  if (sogsLog.some((l) => /真高斯渐现完成/.test(l))) { doneAt = Date.now() - loadStart; break; }
  await page.waitForTimeout(500);
}
console.log('LOAD_DONE_MS=', doneAt);

const canvas = page.locator('canvas').first();
await canvas.waitFor({ timeout: 30000 });

/** 画布区域截图 + 指标（灰度 Sobel 梯度均值=清晰度；>250 亮像素占比=白条纹强度） */
const measure = async (name) => {
  const buf = await canvas.screenshot({ path: `${OUT}/${name}.png`, timeout: 20000 });
  const stats = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const { data, width: w, height: h } = ctx.getImageData(0, 0, img.width, img.height);
    const g = new Float32Array(w * h);
    let bright = 0, brightLuma = 0, sum = 0;
    for (let i = 0; i < w * h; i++) {
      const r = data[i * 4], gg = data[i * 4 + 1], bb = data[i * 4 + 2];
      const l = 0.299 * r + 0.587 * gg + 0.114 * bb;
      sum += l;
      // 「白条纹」= 少数极亮像素（高斯远尾被画出来）：亮像素占比 + 它们贡献的亮度份额
      if (l > 200) { bright++; brightLuma += l; }
      g[i] = l;
    }
    let grad = 0, n = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const dx = g[i - 1] - g[i + 1];
        const dy = g[i - w] - g[i + w];
        grad += Math.sqrt(dx * dx + dy * dy); n++;
      }
    }
    return {
      px: w * h,
      luma: +(sum / (w * h)).toFixed(2),
      gradSharp: +(grad / n).toFixed(3),
      brightRatio: +(bright / (w * h)).toFixed(5),
      tailShare: +(brightLuma / Math.max(1, sum)).toFixed(5),
    };
  }, buf.toString('base64'));
  console.log(name.padEnd(24), 'sharp=' + String(stats.gradSharp).padEnd(8),
    'bright=' + String(stats.brightRatio).padEnd(9), 'tail=' + String(stats.tailShare).padEnd(9),
    'luma=' + stats.luma);
  return stats;
};

// 读 live uniform 原值，便于还原
const base = await page.evaluate(() => {
  const s = window.__editorSpark;
  const u = s.uniforms;
  const get = (k) => (u[k] ? u[k].value : null);
  return {
    maxStdDev: get('maxStdDev'), minAlpha: get('minAlpha'), blurAmount: get('blurAmount'),
    preBlurAmount: get('preBlurAmount'), falloff: get('falloff'), maxPixelRadius: get('maxPixelRadius'),
    lodRenderScale: s.lodRenderScale, lodSplatCount: s.lodSplatCount, enableLod: s.enableLod,
  };
});
console.log('BASE_UNIFORMS=', JSON.stringify(base));

const setU = (patch) => page.evaluate((p) => {
  const s = window.__editorSpark;
  for (const [k, v] of Object.entries(p)) {
    if (s.uniforms[k]) s.uniforms[k].value = v;
    if (k in s) s[k] = v;
  }
  s.requestUpdate?.();
}, patch);

/** 回到基线再叠本档补丁：不重置则各档互相污染，读数不可信（第一轮就踩了） */
const applyVariant = async (patch) => {
  await setU({
    maxStdDev: base.maxStdDev, minAlpha: base.minAlpha, blurAmount: base.blurAmount,
    preBlurAmount: base.preBlurAmount, falloff: base.falloff, maxPixelRadius: base.maxPixelRadius,
    lodRenderScale: base.lodRenderScale, enableLod: base.enableLod,
    ...patch,
  });
};

const results = {};
const variants = [
  ['baseline', {}],
  ['maxStdDev_sqrt5', { maxStdDev: Math.sqrt(5) }],
  ['maxStdDev_sqrt3', { maxStdDev: Math.sqrt(3) }],
  ['blur_0.3', { blurAmount: 0.3 }],
  ['blur_0.3_and_std5', { blurAmount: 0.3, maxStdDev: Math.sqrt(5) }],
  ['minAlpha_0.02', { minAlpha: 0.02 }],
  ['maxPixelRadius_32', { maxPixelRadius: 32 }],
  ['falloff_0.6', { falloff: 0.6 }],
  ['lodRenderScale_2', { lodRenderScale: 2 }],
  ['enableLod_false', { enableLod: false }],
  ['std5_minAlpha02', { maxStdDev: Math.sqrt(5), minAlpha: 0.02 }],
  // 阴性对照：完全还原基线，指标必须回到 baseline
  ['restore_baseline', {}],
];
for (const [name, patch] of variants) {
  await applyVariant(patch);
  await page.waitForTimeout(1400);
  results[name] = await measure(name);
}

// ── FPS：静置 3s 计帧 ──
const fps = await page.evaluate(() => new Promise((res) => {
  let n = 0; const s = performance.now();
  const tick = () => { n++; if (performance.now() - s < 3000) requestAnimationFrame(tick); else res(+(n / 3).toFixed(1)); };
  requestAnimationFrame(tick);
}));

// ── 近景：滚轮推近后再测一次基线（远景看不出细节） ──
const box = await canvas.boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(120); }
await page.waitForTimeout(2000);
results.near_baseline = await measure('near_baseline');
await applyVariant({ maxStdDev: Math.sqrt(5) });
await page.waitForTimeout(1500);
results.near_std5 = await measure('near_std5');
await applyVariant({ maxStdDev: Math.sqrt(3) });
await page.waitForTimeout(1500);
results.near_std3 = await measure('near_std3');
await applyVariant({ maxStdDev: Math.sqrt(5), minAlpha: 0.02 });
await page.waitForTimeout(1500);
results.near_std5_minAlpha = await measure('near_std5_minAlpha');
await applyVariant({});
await page.waitForTimeout(1500);
results.near_restore = await measure('near_restore');

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ doneAt, base, fps, results, sogsLog }, null, 2));
console.log('FPS=', fps);
console.log('SOGS_TIMELINE:');
sogsLog.forEach((l) => console.log('  ' + l));
await browser.close();
