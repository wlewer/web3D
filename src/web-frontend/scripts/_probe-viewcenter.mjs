// 视线中心验证：①radial 默认加载后 stats.center ≈ 镜头注视点（≠密集盒中心）
// ②新策略 spiral/pinwheel 切换成功；③以「使用中的中心」做秩空间内外圈断言
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent('/static-models/converted/西红柿首富/meta.json')}&noanim=1&wbdur=30`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i += 1) { const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
const r = await page.evaluate(() => {
  const st = window.__wbStrategiesState();
  const used = window.__wbReveal.state();
  const c = getApplication().root.findComponents('gsplat')[0];
  const g = c.gsplat || c; const res = g.resource || g.gsplatData;
  const raw = res.centers; const count = used.count;
  const clamp = (v) => isFinite(v) ? Math.max(-1e9, Math.min(1e9, v)) : 0;
  // 密集盒中心（对照）
  const stride = Math.max(1, Math.floor(count / 1000000));
  const xs = [], ys = [], zs = [];
  for (let i = 0; i < count; i += stride) { xs.push(clamp(raw[i*3])); ys.push(clamp(raw[i*3+1])); zs.push(clamp(raw[i*3+2])); }
  const pct = (a, p) => { const s = a.slice().sort((x,y)=>x-y); return s[Math.round((s.length-1)*p)]; };
  const dense = [pct(xs,0.02)+pct(xs,0.98), pct(ys,0.02)+pct(ys,0.98), pct(zs,0.02)+pct(zs,0.98)].map(v=>v/2);
  const Rd = 0.5*Math.sqrt((pct(xs,0.98)-pct(xs,0.02))**2+(pct(ys,0.98)-pct(ys,0.02))**2+(pct(zs,0.98)-pct(zs,0.02))**2);
  const usedC = st.center;
  const dCam = usedC ? Math.sqrt((usedC[0]-dense[0])**2+(usedC[1]-dense[1])**2+(usedC[2]-dense[2])**2) : null;
  // 以 usedC 为中心的秩空间内外圈
  let out = { strategy: st.strategy, usedC, denseC: dense.map(v=>+v.toFixed(1)), Rd: +Rd.toFixed(1), dCam: dCam && +dCam.toFixed(1) };
  if (usedC) {
    const keys = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      const dx = clamp(raw[i*3])-usedC[0], dy = clamp(raw[i*3+1])-usedC[1], dz = clamp(raw[i*3+2])-usedC[2];
      keys[i] = Math.sqrt(dx*dx+dy*dy+dz*dz);
    }
    const rank = window.__wbStrategiesBuildRank(keys, count);
    let inSum=0,inN=0,outSum=0,outN=0;
    for (let i = 0; i < count; i += 97) {
      const dx = clamp(raw[i*3])-usedC[0], dy = clamp(raw[i*3+1])-usedC[1], dz = clamp(raw[i*3+2])-usedC[2];
      const d = Math.sqrt(dx*dx+dy*dy+dz*dz);
      if (d < Rd*0.3) { inSum += rank[i]; inN++; } else if (d > Rd*1.2) { outSum += rank[i]; outN++; }
    }
    out.innerPct = +(inSum/inN/count*100).toFixed(1);
    out.outerPct = +(outSum/outN/count*100).toFixed(1);
  }
  return out;
});
console.log(JSON.stringify(r));
let ok = true, why = [];
if (!Number.isFinite(r.dCam) || r.dCam < r.Rd * 0.35) { ok = false; why.push(`视线中心未跟随镜头（d=${r.dCam} < 0.35R=${(r.Rd*0.35).toFixed(0)}）`); }
else why.push(`视线中心跟随镜头（偏移 ${r.dCam} = ${(r.dCam/r.Rd).toFixed(2)}R）`);
if (!Number.isFinite(r.innerPct) || r.innerPct >= 25 || !Number.isFinite(r.outerPct) || r.outerPct <= 70) { ok = false; why.push(`秩空间未中心先亮 inner=${r.innerPct} outer=${r.outerPct}`); }
else why.push(`注视点中心先亮 inner=${r.innerPct}% outer=${r.outerPct}%`);
// 新策略切换
const sw = await page.evaluate(() => {
  const a = window.__wbStrategiesSetStrategy('spiral');
  const b = window.__wbStrategiesSetStrategy('pinwheel');
  return { spiral: a && a.ok, pinwheel: b && b.ok, final: window.__wbStrategiesState().strategy };
});
if (!sw.spiral || !sw.pinwheel) { ok = false; why.push('spiral/pinwheel 切换失败'); } else why.push('spiral/pinwheel 切换 OK');
console.log((ok ? '✅ ' : '❌ ') + why.join('；'));
await browser.close();
process.exit(ok ? 0 : 1);
