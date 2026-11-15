import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { Buffer } from 'buffer';

// ★ 等框占比探针：判定"发灰/食物没呈现"是 bound 驱动(方案C1) 还是引擎色彩固有暗(方案C2)。
// 关键：用 page.screenshot()（浏览器真实合成，对 WebGPU 流式 LOD 可靠），替代内部 captureFrame（对 LOD 返回空缓冲）。
// 判别：
//   ① 自然自动取景 LOD(d≈82) 与 RAW(d≈48) 本就等屏占比 → 比"内容像素占比"：LOD 小=bound 撑大→食物占比小=发灰/没呈现；
//   ② 同场景比"内容区平均亮度"：若 LOD 内容亮度≈RAW → 无引擎固有暗 → 方案C1(收缩 bound) 即可达标。
//   ③ 用户凑近同距 d≈13 → 因 LOD bound 远大于 RAW，LOD 内容占比骤降、发灰（bound 驱动实证）。

const BASE = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html';
const LOD = '/static-models/supersplat/70d702d0/lod-meta.json';
const RAW = '/static-models/supersplat/70d702d0/output.ply';

const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 720 } });

function grayLapVar(rgba, w, h) {
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * rgba[i*4] + 0.587 * rgba[i*4+1] + 0.114 * rgba[i*4+2];
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const lap = g[i-1] + g[i+1] + g[i-w] + g[i+w] - 4 * g[i];
    sum += lap; sum2 += lap * lap; n++;
  }
  const mean = sum / n;
  return (sum2 / n) - mean * mean;
}
function analyze(buf) {
  const png = PNG.sync.read(buf);
  const { width: w, height: h, data } = png;
  const rgba = data; // RGBA Uint8
  let totLum = 0, cnt = 0, sContent = 0;
  for (let i = 0; i < w * h; i++) {
    const l = 0.299*rgba[i*4] + 0.587*rgba[i*4+1] + 0.114*rgba[i*4+2];
    totLum += l;
    if (l > 14) { cnt++; sContent += l; } // 内容像素阈值，过滤近黑背景/远空旷
  }
  const n = w * h;
  return {
    var: grayLapVar(rgba, w, h),
    lum: totLum / n,
    frac: cnt / n,
    contentLum: cnt ? sContent / cnt : 0,
  };
}

async function loadLod() {
  await page.goto(`${BASE}?content=${encodeURIComponent(LOD)}&noui=1&wb=1&debug=1`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 60; i++) {
    const ok = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return !!(f && f.count > 0 && f.progress >= 1 && (f.pendingNow||0) === 0); });
    if (ok) return;
    await page.waitForTimeout(1000);
  }
}
async function loadRaw() {
  await page.goto(`${BASE}?content=${encodeURIComponent(RAW)}&noui=1&wb=1&debug=1`, { waitUntil: 'domcontentloaded' });
  let prev = -1;
  for (let i = 0; i < 40; i++) {
    const cap = await page.screenshot({ type: 'png' }).catch(() => null);
    if (cap) { const m = analyze(cap).lum; if (m > 4 && Math.abs(m - prev) < 0.5) return; prev = m; }
    await page.waitForTimeout(700);
  }
}
async function zoomTo(targetDist, maxTicks = 30) {
  await page.mouse.move(600, 360);
  await page.mouse.click(600, 360);
  for (let k = 0; k < maxTicks; k++) {
    const d = await page.evaluate(() => window.getCameraState().distance);
    if (d <= targetDist) break;
    await page.mouse.wheel(0, -150); await page.waitForTimeout(120);
  }
  await page.waitForTimeout(1800);
}
const dist = () => page.evaluate(() => window.getCameraState().distance);
const shot = async () => analyze(await page.screenshot({ type: 'png' }));

for (const mode of ['auto', 'zoom13']) {
  await loadLod();
  const d0l = await dist();
  if (mode === 'zoom13') await zoomTo(13);
  const d1l = await dist();
  const lod = await shot();
  const st = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p:+f.progress.toFixed(2), count:f.count, pend:f.pendingNow } : null; });
  await loadRaw();
  const d0r = await dist();
  if (mode === 'zoom13') await zoomTo(13);
  const d1r = await dist();
  const raw = await shot();
  const tag = mode === 'auto' ? '自然自动取景(等屏占比)' : '用户凑近同距 d=13';
  console.log(`[${tag}]`);
  console.log(`  LOD d:${d1l.toFixed(1)} var=${lod.var.toFixed(1)} 全图lum=${lod.lum.toFixed(1)} 内容占比=${(lod.frac*100).toFixed(1)}% 内容lum=${lod.contentLum.toFixed(1)} state=${JSON.stringify(st)}`);
  console.log(`  RAW d:${d1r.toFixed(1)} var=${raw.var.toFixed(1)} 全图lum=${raw.lum.toFixed(1)} 内容占比=${(raw.frac*100).toFixed(1)}% 内容lum=${raw.contentLum.toFixed(1)}`);
  console.log(`  → 亮度比(LOD/RAW) 全图=${(lod.lum/raw.lum).toFixed(2)} 内容=${(lod.contentLum/raw.contentLum).toFixed(2)} | 内容占比比=${(lod.frac/raw.frac).toFixed(2)}`);
}
await b.close();
