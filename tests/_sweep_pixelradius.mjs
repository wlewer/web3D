/**
 * 编辑器画质参数扫描（2026-10-28）
 *
 * 已证事实：
 *   1) 源数据含极端大 splat（scales codebook 顶到 ln=6.21 ⇒ 尺度 500 单位，
 *      而全场景包围盒仅 ~15 单位）⇒ 屏幕上表现为横贯画面的白色光条/针状物。
 *   2) maxPixelRadius 512→32 单档实测：梯度清晰度 +9.7%、亮度 −3.8%、白条基本消失。
 *   3) maxStdDev √8→√3 单档实测：梯度清晰度 +15.2%、过曝像素占比 8.58%→7.88%。
 *
 * 本探针要回答的问题：maxPixelRadius 该定多少才既去掉白条、又不在**近景**打出洞
 * （半径夹得过小 = 近处大 splat 被裁 ⇒ 表面出现空隙）。故远/近两景都采，
 * 每档前复位基线（不复位则互相污染，第一轮已踩过）。
 *
 * 用法：node tests/_sweep_pixelradius.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-radius';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

// 无头环境默认不保留绘制缓冲 ⇒ 截图必黑。必须在 getContext 之前包一层。
await page.addInitScript(() => {
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl2' || type === 'webgl') {
      return orig.call(this, type, Object.assign({}, attrs, { preserveDrawingBuffer: true }));
    }
    return orig.call(this, type, attrs);
  };
});

const t0 = Date.now();
const el = (n) => `${n}ms`;
// 登录墙是**客户端路由在 domcontentloaded 之后**才跳的：不等一下就查按钮，必然查不到
// ⇒ 白等满轮询、__editorSpark 为 undefined（第一轮就是这么废的）。
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(500);
    if (!page.url().includes('/admin/login')) break;
  }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
// 终态判据：真高斯渐现完成（不是「加载成功」日志，后者早于泼溅上屏）
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
const doneAt = Date.now() - t0;
console.log('READY in', el(doneAt));
if (!(await page.evaluate(() => !!window.__editorSpark))) {
  throw new Error('编辑器 SparkRenderer 未就绪（模型未加载完成），本轮数据无效');
}

const canvas = page.locator('canvas').first();

const getBase = () => page.evaluate(() => {
  const s = window.__editorSpark;
  const g = (k) => (s.uniforms[k] ? s.uniforms[k].value : s[k]);
  return {
    maxStdDev: g('maxStdDev'), minAlpha: g('minAlpha'), blurAmount: g('blurAmount'),
    preBlurAmount: g('preBlurAmount'), falloff: g('falloff'),
    maxPixelRadius: g('maxPixelRadius'), lodRenderScale: g('lodRenderScale'),
    enableLod: g('enableLod'),
  };
});
const base = await getBase();
console.log('BASE=', JSON.stringify(base));

const setU = (patch) => page.evaluate((p) => {
  const s = window.__editorSpark;
  for (const [k, v] of Object.entries(p)) {
    if (s.uniforms[k]) s.uniforms[k].value = v;
    if (k in s) s[k] = v;
  }
  s.requestUpdate?.();
}, patch);

const applyVariant = async (patch) => {
  await setU({
    maxStdDev: base.maxStdDev, minAlpha: base.minAlpha, blurAmount: base.blurAmount,
    preBlurAmount: base.preBlurAmount, falloff: base.falloff,
    maxPixelRadius: base.maxPixelRadius, lodRenderScale: base.lodRenderScale,
    enableLod: base.enableLod, ...patch,
  });
  await page.waitForTimeout(1400);
};

/** 清晰度 / 过曝 指标：Sobel 梯度均值 + luma>200 像素占比与亮度份额 */
const measure = () => page.evaluate(async () => {
  const c = document.querySelector('canvas');
  const off = document.createElement('canvas');
  off.width = c.width; off.height = c.height;
  const ctx = off.getContext('2d');
  ctx.drawImage(c, 0, 0);
  const { width: w, height: h, data: d } = ctx.getImageData(0, 0, off.width, off.height);
  const luma = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0, p = 0; i < d.length; i += 4, p += 1) {
    const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    luma[p] = l; sum += l;
  }
  let bright = 0; let brightLuma = 0;
  for (let p = 0; p < luma.length; p += 1) {
    if (luma[p] > 200) { bright += 1; brightLuma += luma[p]; }
  }
  let grad = 0; let cnt = 0;
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const dx = luma[i - 1] - luma[i + 1];
      const dy = luma[i - w] - luma[i + w];
      grad += Math.sqrt(dx * dx + dy * dy); cnt += 1;
    }
  }
  return {
    px: w * h,
    luma: +(sum / luma.length).toFixed(3),
    gradSharp: +(grad / cnt).toFixed(3),
    brightRatio: +(bright / luma.length).toFixed(5),
    tailShare: +(brightLuma / sum).toFixed(5),
  };
});

/** 用滚轮把相机推近（编辑器 orbit 的 zoom 是绕目标点缩放，不需要知道内部实现） */
const zoomTo = async (clicks) => {
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < Math.abs(clicks); i += 1) {
    await page.mouse.wheel(0, clicks > 0 ? -120 : 120);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(2500);
};

const shot = async (name) => {
  try { await canvas.screenshot({ path: `${OUT}/${name}.png`, timeout: 15000 }); }
  catch (e) { console.log('shot FAIL', name, String(e.message).split('\n')[0]); }
};

const variants = [
  ['baseline', {}],
  ['r128', { maxPixelRadius: 128 }],
  ['r64', { maxPixelRadius: 64 }],
  ['r32', { maxPixelRadius: 32 }],
  ['r16', { maxPixelRadius: 16 }],
  ['r32_std3', { maxPixelRadius: 32, maxStdDev: Math.sqrt(3) }],
  ['r64_std5', { maxPixelRadius: 64, maxStdDev: Math.sqrt(5) }],
  ['restore', { maxPixelRadius: base.maxPixelRadius }],
];

const report = { doneAt, base, far: {}, near: {} };
for (const [name, patch] of variants) {
  await applyVariant(patch);
  report.far[name] = await measure();
  await shot(`far_${name}`);
  console.log('FAR ', name.padEnd(12), JSON.stringify(report.far[name]));
}

await zoomTo(-14);
for (const [name, patch] of variants) {
  await applyVariant(patch);
  report.near[name] = await measure();
  await shot(`near_${name}`);
  console.log('NEAR', name.padEnd(12), JSON.stringify(report.near[name]));
}

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await browser.close();
console.log('WROTE', `${OUT}/report.json`);
