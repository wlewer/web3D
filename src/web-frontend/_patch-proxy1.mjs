import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/occlusionGpu.ts";
let s = readFileSync(p, "utf8");

// 1) 头部注释补第 ④ 条：有代理几何时的正确路径
s = s.replace(
` * 与 v1（射线采样，§15.1p）的区别：这里判的是**屏幕空间覆盖**（真实光栅化），不是 9 条射线。`,
` *   ④ **有代理几何时**（occluders.json：墙/地板/大件家具的低模）：代理是**不透明网格**，会正常写深度，
 *      于是回到"撞真实深度"的**精确**路径：先渲染代理深度 → 再 query 每个块盒子。
 *      这是室内场景唯一正确的做法（splat 本身不写深度，光靠块盒子会过度剔除）。
 *
 * 与 v1（射线采样，§15.1p）的区别：这里判的是**屏幕空间覆盖**（真实光栅化），不是 9 条射线。`
);

// 2) tester 支持两种遮挡源
s = s.replace(
`export function createOcclusionTester(
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
  opts: { width: number; height: number; maxBoxes?: number },
) {`,
`export function createOcclusionTester(
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
  opts: {
    width: number;
    height: number;
    maxBoxes?: number;
    /** 代理几何（不透明网格）场景：给了就优先用它当遮挡源（精确路径） */
    proxyScene?: THREE.Object3D | null;
  },
) {`
);

s = s.replace(
`  const depthScene = new THREE.Scene();`,
  `  const depthScene = new THREE.Scene();\n  const proxy = opts.proxyScene ?? null;\n  const useProxy = () => !!proxy;\n`
);

// 3) 渲染遮挡源：有代理走代理，否则走"块盒子互遮挡"
s = s.replace(
`      for (let k = 0; k < idxs.length; k += 1) {
        // ① 除 k 以外所有盒子 → 深度缓冲
        for (let j = 0; j < idxs.length; j += 1) {
          proxies[j].visible = j !== k;
          proxies[j].material = depthMat;
        }
        renderer.clear();
        renderer.render(depthScene, camera);

        // ② 单独画块 k，问"有像素通过 LESS 深度测试吗"
        for (let j = 0; j < idxs.length; j += 1) proxies[j].visible = j === k;
        proxies[k].material = queryMat;`,
`      const proxyMode = useProxy();
      for (let k = 0; k < idxs.length; k += 1) {
        // ① 渲染遮挡源深度
        if (proxyMode) {
          for (let j = 0; j < idxs.length; j += 1) proxies[j].visible = false;
          renderer.clear();
          renderer.render(proxy as THREE.Object3D, camera);
        } else {
          for (let j = 0; j < idxs.length; j += 1) {
            proxies[j].visible = j !== k;
            proxies[j].material = depthMat;
          }
          renderer.clear();
          renderer.render(depthScene, camera);
        }

        // ② 单独画块 k，问"有像素通过 LESS 深度测试吗"
        for (let j = 0; j < idxs.length; j += 1) proxies[j].visible = j === k;
        proxies[k].material = queryMat;`
);
writeFileSync(p, s);
console.log("tester supports proxy scene");
