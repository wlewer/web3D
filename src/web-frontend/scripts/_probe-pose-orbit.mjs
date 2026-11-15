import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const URL_ = "http://localhost:5173/vr-lab?model=%2Fstatic-models%2Fztx%2F10-29%2F%25E5%25BB%25B6%25E7%25A7%25AF%25E8%2583%25A4%25E5%25A5%25BD9%25E5%258F%25B7%25E5%258C%2585%25E5%258E%25A2.sog&pose=-0.3148,1.7362,-3.0424,-0.88,2.5418,-0.3072&fov=75";
const b = await pw.chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
const errs = [];
p.on("console", m => { if (m.type() === "error") errs.push(m.text().slice(0,200)); });
p.on("pageerror", e => errs.push("PAGEERR " + String(e).slice(0,300)));
await p.goto(URL_ + "&t=diag1", { waitUntil: "domcontentloaded", timeout: 120000 });
await sleep(15000);
const before = await p.evaluate(() => ({
  ready: window.__vrLab?.ready, meshes: window.__vrLab?.meshes?.length,
  content: window.__vrLab?.contentStats?.(), cam: window.__vrLab?.cameraInfo?.(),
  mode: window.__vrLab?.cameraMode?.(),
  status: document.body.innerText.split("\n").filter(l => /就绪|失败|设备档|相机模式/.test(l)).slice(0,6),
}));
// 模拟鼠标拖拽（环绕）
await p.mouse.move(640, 420); await p.mouse.down(); await p.mouse.move(820, 430, { steps: 12 }); await p.mouse.up();
await sleep(800);
const afterDrag = await p.evaluate(() => window.__vrLab?.cameraInfo?.());
// 切飞行 + 按 W
await p.evaluate(() => window.__vrLab.setCameraMode("fly"));
await p.keyboard.down("KeyW"); await sleep(700); await p.keyboard.up("KeyW"); await sleep(300);
const afterFly = await p.evaluate(() => ({ cam: window.__vrLab.cameraInfo(), mode: window.__vrLab.cameraMode() }));
console.log(JSON.stringify({ before, afterDrag, afterFly }, null, 2));
console.log("errs", errs.slice(0,4));
await b.close();
