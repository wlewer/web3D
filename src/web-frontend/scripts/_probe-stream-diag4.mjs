import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1000, height: 700 } });
const Q = "tiles=%2Fvrlab-tiles%2Fcity-4x4%2Ftiles-manifest.json&stream=1&streamInit=8&vr=1&lod=0&cull=0&t=diag";
await p.goto(`http://localhost:5173/vr-lab?${Q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
await sleep(9000);
const st = await p.evaluate(() => {
  const c = window.__vrLab?.config ?? {};
  return { ready: window.__vrLab?.ready, stream: c.stream, streamInit: c.streamInit, tiles: c.tiles, meshes: window.__vrLab?.meshes?.length, streamStat: window.__vrLab?.stream?.(), loadEvents: window.__vrLab?.loadEvents?.().length, status: document.body.innerText.split("\n").filter(l => /就绪|加载瓦片|失败/.test(l)).slice(0,3) };
});
console.log(JSON.stringify(st, null, 2));
await b.close();
