import { chromium } from 'playwright';
const BASE = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html';
const LOD = '/static-models/supersplat/70d702d0/lod-meta.json';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 720 } });
page.on('console', (m) => { const t = m.text(); if (/m08|pick|fast|fit|wb/i.test(t)) console.log('[console]', t.slice(0, 160)); });
await page.goto(`${BASE}?content=${encodeURIComponent(LOD)}&noui=1&debug=1`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i++) {
  const ok = await page.evaluate(() => typeof window.getCameraState === 'function' && (() => { const f = window.__wbOctreeFx?.state?.(); return !!(f && f.progress >= 1 && (f.pendingNow||0) === 0); })());
  if (ok) break; await page.waitForTimeout(1000);
}
await page.waitForTimeout(2000);
const diag = await page.evaluate(async () => {
  const out = {};
  out.pickAtHasFast = window.__wbPickAt ? window.__wbPickAt.toString().includes('fast') : 'no fn';
  out.sceneBound = !!(window.viewer && window.viewer.sceneBound);
  const c = window.getCameraState();
  out.camBefore = { d: c.distance, pos: c.position };
  // 直接调 fast 拾取看返回
  try {
    const hit = await window.__wbPickAt(700, 320, true);
    out.fastHit = hit ? { p: hit.position, n: !!hit.normal } : null;
  } catch (e) { out.fastHit = 'ERR ' + e.message; }
  return out;
});
console.log(JSON.stringify(diag, null, 1));
await b.close();
