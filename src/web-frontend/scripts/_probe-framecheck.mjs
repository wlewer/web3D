import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
await p.goto(`http://localhost:5173/gpu-lab?wgTiles=${encodeURIComponent("/vrlab-tiles/euro-living/webgpu-tiles.json")}&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75&gpuprof=1&dpr=1&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 180000 });
await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180000, polling: 300 });
for (let k = 0; k < 4; k++) {
  await sleep(4000);
  const r = await p.evaluate(async () => {
    const f1 = window.__splatDemo.frames;
    const t1 = performance.now();
    await new Promise(res => setTimeout(res, 1500));
    const f2 = window.__splatDemo.frames;
    const t2 = performance.now();
    return { f1, f2, realFps: (f2 - f1) / ((t2 - t1) / 1000), counterFps: window.__splatDemo.fps, prof: window.__splatProf(), n: window.__splatDemo.splats };
  });
  console.log(`第${k+1}次: 实测=${r.realFps.toFixed(1)}fps 计数器=${r.counterFps} prof=${JSON.stringify(r.prof)} 高斯=${r.n}`);
}
await b.close();
