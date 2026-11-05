import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const farCam = `(async () => {
  const eye=[1.35,1.51,4.59], tgt=[4.49,1.51,-1.72];
  const z=[eye[0]-tgt[0],eye[1]-tgt[1],eye[2]-tgt[2]]; const zl=Math.hypot(...z)||1; const zn=z.map(v=>v/zl);
  const up=[0,1,0];
  const rx=[up[1]*zn[2]-up[2]*zn[1],up[2]*zn[0]-up[0]*zn[2],up[0]*zn[1]-up[1]*zn[0]];
  const rl=Math.hypot(...rx)||1; const rn=rx.map(v=>v/rl);
  const uy=[zn[1]*rn[2]-zn[2]*rn[1],zn[2]*rn[0]-zn[0]*rn[2],zn[0]*rn[1]-zn[1]*rn[0]];
  const k=4.0; const eyeFar=[eye[0]+(eye[0]-tgt[0])*k, eye[1]+(eye[1]-tgt[1])*k, eye[2]+(eye[2]-tgt[2])*k];
  const focal=640/(2*Math.tan((75*Math.PI/180)/2));
  return await window.__wgApply({eye: eyeFar, right: rn, up: uy, fwd:[-zn[0],-zn[1],-zn[2]], focal});
})()`;
for (const [q, label] of [["aa=1", "AA开(远距)"], ["aa=0", "AA关(远距)"]]) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  await p.goto(`http://localhost:5173/webgpu-splat-demo.html?wgTiles=${encodeURIComponent("/vrlab-tiles/euro-living/webgpu-tiles.json")}&${q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(6000);
  const wg = await p.evaluate(new Function(`return ${farCam}`));
  await sleep(3000);
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  console.log(`${label}: 块=${wg?.tiles} 高斯=${wg?.splats} 平均亮度=${px.meanLuma} 锐利度=${sh.grad} 非清屏=${(px.ratio*100).toFixed(1)}%`);
  await p.screenshot({ path: `test-artifacts/webgpu-aa-far-${q.startsWith("aa=1")?'on':'off'}.png` });
  await p.close();
}
await b.close();
