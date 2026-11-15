import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
await p.goto("http://localhost:5173/vr-lab?tiles=" + encodeURIComponent("/vrlab-tiles/euro-living/tiles-manifest.json") + "&gpu=1&vr=1", { waitUntil: "domcontentloaded", timeout: 120000 });
await sleep(14000);
const f1 = await p.evaluate(() => document.querySelector("iframe")?.contentWindow?.__splatDemo?.frames ?? -1);
await sleep(2000);
const f2 = await p.evaluate(() => document.querySelector("iframe")?.contentWindow?.__splatDemo?.frames ?? -1);
const canvasSize = await p.evaluate(() => {
  const c = document.querySelector("iframe")?.contentWindow?.document?.querySelector("canvas");
  return c ? { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight, dpr: devicePixelRatio } : null;
});
console.log(`iframe 帧计数: ${f1} → ${f2}（2s 内 ${f2 - f1} 帧 ≈ ${((f2 - f1) / 2).toFixed(1)} fps）`);
console.log("canvas:", JSON.stringify(canvasSize));
await b.close();
