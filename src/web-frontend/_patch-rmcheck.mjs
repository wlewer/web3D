import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
// 移除像素自检（本环境两种采样途径都拿不到像素，留着是假安全），改为"默认关 + 必须过门禁"
const startMark = "          // ★ 遮挡自检（每场景一次）：剔了东西就对比一帧，差异过大说明代理不可靠 ⇒ 自动关闭";
const endMark = "          }\n          if (cfg.occMode === 'hiz') {";
const i0 = s.indexOf(startMark);
if (i0 >= 0) {
  const i1 = s.indexOf("            }\n          }", i0);
  if (i1 > 0) {
    s = s.slice(0, i0) + "          // 说明：像素级自检在当前环境（canvas/RT 采样均拿不到像素）不可靠，已移除；\n          //     遮挡是否可用以门禁测得的 relErr（≤0.02）为准，默认关闭。\n" + s.slice(i1 + "            }\n          }".length);
  }
}
writeFileSync(p, s);
console.log("pixel self-check removed");
