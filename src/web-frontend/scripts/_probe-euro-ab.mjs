import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
const p = await b.newPage({ viewport: { width: 1200, height: 700 } });
await p.goto(`http://localhost:5173/vr-lab?tiles=${encodeURIComponent("/vrlab-tiles/euro-living/tiles-manifest.json")}&stream=1&streamInit=256&occ=0&vr=1&lod=0&cull=1&t=eab${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90000 });
await p.waitForFunction(() => { const l = window.__vrLab; if (!l || (l.meshes?.length ?? 0) === 0) return false; return (l.contentStats?.()?.nonBg ?? 0) > 0.1; }, undefined, { timeout: 240000, polling: 250 });
await p.evaluate(() => window.__vrLab.setOrbit(false));
await sleep(2000);
const grab = () => p.evaluate(() => ({ vis:(window.__vrLab.meshes??[]).filter(m=>m.visible).length, total: window.__vrLab.meshes.length, splats: window.__vrSummary().activeSplats.last, occ: window.__vrLab.occlusion(), cs: window.__vrLab.contentStats(), snap: window.__vrLab.snapshot(128,72) }));
const off = await grab();
await p.screenshot({ path: "test-artifacts/euro-glb-occ-off.png" });
await p.evaluate(() => window.__vrLab.setParams({ occlusion: 1 }));
await sleep(2500);
const on = await grab();
await p.screenshot({ path: "test-artifacts/euro-glb-occ-on.png" });
const a=off.snap.gray,c=on.snap.gray; let n=0,d=0;
for(let i=0;i<Math.min(a.length,c.length);i++){const t=a[i]-c[i];n+=t*t;d+=a[i]*a[i];}
console.log(JSON.stringify({
  proxyKind: on.occ.proxyKind, proxyBoxes: on.occ.proxyBoxes,
  off:{vis:off.vis,total:off.total,splats:off.splats,std:+off.cs.std.toFixed(1)},
  on:{vis:on.vis,splats:on.splats,occluded:on.occ.occluded,tested:on.occ.tested,ms:on.occ.ms,std:+on.cs.std.toFixed(1)},
  relErr:+Math.sqrt(n/Math.max(1,d)).toFixed(4)
}, null, 2));
await b.close();
