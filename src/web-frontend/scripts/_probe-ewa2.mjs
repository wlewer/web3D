import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const n of [150000, 1000000]) {
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  await p.goto(`http://localhost:5173/webgpu-splat-demo.html?n=${n}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 60000, polling: 300 });
  await sleep(4000);
  const st = await p.evaluate(async () => ({ demo: window.__splatDemo, px: await window.__splatReadStats?.() }));
  console.log(`N=${n}: fps=${st.demo?.fps} 排序=${st.demo?.sortMs}ms 画面=${JSON.stringify(st.px)}`);
  if (n === 1000000) await p.screenshot({ path: "test-artifacts/webgpu-ewa-1m.png" });
  await p.close();
}
await b.close();
