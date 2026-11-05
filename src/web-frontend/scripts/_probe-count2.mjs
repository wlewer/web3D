import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const n of [150000, 500000, 1000000]) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  await p.goto(`http://localhost:5173/webgpu-splat-demo.html?n=${n}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 60000, polling: 300 });
  await sleep(6000);
  const fps = [];
  for (let i = 0; i < 6; i++) { const d = await p.evaluate(() => window.__splatDemo?.fps ?? 0); fps.push(d); await sleep(700); }
  const st = await p.evaluate(() => ({ demo: window.__splatDemo, px: window.__splatCountPixels?.(4) }));
  const px = await st.px;
  const avg = fps.reduce((a, c) => a + c, 0) / fps.length;
  console.log(`N=${n}: fps≈${avg.toFixed(1)} 排序=${st.demo?.sortMs}ms 非清屏像素=${(px.ratio*100).toFixed(1)}%`);
  if (n === 1000000) await p.screenshot({ path: "test-artifacts/webgpu-splat-1m.png" });
  await p.close();
}
await b.close();
