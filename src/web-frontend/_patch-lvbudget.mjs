import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");

// 1) 把预算计算提前到"换档升级"之前
const budgetBlock = [
  "            const budget = Math.max(1, Math.round(knobsRef.current.streamMaxResident * residentScale));",
  "            /**",
  "             * 驻留预算有两种：**块数**（budget）与 **MB**（streamMaxResidentMB，>0 时优先）。",
  "             * MB 更贴近真机约束：块大小差异很大（100% 档单块可能是 25% 档的 4 倍），",
  "             * 只数块会\"看起来没超但显存爆了\"。记账用 manifest 里每块的字节数（缺字节则退回块数）。",
  "             */",
  "            const budgetMB = knobsRef.current.streamMaxResidentMB * residentScale;",
  "            const budgetBytes = budgetMB > 0 ? budgetMB * 1024 * 1024 : 0;",
  "            const residentBytes = () => {",
  "              let s2 = 0;",
  "              for (const c of entries) if (c.loaded) s2 += c.loadedBytes;",
  "              return s2;",
  "            };",
].join("\n");

// 删除原位置的预算块
const origStart = s.indexOf("            const budget = Math.max(1, Math.round(knobsRef.current.streamMaxResident * residentScale));");
const origEnd = s.indexOf("            const overBudget = () =>");
if (origStart < 0 || origEnd < 0) throw new Error("预算块定位失败");
s = s.slice(0, origStart) + s.slice(origEnd);

// 插到换档循环之前
const switchAnchor = "            // ① 已在场景里的块：屏幕像素跨档 → 换档（\"远近清晰度\"逐块生效的地方）";
s = s.replace(switchAnchor, budgetBlock + "\n\n" + switchAnchor);

// 2) 换档升级前校验预算（不够就先淘汰不可见的；仍不够就本次不升级）
s = s.replace(
`              const raw = Math.min(raw0, capRatio);
              if (want === e.loadedRatio) continue;`,
`              const raw = Math.min(raw0, capRatio);
              if (want === e.loadedRatio) continue;
              // ★ 换档也会改占用（25%→100% 是 4 倍）⇒ 升级前必须校验预算，否则"设了 8MB 却涨到 10MB"
              if (budgetBytes > 0) {
                const wantLv = levelOf(e, want);
                const delta = (e.levelBytes?.[wantLv.ratio] ?? 0) - (e.loadedBytes ?? 0);
                if (delta > 0 && residentBytes() + delta > budgetBytes) {
                  // 先淘汰"不可见且最久未见"的块腾位置
                  let guard2 = 0;
                  while (residentBytes() + delta > budgetBytes && guard2 < 32) {
                    guard2 += 1;
                    let victim: TileEntry | null = null;
                    let oldest2 = Infinity;
                    for (const c of entries) {
                      if (!c.loaded || !c.mesh || visibleNow(c) || c === e) continue;
                      const t2 = lastSeen.get(c) ?? 0;
                      if (t2 < oldest2) { oldest2 = t2; victim = c; }
                    }
                    if (!victim) break;
                    unloadEntry(victim);
                  }
                  if (residentBytes() + delta > budgetBytes) continue; // 腾不出位置 ⇒ 本次不升级
                }
              }`
);
writeFileSync(p, s);
console.log("budget check on level switch added");
