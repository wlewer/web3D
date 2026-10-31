/**
 * 编辑器画质 A/B 取证（2026-10-29）
 *
 * 用户观感：「模型渲染出来感觉不是最高清状态」。此前只有推断（编辑器 unsharp=0.3
 * vs 展示端 0.6、画布只占 52% 视口），本探针把两条候选原因各自量化成同机位相对差。
 *
 * ★ 指标必须在**固定参考分辨率**上算：布局一变大 drawingBuffer 就变，Sobel 梯度
 *   是「每像素差分」，像素数不同的两组数字直接比 = 假结论。
 *   ⇒ 一律把绘制缓冲 drawImage 缩到基线尺寸（基线 CSS×DPR）再做 Sobel/亮度统计。
 *   这样 A/B 只差「同一块屏幕面积里塞进了多少真实采样」，可比。
 *
 * ★ 出画通道：按需渲染门有 `nowMs - lastRenderAtRef > 1000` 的 fallback1s 兜底
 *   （Base3DViewer.tsx:2183），故改完 uniform 静等 1.6s 必有新帧，
 *   不需要相机扰动去逼渲染（相机一动 pose 就不是同一机位了）。
 *
 * ★ 全部改动可逆并自证还原：sharpen 记基线→还原；布局用注入 style 标签→移除；
 *   机位全程不主动写（只做滚轮近景，测完回原 pos/quat 并断言差值 ~0）。
 *
 * 用法：node tests/_sharpness_ab_probe.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-sharpness';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1680, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

// 无头默认不保留绘制缓冲 ⇒ drawImage(canvas) 取到的是空图。必须在 getContext 之前包一层。
await page.addInitScript(() => {
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl2' || type === 'webgl') {
      return orig.call(this, type, Object.assign({}, attrs, { preserveDrawingBuffer: true }));
    }
    return orig.call(this, type, attrs);
  };
});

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
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
await page.waitForTimeout(6000);   // 机位动画落位 + 排序收尾

if (!(await page.evaluate(() => !!window.__editorSpark))) {
  throw new Error('编辑器 SparkRenderer 未就绪，本轮数据无效');
}

const canvas = page.locator('canvas').first();
const box = await canvas.boundingBox();

/** 环境卡：DPR / 缓冲 / 真实 GPU / 高斯核参数 / 锐化强度 —— 绝对值能不能外推全靠它 */
const envCard = () => page.evaluate(() => {
  const c = document.querySelector('canvas');
  const gl = c.getContext('webgl2') || c.getContext('webgl');
  const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
  let mesh = null;
  const scene = window.__editorSpark?.parent;
  if (scene) scene.traverse((o) => { if (o.numSplats !== undefined && (!mesh || o.numSplats > mesh.numSplats)) mesh = o; });
  const sp = window.__editorSpark;
  const g = (k) => (sp?.uniforms?.[k] ? sp.uniforms[k].value : sp?.[k]);
  return {
    devicePixelRatio: window.devicePixelRatio,
    canvasCss: [c.clientWidth, c.clientHeight],
    drawingBuffer: [c.width, c.height],
    gpu: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : null,
    sharpAmount: window.__editorSharpen ? window.__editorSharpen() : null,
    numSplats: mesh?.numSplats ?? null,
    maxStdDev: g('maxStdDev'), blurAmount: g('blurAmount'), maxPixelRadius: g('maxPixelRadius'),
    minAlpha: g('minAlpha'), maxSortIntervalMs: g('minSortIntervalMs'),
    renderScale: sp?.renderScale ?? null,
  };
});

/** 在固定参考分辨率上算清晰度：refW/refH 全程不变，变的是「喂进去多少真实像素」 */
const measure = (refW, refH) => page.evaluate(async ([rw, rh]) => {
  const c = document.querySelector('canvas');
  const off = document.createElement('canvas');
  off.width = rw; off.height = rh;
  const ctx = off.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(c, 0, 0, rw, rh);
  const { width: w, height: h, data: d } = ctx.getImageData(0, 0, rw, rh);
  const luma = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0, p = 0; i < d.length; i += 4, p += 1) {
    const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    luma[p] = l; sum += l;
  }
  let bright = 0, brightLuma = 0, dark = 0;
  for (let p = 0; p < luma.length; p += 1) {
    if (luma[p] > 200) { bright += 1; brightLuma += luma[p]; }
    if (luma[p] < 8) dark += 1;
  }
  let grad = 0, cnt = 0, grad2 = 0;
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const gx = luma[i - 1] - luma[i + 1];
      const gy = luma[i - w] - luma[i + w];
      const m = Math.sqrt(gx * gx + gy * gy);
      grad += m; grad2 += m * m; cnt += 1;
    }
  }
  return {
    refPixels: w * h,
    luma: +(sum / luma.length).toFixed(3),
    gradSharp: +(grad / cnt).toFixed(3),
    rmsSharp: +Math.sqrt(grad2 / cnt).toFixed(3),
    brightRatio: +(bright / luma.length).toFixed(5),
    voidRatio: +(dark / luma.length).toFixed(5),
  };
}, [refW, refH]);

const pose = () => page.evaluate(() => {
  const c = window.__editorCam;
  return { pos: [c.position.x, c.position.y, c.position.z], quat: [c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w] };
});
const setPose = (p) => page.evaluate((v) => {
  const c = window.__editorCam;
  c.position.set(v.pos[0], v.pos[1], v.pos[2]);
  c.quaternion.set(v.quat[0], v.quat[1], v.quat[2], v.quat[3]);
}, p);

const setSharpen = (v) => page.evaluate((x) => window.__editorSharpen?.(x) ?? null, v);

/** 布局轴：注入样式把左右两栏压到 0，再派发 resize 让 handleResize 真去改 drawingBuffer */
const collapseSideCols = (on) => page.evaluate((flag) => {
  const ID = '__probe_collapse_cols';
  const old = document.getElementById(ID);
  if (old) old.remove();
  if (flag) {
    const st = document.createElement('style');
    st.id = ID;
    st.textContent = '.sc-col--left,.sc-col--right{flex-basis:0px!important;width:0px!important;min-width:0!important;overflow:hidden!important}';
    document.head.appendChild(st);
  }
  window.dispatchEvent(new Event('resize'));
  return !!document.getElementById(ID);
}, on);

const pct = (a, b) => (b ? +(((a - b) / b) * 100).toFixed(2) : null);
const report = { env: null, ref: null, far: {}, near: {}, restore: null };

report.env = await envCard();
console.log('ENV   ', JSON.stringify(report.env));
if (report.env.sharpAmount === null || report.env.sharpAmount === undefined) {
  throw new Error('__editorSharpen 不可用（需 DEV 构建 + 已加载的 composer 页），本轮数据无效');
}
const BASE_SHARP = report.env.sharpAmount;
report.ref = [report.env.drawingBuffer[0], report.env.drawingBuffer[1]];
const [RW, RH] = report.ref;

const runVariant = async (tag, name, sharp, layoutCollapsed) => {
  await collapseSideCols(layoutCollapsed);
  await page.waitForTimeout(900);
  const got = await setSharpen(sharp);
  await page.waitForTimeout(1700);                    // 等过 fallback1s：必有新帧
  const m = await measure(RW, RH);
  const env = await envCard();
  report[tag][name] = { ...m, sharpReadback: got, drawingBuffer: env.drawingBuffer };
  console.log(tag.padEnd(5), name.padEnd(14), JSON.stringify(report[tag][name]));
  try { await canvas.screenshot({ path: `${OUT}/${tag}-${name}.png`, timeout: 20000 }); }
  catch (e) { console.log('shot FAIL', name, String(e.message).split('\n')[0]); }
};

// ── 远景（当前机位）：锐化强度四档 + 布局像素预算两档 ──────────────────────────
const p0 = await pose();
for (const s of [0, BASE_SHARP, 0.6, 1.0]) {
  await runVariant('far', `sharp${String(s)}`, s, false);
}
await setSharpen(BASE_SHARP);
await runVariant('far', 'layoutFull', BASE_SHARP, false);
await runVariant('far', 'layoutWide', BASE_SHARP, true);

// ── 近景（推近后同一机位）：锐化才是「贴脸看糊不糊」的那一侧 ──────────────────
await collapseSideCols(false);
await page.waitForTimeout(900);
await setPose(p0);
await page.waitForTimeout(600);
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
for (let i = 0; i < 14; i += 1) { await page.mouse.wheel(0, -120); await page.waitForTimeout(70); }
await page.waitForTimeout(2600);
for (const s of [0, BASE_SHARP, 0.6]) {
  await runVariant('near', `sharp${String(s)}`, s, false);
}

// ── 还原自证：锐化回基线、布局回原样、机位回到 p0 ────────────────────────────
await setSharpen(BASE_SHARP);
await collapseSideCols(false);
await setPose(p0);
await page.waitForTimeout(1600);
const pEnd = await pose();
const envEnd = await envCard();
const dPos = Math.hypot(...pEnd.pos.map((v, i) => v - p0.pos[i]));
const dQuat = Math.hypot(...pEnd.quat.map((v, i) => v - p0.quat[i]));
report.restore = {
  sharp: envEnd.sharpAmount, sharpBase: BASE_SHARP,
  drawingBuffer: envEnd.drawingBuffer, refReported: report.ref,
  poseDelta: +dPos.toFixed(6), quatDelta: +dQuat.toFixed(6),
  styleTagRemoved: await page.evaluate(() => !document.getElementById('__probe_collapse_cols')),
};
console.log('RESTORE', JSON.stringify(report.restore));

report.delta = {
  far: Object.fromEntries(Object.entries(report.far).map(([k, v]) => [k, {
    gradSharpPct: pct(v.gradSharp, report.far[`sharp${BASE_SHARP}`].gradSharp),
    rmsSharpPct: pct(v.rmsSharp, report.far[`sharp${BASE_SHARP}`].rmsSharp),
  }])),
  near: Object.fromEntries(Object.entries(report.near).map(([k, v]) => [k, {
    gradSharpPct: pct(v.gradSharp, report.near[`sharp${BASE_SHARP}`].gradSharp),
    rmsSharpPct: pct(v.rmsSharp, report.near[`sharp${BASE_SHARP}`].rmsSharp),
  }])),
};
console.log('DELTA ', JSON.stringify(report.delta, null, 2));

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await browser.close();
console.log('WROTE', `${OUT}/report.json`);
