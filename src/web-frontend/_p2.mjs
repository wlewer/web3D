import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
const block = [
  "        try {",
  "          const scResp = await fetch(new URL('scene.json', base).href);",
  "          if (scResp.ok) {",
  "            const sj = (await scResp.json()) as { pose?: number[]; fov?: number };",
  "            if (Array.isArray(sj.pose) && sj.pose.length >= 6 && sj.pose.every((v) => Number.isFinite(Number(v)))) {",
  "              const v = sj.pose.map(Number);",
  "              scenePose = { position: [v[0], v[1], v[2]], target: [v[3], v[4], v[5]] };",
  "            }",
  "            if (typeof sj.fov === 'number' && sj.fov >= 10 && sj.fov <= 140) sceneFov = sj.fov;",
  "          }",
  "        } catch {",
  "          /* 没有 scene.json 就走自动取景 */",
  "        }",
  "",
  "        try {",
  "          const occResp = await fetch(new URL('occluders.json', base).href);",
].join("\n");
s = s.replace("        try {\n          const occResp = await fetch(new URL('occluders.json', base).href);", block);
writeFileSync(p, s);
console.log("loader ok");
