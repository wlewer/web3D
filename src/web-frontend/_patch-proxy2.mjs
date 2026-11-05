import { readFileSync, writeFileSync } from "node:fs";
let s = readFileSync("src/vrlab/occlusionGpu.ts", "utf8");
// tester 暴露 setProxy
s = s.replace(
  "  return {\n    supported,\n    test,",
  "  return {\n    supported,\n    /** 运行时装配代理几何（不透明网格）；给了就走\u201c撞真实深度\u201d的精确路径 */\n    setProxy: (obj: THREE.Object3D | null) => {\n      proxyRef = obj;\n    },\n    hasProxy: () => !!proxyRef,\n    test,"
);
s = s.replace(
  "  const proxy = opts.proxyScene ?? null;\n  const useProxy = () => !!proxy;\n",
  "  let proxyRef: THREE.Object3D | null = opts.proxyScene ?? null;\n  const useProxy = () => !!proxyRef;\n"
);
s = s.replace("          renderer.render(proxy as THREE.Object3D, camera);", "          renderer.render(proxyRef as THREE.Object3D, camera);");
writeFileSync("src/vrlab/occlusionGpu.ts", s);

let p = readFileSync("src/vrlab/VrLabPage.tsx", "utf8");
// 载入 occluders.json（与 tiles-manifest 同目录，可选）
p = p.replace(
  "        residentMBProvider = () => {",
  `        /**
         * 代理几何（可选）：与 tiles-manifest.json 同目录的 occluders.json。
         * 有了它，遮挡剔除走"撞真实深度"的精确路径（splat 不写深度，没有代理只能靠块盒子，室内会误剔）。
         * ★ 挂到 root 下：代理盒子在 manifest 局部空间，需跟随 root 的朝向变换（否则和瓦片对不上）。
         */
        try {
          const occResp = await fetch(new URL('occluders.json', base).href);
          if (occResp.ok) {
            const oj = (await occResp.json()) as { boxes?: Array<{ center: number[]; size: number[]; name?: string }> };
            if (Array.isArray(oj.boxes) && oj.boxes.length) {
              const geo = new THREE.BoxGeometry(1, 1, 1);
              const mat = new THREE.MeshBasicMaterial({ color: 0x000000 });
              const proxyRoot = new THREE.Group();
              proxyRoot.name = '__vrlab_occluders';
              for (const b of oj.boxes) {
                if (!Array.isArray(b.center) || !Array.isArray(b.size)) continue;
                const m = new THREE.Mesh(geo, mat);
                m.position.set(Number(b.center[0]), Number(b.center[1]), Number(b.center[2]));
                m.scale.set(Number(b.size[0]), Number(b.size[1]), Number(b.size[2]));
                m.updateMatrix();
                m.matrixAutoUpdate = false;
                proxyRoot.add(m);
              }
              root.add(proxyRoot);
              proxyRoot.updateMatrixWorld(true);
              occTester.setProxy(proxyRoot);
              occStats.proxyBoxes = oj.boxes.length;
            }
          }
        } catch {
          /* 没有代理几何就退化为"块盒子互遮挡" */
        }

        residentMBProvider = () => {`
);
p = p.replace(
  "const occStats: { enabled: boolean; occluded: number; tested: number; ms: number; at: number; hizAvailable: number; hizTested: number; hizDebug?: unknown } =",
  "const occStats: { enabled: boolean; occluded: number; tested: number; ms: number; at: number; hizAvailable: number; hizTested: number; hizDebug?: unknown; proxyBoxes?: number } ="
);
writeFileSync("src/vrlab/VrLabPage.tsx", p);
console.log("proxy wiring done");
