import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
const errs = [];
p.on("pageerror", e => errs.push(String(e)));
p.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
const Q = "tiles=%2Fvrlab-tiles%2Fcity-4x4%2Ftiles-manifest.json&stream=0&vr=1&lod=0&cull=0";
await p.goto(`http://localhost:5173/vr-lab?${Q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
await p.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 300000 });
await sleep(8000);
const st = await p.evaluate(() => ({
  stream: window.__vrLab.stream(),
  tiles: window.__vrLab.tiles(),
  loadEvents: window.__vrLab.loadEvents().length,
  meshes: window.__vrLab.meshes.length,
  status: document.body.innerText.match(/就绪[^\n]*/)?.[0] ?? null,
}));
console.log(JSON.stringify(st, null, 2));
console.log("errs", errs.slice(0, 3));
await b.close();

