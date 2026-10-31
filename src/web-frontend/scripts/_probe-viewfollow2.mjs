// 视角跟随 v2：注视点取「真实点」（距中心 ~0.8R 的实际存在点），保证视线走廊有点
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
const logs = [];
page.on('console', (m) => { const t = m.text(); if (/👁|wb:strat/.test(t)) logs.push(t.slice(0, 140)); });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
const t = await page.evaluate(() => {
  const st = window.__wbStrategiesState();
  const c0 = st.center; const R = 343;
  const c = getApplication().root.findComponents('gsplat')[0];
  const g = c.gsplat || c; const res = g.resource || g.gsplatData;
  const raw = res.centers; const count = window.__wbReveal.state().count;
  const clamp = (v) => isFinite(v) ? Math.max(-1e9, Math.min(1e9, v)) : 0;
  // 找一个距中心 0.75~0.9R 的真实点
  let target = null;
  for (let i = 0; i < count; i += 13) {
    const p = [clamp(raw[i*3]), clamp(raw[i*3+1]), clamp(raw[i*3+2])];
    const d = Math.sqrt((p[0]-c0[0])**2+(p[1]-c0[1])**2+(p[2]-c0[2])**2);
    if (d > R*0.75 && d < R*0.9 && Math.abs(p[0]-c0[0]) > R*0.45) { target = p; break; }
  }
  if (!target) return { fail: 'no-real-point' };
  const dir = [(target[0]-c0[0]), (target[1]-c0[1]), (target[2]-c0[2])];
  const dl = Math.sqrt(dir[0]**2+dir[1]**2+dir[2]**2);
  const pos = [target[0]+dir[0]/dl*R*2, target[1]+dir[1]/dl*R*2+R*0.4, target[2]+dir[2]/dl*R*2];
  window.postMessage({ type: 'restore-camera', content: { position: pos, target } }, '*');
  return { target, before: c0 };
});
console.log('注视点(真实点) =', JSON.stringify(t.target), '；移镜前 center =', JSON.stringify(t.before));
let after = null;
for (let i = 0; i < 24; i += 1) {
  await sleep(1500);
  after = await page.evaluate(() => window.__wbStrategiesState().center);
  if (after && t.target && Math.sqrt((after[0]-t.target[0])**2+(after[1]-t.target[1])**2+(after[2]-t.target[2])**2) < 343*0.35) break;
}
const d = after && t.target ? Math.sqrt((after[0]-t.target[0])**2+(after[1]-t.target[1])**2+(after[2]-t.target[2])**2) : -1;
console.log('跟随日志:', logs.filter(l=>/👁/.test(l)).slice(0,2).join(' | ') || '(无)');
console.log('移镜后 center =', JSON.stringify(after), `；距注视点 ${Number.isFinite(d)?d.toFixed(0):d}（<120=成功）`);
const ok = Number.isFinite(d) && d >= 0 && d < 343 * 0.35;
console.log(ok ? '✅ 中心跟随镜头注视点' : '❌ 未跟随');
await browser.close();
process.exit(ok ? 0 : 1);
