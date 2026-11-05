import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
s = s.replace("              const withOcc = eng.snapshot(64, 36);",
`              // 自检用的一次性灰度采样（自带 render，避免读到已清空的 WebGL 后台缓冲）
              const readGrayNow = (): Float32Array => {
                renderer.render(scene, camera);
                const cv = renderer.domElement;
                const tmp = document.createElement('canvas');
                tmp.width = 64;
                tmp.height = 36;
                const ctx = tmp.getContext('2d');
                const g = new Float32Array(64 * 36);
                if (!ctx) return g;
                ctx.drawImage(cv, 0, 0, 64, 36);
                const d = ctx.getImageData(0, 0, 64, 36).data;
                for (let i = 0; i < g.length; i += 1) g[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
                return g;
              };
              const withOcc = { gray: readGrayNow() };`);
s = s.replace("              const without = eng.snapshot(64, 36);", "              const without = { gray: readGrayNow() };");
writeFileSync(p, s);
console.log("inline gray reader added");
