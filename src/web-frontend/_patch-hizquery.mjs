import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
const lines = readFileSync(p, "utf8").split(/\r?\n/);
const start = lines.findIndex((l) => l.includes("const runHiZ = "));
if (start < 0) throw new Error("start not found");
let end = -1;
for (let i = start + 1; i < lines.length; i += 1) {
  if (lines[i] === "    };") { end = i; break; }
}
if (end < 0) throw new Error("end not found");
const replacement = [
  "    /**",
  "     * 遮挡剔除（GPU）：改用 **occlusion query**（见 occlusionGpu.ts 头注释）。",
  "     * 旧的\"深度回读 + max-mip\"实现保留在 hiZ.ts 里（数学部分仍有单测），",
  "     * 但真机 GPU（ANGLE/D3D11）不支持 depth readPixels，因此运行时改走本路径。",
  "     */",
  "    const runHiZ = (candidates: Array<{ mesh: SplatMesh; box: THREE.Box3 }>): Set<SplatMesh> => {",
  "      const out = new Set<SplatMesh>();",
  "      if (!hizOk || !candidates.length) return out;",
  "      if (!occTester.supported) {",
  "        hizOk = false;",
  "        return out;",
  "      }",
  "      const r = occTester.test(candidates.map((c) => c.box));",
  "      for (const i of r.occluded) out.add(candidates[i].mesh);",
  "      occStats.hizAvailable = r.available;",
  "      occStats.hizTested = r.tested;",
  "      if (!r.available && hizTestedTicks > 2) hizOk = false;",
  "      hizTestedTicks += 1;",
  "      return out;",
  "    };",
];
lines.splice(start, end - start + 1, ...replacement);
let s = lines.join("\n");
// 计数器 + tester 实例
s = s.replace("    let hizProbed = false;", "    let hizTestedTicks = 0;\n    let hizProbed = false;");
s = s.replace(
  "    const _hizV = new THREE.Vector3();",
  "    const occTester = createOcclusionTester(renderer, scene, camera, { width: 160, height: 90 });\n    const _hizV = new THREE.Vector3();"
);
s = s.replace("import { buildDepthImage, buildMaxMip, isFullyOccludedByDepth, rectMaxDepth } from './hiZ';",
  "import { buildDepthImage, buildMaxMip, isFullyOccludedByDepth, rectMaxDepth } from './hiZ';\nimport { createOcclusionTester } from './occlusionGpu';");
// occStats 增加字段
s = s.replace(
  "const occStats = { enabled: knobsRef.current.occlusion > 0, occluded: 0, tested: 0, ms: 0, at: 0 };",
  "const occStats = { enabled: knobsRef.current.occlusion > 0, occluded: 0, tested: 0, ms: 0, at: 0, hizAvailable: 0, hizTested: 0 };"
);
// hizOk 初值：只要 query 可用就算可用
s = s.replace("let hizOk = cfg.occMode === 'hiz';", "let hizOk = cfg.occMode === 'hiz' && occTester.supported;");
writeFileSync(p, s);
console.log("runHiZ replaced, spans", start, end);
