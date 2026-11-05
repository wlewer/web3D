import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const [q, label] of [["aa=1", "抗锯齿开"], ["aa=0", "抗锯齿关(对照)"]]) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = [];
  p.on("pageerror", e => errs.push(String(e).slice(0,160)));
  p.on("console", m => { if (/WGSL|error/i.test(m.text()) && !/404/.test(m.text())) errs.push(m.text().slice(0,160)); });
  await p.goto(`http://localhost:5173/webgpu-splat-demo.html?wgTiles=${encodeURIComponent("/vrlab-tiles/euro-living/webgpu-tiles.json")}&${q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(9000);
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const fps = [];
  for (let i=0;i<5;i++){ fps.push(await p.evaluate(()=>window.__splatDemo?.fps ?? 0)); await sleep(700); }
  fps.sort((a,c)=>a-c);
  console.log(`${label}: 锐利度=${sh.grad} 非清屏=${(px.ratio*100).toFixed(1)}% fps中位=${fps[2]} ${errs[0]||''}`);
  await p.screenshot({ path: `test-artifacts/webgpu-aa-${q.startsWith("aa=1")?'on':'off'}.png` });
  await p.close();
}
await b.close();
