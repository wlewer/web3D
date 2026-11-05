import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const URLB = "/vrlab-tiles/euro-living/webgpu-tiles.json";
const CAM = "&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75&gpuprof=1&dpr=1";
const cases = [["&sigmul=1.75&maxr=32","1.75σ"],["&sigmul=1.4&maxr=32","1.4σ"],["&sigmul=1.2&maxr=32","1.2σ"],["&sigmul=1.4&maxr=24","1.4σ/24px"]];
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
for (const [q, label] of cases) {
  await p.goto(`http://localhost:5173/gpu-lab?wgTiles=${encodeURIComponent(URLB)}${CAM}${q}&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(7000);
  const f1 = await p.evaluate(() => window.__splatDemo.frames); await sleep(2500);
  const f2 = await p.evaluate(() => window.__splatDemo.frames);
  const od = await p.evaluate(() => window.__splatOverdraw?.());
  const prof = await p.evaluate(() => window.__splatProf?.());
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  console.log(`${label.padEnd(11)} ${((f2-f1)/2.5).toFixed(1)}fps · overdraw ${od?.overdraw}× · 绘制 ${prof?.render}ms · 锐利度 ${sh.grad} · 亮度 ${px.meanLuma}`);
}
await p.close();
await b.close();
