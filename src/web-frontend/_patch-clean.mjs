import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
s = s.replace(
  "import { buildDepthImage, buildMaxMip, isFullyOccludedByDepth, rectMaxDepth } from './hiZ';\n",
  ""
);
// 清理不再使用的旧变量
s = s.replace("    const _hizV = new THREE.Vector3();\n", "");
s = s.replace("    const _hizRect = { x0: 0, y0: 0, x1: 0, y1: 0 };\n", "");
s = s.replace("    let hizProbed = false;\n", "");
s = s.replace("    const HIZ_W = 160;\n", "");
s = s.replace("    const HIZ_H = 90;\n", "");
s = s.replace("    const hizProj = new THREE.Matrix4();\n", "");
s = s.replace("    let hizDepthBuf: Uint32Array | null = null;\n", "");
writeFileSync(p, s);
console.log("cleaned");
