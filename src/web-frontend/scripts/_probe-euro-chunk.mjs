import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
async function look(url, tag) {
  const p = await b.newPage({ viewport: { width: 900, height: 560 } });
  await p.goto(`http://localhost:5173/vr-lab?model=${encodeURIComponent(url)}&vr=1&lod=0&t=${tag}${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90000 });
  try { await p.waitForFunction(() => { const l = window.__vrLab; if (!l) return false; if ((l.meshes?.length ?? 0) === 0) return false; return (l.contentStats?.()?.nonBg ?? 0) > 0.01; }, undefined, { timeout: 90000, polling: 250 }); } catch {}
  await sleep(1500);
  const st = await p.evaluate(() => { const s = window.__vrLab.snapshot(96,54); const g=s.gray; let sum=0,max=0; for(const v of g){sum+=v; if(v>max)max=v;} return { mean:+(sum/g.length).toFixed(1), max, cs: window.__vrLab.contentStats() }; });
  await p.screenshot({ path: `test-artifacts/euro-${tag}.png` });
  await p.close();
  return st;
}
console.log("chunk0(SH3):", JSON.stringify(await look("/vrlab-assets/euro-living/chunk0-from-sog.spz","chunk0-sh3")));
console.log("chunk0(SH0):", JSON.stringify(await look("/vrlab-assets/euro-living/chunk0-from-sog-sh0.spz","chunk0-sh0")));
console.log("tile_0(切块产物):", JSON.stringify(await look("/vrlab-tiles/euro-living/tiles/tile_0.spz","tile0")));
await b.close();
