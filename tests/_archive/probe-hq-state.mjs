import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const p = await b.newPage({ viewport: { width: 1200, height: 720 } });
await p.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F70d702d0-hq%2Flod-meta.json&noui=1&wb=1', { waitUntil: 'domcontentloaded' });
let last = null;
for (let i = 0; i < 120; i++) {
  last = await p.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: +f.progress.toFixed(3), count: f.count, pend: f.pendingNow } : null; });
  if (last && last.count > 0 && last.p >= 1 && (last.pend || 0) === 0) break;
  await p.waitForTimeout(1000);
}
console.log('HQ 终态:', JSON.stringify(last));
// meta 引用 vs 磁盘 + 各级 count
const meta = await p.evaluate(async () => {
  const r = await fetch('/static-models/supersplat/70d702d0-hq/lod-meta.json');
  const j = await r.json();
  return { count: j.count, levels: j.numLevels, filenames: (j.filenames || []).length, chunkExtent: j.chunkExtent, chunkGaussians: j.chunkGaussians };
});
console.log('HQ meta:', JSON.stringify(meta));
await b.close();
