import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
const errs = [];
p.on("pageerror", e => errs.push(String(e).slice(0,200)));
const url = "http://localhost:5173/vr-lab?tiles=" + encodeURIComponent("/vrlab-tiles/euro-living/tiles-manifest.json") + "&gpu=1&vr=1";
await p.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
await sleep(12000);
const st = await p.evaluate(() => {
  const f = document.querySelector("iframe");
  const w = f?.contentWindow;
  return {
    hasIframe: !!f,
    src: f?.getAttribute("src"),
    innerReady: w?.__splatReady ?? null,
    innerDemo: w?.__splatDemo ?? null,
    innerWg: w?.__wgStats ?? null,
    hudText: document.body.innerText.split("\n").filter(l => /渲染路径|GPU|WebGL/.test(l)).slice(0,4),
  };
});
console.log(JSON.stringify(st, null, 1));
console.log("errs:", errs.slice(0,2));
await p.screenshot({ path: "test-artifacts/vrlab-gpu-path.png" });
await b.close();
