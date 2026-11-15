/**
 * 落点目标判定（纯函数，可单测）
 * ================================
 *
 * 背景（2026-09-12 三轮踩坑总结）：
 *   `viewer.pickPoint()` 的 GPU 深度拾取对 Spark 高斯常失效、回退只对空间底模求交，
 *   返回的是房间表面点 → "点了商品却说不在商品上"。
 *   因此落点判定完全自持，不依赖拾取管线：
 *
 *   ① 射线 ∩ 世界包围盒（网格族可靠）
 *   ② 屏幕投影兜底（高斯 SplatMesh 无三角面、geometry 包围盒常退化为极小盒，
 *      射线永远打不中 → 按"商品中心投影距点击的像素距离"判定，允许半径由世界半径换算，
 *      并有 70px 下限保证小商品也点得中）
 *
 * 锚点：命中包围盒用交点；屏幕兜底用"射线离商品中心最近的点"（视觉上落在商品中心）。
 */
import * as THREE from 'three';

/** 候选商品（调用方根据已挂载实例构造） */
export interface DropCandidate {
  id: string;
  /** 世界包围盒；退化（极小）或不可用时为 null */
  box: THREE.Box3 | null;
  /** 判定中心（盒中心；无盒时退化为实例原点） */
  center: THREE.Vector3;
  /** 判定半径（世界单位） */
  radius: number;
}

/** 单条诊断（落点失败时打日志用，避免"为什么没命中"靠猜） */
export interface DropDiagRow {
  id: string;
  /** 商品中心投影到屏幕后距点击的像素距离；null = 在相机后方 */
  screenDistPx: number | null;
  /** 允许的像素半径；null = 在相机后方 */
  allowPx: number | null;
}

export interface DropPickResult {
  id: string | null;
  world: THREE.Vector3 | null;
  via: 'box' | 'screen' | 'none';
  diag: DropDiagRow[];
}

export interface DropPickParams {
  raycaster: THREE.Raycaster;
  camera: THREE.Camera;
  /** 画布 CSS 尺寸 */
  width: number;
  height: number;
  /** 点击点相对画布左上角的坐标 */
  px: number;
  py: number;
  candidates: DropCandidate[];
  /** 屏幕兜底的允许半径下限（像素），默认 70 */
  minAllowPx?: number;
  /** 判定包围盒是否可用的最小尺寸（米），默认 0.02——小于此视为退化盒 */
  minBoxSize?: number;
  /**
   * 屏幕投影半径倍率（默认 1.4）。
   * 落点场景用宽松值方便操作；选中等「精确点中」场景应传 1.0 或更小。
   */
  radiusScale?: number;
}

/** 包围盒尺寸是否可用于射线判定（高斯点云常见退化极小盒） */
export function isUsableBox(box: THREE.Box3 | null, minSize = 0.02): box is THREE.Box3 {
  if (!box || box.isEmpty()) return false;
  const size = box.getSize(new THREE.Vector3());
  return Math.max(size.x, size.y, size.z) > minSize;
}

/** 主判定：射线∩包围盒 → 屏幕投影兜底 */
export function pickDropTarget(params: DropPickParams): DropPickResult {
  const { raycaster, camera, width, height, px, py, candidates } = params;
  const minAllowPx = params.minAllowPx ?? 70;
  const radiusScale = params.radiusScale ?? 1.4;
  const diag: DropDiagRow[] = [];

  // ① 射线 ∩ 包围盒（最近命中者）
  let hitId: string | null = null;
  let hitWorld: THREE.Vector3 | null = null;
  let bestT = Infinity;
  for (const c of candidates) {
    if (!isUsableBox(c.box, params.minBoxSize)) continue;
    const hit = raycaster.ray.intersectBox(c.box, new THREE.Vector3());
    if (!hit) continue;
    const t = hit.distanceTo(raycaster.ray.origin);
    if (t < bestT) {
      bestT = t;
      hitId = c.id;
      hitWorld = hit;
    }
  }
  if (hitId && hitWorld) return { id: hitId, world: hitWorld, via: 'box', diag };

  // ② 屏幕投影兜底
  let screenId: string | null = null;
  let bestPx = Infinity;
  let bestCenter: THREE.Vector3 | null = null;
  for (const c of candidates) {
    const proj = c.center.clone().project(camera);
    if (proj.z > 1) {
      diag.push({ id: c.id, screenDistPx: null, allowPx: null });
      continue; // 相机后方
    }
    const sx = (proj.x * 0.5 + 0.5) * width;
    const sy = (-proj.y * 0.5 + 0.5) * height;
    const dpx = Math.hypot(sx - px, sy - py);

    let allow = minAllowPx;
    if (camera instanceof THREE.PerspectiveCamera) {
      const dist = Math.max(camera.position.distanceTo(c.center), 0.01);
      const worldPx = (c.radius / dist) * (height / 2) / Math.tan((camera.fov * Math.PI) / 360);
      allow = Math.max(minAllowPx, worldPx * radiusScale);
    }
    diag.push({ id: c.id, screenDistPx: Number(dpx.toFixed(0)), allowPx: Number(allow.toFixed(0)) });

    if (dpx <= allow && dpx < bestPx) {
      bestPx = dpx;
      screenId = c.id;
      bestCenter = c.center;
    }
  }
  if (screenId && bestCenter) {
    // 锚点 = 射线离商品中心最近的点
    const t = Math.max(0, raycaster.ray.direction.dot(bestCenter.clone().sub(raycaster.ray.origin)));
    const world = raycaster.ray.origin.clone().add(raycaster.ray.direction.clone().multiplyScalar(t));
    return { id: screenId, world, via: 'screen', diag };
  }

  return { id: null, world: null, via: 'none', diag };
}
