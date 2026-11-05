import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized", "--enable-unsafe-webgpu"] });
const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
await p.goto(`http://localhost:5173/gpu-lab?wgTiles=${encodeURIComponent("/vrlab-tiles/euro-living/webgpu-tiles.json")}&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75&gpuprof=1&dpr=1&t=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 180000 });
await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180000, polling: 300 });
// 一次 evaluate 内部连续量 6 个窗口（避免外部 evaluate 干扰），并同时记录 JS 堆
const seq = await p.evaluate(async () => {
  const out = [];
  for (let i = 0; i < 6; i++) {
    const f1 = window.__splatDemo.frames, t1 = performance.now();
    await new Promise(r => setTimeout(r, 2000));
    const f2 = window.__splatDemo.frames, t2 = performance.now();
    out.push({ fps: +((f2 - f1) / ((t2 - t1) / 1000)).toFixed(1), heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null, prof: window.__splatProf() });
  }
  return out;
});
seq.forEach((s, i) => console.log(`窗口${i + 1}: ${s.fps}fps · 堆=${s.heapMB}MB · GPU总=${s.prof?.total}ms (render ${s.prof?.render})`));
await b.close();
