import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const URLB = "/vrlab-tiles/euro-living/webgpu-tiles.json";
const CAM = "&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75";
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
for (const dpr of ["1", "0.6"]) {
  await p.goto(`http://localhost:5173/gpu-lab?wgTiles=${encodeURIComponent(URLB)}${CAM}&dpr=${dpr}&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(6000);
  const od = await p.evaluate(() => window.__splatOverdraw?.());
  console.log(`dpr=${dpr}: overdraw=${od?.overdraw}× · 可见 ${od?.visible} 颗 · 最大半径 ${od?.maxRadiusPx}px · 屏幕 ${od?.screenPx}px`);
}
// 远距视角（降档后）
const far = await p.evaluate(async () => {
  const eye=[1.35,1.51,4.59], tgt=[4.49,1.51,-1.72];
  const z=[eye[0]-tgt[0],eye[1]-tgt[1],eye[2]-tgt[2]]; const zl=Math.hypot(...z)||1; const zn=z.map(v=>v/zl);
  const up=[0,1,0];
  const rx=[up[1]*zn[2]-up[2]*zn[1],up[2]*zn[0]-up[0]*zn[2],up[0]*zn[1]-up[1]*zn[0]];
  const rl=Math.hypot(...rx)||1; const rn=rx.map(v=>v/rl);
  const k=4.0; const eyeFar=[eye[0]+(eye[0]-tgt[0])*k, eye[1]+(eye[1]-tgt[1])*k, eye[2]+(eye[2]-tgt[2])*k];
  const focal=640/(2*Math.tan((75*Math.PI/180)/2));
  await window.__wgApply({eye: eyeFar, fwd:[-zn[0],-zn[1],-zn[2]], focal});
  return true;
});
await sleep(3000);
const odFar = await p.evaluate(() => window.__splatOverdraw?.());
const g = await p.evaluate(() => window.__wgStats);
console.log(`远距(${JSON.stringify(g?.levelDist)}): overdraw=${odFar?.overdraw}× · 可见 ${odFar?.visible} 颗`);
await p.close();
await b.close();
