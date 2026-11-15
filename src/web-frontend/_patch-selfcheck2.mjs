import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");

// 自检：遮挡判定出结果后，对比"有遮挡 vs 无遮挡"一帧；差异过大 ⇒ 关掉并告警
const anchor = "          occStats.ms = Math.round((performance.now() - t0o) * 10) / 10;";
const block = [
  "          occStats.ms = Math.round((performance.now() - t0o) * 10) / 10;",
  "          // ★ 遮挡自检（每场景一次）：剔了东西就对比一帧，差异过大说明代理不可靠 ⇒ 自动关闭",
  "          if (occSelfCheck == null && occludedMeshes.size > 0 && occStats.ms < 200 && nowMs - occSelfCheckAt > 1500) {",
  "            occSelfCheckAt = nowMs;",
  "            try {",
  "              const withOcc = snapshot(64, 36);",
  "              const saved = new Set(occludedMeshes);",
  "              occludedMeshes.clear();",
  "              renderer.render(scene, camera);",
  "              const without = snapshot(64, 36);",
  "              for (const m of saved) occludedMeshes.add(m);",
  "              let num = 0;",
  "              let den = 0;",
  "              for (let i = 0; i < withOcc.gray.length; i += 1) {",
  "                const d = withOcc.gray[i] - without.gray[i];",
  "                num += d * d;",
  "                den += without.gray[i] * without.gray[i];",
  "              }",
  "              const rel = Math.sqrt(num / Math.max(1, den));",
  "              occSelfCheck = rel <= 0.06;",
  "              occStats.selfCheckRelErr = Math.round(rel * 1e4) / 1e4;",
  "              if (!occSelfCheck) {",
  "                knobsRef.current = { ...knobsRef.current, occlusion: 0 };",
  "                setKnobs(knobsRef.current);",
  "                occludedMeshes.clear();",
  "                console.warn(`[VRLab] 遮挡自检未通过（画面差异 ${(rel * 100).toFixed(1)}%），已自动关闭遮挡剔除—代理几何不可靠`);",
  "              }",
  "            } catch {",
  "              occSelfCheck = false;",
  "            }",
  "          }",
].join("\n");
s = s.replace(anchor, block);
// occStats 类型补字段
s = s.replace("proxyKind?: string } =", "proxyKind?: string; selfCheckRelErr?: number } =");
// api 暴露自检结果
s = s.replace("occlusion: () => ({ ...occStats, enabled: knobsRef.current.occlusion > 0, hiz: hizOk, mode: cfg.occMode }),",
  "occlusion: () => ({ ...occStats, enabled: knobsRef.current.occlusion > 0, hiz: hizOk, mode: cfg.occMode, selfCheck: occSelfCheck }),");
writeFileSync(p, s);
console.log("self-check inserted");
