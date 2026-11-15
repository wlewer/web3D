import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
const TILES = "/vrlab-tiles/euro-living/tiles-manifest.json";

async function run(label, extra) {
  const p = await b.newPage({ viewport: { width: 1200, height: 700 } });
  const token = Date.now();
  const t0 = Date.now();
  await p.goto(`http://localhost:5173/vr-lab?tiles=${encodeURIComponent(TILES)}&stream=1&streamInit=256&vr=1&lod=0&cull=1${extra}&t=${token}`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await p.waitForFunction(() => { const l = window.__vrLab; if (!l || (l.meshes?.length ?? 0) === 0) return false; return (l.contentStats?.()?.nonBg ?? 0) > 0.05; }, undefined, { timeout: 240000, polling: 200 });
  const firstPaint = Date.now() - t0;
  const atPaint = await p.evaluate(() => ({ stream: window.__vrLab.stream(), level: window.__vrLab.levelStats() }));
  // 稳定（等档位分布连续两次相同）
  let prev = "";
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    const cur = JSON.stringify(await p.evaluate(() => window.__vrLab.levelStats().dist));
    if (cur === prev && i > 2) break;
    prev = cur;
  }
  const settled = await p.evaluate(() => ({ stream: window.__vrLab.stream(), level: window.__vrLab.levelStats(), cs: window.__vrLab.contentStats(), splats: window.__vrSummary().activeSplats.last }));
  await p.screenshot({ path: `test-artifacts/tune-${label}.png` });
  await p.close();
  console.log(`${label.padEnd(22)} 首屏 ${String(firstPaint).padStart(5)}ms · 首屏档位 ${JSON.stringify(atPaint.level.dist ?? atPaint.stream?.dbg?.firstPaintDist ?? {})} · 稳定态 ${JSON.stringify(settled.level.dist)} · 常驻 ${settled.stream.mb}MB · 高斯 ${settled.splats}`);
  return { firstPaint, atPaint, settled };
}
const a = await run("fpr25", "&fpr=25");
const c = await run("fpr100", "&fpr=100");
const d = await run("smb8", "&fpr=25&smb=8&smr=512");
console.log(JSON.stringify({ fpr25: { first: a.firstPaint, mb: a.settled.stream.mb }, fpr100: { first: c.firstPaint, mb: c.settled.stream.mb }, smb8: { mb: d.settled.stream.mb, limit: d.settled.stream.limitMB, loaded: d.settled.stream.loaded } }, null, 2));
await b.close();
