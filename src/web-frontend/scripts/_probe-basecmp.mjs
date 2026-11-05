import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 800, height: 500 } });
const CAM = "&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75";
await p.goto(`http://localhost:5173/gpu-lab?bundle=${encodeURIComponent("/vrlab-assets/euro-living/webgpu-bundle.bin")}${CAM}&sh=0&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 180000 });
await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180000, polling: 300 });
await sleep(6000);
const res = await p.evaluate(async () => {
  const d = window.__splatData();
  const out = { count: d.count, posLen: d.pos.length, shLen: d.sh1?.length, per: d.sh1 ? d.sh1.length / d.count : 0, rows: [] };
  for (const i of [0, 1, 12345, 400000]) {
    const gpu = await window.__splatReadColor(i);
    const base = [d.col[i*4], d.col[i*4+1], d.col[i*4+2]].map(v => +Math.min(1, Math.max(0, v)).toFixed(5));
    out.rows.push({ i, base, gpu: gpu.slice(0,3) });
  }
  return out;
});
console.log(`count=${res.count} posLen=${res.posLen} shLen=${res.shLen} per=${res.per}`);
for (const r of res.rows) {
  const diff = Math.max(...r.base.map((v,k)=>Math.abs(v - r.gpu[k])));
  console.log(`#${r.i}: base=${JSON.stringify(r.base)} gpu=${JSON.stringify(r.gpu.map(v=>+v.toFixed(5)))} Δ=${diff.toExponential(2)}`);
}
await b.close();
