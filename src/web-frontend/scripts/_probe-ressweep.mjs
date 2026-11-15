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
  await sleep(7000);
  const f1 = await p.evaluate(() => window.__splatDemo.frames);
  await sleep(2000);
  const f2 = await p.evaluate(() => window.__splatDemo.frames);
  const d = await p.evaluate(() => window.__splatDemo);
  const g = await p.evaluate(() => window.__wgStats);
  console.log(`${w}x${h}: 实测 ${((f2-f1)/2).toFixed(1)} fps · 计数器 ${d?.fps} · 排序 ${d?.sortMs}ms · 高斯 ${g?.splats} · 像素 ${(w*h/1000).toFixed(0)}k`);
  await p.close();
}
await b.close();
