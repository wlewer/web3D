import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-hiz.mjs";
let s = readFileSync(p, "utf8");
s = s.replace("'\\n✓ ✓ 遮挡门禁通过", "'\\n✓ 遮挡门禁通过");
writeFileSync(p, s);
console.log("ok");
