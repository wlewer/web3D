import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
// pump 末尾统一再收一次预算：无论"加载"还是"换档升级"都可能把占用推高
const anchor = "            // 统计当前各档装载情况（SSE 选层效果的可观测指标）";
const guard = [
  "            // ★ 预算兜底：无论加载还是换档升级都可能推高占用 ⇒ 每轮结束统一回收一次",
  "            if (budgetBytes > 0) {",
  "              let g3 = 0;",
  "              while (residentBytes() > budgetBytes && g3 < 16) {",
  "                g3 += 1;",
  "                let victim: TileEntry | null = null;",
  "                let oldest3 = Infinity;",
  "                for (const c of entries) {",
  "                  if (!c.loaded || !c.mesh || visibleNow(c)) continue;",
  "                  const t3 = lastSeen.get(c) ?? 0;",
  "                  if (t3 < oldest3) { oldest3 = t3; victim = c; }",
  "                }",
  "                if (!victim) break;",
  "                unloadEntry(victim);",
  "              }",
  "            }",
  "",
].join("\n");
s = s.replace(anchor, guard + anchor);
writeFileSync(p, s);
console.log("pump-end budget guard added");
