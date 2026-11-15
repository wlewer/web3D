import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 30; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
const steps = await page.evaluate(() => {
  const out = [];
  const step = (n, fn) => { try { out.push(n + '=' + String(fn())); } catch (e) { out.push(n + '=ERR:' + e.message); } };
  step('1-gaf', () => typeof getApplication);
  step('2-app', () => !!getApplication().root);
  step('3-comp', () => getApplication().root.findComponents('gsplat').length);
  step('4-res', () => { const c = getApplication().root.findComponents('gsplat')[0]; const g = c.gsplat || c; const r = g.resource || g.gsplatData; return !!r; });
  step('5-raw', () => { const c = getApplication().root.findComponents('gsplat')[0]; const g = c.gsplat || c; const r = g.resource || g.gsplatData; return r.centers.length; });
  step('6-count', () => window.__wbReveal.state().count);
  step('7-densebox', () => {
    const c = getApplication().root.findComponents('gsplat')[0];
    const g = c.gsplat || c; const r = g.resource || g.gsplatData;
    const count = window.__wbReveal.state().count;
    const deLogit = (v) => (v < 0 ? -1 : 1) * (Math.exp(Math.abs(v)) - 1);
    const stride = Math.max(1, Math.floor(count / 1200000));
    const n = Math.floor((count - 1) / stride) + 1;
    const xs = new Float32Array(n), ys = new Float32Array(n), zs = new Float32Array(n);
    let j = 0;
    for (let i = 0; i < count; i += stride) { xs[j] = deLogit(r.centers[i*3]); ys[j] = deLogit(r.centers[i*3+1]); zs[j] = deLogit(r.centers[i*3+2]); j++; }
    const pct = (arr, p) => { const s = Array.prototype.slice.call(arr).sort((a,b)=>a-b); return s[Math.round((s.length-1)*p)]; };
    const lo = [pct(xs,0.02),pct(ys,0.02),pct(zs,0.02)], hi = [pct(xs,0.98),pct(ys,0.98),pct(zs,0.98)];
    const rad = 0.5*Math.sqrt((hi[0]-lo[0])**2+(hi[1]-lo[1])**2+(hi[2]-lo[2])**2);
    return 'radius=' + rad.toFixed(2) + ' center=' + lo.map((v,i)=>((v+hi[i])/2).toFixed(1)).join(',');
  });
  step('8-tex', () => window.__wbFit && window.__wbFit.tryFit ? 'tryFit-exists' : 'missing');
  step('9-manual', () => { const r = window.__wbFit.tryFit(); return 'returned ' + r; });
  step('10-done', () => window.__wbFit.done);
  return out;
});
steps.forEach((s) => console.log('  ' + s));
await sleep(1200);
console.log('final fit =', JSON.stringify(await page.evaluate(() => window.__wbFit)));
await browser.close();
