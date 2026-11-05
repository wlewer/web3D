import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const q of ["sh=1", "sh=0"]) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = [];
  p.on("pageerror", e => errs.push(String(e).slice(0,200)));
  p.on("console", m => { if (/WGSL|invalid|error/i.test(m.text()) && !/404/.test(m.text())) errs.push(m.text().slice(0,200)); });
  await p.goto(`http://localhost:5173/webgpu-splat-demo.html?bundle=${encodeURIComponent("/vrlab-assets/euro-living/webgpu-bundle.bin")}&${q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__splatReady === true || window.__splatDemo?.ok === false, undefined, { timeout: 120000, polling: 300 });
  await sleep(8000);
  const px = await p.evaluate(() => window.__splatCountPixels(4));
  const sh = await p.evaluate(() => window.__splatSharpness(4));
  const d = await p.evaluate(() => window.__splatDemo);
  console.log(`${q}: ok=${d?.ok} fps=${d?.fps} 平均亮度=${px?.meanLuma} 锐利度=${sh?.grad} 非清屏=${px?(px.ratio*100).toFixed(1)+'%':'n/a'} ${errs[0]||''}`);
  await p.screenshot({ path: `test-artifacts/webgpu-sh-${q.split('=')[1]==='1'?'on':'off'}.png` });
  await p.close();
}
await b.close();
