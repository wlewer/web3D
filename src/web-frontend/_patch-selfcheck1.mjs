import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");

// 1) 不再"有代理就自动开"（实测：坏代理会静默误剔，交给下方自检决定）
s = s.replace(
`              // ★ 有代理几何 ⇒ 遮挡判定是**精确**的（实测 layers2 relErr 0.0000）⇒ 自动开启，除非 URL 显式关掉
              {
                const q1 = new URLSearchParams(window.location.search);
                const explicitOcc = q1.get(KNOB_DOCS.occlusion.url) != null || q1.get('occlusion') != null;
                if (!explicitOcc && knobsRef.current.occlusion === 0) {
                  knobsRef.current = { ...knobsRef.current, occlusion: 1 };
                  setKnobs(knobsRef.current);
                  occStats.enabled = true;
                }
              }`,
`              // ★ 不再"有代理就自动开"：2026-11-01 实测"包围盒壳/碰撞外壳"这类代理会静默误剔
              //   （relErr 0.35~0.39）。是否可用交给下面的**运行时自检**判断。`
);

// 2) 自检状态
s = s.replace(
  "    let hizTestedTicks = 0;",
  "    let hizTestedTicks = 0;\n    /** 遮挡自检：null=未做；true=通过（可开）；false=不通过（已自动关闭） */\n    let occSelfCheck: boolean | null = null;\n    let occSelfCheckAt = 0;"
);
writeFileSync(p, s);
console.log("auto-enable removed, selfcheck vars added");
