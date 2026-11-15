import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1100, height: 720 } });
const logs = [];
p.on("console", m => logs.push(m.type()+": "+m.text().slice(0,200)));
p.on("pageerror", e => logs.push("PAGEERR: "+String(e).slice(0,300)));
const t0 = Date.now();
await p.goto("http://localhost:5173/webgpu-splat-demo.html?bundle=" + encodeURIComponent("/vrlab-assets/euro-living/webgpu-bundle.bin"), { waitUntil: "domcontentloaded", timeout: 180000 });
try { await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180000, polling: 300 }); console.log("ready in", Date.now()-t0, "ms"); } catch { console.log("READY TIMEOUT", Date.now()-t0); }
await sleep(9000);
const px = await p.evaluate(() => window.__splatCountPixels?.(4));
const d = await p.evaluate(() => window.__splatDemo);
console.log(`N=${d?.n} fps=${d?.fps} 排序=${d?.sortMs}ms 非清屏=${px ? (px.ratio*100).toFixed(1)+'%' : 'n/a'}`);
console.log("logs:", logs.filter(l=>/bundle|error|PAGEERR|载入/i.test(l)).slice(0,4));
await p.screenshot({ path: "test-artifacts/webgpu-real-asset.png" });
await b.close();
