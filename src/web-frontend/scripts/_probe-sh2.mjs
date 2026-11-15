import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
const errs = [];
p.on("console", m => { if (/WGSL|Invalid|invalid/i.test(m.text()) && !/404/.test(m.text())) errs.push(m.text().slice(0,150)); });
for (const [q, label] of [["", "SH开(SH1+SH2)"], ["&sh=0", "SH关"]]) {
  await p.goto(`http://localhost:5173/gpu-lab?bundle=${encodeURIComponent("/vrlab-assets/euro-living/webgpu-bundle.bin")}&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75${q}&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 180000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180000, polling: 300 });
  await sleep(7000);
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  const d = await p.evaluate(() => window.__splatDemo);
  console.log(`${label}: 亮度=${px.meanLuma} 锐利度=${sh.grad} 绘制=${(px.ratio*100).toFixed(1)}% fps=${d?.fps} ${errs[0]||''}`);
}
await b.close();
