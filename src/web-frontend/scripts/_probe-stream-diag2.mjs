import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
p.on("console", m => { if (m.type() === "error") console.log("ERR", m.text().slice(0, 200)); });
const Q = "tiles=%2Fvrlab-tiles%2Fcity-4x4%2Ftiles-manifest.json&stream=0&vr=1&lod=0&cull=0";
await p.goto(`http://localhost:5173/vr-lab?${Q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
await p.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 300000 });
await sleep(6000);
const st = await p.evaluate(() => {
  const lab = window.__vrLab;
  const scene = lab.spark?.parent ?? null;
  return {
    meshesLen: lab.meshes.length,
    sceneChildren: scene ? scene.children.length : null,
    stream: lab.stream(),
    loadEvents: lab.loadEvents().length,
    status: document.body.innerText.match(/就绪[^\n]*/)?.[0] ?? null,
  };
});
console.log(JSON.stringify(st, null, 2));
await b.close();

