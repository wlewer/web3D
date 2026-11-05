import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1100, height: 750 } });
const logs = [];
p.on("console", m => logs.push(`[${m.type()}] ${m.text().slice(0,180)}`));
p.on("pageerror", e => logs.push(`[pageerror] ${String(e).slice(0,200)}`));
p.on("response", r => { if (r.url().includes("baoxiang-d100")) logs.push(`[net ${r.status()}] ${r.url().split("/").slice(-2).join("/")}`); });
const Q = "tiles=%2Fvrlab-tiles%2Fbaoxiang-d100%2Ftiles-manifest.json&stream=0&vr=1&lod=0&cull=0&pose=-0.3148,1.7362,-3.0424,-0.88,2.5418,-0.3072&fov=75&t=diag1";
await p.goto(`http://localhost:5173/vr-lab?${Q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
await sleep(15000);
const st = await p.evaluate(() => ({
  ready: window.__vrLab?.ready, meshes: window.__vrLab?.meshes?.length,
  stream: window.__vrLab?.stream?.(), tiles: window.__vrLab?.tiles?.(),
  loadEvents: window.__vrLab?.loadEvents?.().length,
  statusLines: document.body.innerText.split("\n").filter(l => /就绪|失败|加载/.test(l)).slice(0,4),
}));
console.log(JSON.stringify(st, null, 2));
console.log(logs.filter(l => !l.includes("[net 200]")).slice(0, 12).join("\n"));
console.log("net200 count:", logs.filter(l => l.includes("[net 200]")).length);
await b.close();
