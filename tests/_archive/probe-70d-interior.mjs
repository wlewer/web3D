import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const p = await b.newPage({ viewport: { width: 1200, height: 740 } });
const cam = encodeURIComponent(JSON.stringify({ position: [20, -40, 55], angles: [-12, 170, 0], distance: 2, fov: 60 }));
await p.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F70d702d0%2Flod-meta.json&noui=1&camera=' + cam, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 60; i++) {
  const s = await p.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, count: f.count } : null; });
  if (s && s.p >= 0.99 && s.count > 0) break;
  await p.waitForTimeout(1000);
}
await p.waitForTimeout(5000);
writeFileSync('tests/out/real-gpu-patterns/70d-interior.png', await p.screenshot());
console.log('saved');
await b.close();
