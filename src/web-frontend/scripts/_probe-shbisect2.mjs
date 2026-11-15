import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const [q, label] of [["", "SH关"], ["&sh=1&shapply=0", "SH算不用"], ["&sh=1", "SH应用"]]) {
  const p = await b.newPage({ viewport: { width: 900, height: 560 } });
  const errs = [];
  p.on("console", m => { if (/WGSL|invalid/i.test(m.text())) errs.push(m.text().slice(0,120)); });
  await p.goto(`http://localhost:5173/gpu-lab?bundle=${encodeURIComponent("/vrlab-assets/euro-living/webgpu-bundle.bin")}${q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(6000);
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  console.log(`${label}: 平均亮度=${px.meanLuma} 绘制率=${(px.ratio*100).toFixed(1)}% ${errs[0]||''}`);
  await p.close();
}
await b.close();
