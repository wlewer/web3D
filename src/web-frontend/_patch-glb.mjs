import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");

// 1) import GLTFLoader
s = s.replace(
  "import { createOcclusionTester } from './occlusionGpu';",
  "import { createOcclusionTester } from './occlusionGpu';\nimport { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';"
);

// 2) 优先加载 occluders.glb（真实碰撞网格 → 精确遮挡），失败再退回 occluders.json（盒子）
const anchor = "        try {\n          const occResp = await fetch(new URL('occluders.json', base).href);";
const glbBlock = [
  "        // ★ 优先用 occluders.glb（由资产碰撞网格导出 ⇒ 真实墙面/家具几何，遮挡判定才可靠）",
  "        try {",
  "          const glbUrl = new URL('occluders.glb', base).href;",
  "          const head = await fetch(glbUrl, { method: 'HEAD' });",
  "          if (head.ok) {",
  "            const gltf = await new GLTFLoader().loadAsync(glbUrl);",
  "            const proxyRoot = gltf.scene;",
  "            proxyRoot.name = '__vrlab_occluders_glb';",
  "            root.add(proxyRoot);",
  "            root.updateMatrixWorld(true);",
  "            occTester.setProxy(proxyRoot);",
  "            occStats.proxyBoxes = -1; // -1 = 用真实网格",
  "          }",
  "        } catch {",
  "          /* 没有 glb 就退回盒子代理 */",
  "        }",
  "",
  anchor,
].join("\n");
s = s.replace(anchor, glbBlock);
writeFileSync(p, s);
console.log("glb proxy wiring done");
