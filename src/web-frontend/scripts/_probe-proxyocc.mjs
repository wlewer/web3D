import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
async function run(occ) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  const q = `tiles=${encodeURIComponent("/vrlab-tiles/layers2/tiles-manifest.json")}&stream=1&streamInit=64&vr=1&lod=0&cull=1&occ=${occ}&occm=hiz&pose=0,0.35,1.6,0,0,-1.5&fov=75&t=pxy${Date.now()}`;
  await p.goto(`http://localhost:5173/vr-lab?${q}`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await p.waitForFunction(() => { const l = window.__vrLab; if (!l) return false; if ((l.meshes?.length ?? 0) === 0) return false; const c = l.contentStats?.(); return !!c && c.std > 6; }, undefined, { timeout: 120000, polling: 250 });
  await p.evaluate(() => window.__vrLab.setOrbit(false));
  await sleep(3000);
  const r = await p.evaluate(() => ({ occ: window.__vrLab.occlusion(), vis: (window.__vrLab.meshes ?? []).filter(m => m.visible).length, snap: window.__vrLab.snapshot(96, 54) }));
  await p.close();
  return r;
}
const off = await run(0);
const on = await run(1);
console.log(JSON.stringify({ off: { vis: off.vis }, on: { vis: on.vis, occ: on.occ } }, null, 2));
const a = off.snap.gray, c = on.snap.gray;
let num = 0, den = 0;
for (let i = 0; i < Math.min(a.length, c.length); i++) { const d = a[i] - c[i]; num += d * d; den += a[i] * a[i]; }
console.log("MSE", (num / a.length).toFixed(2), "relErr", (Math.sqrt(num / Math.max(1, den))).toFixed(4));
await b.close();
