import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const cases = [
  ["ewa=1&sigmul=3&maxr=96", "EWA 3σ"],
  ["ewa=1&sigmul=2.5&maxr=80", "EWA 2.5σ"],
  ["ewa=1&sigmul=2&maxr=64", "EWA 2σ"],
  ["ewa=0", "近似"],
];
for (const [q, label] of cases) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  await p.goto(`http://localhost:5173/webgpu-splat-demo.html?wgTiles=${encodeURIComponent("/vrlab-tiles/euro-living/webgpu-tiles.json")}&${q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(9000);
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  const fps = [];
  for (let i=0;i<5;i++){ fps.push(await p.evaluate(()=>window.__splatDemo?.fps ?? 0)); await sleep(700); }
  fps.sort((a,c)=>a-c);
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  console.log(`${label.padEnd(10)} 锐利度=${sh.grad} fps中位=${fps[2]} 非清屏=${(px.ratio*100).toFixed(1)}%`);
  await p.close();
}
await b.close();
