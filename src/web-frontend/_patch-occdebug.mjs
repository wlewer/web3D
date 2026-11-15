import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/occlusionGpu.ts";
let s = readFileSync(p, "utf8");
// 返回诊断信息：每个 query 的 samples 值与可用性
s = s.replace(
`export interface OcclusionQueryResult {
  occluded: Set<number>;
  tested: number;
  /** 这次判定里"可用"的 query 数（0 说明该环境不支持） */
  available: number;
}`,
`export interface OcclusionQueryResult {
  occluded: Set<number>;
  tested: number;
  /** 这次判定里"可用"的 query 数（0 说明该环境不支持） */
  available: number;
  /** 诊断：上一轮 query 的样本计数（前若干个）+ 未就绪个数 */
  debug: { passed: number[]; notReady: number; created: number };
}`
);
s = s.replace(
`    const out: OcclusionQueryResult = { occluded: new Set(), tested: 0, available: 0 };`,
`    const out: OcclusionQueryResult = { occluded: new Set(), tested: 0, available: 0, debug: { passed: [], notReady: 0, created: 0 } };`
);
s = s.replace(
`        if (done) {
          const passed = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
          if (passed === 0) out.occluded.add(index);
          gl.deleteQuery(query);
        } else {
          // 还没算完：本轮按"不可见但也没证明被遮挡"处理（不剔，保守）
          gl.deleteQuery(query);
        }`,
`        if (done) {
          const passed = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
          if (out.debug.passed.length < 12) out.debug.passed.push(passed);
          if (passed === 0) out.occluded.add(index);
          gl.deleteQuery(query);
        } else {
          out.debug.notReady += 1;
          gl.deleteQuery(query);
        }`
);
s = s.replace(
`        batch.push({ query: q, index: i });`,
`        batch.push({ query: q, index: i });
        out.debug.created += 1;`
);
writeFileSync(p, s);
console.log("debug added");
