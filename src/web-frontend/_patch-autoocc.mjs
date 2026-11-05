import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
s = s.replace(
  "              occStats.proxyBoxes = oj.boxes.length;",
  `              occStats.proxyBoxes = oj.boxes.length;
              // ★ 有代理几何 ⇒ 遮挡判定是**精确**的（实测 layers2 relErr 0.0000）⇒ 自动开启，除非 URL 显式关掉
              {
                const q1 = new URLSearchParams(window.location.search);
                const explicitOcc = q1.get(KNOB_DOCS.occlusion.url) != null || q1.get('occlusion') != null;
                if (!explicitOcc && knobsRef.current.occlusion === 0) {
                  knobsRef.current = { ...knobsRef.current, occlusion: 1 };
                  setKnobs(knobsRef.current);
                  occStats.enabled = true;
                }
              }`
);
writeFileSync(p, s);
console.log("auto-enable with proxy");
