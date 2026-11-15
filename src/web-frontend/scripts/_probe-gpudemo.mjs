import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1100, height: 700 } });
const logs = [];
p.on("console", m => { if (m.type() !== "log") logs.push(m.type()+": "+m.text().slice(0,300)); });
p.on("pageerror", e => logs.push("PAGEERR: "+String(e).slice(0,400)));
await p.goto("http://localhost:5173/webgpu-splat-demo.html?n=500000", { waitUntil: "domcontentloaded", timeout: 60000 });
try { await p.waitForFunction(() => window.__splatReady === true || window.__splatDemo?.ok === false, undefined, { timeout: 60000 }); } catch { console.log("等待就绪超时"); }
await sleep(5000);
const st = await p.evaluate(() => ({ demo: window.__splatDemo, hud: document.getElementById("hud").textContent }));
console.log(JSON.stringify(st, null, 2));
console.log("logs:", logs.slice(0, 5));
await p.screenshot({ path: "test-artifacts/webgpu-splat-demo.png" });
await b.close();
