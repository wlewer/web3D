import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
s = s.replace(
  "      occStats.hizAvailable = r.available;\n      occStats.hizTested = r.tested;",
  "      occStats.hizAvailable = r.available;\n      occStats.hizTested = r.tested;\n      occStats.hizDebug = r.debug;"
);
s = s.replace(
  "const occStats = { enabled: knobsRef.current.occlusion > 0, occluded: 0, tested: 0, ms: 0, at: 0, hizAvailable: 0, hizTested: 0 };",
  "const occStats: { enabled: boolean; occluded: number; tested: number; ms: number; at: number; hizAvailable: number; hizTested: number; hizDebug?: unknown } = { enabled: knobsRef.current.occlusion > 0, occluded: 0, tested: 0, ms: 0, at: 0, hizAvailable: 0, hizTested: 0 };"
);
writeFileSync(p, s);
console.log("stats wired");
