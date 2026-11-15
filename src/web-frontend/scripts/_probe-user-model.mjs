import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
const p = await b.newPage({ viewport: { width: 1200, height: 720 } });
const errs = [];
p.on("console", m => { if (m.type() === "error") errs.push(m.text().slice(0,160)); });
p.on("pageerror", e => errs.push("PAGEERR " + String(e).slice(0,160)));
// 用户指的那个模型（模型库里的 model_url = SOG 包 meta.json）
const MODEL = "/static-models/supersplat/4d243600/meta.json";
await p.goto(`http://localhost:5173/vr-lab?model=${encodeURIComponent(MODEL)}&vr=1&lod=0&t=u1${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90000 });
await sleep(20000);
const st = await p.evaluate(() => ({
  meshes: window.__vrLab?.meshes?.length ?? 0,
  content: window.__vrLab?.contentStats?.(),
  status: document.body.innerText.split("\n").filter(l => /就绪|失败|加载/.test(l)).slice(0,3),
  err: document.body.innerText.split("\n").find(l => l.includes('失败')) ?? null,
}));
console.log(JSON.stringify({ ...st, errs: errs.slice(0,3) }, null, 2));
await p.screenshot({ path: "test-artifacts/user-model-euro-living.png" });
await b.close();
