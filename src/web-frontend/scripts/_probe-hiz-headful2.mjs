import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const ROOM = "/vrlab-tiles/baoxiang-d25/tiles-manifest.json";
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
const p = await b.newPage({ viewport: { width: 1100, height: 700 } });
const logs = [];
p.on("console", m => logs.push(`${m.type()}: ${m.text().slice(0,200)}`));
p.on("pageerror", e => logs.push("PAGEERR " + String(e).slice(0,200)));
const q = `tiles=${encodeURIComponent(ROOM)}&stream=1&streamInit=6&vr=1&lod=0&cull=1&occ=1&occm=hiz&pose=-0.3148,1.7362,-3.0424,-0.88,2.5418,-0.3072&fov=75&t=hgpu2${Date.now()}`;
await p.goto(`http://localhost:5173/vr-lab?${q}`, { waitUntil: "domcontentloaded", timeout: 90000 });
await sleep(20000);
const st = await p.evaluate(() => ({
  mounts: (window).__vrLabMounts,
  ready: window.__vrLab?.ready, stale: window.__vrLab?.stale,
  meshes: window.__vrLab?.meshes?.length,
  tiles: window.__vrLab?.tiles?.(),
  stream: window.__vrLab?.stream?.(),
  occ: window.__vrLab?.occlusion?.(),
  status: document.body.innerText.split("\n").filter(l => /就绪|失败|加载中/.test(l)).slice(0,3),
  loadEvents: window.__vrLab?.loadEvents?.()?.length ?? null,
}));
console.log(JSON.stringify(st, null, 2));
console.log("logs:", logs.filter(l => /error|warn|PAGEERR/i.test(l)).slice(0,6));
await b.close();
