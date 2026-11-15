import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const URLB = "/vrlab-tiles/euro-living/webgpu-tiles.json";
const CAM = "&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75&gpuprof=1";
const cases = [
  ["&dpr=1&sigmul=2&maxr=64", "基线 2σ/64px"],
  ["&dpr=1&sigmul=1.75&maxr=64", "1.75σ"],
  ["&dpr=1&sigmul=2&maxr=32", "半径上限 32px"],
  ["&dpr=0.75&sigmul=2&maxr=64", "内部分辨率 0.75×"],
  ["&dpr=0.75&sigmul=1.75&maxr=32", "三者组合"],
];
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
for (const [q, label] of cases) {
  await p.goto(`http://localhost:5173/gpu-lab?wgTiles=${encodeURIComponent(URLB)}${CAM}${q}&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(7000);
  const f1 = await p.evaluate(() => window.__splatDemo.frames); await sleep(2500);
  const f2 = await p.evaluate(() => window.__splatDemo.frames);
  const prof = await p.evaluate(() => window.__splatProf?.());
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  console.log(`${label.padEnd(16)} ${((f2-f1)/2.5).toFixed(1)}fps · 绘制 ${prof?.render}ms · 排序 ${prof?.sort}ms · 锐利度 ${sh.grad} · 亮度 ${px.meanLuma} · 覆盖 ${(px.ratio*100).toFixed(1)}%`);
}
await p.close();
await b.close();
