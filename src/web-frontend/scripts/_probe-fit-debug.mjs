import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
page.on('console', (m) => { const t = m.text(); if (/wb:fit/.test(t)) console.log('  [log]', t.slice(0, 160)); });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 30; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
const dbg = await page.evaluate(() => {
  const out = { fit: window.__wbFit };
  try {
    const app = getApplication();
    const comps = app.root.findComponents('gsplat') || [];
    out.comps = comps.length;
    const c = comps[0] ? (comps[0].gsplat || comps[0]) : null;
    const res = c ? (c.resource || c.gsplatData || null) : null;
    out.hasRes = !!res;
    out.centersLen = res && res.centers ? res.centers.length : null;
    out.count = window.__wbReveal.state().count;
    out.frames = window.__wbReveal.state().frames;
    out.needLen = out.count * 3;
  } catch (e) { out.err = e.message; }
  return out;
});
console.log(JSON.stringify(dbg, null, 1));
// 手动触发一次 tryFit 看报错
await page.evaluate(() => { try { window.__wbFit.tryFit(); } catch (e) { console.log('[manual]', e.message); } });
await sleep(1500);
console.log('after manual:', JSON.stringify(await page.evaluate(() => window.__wbFit)));
await browser.close();
