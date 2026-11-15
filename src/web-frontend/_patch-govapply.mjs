import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
let n = 0;
// 1) pump 里的 targetRatioOf：套上 Governor 的档位上限
const anchor1 = `              const raw = targetRatioOf(e);`;
if (s.includes(anchor1)) {
  s = s.replace(anchor1, `              // ★ Governor 降档时压低"允许的最高档"（降高斯数才是有效杠杆，见 governor.ts 注释）\n              const capRatio = GOV_LEVELS[govStateRef.current.level]?.tileLevelCap ?? 100;\n              const raw0 = targetRatioOf(e);\n              const raw = Math.min(raw0, capRatio);`);
  n += 1;
}
// 2) 常驻预算乘上 residentScale
const anchor2 = `            const budgetMB = knobsRef.current.streamMaxResidentMB;`;
if (s.includes(anchor2)) {
  s = s.replace(anchor2, `            const govLv = GOV_LEVELS[govStateRef.current.level];\n            const residentScale = govLv?.residentScale ?? 1;\n            const budgetMB = knobsRef.current.streamMaxResidentMB * residentScale;`);
  n += 1;
}
const anchor3 = `            const budget = knobsRef.current.streamMaxResident;`;
if (s.includes(anchor3)) {
  s = s.replace(anchor3, `            const budget = Math.max(1, Math.round(knobsRef.current.streamMaxResident * residentScale));`);
  n += 1;
}
writeFileSync(p, s);
console.log("patched anchors:", n);
