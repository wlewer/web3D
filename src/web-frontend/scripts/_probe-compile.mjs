import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 900, height: 560 } });
const logs = [];
p.on("console", m => { if (/error|WGSL/i.test(m.text())) logs.push(m.text().slice(0,240)); });
await p.goto("http://localhost:5173/webgpu-splat-demo.html?n=150000", { waitUntil: "domcontentloaded", timeout: 60000 });
await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 60000, polling: 300 });
await sleep(3000);
const res = await p.evaluate(async () => ({
  compile: window.__splatCompile,
  demo: window.__splatDemo,
  dump: await window.__splatDump?.(),
}));
console.log("compile:", JSON.stringify(res.compile));
console.log("demo:", JSON.stringify({ fps: res.demo?.fps, err: res.demo?.err }));
console.log("keys:", (res.dump?.keys||[]).slice(0,8).join(","));
console.log("hist:", (res.dump?.hist||[]).slice(0,8).join(","));
console.log("order:", (res.dump?.order||[]).slice(0,8).join(","));
console.log("logs:", logs.slice(0,4));
await b.close();
