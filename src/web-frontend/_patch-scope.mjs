import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
s = s.replace("if (occSelfCheck == null && occludedMeshes.size > 0 && occStats.ms < 200 && nowMs - occSelfCheckAt > 1500) {",
              "if (occSelfCheck == null && occludedMeshes.size > 0 && occStats.ms < 200 && performance.now() - occSelfCheckAt > 1500) {");
s = s.replace("            occSelfCheckAt = nowMs;", "            occSelfCheckAt = performance.now();");
s = s.replace("              const withOcc = snapshot(64, 36);", "              const withOcc = eng.snapshot(64, 36);");
s = s.replace("              const without = snapshot(64, 36);", "              const without = eng.snapshot(64, 36);");
writeFileSync(p, s);
console.log("scoped refs fixed");
