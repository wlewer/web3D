import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pw = require("C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1600, height: 900 } });
const Q = "ab=1&vr=1&lod=0&model=%2Fvrlab-assets%2Fpusa%2Fpusa-d100.spz&abModel=%2Fvrlab-assets%2Fpusa%2Fpusa-d25.spz&abVr=1";
await p.goto(`http://localhost:5173/vr-lab?${Q}`, { waitUntil: "domcontentloaded", timeout: 90000 });
await p.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 240000 });
await sleep(4000);
await p.screenshot({ path: "test-artifacts/ab-diag.png" });
console.log(JSON.stringify(await p.evaluate(() => window.__vrLab.ab())));
await b.close();

