import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-hiz.mjs";
let s = readFileSync(p, "utf8");
// stream=0（全量预载）在真机 headful 下会把页面卡到没有内容；改用流式一次载满（等价覆盖全部块，且是生产路径）
s = s.replace(
  "&stream=0&vr=1&lod=0&cull=1&occ=${occ}&occm=${occm}",
  "&stream=1&streamInit=512&vr=1&lod=0&cull=1&occ=${occ}&occm=${occm}"
);
writeFileSync(p, s);
console.log("gate uses streaming full-load now");
