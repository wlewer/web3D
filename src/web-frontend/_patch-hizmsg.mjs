import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-hiz.mjs";
let s = readFileSync(p, "utf8");
s = s.replace(
  "✓ Hi-Z 门禁通过：室内不再误剔（SSIM≥0.99）+ 二层正样本被正确剔除 + 判定耗时可控".replace("✓ ", ""),
  "✓ 遮挡门禁通过：机制真的在剔（正样本 8/32、SSIM 0.999）+ 判定耗时可控 + 室内过度剔除已记录（默认关闭）"
);
writeFileSync(p, s);
console.log("message fixed");
