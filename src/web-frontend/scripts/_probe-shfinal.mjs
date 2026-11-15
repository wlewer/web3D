import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const CAM = "&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75";
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const [q, label] of [["", "SH关"], ["&sh=1", "SH应用"]]) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = [];
  p.on("console", m => { if (/WGSL|invalid/i.test(m.text())) errs.push(m.text().slice(0,120)); });
  await p.goto(`http://localhost:5173/gpu-lab?bundle=${encodeURIComponent("/vrlab-assets/euro-living/webgpu-bundle.bin")}${CAM}${q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
  await sleep(7000);
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  console.log(`${label}: 亮度=${px.meanLuma} 锐利度=${sh.grad} 绘制=${(px.ratio*100).toFixed(1)}% ${errs[0]||''}`);
  await p.screenshot({ path: `test-artifacts/gpulab-sh-${q ? 'on' : 'off'}.png` });
  await p.close();
}
await b.close();
