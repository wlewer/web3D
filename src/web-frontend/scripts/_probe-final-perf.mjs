import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const URLB = "/vrlab-tiles/euro-living/webgpu-tiles.json";
const CAM = "&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75&dpr=1";
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const [w, h] of [[800,500],[1000,640],[1280,760]]) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  await p.goto(`http://localhost:5173/gpu-lab?wgTiles=${encodeURIComponent(URLB)}${CAM}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(8000);
  const f1 = await p.evaluate(() => window.__splatDemo.frames);
  await sleep(4000);
  const f2 = await p.evaluate(() => window.__splatDemo.frames);
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  console.log(`${w}x${h}: ${((f2-f1)/4).toFixed(1)} fps · 亮度 ${px.meanLuma} · 锐利度 ${sh.grad} · 绘制 ${(px.ratio*100).toFixed(1)}%`);
  await p.close();
}
await b.close();
