import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 900, height: 600 } });
const logs = [];
p.on("console", m => logs.push(m.type()+": "+m.text().slice(0,200)));
p.on("pageerror", e => logs.push("PAGEERR: "+String(e).slice(0,200)));
await p.goto("http://localhost:5173/webgpu-sort-bench.html", { waitUntil: "domcontentloaded", timeout: 60000 });
try {
  await p.waitForFunction(() => window.__sortBench?.done === true, undefined, { timeout: 180000, polling: 500 });
} catch { console.log("等待超时"); }
const res = await p.evaluate(() => window.__sortBench ?? null);
console.log(JSON.stringify(res, null, 2));
const txt = await p.evaluate(() => document.getElementById("out").textContent);
console.log("---- 页面输出 ----\n" + txt);
const errs = logs.filter(l => /error|PAGEERR/i.test(l)).slice(0,4);
if (errs.length) console.log("errs:", errs);
await p.screenshot({ path: "test-artifacts/webgpu-sort-bench.png" });
await b.close();
