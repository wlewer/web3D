import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const TILES = "/vrlab-tiles/euro-living/tiles-manifest.json";
const POSE = "1.35,1.51,4.59,4.49,1.51,-1.72";
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const trunc of ["2.5", "2.0", "1.75"]) {
  const p = await b.newPage({ viewport: { width: 1100, height: 700 } });
  await p.goto(`http://localhost:5173/vr-lab?tiles=${encodeURIComponent(TILES)}&pose=${POSE}&vr=1&gpu=1&trunc=${trunc}&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await p.waitForFunction(() => document.querySelector("iframe")?.contentWindow?.__splatReady === true, undefined, { timeout: 180000, polling: 300 });
  await sleep(10000);
  const r = await p.evaluate(async () => {
    const w = document.querySelector("iframe").contentWindow;
    return { px: await w.__splatCountPixels(4), sharp: await w.__splatSharpness(4), od: await w.__splatOverdraw(), d: w.__splatDemo, g: w.__wgStats };
  });
  console.log(`trunc=${trunc}: 锐利度=${r.sharp.grad} 亮度=${r.px.meanLuma} 覆盖=${(r.px.ratio*100).toFixed(1)}% overdraw=${r.od.overdraw}× fps=${r.d?.fps} 块=${r.g?.tiles}/${r.g?.totalTiles}`);
  await p.close();
}
await b.close();
