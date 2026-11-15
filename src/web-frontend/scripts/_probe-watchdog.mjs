import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
// 移镜到远真实点
await page.evaluate(() => {
  const st = window.__wbStrategiesState(); const R = 343; const c0 = st.center;
  const c = getApplication().root.findComponents('gsplat')[0];
  const g = c.gsplat || c; const res = g.resource || g.gsplatData;
  const raw = res.centers; const count = window.__wbReveal.state().count;
  const clamp = (v) => isFinite(v) ? Math.max(-1e9, Math.min(1e9, v)) : 0;
  let target = null;
  for (let i = 0; i < count; i += 13) {
    const p = [clamp(raw[i*3]), clamp(raw[i*3+1]), clamp(raw[i*3+2])];
    const d = Math.sqrt((p[0]-c0[0])**2+(p[1]-c0[1])**2+(p[2]-c0[2])**2);
    if (d > R*0.75 && d < R*0.9 && Math.abs(p[0]-c0[0]) > R*0.45) { target = p; break; }
  }
  const dir = [(target[0]-c0[0]),(target[1]-c0[1]),(target[2]-c0[2])];
  const dl = Math.sqrt(dir[0]**2+dir[1]**2+dir[2]**2);
  window.postMessage({ type: 'restore-camera', content: { position: [target[0]+dir[0]/dl*R*2, target[1]+dir[1]/dl*R*2+R*0.4, target[2]+dir[2]/dl*R*2], target } }, '*');
});
await sleep(1500);
// 手动触发看门狗并捕获返回值
const res = await page.evaluate(() => {
  const before = window.__wbStrategiesState().center;
  const tick = window.__wbStrategiesWatchdogTick();
  const after = window.__wbStrategiesState().center;
  return { before, after, tick };
});
console.log('tick =', res.tick);
console.log('center:', JSON.stringify(res.before), '→', JSON.stringify(res.after));
const ok = res.tick && res.tick.startsWith('rebuilt') && res.after && Math.abs(res.after[0]-res.before[0]) > 100;
console.log(ok ? '✅ 看门狗触发且中心已跟随' : '❌ ' + (res.tick || 'no-tick'));
await browser.close();
process.exit(ok ? 0 : 1);
