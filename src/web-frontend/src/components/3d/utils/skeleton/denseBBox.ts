/**
 * ★ 密集域包围盒（离群泼赖鲁棒）——2026-09-26 从 pointCloudSkeleton.ts 拆出。
 * 供取景 / 机位校验 / 点径定标共用（骨架三类 + 结构索引 cell 定标）。
 */
import * as THREE from 'three';

/**
 * ★ 密集域包围盒（离群泼溅鲁棒，2026-09-25）：
 * 3DGS 模型普遍有 <2% 的离群 floaters（训练噪声泼溅），把 min/max 盒撑爆几个量级——
 * 实测「西红柿首富」SOG：密集内容紧凑成团，min/max 盒却跨 ±17362（对角线 2.3 万单位）
 * → 自动取景按全盒拉远 → 内容缩成"一坨"（用户截图原话：萎缩一坨没法看），
 * 好端端的库机位（距离 327，与密集域同量级）也被尺度校验误杀回退。
 * 解法：逐轴取 [2%,98%] 分位的"密集盒"供取景/机位校验/点径定标；
 * min/max 盒仍保留（far 平面等需要全量域的场景用）。
 */
export const DENSE_BBOX_SAMPLE = 40_000;   // 每轴抽样排序上限（~毫秒级）
export const denseBBoxWork = new THREE.Box3();

export function computeDenseBBox(
  getPosition: (k: number, out: Float32Array) => void,
  total: number,
  out: THREE.Box3,
): boolean {
  if (total < 8) return false;
  const step = Math.max(1, Math.floor(total / DENSE_BBOX_SAMPLE));
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const p = new Float32Array(3);
  let n = 0;
  for (let k = 0; k < total; k += step) {
    getPosition(k, p);
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) continue;
    xs.push(p[0]); ys.push(p[1]); zs.push(p[2]);
    n += 1;
  }
  if (n < 8) return false;
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  zs.sort((a, b) => a - b);
  const lo = Math.max(0, Math.floor(n * 0.02));
  const hi = Math.min(n - 1, Math.ceil(n * 0.98) - 1);
  if (hi <= lo) return false;
  out.min.set(xs[lo], ys[lo], zs[lo]);
  out.max.set(xs[hi], ys[hi], zs[hi]);
  return true;
}
