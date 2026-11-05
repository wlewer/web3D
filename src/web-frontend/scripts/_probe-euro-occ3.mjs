import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
const p = await b.newPage({ viewport: { width: 1200, height: 700 } });
await p.goto(`http://localhost:5173/vr-lab?tiles=${encodeURIComponent("/vrlab-tiles/euro-living/tiles-manifest.json")}&stream=1&streamInit=256&occ=0&vr=1&lod=0&cull=1&t=eoc${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90000 });
await p.waitForFunction(() => { const l = window.__vrLab; if (!l || (l.meshes?.length ?? 0) === 0) return false; return (l.contentStats?.()?.nonBg ?? 0) > 0.1; }, undefined, { timeout: 240000, polling: 250 });
await p.evaluate(() => window.__vrLab.setOrbit(false));
await sleep(2000);
const grab = () => p.evaluate(() => {
  const g = window.__vrLab.snapshot(128,72).gray; let sum=0,max=0,dark=0;
  for (const v of g){ sum+=v; if(v>max)max=v; if(v<20)dark++; }
  return { mean:+(sum/g.length).toFixed(1), max, darkPct:+((dark/g.length)*100).toFixed(0),
    vis:(window.__vrLab.meshes??[]).filter(m=>m.visible).length, total: window.__vrLab.meshes.length,
    splats: window.__vrSummary().activeSplats.last, occ: window.__vrLab.occlusion(), cs: window.__vrLab.contentStats(), snap: window.__vrLab.snapshot(128,72) };
});
const off = await grab();
await p.screenshot({ path: "test-artifacts/euro-occ2-off.png" });
await p.evaluate(() => window.__vrLab.setParams({ occlusion: 1 }));
await sleep(2500);
const on = await grab();
await p.screenshot({ path: "test-artifacts/euro-occ2-on.png" });
const a=off.snap.gray,c=on.snap.gray; let n=0,d=0;
for(let i=0;i<Math.min(a.length,c.length);i++){const t=a[i]-c[i];n+=t*t;d+=a[i]*a[i];}
console.log(JSON.stringify({
  off:{mean:off.mean,vis:off.vis,total:off.total,splats:off.splats},
  on:{mean:on.mean,vis:on.vis,splats:on.splats,occluded:on.occ.occluded,tested:on.occ.tested,ms:on.occ.ms,proxy:on.occ.proxyBoxes,passed:on.occ.hizDebug?.passed},
  relErr:+Math.sqrt(n/Math.max(1,d)).toFixed(4)
}, null, 2));
await b.close();
