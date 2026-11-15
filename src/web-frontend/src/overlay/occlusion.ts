/**
 * occlusion —— 悬浮层遮挡检测（照 drei `<Html occlude={[ref]} />` 的"指定物体射线"档）
 * ============================================================================
 * ★ 必须先说清能承诺什么（这条会写进 UI 提示，不许藏）：
 *   3DGS 点云是**按深度排序 + alpha 混合**成像的，通常**不写深度缓冲**
 *   （见 panelSurfaceRenderer.ts:17-19 与 roomOccluder.ts 的同款说明）。
 *   所以本检测只对**真实网格 / 包围盒 / 房间外壳**生效：
 *     ✅ 卡片被立柱、墙体、设备包围盒挡住 → 淡化
 *     ❌ 卡片被纯点云挡住 → 不会淡化（物理边界，不是缺陷）
 *   要拿到"点云级遮挡"，需要 Spark 暴露深度纹理后走 Cesium 教程那套
 *   `readPixels` 单点深度测试，或 drei 的 depth-blending 共享缓冲方案 —— 本期不做。
 *
 * 算法与代价（照抄 noteSignRenderer.isOccluded 的成熟做法，不重发明）：
 *   对每个遮挡盒 `Ray.intersectBox`，命中距离 < 目标距离 - 0.05 判挡；
 *   排除宿主自身（贴在设备上的卡不该被自己那台设备的盒子挡住）；
 *   ★ 每 OCCLUSION_INTERVAL 帧只测**最近的 ≤K 个**元素 —— 全量逐帧射线
 *     在几十个元素时会把主线程吃光，这正是 2026-10-28 编辑器移除 DOM 投影的原因之一。
 *
 * @date 2026-11-07
 */
import * as THREE from 'three';

/** 遮挡盒（id = 宿主实例 id，用于排除自身；box 由调用方缓存，勿每帧重算） */
export interface Occluder {
  id: string;
  box: THREE.Box3;
}

/** 被挡时的透明度（0.25 而非 0：还在，但让位给前景内容） */
export const OCCLUDED_OPACITY = 0.25;
/** 遮挡检测间隔帧（照 AnnotationLayer.OCCLUSION_INTERVAL=5） */
export const OCCLUSION_INTERVAL = 5;
/** 单次检测最多测几个元素（按距离升序取前 K 个） */
export const OCCLUSION_MAX_PER_TICK = 32;

const _ray = new THREE.Ray();
const _dir = new THREE.Vector3();
const _hit = new THREE.Vector3();

/**
 * 目标点是否被 occluders 中"非宿主"的任一盒挡住。
 * ★ 退化盒（尺寸 0 / NaN）必须由调用方在建盒时就排除（见 useNoteSigns 的 >50m 巨盒过滤），
 *   否则一个"透明墙"会把整片卡片压暗 —— 那是比不遮挡更糟的结果。
 */
export function isOccluded(
  camPos: THREE.Vector3,
  target: THREE.Vector3,
  occluders: Occluder[],
  ownerId?: string | null,
): boolean {
  if (occluders.length === 0) return false;
  _dir.copy(target).sub(camPos);
  const dist = _dir.length();
  if (dist < 1e-3) return false;
  _dir.divideScalar(dist);
  _ray.set(camPos, _dir);
  for (const occ of occluders) {
    if (ownerId && occ.id === ownerId) continue;
    if (_ray.intersectBox(occ.box, _hit) === null) continue;
    if (_hit.distanceTo(camPos) < dist - 0.05) return true;
  }
  return false;
}

/**
 * 遮挡盒缓存签名。
 * ★ 签名**故意不含 position**：拖拽实例位置时 Box3.setFromObject 的结果不变
 *   （只是整体平移），把它放进签名会让每次拖拽都重算全部包围盒 ——
 *   useNoteSigns 已经为这个坑写过注释，别再踩。
 */
export function occluderSignature(inst: {
  instanceId: string;
  rotation?: number[];
  scale?: number;
  modelUrl?: string;
}): string {
  return `${inst.instanceId}|${(inst.rotation ?? []).join(',')}|${inst.scale ?? 1}|${inst.modelUrl ?? ''}`;
}
