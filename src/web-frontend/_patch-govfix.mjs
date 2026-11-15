import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
// 把 residentScale 的声明上移到 pump 顶部（紧跟 nowMs）
s = s.replace(
`            const govLv = GOV_LEVELS[govStateRef.current.level];
            const residentScale = govLv?.residentScale ?? 1;
            const budgetMB = knobsRef.current.streamMaxResidentMB * residentScale;`,
`            const budgetMB = knobsRef.current.streamMaxResidentMB * residentScale;`
);
s = s.replace(
`            const nowMs = performance.now();
            // 记录"当前可见"（LRU 依据）`,
`            const nowMs = performance.now();
            // ★ Governor 当前档位的"高斯侧杠杆"：档位上限 + 驻留预算倍率（在 pump 顶部统一取一次）
            const govLv = GOV_LEVELS[govStateRef.current.level];
            const residentScale = govLv?.residentScale ?? 1;
            const capRatio = govLv?.tileLevelCap ?? 100;
            // 记录"当前可见"（LRU 依据）`
);
// 去掉后面重复的 capRatio 声明
s = s.replace(
`              // ★ Governor 降档时压低"允许的最高档"（降高斯数才是有效杠杆，见 governor.ts 注释）
              const capRatio = GOV_LEVELS[govStateRef.current.level]?.tileLevelCap ?? 100;
              const raw0 = targetRatioOf(e);`,
`              // ★ Governor 降档时压低"允许的最高档"（降高斯数才是有效杠杆，见 governor.ts 注释）
              const raw0 = targetRatioOf(e);`
);
writeFileSync(p, s);
console.log("fixed");
