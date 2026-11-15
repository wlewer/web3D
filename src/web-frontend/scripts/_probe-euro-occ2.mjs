import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
const p = await b.newPage({ viewport: { width: 1200, height: 700 } });
await p.goto(`http://localhost:5173/vr-lab?tiles=${encodeURIComponent("/vrlab-tiles/euro-living/tiles-manifest.json")}&stream=1&streamInit=256&occ=0&vr=1&lod=0&cull=1&t=eu4${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90000 });
await p.waitForFunction(() => { const l = window.__vrLab; if (!l) return false; if ((l.meshes?.length ?? 0) === 0) return false; return (l.contentStats?.()?.nonBg ?? 0) > 0.05; }, undefined, { timeout: 180000, polling: 250 });
// 正确机位：房间中心，稍偏一侧，朝对侧看（注意资产翻转：地面在世界 max.y 侧）
await p.evaluate(() => {
  const b = window.__vrLab.bounds();
  const sx=b.max[0]-b.min[0], sy=b.max[1]-b.min[1], sz=b.max[2]-b.min[2];
  const cx=(b.min[0]+b.max[0])/2, cz=(b.min[2]+b.max[2])/2;
  const py=b.min[1]+sy*0.5;
  window.__vrLab.setPose([cx - sx*0.15, py, cz + sz*0.25, cx + sx*0.15, py, cz - sz*0.3]);
  window.__vrLab.setOrbit(false);
});
await sleep(2500);
const grab = () => p.evaluate(() => ({
  vis: (window.__vrLab.meshes ?? []).filter(m => m.visible).length,
  total: window.__vrLab.meshes.length,
  splats: window.__vrSummary().activeSplats.last,
  cs: window.__vrLab.contentStats(),
  occ: window.__vrLab.occlusion(),
  snap: window.__vrLab.snapshot(128, 72),
}));
const off = await grab();
await p.screenshot({ path: "test-artifacts/euro-living-occ-off.png" });
await p.evaluate(() => window.__vrLab.setParams({ occlusion: 1 }));
await sleep(2500);
const on = await grab();
await p.screenshot({ path: "test-artifacts/euro-living-occ-on.png" });
const a = off.snap.gray, c = on.snap.gray;
let n=0,d=0; for (let i=0;i<Math.min(a.length,c.length);i++){const t=a[i]-c[i]; n+=t*t; d+=a[i]*a[i];}
console.log(JSON.stringify({
  off: { vis: off.vis, total: off.total, splats: off.splats, std: +off.cs.std.toFixed(1) },
  on:  { vis: on.vis, splats: on.splats, std: +on.cs.std.toFixed(1), occluded: on.occ.occluded, tested: on.occ.tested, ms: on.occ.ms, proxy: on.occ.proxyBoxes, passedFirst: on.occ.hizDebug?.passed },
  relErr: +Math.sqrt(n/Math.max(1,d)).toFixed(4),
}, null, 2));
await b.close();
