import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
const p = await b.newPage({ viewport: { width: 1000, height: 620 } });
await p.goto(`http://localhost:5173/vr-lab?tiles=${encodeURIComponent("/vrlab-tiles/euro-living/tiles-manifest.json")}&stream=1&streamInit=256&occ=0&vr=1&lod=0&cull=1&t=eu3${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90000 });
await p.waitForFunction(() => { const l = window.__vrLab; if (!l) return false; if ((l.meshes?.length ?? 0) === 0) return false; const c = l.contentStats?.(); return !!c && c.nonBg > 0.05; }, undefined, { timeout: 180000, polling: 250 });
await sleep(1500);
const probe = async (label, fn) => {
  await p.evaluate(fn);
  await p.evaluate(() => window.__vrLab.setOrbit(false));
  await sleep(1500);
  const st = await p.evaluate(() => { const g = window.__vrLab.snapshot(96,54).gray; let sum=0,max=0,dark=0; for(const v of g){sum+=v; if(v>max)max=v; if(v<20)dark++;} return { mean:+(sum/g.length).toFixed(1), max, darkPct:+(dark/g.length*100).toFixed(0) }; });
  console.log(label, JSON.stringify(st));
  return st;
};
// A) 世界 min.y 侧（我之前用的）—— 若资产翻转，这里其实在天花板之外
await probe("A 机位(min.y 侧):", () => {
  const b = window.__vrLab.bounds();
  const sx=b.max[0]-b.min[0], sy=b.max[1]-b.min[1], sz=b.max[2]-b.min[2];
  const py=b.min[1]+sy*0.45, px=b.min[0]+sx*0.22, pz=b.min[2]+sz*0.22;
  window.__vrLab.setPose([px,py,pz, b.max[0]-sx*0.18, py, b.max[2]-sz*0.18]);
});
// B) 世界 max.y 侧（翻转后的"地面"）
await probe("B 机位(max.y 侧):", () => {
  const b = window.__vrLab.bounds();
  const sx=b.max[0]-b.min[0], sy=b.max[1]-b.min[1], sz=b.max[2]-b.min[2];
  const py=b.max[1]-sy*0.45, px=b.min[0]+sx*0.22, pz=b.min[2]+sz*0.22;
  window.__vrLab.setPose([px,py,pz, b.max[0]-sx*0.18, py, b.max[2]-sz*0.18]);
});
// C) 房间正中
await probe("C 机位(中心):", () => {
  const b = window.__vrLab.bounds();
  const sx=b.max[0]-b.min[0], sy=b.max[1]-b.min[1], sz=b.max[2]-b.min[2];
  const cx=(b.min[0]+b.max[0])/2, cz=(b.min[2]+b.max[2])/2;
  window.__vrLab.setPose([cx, b.min[1]+sy*0.5, cz+sz*0.15, cx, b.min[1]+sy*0.5, cz-sz*0.3]);
});
await p.screenshot({ path: "test-artifacts/euro-pose-C.png" });
await b.close();
