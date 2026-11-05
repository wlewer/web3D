import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
// 盒子代理只在"没有 GLB"时才装配（否则会覆盖掉真实网格代理 —— 实测过：relErr 0.39 就是这么来的）
s = s.replace(
  "          const occResp = await fetch(new URL('occluders.json', base).href);\n          if (occResp.ok) {",
  "          const occResp = occStats.proxyKind === 'glb' ? ({ ok: false } as Response) : await fetch(new URL('occluders.json', base).href);\n          if (occResp.ok) {"
);
writeFileSync(p, s);
console.log("boxes no longer override glb");
