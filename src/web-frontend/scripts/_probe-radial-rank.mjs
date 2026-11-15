// 秩空间地面真值：radial rank 与「到密集盒中心距离」必须强负相关（内圈先显形）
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
  const count = window.__wbReveal.state().count;
  const clamp = (v) => isFinite(v) ? Math.max(-1e9, Math.min(1e9, v)) : 0;
  // 密集盒（2%/98%，子采样）
  const stride = Math.max(1, Math.floor(count / 1000000));
  const xs = [], ys = [], zs = [];
  for (let i = 0; i < count; i += stride) { xs.push(clamp(raw[i*3])); ys.push(clamp(raw[i*3+1])); zs.push(clamp(raw[i*3+2])); }
  const pct = (arr, p) => { const s = arr.slice().sort((a,b)=>a-b); return s[Math.round((s.length-1)*p)]; };
  const lo = [pct(xs,0.02), pct(ys,0.02), pct(zs,0.02)];
  const hi = [pct(xs,0.98), pct(ys,0.98), pct(zs,0.98)];
  const center = lo.map((v,i)=>(v+hi[i])/2);
  // 全量 rank：radial keys = 到中心距离
  const keys = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const dx = clamp(raw[i*3]) - center[0], dy = clamp(raw[i*3+1]) - center[1], dz = clamp(raw[i*3+2]) - center[2];
    keys[i] = Math.sqrt(dx*dx+dy*dy+dz*dz);
  }
  const rank = window.__wbStrategiesBuildRank(keys, count);
  if (!rank) return { fail: 'rank-not-bijective' };
  // 内圈（<30% 密集半径）vs 外圈（>1.2× 密集半径）的平均显形序
  const Rdense = 0.5 * Math.sqrt((hi[0]-lo[0])**2 + (hi[1]-lo[1])**2 + (hi[2]-lo[2])**2);
  let inSum = 0, inN = 0, outSum = 0, outN = 0;
  for (let i = 0; i < count; i += 97) {  // 采样 1/97
    const dx = clamp(raw[i*3]) - center[0], dy = clamp(raw[i*3+1]) - center[1], dz = clamp(raw[i*3+2]) - center[2];
    const d = Math.sqrt(dx*dx+dy*dy+dz*dz);
    if (d < Rdense * 0.3) { inSum += rank[i]; inN++; }
    else if (d > Rdense * 1.2) { outSum += rank[i]; outN++; }
  }
  return { center, Rdense: +Rdense.toFixed(1),
    innerMeanRankPct: +(inSum / inN / count * 100).toFixed(1),
    outerMeanRankPct: +(outSum / outN / count * 100).toFixed(1),
    inN, outN };
});
console.log(JSON.stringify(r));
const ok = r.innerMeanRankPct !== undefined && r.innerMeanRankPct < 25 && r.outerMeanRankPct > 70;
console.log(ok ? '✅ radial 中心先亮（内圈平均显形序远小于外圈）' : '❌ 未达标');
await browser.close();
process.exit(ok ? 0 : 1);
