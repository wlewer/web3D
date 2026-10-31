// v2：注视点 = 局部密度最高的真实点（用户注视显著特征）；断言中心移动到其 0.4R 内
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
  const stride = Math.max(1, Math.floor(count / 300000));
  const pts = [];
  for (let i = 0; i < count; i += stride) pts.push([clamp(raw[i*3]), clamp(raw[i*3+1]), clamp(raw[i*3+2])]);
  // 候选：距中心 0.35~0.75R 的采样点（每 17 个取 1 ⇒ ~2k 候选）
  const cands = [];
  for (let i = 0; i < pts.length; i += 17) {
    const p = pts[i];
    const d = Math.sqrt((p[0]-c0[0])**2+(p[1]-c0[1])**2+(p[2]-c0[2])**2);
    if (d > R*0.35 && d < R*0.75) cands.push(p);
  }
  const ref = [];
  for (let i = 0; i < pts.length; i += 15) ref.push(pts[i]);   // 密度参考集 ~40k
  const r2 = (0.06*R)**2;
  let best = null, bestN = -1;
  for (const p of cands) {
    let n = 0;
    for (const q of ref) {
      const dx = p[0]-q[0], dy = p[1]-q[1], dz = p[2]-q[2];
      if (dx*dx+dy*dy+dz*dz < r2) n++;
    }
    if (n > bestN) { bestN = n; best = p; }
  }
  const dir = [best[0]-c0[0], best[1]-c0[1], best[2]-c0[2]];
  const dl = Math.sqrt(dir[0]**2+dir[1]**2+dir[2]**2);
  window.postMessage({ type: 'restore-camera', content: { position: [best[0]+dir[0]/dl*R*2, best[1]+dir[1]/dl*R*2+R*0.3, best[2]+dir[2]/dl*R*2], target: best } }, '*');
  return { before, target: best, density: bestN };
});
await sleep(2200);
const after = await page.evaluate(() => {
  window.__wbStrategiesSetStrategy('random');
  window.__wbOrderTexRebuild();
  window.__wbStrategiesSetStrategy('radial');
  window.__wbOrderTexRebuild();
  return window.__wbStrategiesState().center;
});
const dT = Math.sqrt((after[0]-r.target[0])**2+(after[1]-r.target[1])**2+(after[2]-r.target[2])**2);
const dM = Math.sqrt((after[0]-r.before[0])**2+(after[1]-r.before[1])**2+(after[2]-r.before[2])**2);
console.log(`注视点(最稠密真实点,邻域${r.density}点)=${JSON.stringify(r.target)}`);
console.log(`切换后 center=${JSON.stringify(after.map(v=>+v.toFixed(0)))}；距注视点 ${dT.toFixed(0)}（<137=✓）；移动 ${dM.toFixed(0)}`);
const ok = Number.isFinite(dT) && dT < 343 * 0.4;
console.log(ok ? '✅ 面板切换路径：中心跟随注视特征' : '❌ 未跟随');
await browser.close();
process.exit(ok ? 0 : 1);
