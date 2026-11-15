import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
async function run(tiles, tag, pose) {
  const p = await b.newPage({ viewport: { width: 1100, height: 660 } });
  const logs = [];
  p.on("console", m => { if (m.type() !== "log") logs.push(m.text().slice(0,160)); });
  const poseQ = pose ? `&pose=${encodeURIComponent(pose)}` : "";
  await p.goto(`http://localhost:5173/vr-lab?tiles=${encodeURIComponent(tiles)}&stream=1&streamInit=256&occ=1&vr=1&lod=0&cull=1${poseQ}&t=${tag}${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await p.waitForFunction(() => { const l = window.__vrLab; if (!l || (l.meshes?.length ?? 0) === 0) return false; return (l.contentStats?.()?.nonBg ?? 0) > 0.05; }, undefined, { timeout: 240000, polling: 250 });
  await sleep(6000); // 等自检跑完
  const st = await p.evaluate(() => ({ occ: window.__vrLab.occlusion(), knobs: window.__vrLab.knobs(), vis:(window.__vrLab.meshes??[]).filter(m=>m.visible).length, splats: window.__vrSummary().activeSplats.last }));
  await p.screenshot({ path: `test-artifacts/${tag}.png` });
  await p.close();
  console.log(`${tag}: proxy=${st.occ.proxyKind ?? 'none'} occluded=${st.occ.occluded}/${st.occ.tested} selfCheck=${st.occ.selfCheck} relErr=${st.occ.selfCheckRelErr} occ开关=${st.knobs.occlusion} 可见=${st.vis} 高斯=${st.splats}`);
  const warn = logs.filter(l => /遮挡自检|glb|occlud/i.test(l)).slice(0,2);
  if (warn.length) console.log("   ", warn.join(" | "));
}
// ① 真实客厅（GLB 碰撞外壳代理）—— 预期自检不通过、自动关闭
await run("/vrlab-tiles/euro-living/tiles-manifest.json", "selfcheck-euro", "1.35,1.51,4.59,4.49,1.51,-1.72");
// ② 二层对照（隔板代理，精确）—— 预期自检通过、保持开启
await run("/vrlab-tiles/layers2/tiles-manifest.json", "selfcheck-layers2", "0,0.35,1.6,0,0,-1.5");
await b.close();
