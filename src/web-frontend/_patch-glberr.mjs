import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
s = s.replace(
  "        } catch {\n          /* 没有 glb 就退回盒子代理 */\n        }",
  "        } catch (e) {\n          // 诊断用：GLB 加载失败要说清原因（否则会静默退回盒子代理，导致误剔而无人察觉）\n          console.warn('[VRLab] occluders.glb 加载失败，退回盒子代理：', e instanceof Error ? e.message : String(e));\n        }"
);
writeFileSync(p, s);
console.log("glb error logged");
