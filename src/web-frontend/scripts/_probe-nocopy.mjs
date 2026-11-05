import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
for (const q of ["nocopy=1", "nocopy=0"]) {
  const p = await b.newPage({ viewport: { width: 900, height: 560 } });
  const errs = [];
  p.on("console", m => { if (/Invalid/i.test(m.text())) errs.push("invalid"); });
  await p.goto(`http://localhost:5173/webgpu-splat-demo.html?n=150000&${q}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await sleep(5000);
  const d = await p.evaluate(() => window.__splatDump?.());
  console.log(q, "keys:", (d?.keys||[]).slice(0,6).join(","), "| order:", (d?.order||[]).slice(0,6).join(","), "| invalidCB:", errs.length);
  await p.close();
}
await b.close();
