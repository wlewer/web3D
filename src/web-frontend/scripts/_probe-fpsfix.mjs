import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
// A) 直开 /gpu-lab
const p1 = await b.newPage({ viewport: { width: 1280, height: 760 } });
await p1.goto(`http://localhost:5173/gpu-lab?wgTiles=${encodeURIComponent("/vrlab-tiles/euro-living/webgpu-tiles.json")}&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75`, { waitUntil: "domcontentloaded", timeout: 120000 });
await p1.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 120000, polling: 300 });
await sleep(8000);
const d1 = await p1.evaluate(() => window.__splatDemo);
const f1 = await p1.evaluate(() => window.__splatDemo.frames); await sleep(2000);
const f2 = await p1.evaluate(() => window.__splatDemo.frames);
console.log(`直开: 计数器fps=${d1?.fps} 实测=${((f2-f1)/2).toFixed(1)}`);
await p1.close();
// B) 研发界面 iframe
const p2 = await b.newPage({ viewport: { width: 1280, height: 760 } });
await p2.goto("http://localhost:5173/vr-lab?tiles=" + encodeURIComponent("/vrlab-tiles/euro-living/tiles-manifest.json") + "&gpu=1&vr=1", { waitUntil: "domcontentloaded", timeout: 120000 });
await sleep(14000);
const d2 = await p2.evaluate(() => document.querySelector("iframe")?.contentWindow?.__splatDemo);
const g1 = await p2.evaluate(() => document.querySelector("iframe")?.contentWindow?.__splatDemo?.frames); await sleep(2000);
const g2 = await p2.evaluate(() => document.querySelector("iframe")?.contentWindow?.__splatDemo?.frames);
console.log(`iframe: 计数器fps=${d2?.fps} 实测=${((g2-g1)/2).toFixed(1)}`);
const hud = await p2.evaluate(() => document.body.innerText.split("\n").filter(l=>/GPU 路径 ·/.test(l)).slice(0,1));
console.log("面板:", hud[0]);
await p2.screenshot({ path: "test-artifacts/vrlab-gpu-hud.png" });
await b.close();
