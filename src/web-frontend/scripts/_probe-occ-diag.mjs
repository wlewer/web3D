import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1000, height: 700 } });
const errs = [];
p.on("console", m => { if (m.type() === "error") errs.push(m.text().slice(0,200)); });
p.on("pageerror", e => errs.push(String(e).slice(0,200)));
const Q = "tiles=%2Fvrlab-tiles%2Fcity-2x2%2Ftiles-manifest.json&stream=0&vr=1&lod=0&cull=1&occ=0&pose=-1.6,1.1,-1.6,1.25,0.05,1.25&fov=75&t=diagocc";
await p.goto(`http://localhost:5173/vr-lab?${Q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
await sleep(20000);
console.log(JSON.stringify(await p.evaluate(() => ({
  ready: window.__vrLab?.ready, meshes: window.__vrLab?.meshes?.length,
  content: window.__vrLab?.contentStats?.(), tiles: window.__vrLab?.tiles?.(),
  occl: window.__vrLab?.occlusion?.(),
  status: document.body.innerText.split("\n").filter(l => /就绪|失败|设备档/.test(l)).slice(0,3),
})), null, 2));
console.log("errs", errs.slice(0,4));
await b.close();
