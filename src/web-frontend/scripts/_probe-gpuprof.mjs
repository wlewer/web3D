import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const URLB = "/vrlab-tiles/euro-living/webgpu-tiles.json";
const CAM = "&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75";
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const dpr of ["1", "2"]) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  const logs = [];
  p.on("console", m => logs.push(m.text().slice(0,120)));
  await p.goto(`http://localhost:5173/gpu-lab?wgTiles=${encodeURIComponent(URLB)}${CAM}&dpr=${dpr}&gpuprof=1&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(9000);
  const prof = await p.evaluate(() => window.__splatProf?.());
  const d = await p.evaluate(() => window.__splatDemo);
  console.log(`dpr=${dpr}: fps=${d?.fps} 分段(ms) 投影=${prof?.proj} 排序=${prof?.sort} 绘制=${prof?.render} 拷贝=${prof?.copy} 合计=${prof?.total}`);
  await p.close();
}
await b.close();
