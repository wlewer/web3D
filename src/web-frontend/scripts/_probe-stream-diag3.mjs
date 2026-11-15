import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
const errs = [];
p.on("pageerror", e => errs.push(String(e)));
p.on("console", m => { if (m.type() === "error") errs.push(m.text().slice(0,160)); });
const Q = "tiles=%2Fvrlab-tiles%2Fcity-4x4%2Ftiles-manifest.json&stream=1&streamInit=8&vr=1&lod=0&cull=0&t=xyz1";
await p.goto(`http://localhost:5173/vr-lab?${Q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
await p.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 300000 });
for (let i = 0; i < 5; i++) {
  const st = await p.evaluate(() => ({
    meshes: window.__vrLab.meshes.length,
    stream: window.__vrLab.stream(),
    status: document.body.innerText.match(/就绪[^\n]*|加载[^\n]*/)?.[0] ?? null,
    err: document.body.innerText.match(/瓦片加载失败[^\n]*/)?.[0] ?? null,
  }));
  console.log(i, JSON.stringify(st));
  await sleep(1500);
}
console.log("errs", errs.slice(0,3));
await b.close();

