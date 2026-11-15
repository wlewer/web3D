import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-ux-euro.mjs";
let s = readFileSync(p, "utf8");
// 画质对照：两边都用**同一个显式机位**（否则各按自己 bounds 算，SSIM 没有可比性）
s = s.replace(
  "const { page: page50, errs: errs50 } = await open(D50, 'ux50');",
  "const { page: page50, errs: errs50 } = await open(D50, 'ux50');"
);
s = s.replace(
`await page50.evaluate(() => {
  const b = window.__vrLab.bounds();
  const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
  const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
  const cy = b.min[1] + sy * 0.5;
  window.__vrLab.setPose([cx - sx * 0.15, cy, cz + sz * 0.25, cx + sx * 0.15, cy, cz - sz * 0.3]);
});`,
`// ★ 用同一组"显式机位"（scenes 各自 bounds 可能有微小差异，按 bounds 算会让 SSIM 失真）
const FIXED_POSE = [1.35, 1.51, 4.59, 4.49, 1.51, -1.72];
await page50.evaluate((pose) => window.__vrLab.setPose(pose), FIXED_POSE);`
);
// 25% 侧也用同一机位
s = s.replace(
`await page.evaluate(() => {
  const b = window.__vrLab.bounds();
  const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
  const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
  const cy = b.min[1] + sy * 0.5;
  window.__vrLab.setPose([cx - sx * 0.15, cy, cz + sz * 0.25, cx + sx * 0.15, cy, cz - sz * 0.3]);
});
const s6b = await step('⑥b 室内机位', null, 'ux-6b-inside.png');`,
`const FIXED_POSE = [1.35, 1.51, 4.59, 4.49, 1.51, -1.72]; // 与画质对照共用同一机位
await page.evaluate((pose) => window.__vrLab.setPose(pose), FIXED_POSE);
const s6b = await step('⑥b 室内机位', null, 'ux-6b-inside.png');`
);
writeFileSync(p, s);
console.log("gate uses fixed pose");
