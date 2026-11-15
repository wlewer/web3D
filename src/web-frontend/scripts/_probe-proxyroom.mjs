import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
async function run(occ) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  const q = `tiles=${encodeURIComponent("/vrlab-tiles/baoxiang-d100/tiles-manifest.json")}&stream=1&streamInit=512&vr=1&lod=0&cull=1&occ=${occ}&occm=hiz&pose=-0.3148,1.7362,-3.0424,-0.88,2.5418,-0.3072&fov=75&t=roomp${Date.now()}`;
  await p.goto(`http://localhost:5173/vr-lab?${q}`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await p.waitForFunction(() => { const l = window.__vrLab; if (!l) return false; if ((l.meshes?.length ?? 0) === 0) return false; const c = l.contentStats?.(); return !!c && c.std > 6; }, undefined, { timeout: 150000, polling: 250 });
  await p.evaluate(() => window.__vrLab.setOrbit(false));
  await sleep(3500);
  const r = await p.evaluate(() => ({ occ: window.__vrLab.occlusion(), vis: (window.__vrLab.meshes ?? []).filter(m => m.visible).length, snap: window.__vrLab.snapshot(96, 54), splats: window.__vrSummary().activeSplats.last }));
  await p.close();
  return r;
}
const off = await run(0);
const on = await run(1);
const a = off.snap.gray, c = on.snap.gray;
let num = 0, den = 0;
for (let i = 0; i < Math.min(a.length, c.length); i++) { const d = a[i] - c[i]; num += d * d; den += a[i] * a[i]; }
console.log(JSON.stringify({ off: { vis: off.vis, splats: off.splats }, on: { vis: on.vis, splats: on.splats, occluded: on.occ.occluded, tested: on.occ.tested, proxyBoxes: on.occ.proxyBoxes, passed: on.occ.hizDebug?.passed } }, null, 2));
console.log("relErr", (Math.sqrt(num / Math.max(1, den))).toFixed(4));
await b.close();
