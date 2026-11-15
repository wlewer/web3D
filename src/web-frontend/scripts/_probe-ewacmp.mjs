import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const ewa of [1, 0]) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = [];
  p.on("pageerror", e => errs.push(String(e).slice(0,200)));
  p.on("console", m => { if (/WGSL|error/i.test(m.text()) && !/404/.test(m.text())) errs.push(m.text().slice(0,200)); });
  await p.goto(`http://localhost:5173/webgpu-splat-demo.html?wgTiles=${encodeURIComponent("/vrlab-tiles/euro-living/webgpu-tiles.json")}&ewa=${ewa}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true || window.__splatDemo?.ok === false, undefined, { timeout: 120000, polling: 300 });
  await sleep(9000);
  const px = await p.evaluate(() => window.__splatCountPixels?.(4));
  const d = await p.evaluate(() => window.__splatDemo);
  const wg = await p.evaluate(() => window.__wgStats);
  console.log(`ewa=${ewa}: ok=${d?.ok} fps=${d?.fps} 排序=${d?.sortMs}ms N=${wg?.splats} 非清屏=${px ? (px.ratio*100).toFixed(1)+'%' : 'n/a'} ${errs.length?('ERR: '+errs[0]):''}`);
  if (ewa === 1) await p.screenshot({ path: "test-artifacts/webgpu-ewa-on.png" });
  else await p.screenshot({ path: "test-artifacts/webgpu-ewa-off.png" });
  await p.close();
}
await b.close();
