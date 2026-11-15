import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const ROOM = process.env.ROOM_MANIFEST || "/vrlab-tiles/baoxiang-d25/tiles-manifest.json";
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
const p = await b.newPage({ viewport: { width: 1100, height: 700 } });
const errs = [];
p.on("console", m => { if (m.type() === "error") errs.push(m.text().slice(0,150)); });
p.on("pageerror", e => errs.push("PAGEERR " + String(e).slice(0,150)));
const q = `tiles=${encodeURIComponent(ROOM)}&stream=0&vr=1&lod=0&cull=1&occ=1&occm=hiz&pose=-0.3148,1.7362,-3.0424,-0.88,2.5418,-0.3072&fov=75&t=hgpu${Date.now()}`;
const t0 = Date.now();
await p.goto(`http://localhost:5173/vr-lab?${q}`, { waitUntil: "domcontentloaded", timeout: 90000 });
try {
  await p.waitForFunction(() => { const l = window.__vrLab; if (!l) return false; if ((l.meshes?.length ?? 0) === 0) return false; const c = l.contentStats?.(); return !!c && c.std > 6; }, undefined, { timeout: 90000, polling: 250 });
} catch (e) { console.log("WAIT_FAIL", String(e).slice(0,80)); }
const paintMs = Date.now() - t0;
await p.evaluate(() => window.__vrLab.setOrbit(false));
await sleep(2500);
const st = await p.evaluate(() => ({
  gpu: (() => { const c = document.createElement("canvas"); const gl = c.getContext("webgl2"); const d = gl && gl.getExtension("WEBGL_debug_renderer_info"); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : "n/a"; })(),
  occ: window.__vrLab?.occlusion?.(), tiles: window.__vrLab?.tiles?.(),
  splats: window.__vrSummary?.()?.activeSplats?.last, content: window.__vrLab?.contentStats?.(),
  visible: (window.__vrLab?.meshes ?? []).filter(m => m.visible).length,
}));
console.log(JSON.stringify({ paintMs, ...st, errs: errs.slice(0,3) }, null, 2));
await b.close();
