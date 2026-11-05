import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
const oldBlock = [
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
].join("\n");
const newBlock = [
  "            if (budgetBytes > 0) {",
  "              let g3 = 0;",
  "              while (residentBytes() > budgetBytes && g3 < 24) {",
  "                g3 += 1;",
  "                // ① 先卸不可见的（最久未见）",
  "                let victim: TileEntry | null = null;",
  "                let oldest3 = Infinity;",
  "                for (const c of entries) {",
  "                  if (!c.loaded || !c.mesh || visibleNow(c)) continue;",
  "                  const t3 = lastSeen.get(c) ?? 0;",
  "                  if (t3 < oldest3) { oldest3 = t3; victim = c; }",
  "                }",
  "                if (victim) { unloadEntry(victim); continue; }",
  "                // ② 全都可见 ⇒ 把\"屏幕占比最小\"的块**降一档**（优雅降级，而不是超预算或裁掉画面）",
  "                let cand: TileEntry | null = null;",
  "                let worstPx = Infinity;",
  "                for (const c of entries) {",
  "                  if (!c.loaded || !c.mesh || c.levels.length <= 1) continue;",
  "                  const px = screenPxOf(c);",
  "                  if (px < worstPx) { worstPx = px; cand = c; }",
  "                }",
  "                if (!cand) break;",
  "                const lower = cand.levels",
  "                  .filter((l) => l.ratio < cand!.loadedRatio)",
  "                  .sort((a2, b2) => b2.ratio - a2.ratio)[0];",
  "                if (!lower) break;",
  "                const target = cand;",
  "                queued.add(target);",
  "                inFlight += 1;",
  "                occStats.downgrades = (occStats.downgrades ?? 0) + 1;",
  "                void loadEntry(target, lower.ratio).finally(() => {",
  "                  inFlight -= 1;",
  "                  queued.delete(target);",
  "                });",
  "              }",
  "            }",
].join("\n");
if (!s.includes(oldBlock)) throw new Error("guard block not found");
s = s.replace(oldBlock, newBlock);
s = s.replace("proxyKind?: string; selfCheckRelErr?: number } =", "proxyKind?: string; selfCheckRelErr?: number; downgrades?: number } =");
writeFileSync(p, s);
console.log("auto-downgrade policy added");
