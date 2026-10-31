import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 720 } });
const load = async (content, shot) => {
  await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=' + encodeURIComponent(content) + '&noui=1&wb=1', { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 90; i++) {
    const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, count: f.count } : null; });
    if (s && s.count > 0 && s.p >= 0.99) break;
    await page.waitForTimeout(1000);
  }
  await page.waitForTimeout(4000);
  writeFileSync('tests/out/real-gpu-patterns/' + shot, await page.screenshot());
  console.log(shot, 'saved');
};
await load('http://127.0.0.1:5173/static-models/supersplat/70d702d0/lod-meta.json', 'clarity-orig.png');
await load('http://127.0.0.1:5173/static-models/supersplat/70d702d0-hq/lod-meta.json', 'clarity-hq.png');
await b.close();
