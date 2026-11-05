import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
s = s.replace("const occStats: { enabled: boolean; occluded: number; tested: number; ms: number; at: number; hizAvailable: number; hizTested: number; hizDebug?: unknown; proxyBoxes?: number } =",
"const occStats: { enabled: boolean; occluded: number; tested: number; ms: number; at: number; hizAvailable: number; hizTested: number; hizDebug?: unknown; proxyBoxes?: number; proxyKind?: string } =");
s = s.replace("            occStats.proxyBoxes = -1; // -1 = 用真实网格", "            occStats.proxyBoxes = -1; // -1 = 用真实网格\n            occStats.proxyKind = 'glb';");
s = s.replace("              occStats.proxyBoxes = oj.boxes.length;", "              occStats.proxyBoxes = oj.boxes.length;\n              occStats.proxyKind = 'boxes';");
writeFileSync(p, s);
console.log("proxyKind added");
