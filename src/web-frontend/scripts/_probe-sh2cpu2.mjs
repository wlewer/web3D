import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 800, height: 500 } });
const CAM = "&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75";
await p.goto(`http://localhost:5173/gpu-lab?bundle=${encodeURIComponent("/vrlab-assets/euro-living/webgpu-bundle.bin")}${CAM}&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 180000 });
await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180000, polling: 300 });
await sleep(6000);
const res = await p.evaluate(async () => {
  const d = window.__splatData();
  const eye = [1.35, 1.51, 4.59];
  const C1 = 0.4886025119029199;
  const C2A = 1.0925484305920792, C2B = 0.31539156525252005, C2C = 0.5462742152960396;
  const rows = [];
  for (const i of [0, 1, 12345, 400000, 700000]) {
    const px = d.pos[i*4], py = d.pos[i*4+1], pz = d.pos[i*4+2];
    let dx = px - eye[0], dy = py - eye[1], dz = pz - eye[2];
    const L = Math.hypot(dx, dy, dz) || 1; dx/=L; dy/=L; dz/=L;
    const sh = d.sh1; const per = sh.length / d.count;
    const rgb = [];
    for (let ch = 0; ch < 3; ch++) {
      // ★ 系数 c（1..8）在缓冲里占偏移 3*(c-1) .. 3*(c-1)+2
      const s = (c) => sh[i*per + 3*(c-1) + ch];
      const v = C1 * (-dy*s(1) + dz*s(2) - dx*s(3))
              + C2A*dx*dy*s(4) - C2A*dy*dz*s(5) + C2B*(3*dz*dz-1)*s(6) - C2A*dx*dz*s(7) + C2C*(dx*dx-dy*dy)*s(8);
      rgb.push(+Math.min(1, Math.max(0, d.col[i*4+ch] + v)).toFixed(5));
    }
    const gpu = await window.__splatReadColor(i);
    rows.push({ i, cpu: rgb, gpu: gpu.slice(0,3).map(v=>+v.toFixed(5)) });
  }
  return rows;
});
let worst = 0;
for (const r of res) {
  const diff = Math.max(...r.cpu.map((v,k)=>Math.abs(v - r.gpu[k])));
  worst = Math.max(worst, diff);
  console.log(`#${r.i}: CPU=${JSON.stringify(r.cpu)} GPU=${JSON.stringify(r.gpu)} Δ=${diff.toExponential(2)}`);
}
console.log(`最大偏差 = ${worst.toExponential(3)} ⇒ ${worst < 1e-3 ? 'SH1+SH2 实现与 CPU 参考一致 ✅' : '仍有偏差 ❌'}`);
await b.close();
