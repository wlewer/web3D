import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html';
const LOD = '/static-models/supersplat/70d702d0/lod-meta.json';
const RAW = '/static-models/supersplat/70d702d0/output.ply';

const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });

function decodeRGBA(b64) {
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}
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
  return (sum2 / n) - mean * mean; // 拉普拉斯方差，越高越清晰，对亮度无关
}
function meanLum(rgba, w, h) {
  let s = 0; for (let i = 0; i < w * h; i++) s += 0.299*rgba[i*4]+0.587*rgba[i*4+1]+0.114*rgba[i*4+2];
  return s / (w * h);
}

async function loadAndWait(page, url, isLod) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 60; i++) {
    const st = await page.evaluate(() => {
      const f = window.__wbOctreeFx?.state?.();
      if (f && f.count > 0 && f.progress >= 1 && (f.pendingNow || 0) === 0) return { ok: true, kind: 'lod' };
      // 非 LOD：靠亮度稳定判断
      return { ok: false };
    });
    if (st.ok) return st;
    await page.waitForTimeout(1000);
  }
}
async function waitRaw(page) {
  let prev = -1;
  for (let i = 0; i < 40; i++) {
    const cap = await page.evaluate(() => window.captureFrame ? window.captureFrame({ width: 96, height: 96 }) : null).catch(() => null);
    if (cap && cap.data) {
      const rgba = decodeRGBA(cap.data);
      const m = meanLum(rgba, 96, 96);
      if (m > 4 && Math.abs(m - prev) < 0.5) return true;
      prev = m;
    }
    await page.waitForTimeout(700);
  }
  return false;
}
async function shot(page) {
  const cap = await page.evaluate(() => window.captureFrame({ width: 512, height: 512 }));
  const rgba = decodeRGBA(cap.data);
  return { var: grayLapVar(rgba, 512, 512), lum: meanLum(rgba, 512, 512) };
}

const page = await b.newPage({ viewport: { width: 1200, height: 720 } });

async function zoomUntil(page, targetDist, maxTicks) {
  await page.mouse.move(600, 360);
  await page.mouse.click(600, 360);
  for (let k = 0; k < maxTicks; k++) {
    const d = await page.evaluate(() => window.getCameraState().distance);
    if (d <= targetDist) break;
    await page.mouse.wheel(0, -150); await page.waitForTimeout(120);
  }
  await page.waitForTimeout(1500);
}

for (const zoom of ['default', 'near', 'near-locked', 'near-eq']) {
  const locklod = zoom === 'near-locked' ? '&locklod=1' : '';
  // LOD
  await loadAndWait(page, `${BASE}?content=${encodeURIComponent(LOD)}&noui=1&wb=1&debug=1${locklod}`, true);
  const d0l = await page.evaluate(() => window.getCameraState().distance);
  if (zoom === 'near' || zoom === 'near-locked') await zoomUntil(page, 14, 14);
  if (zoom === 'near-eq') await zoomUntil(page, 13, 20);
  const d1l = await page.evaluate(() => window.getCameraState().distance);
  const lod = await shot(page);
  const st = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: +f.progress.toFixed(2), count: f.count, pend: f.pendingNow } : null; });
  // RAW（同样推近到等距；RAW 仅单层无需 locklod）
  await page.goto(`${BASE}?content=${encodeURIComponent(RAW)}&noui=1&wb=1&debug=1`, { waitUntil: 'domcontentloaded' });
  await waitRaw(page);
  const d0r = await page.evaluate(() => window.getCameraState().distance);
  if (zoom !== 'default') await zoomUntil(page, zoom === 'near-eq' ? 13 : 14, 20);
  const d1r = await page.evaluate(() => window.getCameraState().distance);
  const raw = await shot(page);
  const sameDist = Math.abs(d1l - d1r) < 3;
  console.log(`[${zoom}] LOD d:${d0l.toFixed(1)}->${d1l.toFixed(1)} var=${lod.var.toFixed(1)} lum=${lod.lum.toFixed(1)} | RAW d:${d0r.toFixed(1)}->${d1r.toFixed(1)} var=${raw.var.toFixed(1)} lum=${raw.lum.toFixed(1)} | 清晰度比=${(lod.var/raw.var).toFixed(2)} 灰度比=${(lod.lum/raw.lum).toFixed(2)} ${sameDist?'(等距✓)':'(距差)'}`);
}
await b.close();
