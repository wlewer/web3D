import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
const errs = [];
p.on("console", m => { if (/error|invalid/i.test(m.type()+m.text())) errs.push(m.text().slice(0,160)); });
await p.goto("http://localhost:5173/webgpu-splat-demo.html?n=150000", { waitUntil: "domcontentloaded", timeout: 60000 });
await sleep(6000);
const st = await p.evaluate(() => {
  const s = window.__splatDemo || {};
  return { fps: s.fps, sortMs: s.sortMs, ok: s.ok };
});
console.log("state:", JSON.stringify(st), "errors:", errs.length);
if (errs.length) console.log("first:", errs[0]);
// 画面是否有内容（用 canvas 采样统计）
const px = await p.evaluate(() => {
  const c = document.querySelector("canvas");
  const t = document.createElement("canvas"); t.width = 64; t.height = 40;
  const g = t.getContext("2d"); g.drawImage(c, 0, 0, 64, 40);
  const d = g.getImageData(0,0,64,40).data;
  let sum=0,max=0,nonbg=0;
  for (let i=0;i<d.length;i+=4){ const v=(d[i]+d[i+1]+d[i+2])/3; sum+=v; if(v>max)max=v; if(v>12)nonbg++; }
  return { mean:+(sum/(d.length/4)).toFixed(1), max, nonBgPct:+(nonbg/(d.length/4)*100).toFixed(1) };
});
console.log("画面:", JSON.stringify(px));
await p.screenshot({ path: "test-artifacts/webgpu-ewa.png" });
await b.close();
