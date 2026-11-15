import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
const decl = [
  "    /** 场景自带默认机位（tiles 目录下的 scene.json）：室内扫描的「正确第一眼」就靠它 */",
  "    let scenePose: { position: [number, number, number]; target: [number, number, number] } | null = null;",
  "    let sceneFov: number | null = null;",
  "    let residentMBProvider: (() => number) | null = null;",
].join("\n");
s = s.replace("    let residentMBProvider: (() => number) | null = null;", decl);
writeFileSync(p, s);
console.log("decl ok");
