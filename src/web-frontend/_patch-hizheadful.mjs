import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-hiz.mjs";
let s = readFileSync(p, "utf8");
s = s.replace(
  "const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });",
  `// HEADFUL=1 ⇒ 用真实 GPU 跑（headless 下只有 SwiftShader，深度回读不可用）
const HEADFUL = process.env.HEADFUL === '1';
const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized'] : ['--enable-unsafe-swiftshader'],
});`
);
// 室内场景换成完整 32 块（真机 GPU 扛得住），更接近生产
s = s.replace(
  "const ROOM = '/vrlab-tiles/baoxiang-d25/tiles-manifest.json';",
  "const ROOM = process.env.ROOM_MANIFEST || '/vrlab-tiles/baoxiang-d100/tiles-manifest.json';"
);
writeFileSync(p, s);
console.log("headful switch added");
