import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const dpr of ["1", "2"]) {
  const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
  await p.goto(`http://localhost:5173/gpu-lab?wgTiles=${encodeURIComponent("/vrlab-tiles/euro-living/webgpu-tiles.json")}&dpr=${dpr}&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(8000);
  const fps = [];
  for (let i=0;i<4;i++){ fps.push(await p.evaluate(()=>window.__splatDemo?.fps ?? 0)); await sleep(800); }
  fps.sort((a,c)=>a-c);
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const g = await p.evaluate(() => window.__wgStats);
  console.log(`dpr=${dpr}: fps中位=${fps[1]} 高斯=${g?.splats} 绘制=${(px.ratio*100).toFixed(1)}% 亮度=${px.meanLuma}`);
  await p.close();
}
await b.close();
