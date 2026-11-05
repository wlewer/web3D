import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const ewa of [1, 0]) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = [];
  p.on("pageerror", e => errs.push(String(e).slice(0,160)));
  await p.goto(`http://localhost:5173/webgpu-splat-demo.html?wgTiles=${encodeURIComponent("/vrlab-tiles/euro-living/webgpu-tiles.json")}&ewa=${ewa}&sigmul=3&maxr=96`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(8000);
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const d = await p.evaluate(() => window.__splatDemo);
  console.log(`ewa=${ewa}: 锐利度=${sh.grad} fps=${d?.fps} 非清屏=${(px.ratio*100).toFixed(1)}% ${errs[0]||''}`);
  await p.screenshot({ path: `test-artifacts/webgpu-ewa-${ewa ? 'on' : 'off'}.png` });
  await p.close();
}
await b.close();
