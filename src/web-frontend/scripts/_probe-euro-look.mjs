import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
const p = await b.newPage({ viewport: { width: 900, height: 560 } });
await p.goto(`http://localhost:5173/vr-lab?tiles=${encodeURIComponent("/vrlab-tiles/euro-living/tiles-manifest.json")}&stream=1&streamInit=256&occ=0&vr=1&lod=0&cull=0&t=eu2${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90000 });
await p.waitForFunction(() => { const l = window.__vrLab; if (!l) return false; if ((l.meshes?.length ?? 0) === 0) return false; const c = l.contentStats?.(); return !!c && c.std > 3; }, undefined, { timeout: 180000, polling: 250 });
await sleep(2000);
// 直方图式统计：统计画面亮度分布，判断是"全黑"还是"内容偏少"
const stats = await p.evaluate(() => {
  const s = window.__vrLab.snapshot(96, 54);
  const g = s.gray;
  const n = g.length;
  let sum = 0, min = 255, max = 0, dark = 0, bright = 0;
  for (const v of g) { sum += v; if (v < min) min = v; if (v > max) max = v; if (v < 20) dark += 1; if (v > 200) bright += 1; }
  return { mean: +(sum / n).toFixed(1), min, max, darkPct: +(dark / n * 100).toFixed(1), brightPct: +(bright / n * 100).toFixed(1), cs: window.__vrLab.contentStats(), bounds: window.__vrLab.bounds() };
});
console.log(JSON.stringify(stats, null, 2));
await p.screenshot({ path: "test-artifacts/euro-check.png" });
await b.close();
