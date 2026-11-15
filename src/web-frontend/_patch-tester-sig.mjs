import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
// 新的 tester 签名去掉 scene 参数（改为"盒子互为遮挡体"）
s = s.replace(
  "const occTester = createOcclusionTester(renderer, scene, camera, { width: 160, height: 90 });",
  "const occTester = createOcclusionTester(renderer, camera, { width: 160, height: 90, maxBoxes: 48 });"
);
writeFileSync(p, s);
console.log("ok");
