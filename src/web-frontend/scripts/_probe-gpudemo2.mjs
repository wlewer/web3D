import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const n of [150000, 1000000]) {
  const p = await b.newPage({ viewport: { width: 1100, height: 700 } });
  await p.goto(`http://localhost:5173/webgpu-splat-demo.html?n=${n}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  try { await p.waitForFunction(() => window.__splatReady === true || window.__splatDemo?.ok === false, undefined, { timeout: 60000 }); } catch {}
  await sleep(6000);
  const st = await p.evaluate(() => window.__splatDemo);
  console.log(`N=${n}: fps=${st?.fps} 排序提交=${st?.sortMs}ms ok=${st?.ok}`);
  if (n === 150000) await p.screenshot({ path: "test-artifacts/webgpu-splat-demo.png" });
  await p.close();
}
await b.close();
