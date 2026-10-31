import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const p = await b.newPage({ viewport: { width: 600, height: 360 } });
await p.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F70d702d0%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 50; i++) {
  const s = await p.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, count: f.count } : null; });
  if (s && s.count > 0) break;
  await p.waitForTimeout(1000);
}
await p.waitForTimeout(3000);
const r = await p.evaluate(async () => {
  try {
    const cap = await window.captureFrame({ width: 512, height: 512 });
    return { ok: !!(cap && cap.data), w: cap?.width, h: cap?.height, kb: cap?.data ? Math.round(cap.data.length / 1024) : 0 };
  } catch (e) { return { ok: false, err: String(e?.message || e).slice(0, 100) }; }
});
console.log('captureFrame:', JSON.stringify(r));
await b.close();
