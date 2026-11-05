import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const cases = [
  ["/vrlab-assets/euro-living/wgpu-sh-ch.bin", "", "通道优先 + SH关"],
  ["/vrlab-assets/euro-living/wgpu-sh-ch.bin", "&sh=1", "通道优先 + SH应用"],
  ["/vrlab-assets/euro-living/wgpu-sh-cm.bin", "&sh=1", "系数优先 + SH应用"],
];
for (const [bin, q, label] of cases) {
  const p = await b.newPage({ viewport: { width: 900, height: 560 } });
  const errs = [];
  p.on("console", m => { if (/WGSL|invalid/i.test(m.text())) errs.push(m.text().slice(0,120)); });
  await p.goto(`http://localhost:5173/gpu-lab?bundle=${encodeURIComponent(bin)}${q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(6000);
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  console.log(`${label}: 亮度=${px.meanLuma} 锐利度=${sh.grad} 绘制=${(px.ratio*100).toFixed(1)}% ${errs[0]||''}`);
  await p.close();
}
await b.close();
