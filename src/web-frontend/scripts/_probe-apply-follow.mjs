// 用户主路径验证：移镜 → 面板切策略（SetStrategy+rebuild）⇒ 中心应跟随新注视点
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
const r = await page.evaluate(() => {
  const before = window.__wbStrategiesState().center.slice();
  const R = 343; const c0 = before;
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
  // 等 restore-camera 生效 + 视线缓存过期（1.5s），再模拟面板点击（切走再切回 radial 触发重建）
  return { before, target };
});
await sleep(2200);
const after = await page.evaluate(() => {
  window.__wbStrategiesSetStrategy('random');
  window.__wbOrderTexRebuild();
  window.__wbStrategiesSetStrategy('radial');
  window.__wbOrderTexRebuild();
  return window.__wbStrategiesState().center;
});
const dTarget = after ? Math.sqrt((after[0]-r.target[0])**2+(after[1]-r.target[1])**2+(after[2]-r.target[2])**2) : -1;
const dMoved = after ? Math.sqrt((after[0]-r.before[0])**2+(after[1]-r.before[1])**2+(after[2]-r.before[2])**2) : -1;
console.log(`移镜前 center=${JSON.stringify(r.before)}；注视点=${JSON.stringify(r.target)}`);
console.log(`切换后 center=${JSON.stringify(after)}；距注视点 ${dTarget.toFixed(0)}；较移镜前移动 ${dMoved.toFixed(0)}（阈值 120）`);
const ok = Number.isFinite(dTarget) && dTarget < 343 * 0.4 && dMoved > 120;
console.log(ok ? '✅ 面板切换路径：中心跟随注视点' : '❌ 未跟随');
await browser.close();
process.exit(ok ? 0 : 1);
