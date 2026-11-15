import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const URLB = "/vrlab-tiles/euro-living/webgpu-tiles.json";
const CAM = "&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75&dpr=1";
const cases = [
  ["", "全开（基线）"],
  ["&skip=render", "跳过绘制（投影+排序）"],
  ["&skip=proj", "跳过投影（排序+绘制）"],
  ["&skip=sort", "跳过排序（投影+绘制）"],
  ["&skip=proj,sort", "只绘制"],
  ["&skip=proj,sort,render", "全跳（仅提交）"],
];
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
for (const [q, label] of cases) {
  await p.goto(`http://localhost:5173/gpu-lab?wgTiles=${encodeURIComponent(URLB)}${CAM}${q}&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(6000);
  const f1 = await p.evaluate(() => window.__splatDemo.frames);
  await sleep(3000);
  const f2 = await p.evaluate(() => window.__splatDemo.frames);
  const fps = (f2 - f1) / 3;
  console.log(`${label.padEnd(22)} ${fps.toFixed(1)} fps  (帧时 ${(1000/fps).toFixed(1)}ms)`);
}
await p.close();
await b.close();
