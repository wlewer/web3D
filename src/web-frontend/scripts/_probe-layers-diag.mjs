import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1000, height: 700 } });
const Q = "tiles=%2Fvrlab-tiles%2Flayers2%2Ftiles-manifest.json&stream=0&vr=1&lod=0&cull=1&occ=0&pose=0,0.35,1.6,0,0,-1.5&fov=75&t=diagL2";
await p.goto(`http://localhost:5173/vr-lab?${Q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
await sleep(18000);
console.log(JSON.stringify(await p.evaluate(() => ({
  ready: window.__vrLab?.ready, meshes: window.__vrLab?.meshes?.length,
  content: window.__vrLab?.contentStats?.(), tiles: window.__vrLab?.tiles?.(),
  status: document.body.innerText.split("\n").filter(l => /就绪|失败/.test(l)).slice(0,2),
})), null, 2));
await b.close();
