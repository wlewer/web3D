import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
s = s.replace("    // ── Hi-Z（GPU 深度金字塔）遮挡：低分辨率深度回读 + max-mip，保守判定\"是否被完全盖住\" ──\n    let hizRT: THREE.WebGLRenderTarget | null = null;\n", "    // ── GPU 遮挡剔除（occlusion query）：160×90 低分辨率深度 + 代理盒撞深度，结果异步取 ──\n");
s = s.replace("    let hizMip: ReturnType<typeof buildMaxMip> | null = null;\n", "");
s = s.replace("      try {\n        hizRT?.dispose();\n      } catch {\n        /* noop */\n      }\n", "      try {\n        occTester.dispose();\n      } catch {\n        /* noop */\n      }\n");
writeFileSync(p, s);
console.log("ok");
