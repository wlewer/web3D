import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1200, height: 800 } });
for (const s of ["0", "1"]) {
  const Q = `tiles=%2Fvrlab-tiles%2Fbaoxiang-d100%2Ftiles-manifest.json&stream=${s}&streamInit=8&vr=1&lod=0&cull=1&pose=-0.3148,1.7362,-3.0424,-0.88,2.5418,-0.3072&fov=75&t=dbg${s}`;
  await p.goto(`http://localhost:5173/vr-lab?${Q}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 300000 });
  await sleep(4000);
  console.log("stream=" + s, JSON.stringify(await p.evaluate(() => ({
    mounts: window.__vrLabMounts, meshes: window.__vrLab.meshes.length,
    stream: window.__vrLab.stream(), events: window.__vrLab.loadEvents().length,
  }))));
}
await b.close();

