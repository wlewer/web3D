import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 30; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
// 移镜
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
    if (d > R*0.75 && d < R*0.9) { target = p; break; }
  }
  const dir = [(target[0]-c0[0]),(target[1]-c0[1]),(target[2]-c0[2])];
  const dl = Math.sqrt(dir[0]**2+dir[1]**2+dir[2]**2);
  window.postMessage({ type: 'restore-camera', content: { position: [target[0]+dir[0]/dl*R*2, target[1]+dir[1]/dl*R*2+R*0.4, target[2]+dir[2]/dl*R*2], target } }, '*');
});
await sleep(2500);
const dbg = await page.evaluate(() => {
  const out = {};
  const app = getApplication();
  const cams = app.root.findComponents('camera') || [];
  out.cams = cams.length;
  const cam = cams[0];
  const p = cam.entity.getPosition();
  out.camPos = [p.x, p.y, p.z].map(v=>+v.toFixed(0));
  const wtm = cam.entity.getWorldTransform();
  out.fwd = [-wtm.data[8], -wtm.data[9], -wtm.data[10]].map(v=>+v.toFixed(2));
  // 手动复算采样
  const c = app.root.findComponents('gsplat')[0];
  const g = c.gsplat || c; const res = g.resource || g.gsplatData;
  const raw = res.centers; const count = window.__wbReveal.state().count;
  const clamp = (v) => isFinite(v) ? Math.max(-1e9, Math.min(1e9, v)) : 0;
  const st = window.__wbStrategiesState();
  const R = 343;
  const fx = -wtm.data[8], fy = -wtm.data[9], fz = -wtm.data[10];
  const fl = Math.sqrt(fx*fx+fy*fy+fz*fz); const F = [fx/fl, fy/fl, fz/fl];
  let nIn = 0, nTot = 0; const ts = [];
  const stride = Math.max(1, Math.floor(count / 400000));
  for (let i = 0; i < count; i += stride) {
    const vx = clamp(raw[i*3]) - p.x, vy = clamp(raw[i*3+1]) - p.y, vz = clamp(raw[i*3+2]) - p.z;
    const t = vx*F[0] + vy*F[1] + vz*F[2];
    nTot++;
    if (t < 0.05*R || t > 8*R) continue;
    const perp2 = vx*vx+vy*vy+vz*vz - t*t;
    if (perp2 > (0.5*R)**2) continue;
    nIn++; ts.push(t);
  }
  out.nTot = nTot; out.nIn = nIn;
  if (ts.length) { ts.sort((a,b)=>a-b); const m = ts[Math.floor(ts.length/2)];
    out.vc = [p.x+F[0]*m, p.y+F[1]*m, p.z+F[2]*m].map(v=>+v.toFixed(0)); }
  return out;
});
console.log(JSON.stringify(dbg));
await browser.close();
