import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const cases = [
  ["分块模式", "/vr-lab?tiles=" + encodeURIComponent("/vrlab-tiles/euro-living/tiles-manifest.json") + "&gpu=1&vr=1"],
  ["单文件 bundle 模式", "/vr-lab?model=" + encodeURIComponent("/vrlab-assets/euro-living/webgpu-bundle.bin") + "&gpu=1&vr=1"],
];
for (const [label, path] of cases) {
  const p = await b.newPage({ viewport: { width: 1200, height: 720 } });
  await p.goto("http://localhost:5173" + path, { waitUntil: "domcontentloaded", timeout: 120000 });
  await sleep(12000);
  const st = await p.evaluate(() => {
    const f = document.querySelector("iframe");
    const w = f?.contentWindow;
    return { iframe: !!f, src: f?.getAttribute("src")?.slice(0, 90), ready: w?.__splatReady ?? null, wg: w?.__wgStats ?? null, demo: w?.__splatDemo ?? null };
  });
  const px = await p.evaluate(() => document.querySelector("iframe")?.contentWindow?.__splatCountPixels?.(4) ?? null);
  console.log(`${label}: iframe=${st.iframe} ready=${st.ready} 块=${st.wg?.tiles ?? '-'} 高斯=${st.wg?.splats ?? st.demo?.n} fps=${st.demo?.fps} 非清屏=${px ? (px.ratio*100).toFixed(1)+'%' : 'n/a'}`);
  console.log(`   src=${st.src}`);
  await p.close();
}
await b.close();
