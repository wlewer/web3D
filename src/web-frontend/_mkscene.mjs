import { writeFileSync } from "node:fs";
// 欧式客厅房：室内默认机位（世界坐标；该资产套了 180° 翻转 ⇒ 地面在世界 max.y 侧）
const scene = {
  version: 1,
  name: "euro-living",
  note: "室内扫描资产：默认机位必须放在房间内部，否则自动取景在房外/天花板上，画面会发黑。world 坐标（已含 180° 翻转）",
  pose: [1.35, 1.51, 4.59, 4.49, 1.51, -1.72],
  fov: 75,
  source: "/static-models/supersplat/4d243600（欧式客厅房，PCSOGS 包，已抽稀 25% 并空间分块）",
};
writeFileSync("public/vrlab-tiles/euro-living/scene.json", JSON.stringify(scene, null, 2) + "\n");
console.log("scene.json written");
