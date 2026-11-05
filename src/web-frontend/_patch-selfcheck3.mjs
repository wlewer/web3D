import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");

// ① GLB 存在性检查：vite 对缺失文件会回退 index.html（content-type: text/html）⇒ 不能只看 ok
s = s.replace(
  "          const head = await fetch(glbUrl, { method: 'HEAD' });\n          if (head.ok) {",
  "          const head = await fetch(glbUrl, { method: 'HEAD' });\n          const ctype = (head.headers.get('content-type') || '').toLowerCase();\n          const looksLikeGlb = ctype.includes('gltf') || ctype.includes('octet-stream') || ctype.includes('model/');\n          if (head.ok && looksLikeGlb) {"
);

// ② 自检里"无遮挡"那一帧必须**恢复 visible**（否则两组一样，relErr 假 0）
s = s.replace(
  "              const saved = new Set(occludedMeshes);\n              occludedMeshes.clear();",
  "              const saved = new Set(occludedMeshes);\n              const savedVisible: SplatMesh[] = [];\n              for (const m of saved) if (m.visible === false) { m.visible = true; savedVisible.push(m); }\n              occludedMeshes.clear();"
);
s = s.replace(
  "              for (const m of saved) occludedMeshes.add(m);",
  "              for (const m of saved) occludedMeshes.add(m);\n              for (const m of savedVisible) m.visible = false;"
);
writeFileSync(p, s);
console.log("self-check fixes applied");
