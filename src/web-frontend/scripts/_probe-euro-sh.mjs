import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
async function look(url, tag) {
  const p = await b.newPage({ viewport: { width: 900, height: 560 } });
  await p.goto(`http://localhost:5173/vr-lab?model=${encodeURIComponent(url)}&vr=1&lod=0&t=${tag}${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90000 });
  try {
    await p.waitForFunction(() => { const l = window.__vrLab; if (!l) return false; if ((l.meshes?.length ?? 0) === 0) return false; const c = l.contentStats?.(); return !!c && c.std > 3; }, undefined, { timeout: 120000, polling: 250 });
  } catch { }
  await sleep(2000);
  const st = await p.evaluate(() => {
    const s = window.__vrLab.snapshot(96, 54); const g = s.gray;
    let sum = 0, max = 0, dark = 0;
    for (const v of g) { sum += v; if (v > max) max = v; if (v < 20) dark++; }
    return { mean: +(sum / g.length).toFixed(1), max, darkPct: +(dark / g.length * 100).toFixed(1), meshes: window.__vrLab.meshes.length, cs: window.__vrLab.contentStats() };
  });
  await p.screenshot({ path: `test-artifacts/euro-${tag}.png` });
  await p.close();
  return st;
}
const sh3 = await look("/vrlab-assets/euro-living/euro-d25-sh3.spz", "sh3");
console.log("SH3 单文件:", JSON.stringify(sh3));
const sh0 = await look("/vrlab-assets/euro-living/euro-d25-sh0.spz", "sh0");
console.log("SH0 单文件:", JSON.stringify(sh0));
await b.close();
