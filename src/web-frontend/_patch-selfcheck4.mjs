import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");

const oldReader = s.slice(s.indexOf("              // 自检用的一次性灰度采样"), s.indexOf("              const withOcc = { gray: readGrayNow() };") + "              const withOcc = { gray: readGrayNow() };".length);
const newReader = [
  "              // 自检采样：渲染到 64×36 的 **离屏 RT** 再 readRenderTargetPixels（canvas 采样在",
  "              // preserveDrawingBuffer=false 时拿不到像素，实测会得到全 0 ⇒ 假通过）",
  "              const selfRT = new THREE.WebGLRenderTarget(64, 36, { depthBuffer: true, stencilBuffer: false });",
  "              const buf = new Uint8Array(64 * 36 * 4);",
  "              const readNow = (): Float32Array => {",
  "                renderer.setRenderTarget(selfRT);",
  "                renderer.clear();",
  "                renderer.render(scene, camera);",
  "                renderer.readRenderTargetPixels(selfRT, 0, 0, 64, 36, buf);",
  "                renderer.setRenderTarget(null);",
  "                const g = new Float32Array(64 * 36);",
  "                for (let i = 0; i < g.length; i += 1) g[i] = buf[i * 4] * 0.299 + buf[i * 4 + 1] * 0.587 + buf[i * 4 + 2] * 0.114;",
  "                return g;",
  "              };",
  "              const withOcc = { gray: readNow() };",
].join("\n");
s = s.replace(oldReader, newReader);
s = s.replace("              const without = { gray: readGrayNow() };", "              const without = { gray: readNow() };");
// RT 用完释放
s = s.replace("              const rel = Math.sqrt(num / Math.max(1, den));", "              selfRT.dispose();\n              const rel = Math.sqrt(num / Math.max(1, den));");
writeFileSync(p, s);
console.log("self-check uses offscreen RT");
