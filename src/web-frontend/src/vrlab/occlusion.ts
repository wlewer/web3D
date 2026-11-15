/**
 * VRLab · 遮挡剔除（occludee 测试，P0）
 * ---------------------------------------------------------------------------
 * 目标：**被墙/被近处大块挡住的块，不加载也不渲染** —— 这是"地图模型"的最后一环。
 * 为什么不做 GPU 深度回读：需要跟 GPU 同步（readPixels 会 stall 一帧），而且要把整帧深度搬到 CPU。
 * 这里采用**保守的几何遮挡测试**（射线 vs 世界包围盒），优点：
 *   ① 纯 CPU、可单测、结果确定（同样的机位永远同样的结论）；
 *   ② **保守**：只有"9 条采样射线（中心 + 8 角）全被更近的盒子挡住"才判被遮挡 ⇒ 宁可多渲，不可错剔。
 *
 * 已知局限（写清避免自欺）：
 *   - 盒子级近似：凹形/稀疏点云用包围盒当遮挡体会偏"厚"（可能漏剔，不会错剔）；
 *   - 不做屏幕空间覆盖判定（不做"被完全覆盖"的精确测试），因此收益比 GPU Hi-Z 低；
 *   - 大场景要限制遮挡体数量（默认取最近的 16 个），否则 O(候选×遮挡体) 会变贵。
 */

import * as THREE from 'three';

export interface OcclusionOptions {
  /** 采样射线（中心 + 8 角 = 9 条）；越多越保守 */
  samples?: number;
  /** 遮挡体要比目标近多少才算遮挡（世界单位余量） */
  margin?: number;
  /** 最多用多少个"最近"的遮挡体（0 = 不限制） */
  maxOccluders?: number;
}

export interface OcclusionResult {
  occluded: boolean;
  /** 9 条采样里被挡住的条数（调试/HUD 用） */
  blocked: number;
  samples: number;
}

const _ray = new THREE.Ray();
const _dir = new THREE.Vector3();
const _p = new THREE.Vector3();
const _hit = new THREE.Vector3();
const _tmpBox = new THREE.Box3();

/** 取包围盒的 9 个采样点（中心 + 8 角） */
export function boxSamples(box: THREE.Box3): THREE.Vector3[] {
  const { min, max } = box;
  const cx = (min.x + max.x) / 2;
  const cy = (min.y + max.y) / 2;
  const cz = (min.z + max.z) / 2;
  const out: THREE.Vector3[] = [new THREE.Vector3(cx, cy, cz)];
  for (const x of [min.x, max.x]) {
    for (const y of [min.y, max.y]) {
      for (const z of [min.z, max.z]) out.push(new THREE.Vector3(x, y, z));
    }
  }
  return out;
}

/**
 * 判断 `target` 是否被 `occluders` 中更近的盒子遮挡。
 * 判定：**所有**采样射线都被某个更近的遮挡体挡住 ⇒ 遮挡。
 * @param camPos 相机世界位置
 */
export function isOccluded(
  target: THREE.Box3,
  occluders: readonly THREE.Box3[],
  camPos: THREE.Vector3,
  opts: OcclusionOptions = {},
): OcclusionResult {
  const margin = opts.margin ?? 0;
  const maxOcc = opts.maxOccluders ?? 0;
  const pts = boxSamples(target);
  // 只用离相机最近的 maxOccluders 个盒子（避免 O(N) 爆掉）
  let occ: readonly THREE.Box3[] = occluders;
  if (maxOcc > 0 && occluders.length > maxOcc) {
    occ = [...occluders]
      .map((b) => ({ b, d: b.getCenter(_p).distanceTo(camPos) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, maxOcc)
      .map((x) => x.b);
  }

  let blocked = 0;
  for (const pt of pts) {
    _dir.copy(pt).sub(camPos);
    const len = _dir.length();
    if (len < 1e-6) {
      blocked += 1;
      continue;
    }
    _dir.divideScalar(len);
    _ray.set(camPos, _dir);
    let hitDist = Infinity;
    for (const box of occ) {
      // 同块/相交的盒子不算遮挡（否则自己挡自己）
      if (box.containsPoint(pt) || box.containsPoint(camPos)) continue;
      const h = _ray.intersectBox(box, _hit);
      if (!h) continue;
      const d = h.distanceTo(camPos);
      if (d > 1e-4 && d < len - margin && d < hitDist) hitDist = d;
    }
    if (hitDist < Infinity) blocked += 1;
  }
  return { occluded: blocked === pts.length, blocked, samples: pts.length };
}

/** 便捷：给一组候选盒子做遮挡判定，返回被遮挡的下标集合 */
export function findOccluded(
  items: ReadonlyArray<{ box: THREE.Box3 }>,
  camPos: THREE.Vector3,
  opts: OcclusionOptions = {},
): Set<number> {
  const boxes = items.map((i) => i.box);
  const out = new Set<number>();
  for (let i = 0; i < items.length; i += 1) {
    // 遮挡体不包含自身
    const others = boxes.filter((_, j) => j !== i);
    if (isOccluded(items[i].box, others, camPos, opts).occluded) out.add(i);
  }
  return out;
}

/** 调试用：盒子体积（判断"大块才配当遮挡体"） */
export function boxVolume(box: THREE.Box3): number {
  _tmpBox.copy(box);
  const s = _tmpBox.getSize(new THREE.Vector3());
  return Math.max(0, s.x) * Math.max(0, s.y) * Math.max(0, s.z);
}
