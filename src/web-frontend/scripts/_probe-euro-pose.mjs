import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
const p = await b.newPage({ viewport: { width: 1200, height: 720 } });
const errs = [];
p.on("console", m => { if (m.type() === "error") errs.push(m.text().slice(0,120)); });
await p.goto(`http://localhost:5173/vr-lab?tiles=${encodeURIComponent("/vrlab-tiles/euro-living/tiles-manifest.json")}&stream=1&streamInit=256&occ=0&vr=1&lod=0&cull=1&t=eu${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90000 });
await p.waitForFunction(() => { const l = window.__vrLab; if (!l) return false; if ((l.meshes?.length ?? 0) === 0) return false; const c = l.contentStats?.(); return !!c && c.std > 6; }, undefined, { timeout: 180000, polling: 250 });
const bounds = await p.evaluate(() => window.__vrLab.bounds());
console.log("世界包围盒", JSON.stringify(bounds));
// 站在房间内部一角，朝对角看（世界坐标）
const pose = await p.evaluate(() => {
  const b = window.__vrLab.bounds();
  const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
  const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
  const py = b.min[1] + sy * 0.45;
  const px = b.min[0] + sx * 0.22, pz = b.min[2] + sz * 0.22;
  const tx = b.max[0] - sx * 0.18, tz = b.max[2] - sz * 0.18;
  window.__vrLab.setPose([px, py, pz, tx, py, tz]);
  return [px, py, pz, tx, py, tz].map(v => Math.round(v * 100) / 100);
});
await p.evaluate(() => window.__vrLab.setOrbit(false));
await sleep(2500);
const off = await p.evaluate(() => ({ std: window.__vrLab.contentStats().std, vis: (window.__vrLab.meshes ?? []).filter(m => m.visible).length, splats: window.__vrSummary().activeSplats.last, snap: window.__vrLab.snapshot(128, 72) }));
await p.screenshot({ path: "test-artifacts/euro-occ-off.png" });
await p.evaluate(() => window.__vrLab.setParams({ occlusion: 1 }));
await sleep(2500);
const on = await p.evaluate(() => ({ std: window.__vrLab.contentStats().std, vis: (window.__vrLab.meshes ?? []).filter(m => m.visible).length, splats: window.__vrSummary().activeSplats.last, occ: window.__vrLab.occlusion(), snap: window.__vrLab.snapshot(128, 72) }));
await p.screenshot({ path: "test-artifacts/euro-occ-on.png" });
const a = off.snap.gray, c = on.snap.gray;
let n = 0, d = 0; for (let i = 0; i < Math.min(a.length, c.length); i++) { const t = a[i] - c[i]; n += t * t; d += a[i] * a[i]; }
console.log(JSON.stringify({ pose, off: { std: off.std, vis: off.vis, splats: off.splats }, on: { std: on.std, vis: on.vis, splats: on.splats, occluded: on.occ.occluded, tested: on.occ.tested, ms: on.occ.ms, proxy: on.occ.proxyBoxes, passed: on.occ.hizDebug?.passed } }, null, 2));
console.log("相对误差", Math.sqrt(n / Math.max(1, d)).toFixed(4), "errs", errs.slice(0, 2));
await b.close();
