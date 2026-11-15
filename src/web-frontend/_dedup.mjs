import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-ux-euro.mjs";
let s = readFileSync(p, "utf8");
// 只保留第一处声明
const first = s.indexOf("const FIXED_POSE");
const second = s.indexOf("const FIXED_POSE", first + 1);
if (second > 0) s = s.slice(0, second) + s.slice(second).replace("const FIXED_POSE = [1.35, 1.51, 4.59, 4.49, 1.51, -1.72];", "");
writeFileSync(p, s);
console.log("dedup ok");
