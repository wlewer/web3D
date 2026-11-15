import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 30; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
const r = await page.evaluate(() => {
  const c = getApplication().root.findComponents('gsplat')[0];
  const g = c.gsplat || c; const res = g.resource || g.gsplatData;
  const raw = res.centers;
  const n = raw.length / 3;
  const stride = Math.max(1, Math.floor(n / 500000));
  const pick = [];
  for (let i = 0; i < n; i += stride) pick.push([raw[i*3], raw[i*3+1], raw[i*3+2]]);
  const stat = (idx) => {
    const v = pick.map((p) => p[idx]).sort((a, b) => a - b);
    return { min: v[0], p2: v[Math.floor(v.length*0.02)], med: v[Math.floor(v.length*0.5)], p98: v[Math.floor(v.length*0.98)], max: v[v.length-1] };
  };
  return { x: stat(0), y: stat(1), z: stat(2) };
});
console.log(JSON.stringify(r, null, 1));
await browser.close();
