/**
 * VRLab · 实例级视锥剔除（Stage 2 交付物，方案 §3.1 / §P2）
 * ---------------------------------------------------------------------------
 * 口径澄清（方案 R2）：Spark 内核在 LoD 遍历里**已做角度锥剔除**（cone fov / behind）。
 * 这里补的是它架构上做不到的两件事：
 *   ① 整实例不在屏幕里时**不进投影 pass**（AABB + 深度区间）
 *   ② 实例之间的预算分配依据（投影面积权重，见 keptArea）
 *
 * ★ 两条铁律（2026-10-30 e2e 实测后补）：
 *   1. **包围盒必须外扩**（大高斯会跨出瓦片边界），否则瓦片接缝会"缺一条"。
 *   2. **包围盒未知时必须 fail-open（保留可见），绝不能剔**：
 *      e2e 首跑就撞到——Spark 在 `lod:true` 下 `getBoundingBox()` 可能返回**空盒**
 *      （LoD 数据不在 `splats.forEachSplat` 里），若按空盒判"视锥外"，整模型会**静默消失**
 *      （实测 activeSplats 167811 → 0，画面变空但页面一句不报）。
 *      3DGS 的失败模式天然静默，所以剔除器必须"宁可不剔，不可错剔"。
 */

import * as THREE from 'three';

export interface TileCullStats {
  kept: number;
  total: number;
  /** 包围盒未知（fail-open 保留）的实例数——**非 0 就说明剔除能力被削弱，要查数据源** */
  unknown: number;
  /** 剔除后保留实例的投影面积之和（预算加权用，可选） */
  keptArea: number;
}

interface TileEntry {
  object: THREE.Object3D;
  /** null = 包围盒未知 */
  box: THREE.Box3 | null;
  /** 盒子的坐标空间：local ⇒ 剔除时乘以 matrixWorld；world ⇒ 已经是世界盒 */
  space: 'local' | 'world';
  distance: number;
  /** 盒子对角线（登记时算一次）：外扩按比例的基准 */
  diag: number;
}

export interface TileCuller {
  /**
   * 登记一个实例。
   * @param object 实例（`visible` 会被本剔除器改写）
   * @param box   包围盒；`null`/省略 ⇒ 自动探测，探测失败即 fail-open
   * @param space 盒子坐标空间（默认 local；manifest 给的瓦片 bbox 通常是 world + identity 变换）
   */
  add(object: THREE.Object3D, box?: THREE.Box3 | null, space?: 'local' | 'world'): void;
  remove(object: THREE.Object3D): void;
  clear(): void;
  /** 执行剔除；返回保留/总数。camera 需已 updateMatrixWorld */
  cull(camera: THREE.Camera): TileCullStats;
  /** 最近一次剔除明细（HUD/验证脚本用） */
  lastStats(): TileCullStats;
  size(): number;
  /** 运行期热改外扩（ratio 占对角线比例，min 为下限）——不需要重建条目 */
  setPad(ratio: number, min?: number): void;
  /** 运行期热改距离上限（0 = 不限） */
  setMaxDistance(d: number): void;
  /** 当前外扩/距离设置（HUD 回显） */
  getPad(): { ratio: number; min: number; maxDistance: number };
}

const _frustum = new THREE.Frustum();
const _projScreen = new THREE.Matrix4();
const _box = new THREE.Box3();
const _sphere = new THREE.Sphere();
const _center = new THREE.Vector3();

export interface TileCullerOptions {
  /**
   * 外扩比例（占该实例包围盒对角线的比例，如 0.02 = 2%）。
   * ★ 与外扩方式一起改成"**剔除时才算**"，这样运行期能热改（`setPad`）而不用重建条目。
   */
  padRatio?: number;
  /** 外扩下限（世界单位），防小模型外扩为 0 */
  padMin?: number;
  /** 兼容旧参数：等价于 padMin（padRatio 固定 0） */
  pad?: number;
  /** 远平面裁剪距离（0 = 不启用） */
  maxDistance?: number;
}

/** 盒子是否可用于剔除（有限且非空） */
export function isUsableBox(box: THREE.Box3 | null | undefined): box is THREE.Box3 {
  if (!box) return false;
  const { min, max } = box;
  if (![min.x, min.y, min.z, max.x, max.y, max.z].every(Number.isFinite)) return false;
  return min.x <= max.x && min.y <= max.y && min.z <= max.z;
}

/** 可提供高斯遍历/包围盒的最小接口（SplatMesh 与 PackedSplats 都满足） */
export interface SplatBoundsSource {
  forEachSplat?: (
    cb: (
      index: number,
      center: THREE.Vector3,
      scales: THREE.Vector3,
      quaternion: THREE.Quaternion,
      opacity: number,
      color: THREE.Color,
    ) => void,
  ) => void;
  getBoundingBox?: (centersOnly?: boolean) => THREE.Box3;
}

const _corner = new THREE.Vector3();

/**
 * 计算高斯实例的包围盒（**对象局部空间**，供剔除器乘以 matrixWorld 使用）。
 *
 * ★ 为什么要自己算而不直接用 `mesh.getBoundingBox()`：
 *   Spark 在 `lod: true` 时 `mesh.splats` 可能指向 LoD 数据，`getBoundingBox()` 会返回**空盒**
 *   （e2e 实测：整模型被误剔 → 画面静默消失）。这里优先读 `packedSplats`（全量原始数据），
 *   并把每个高斯的尺度考虑进去（否则大高斯会在边缘溢出一圈）。
 * @returns null = 数据不可用（调用方必须 fail-open，不可剔除）
 */
export function computeSplatBounds(
  src: SplatBoundsSource | null | undefined,
  includeExtent = true,
  /**
   * 采样步长（1 = 全量）。★ O(N) 且每个高斯要算 8 个旋转角点 ⇒ 43 万高斯约 350ms，
   * 占满加载时间的一大块。>1 时按步长采样，并用"采样到的最大尺度 ×1.5"补边（保证不漏边）。
   */
  stride = 1,
): THREE.Box3 | null {
  if (!src) return null;
  const box = new THREE.Box3();
  const step = Math.max(1, Math.floor(stride));
  if (typeof src.forEachSplat === 'function') {
    let any = false;
    let maxScale = 0;
    try {
      src.forEachSplat((index, center, scales, quaternion) => {
        if (step > 1 && index % step !== 0) return;
        if (!Number.isFinite(center.x)) return;
        if (scales) maxScale = Math.max(maxScale, Math.abs(scales.x), Math.abs(scales.y), Math.abs(scales.z));
        if (!includeExtent || !scales) {
          box.expandByPoint(center);
          any = true;
          return;
        }
        // 与 Spark 自身实现一致：8 个 ±scale 角点旋转后并入
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            for (const sz of [-1, 1]) {
              _corner.set(sx * scales.x, sy * scales.y, sz * scales.z);
              if (quaternion) _corner.applyQuaternion(quaternion);
              _corner.add(center);
              box.expandByPoint(_corner);
            }
          }
        }
        any = true;
      });
    } catch {
      return null;
    }
    if (step > 1 && any && maxScale > 0) box.expandByScalar(maxScale * 1.5);
    return any && isUsableBox(box) ? box : null;
  }
  if (typeof src.getBoundingBox === 'function') {
    try {
      const b = src.getBoundingBox(includeExtent);
      return isUsableBox(b) ? b : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function createTileCuller(opts: TileCullerOptions = {}): TileCuller {
  // ★ 外扩与距离都做成**可变状态**：剔除时才算（见 cull 内 _box.expandByScalar），
  //   这样运行期 setPad/setMaxDistance 立刻生效，不需要重建条目。
  let padRatio = opts.padRatio ?? 0;
  let padMin = opts.padMin ?? (opts.pad ?? 0.05);
  let maxDistance = opts.maxDistance ?? 0;
  const entries: TileEntry[] = [];
  let stats: TileCullStats = { kept: 0, total: 0, unknown: 0, keptArea: 0 };

  const add = (object: THREE.Object3D, box?: THREE.Box3 | null, space: 'local' | 'world' = 'local') => {
    let b: THREE.Box3 | null = box ?? null;
    if (!b) {
      const probe = object as unknown as { getBoundingBox?: (c?: boolean) => THREE.Box3 };
      if (typeof probe.getBoundingBox === 'function') {
        try {
          b = probe.getBoundingBox(false);
        } catch {
          b = null; // 未初始化/LoD 空盒 ⇒ 未知
        }
      }
      if (!b) {
        try {
          b = new THREE.Box3().setFromObject(object);
        } catch {
          b = null;
        }
      }
    }
    const usable = isUsableBox(b) ? b.clone() : null;
    const diag = usable ? usable.getSize(new THREE.Vector3()).length() : 0;
    entries.push({ object, box: usable, space, distance: 0, diag });
  };

  const cull = (camera: THREE.Camera): TileCullStats => {
    _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreen);
    camera.getWorldPosition(_center);

    let kept = 0;
    let unknown = 0;
    let area = 0;
    for (const e of entries) {
      // 未知包围盒 ⇒ fail-open：保留可见，绝不错剔（见文件头铁律 2）
      if (!e.box) {
        e.object.visible = true;
        kept += 1;
        unknown += 1;
        continue;
      }
      _box.copy(e.box);
      if (e.space === 'local') _box.applyMatrix4(e.object.matrixWorld);
      // ★ 外扩在剔除时计算（世界单位），支持运行期热改
      const padNow = Math.max(padRatio * (e.diag || 0), padMin);
      if (padNow > 0) _box.expandByScalar(padNow);

      let visible = _frustum.intersectsBox(_box);
      if (visible && maxDistance > 0) {
        _box.getBoundingSphere(_sphere);
        e.distance = _sphere.center.distanceTo(_center);
        if (e.distance - _sphere.radius > maxDistance) visible = false;
      }
      e.object.visible = visible;
      if (visible) {
        kept += 1;
        _box.getBoundingSphere(_sphere);
        // 投影面积粗估（球面角近似）：π r² / d² —— 只用于预算加权排序
        const d = Math.max(0.001, _sphere.center.distanceTo(_center));
        area += (Math.PI * _sphere.radius * _sphere.radius) / (d * d);
      }
    }
    stats = { kept, total: entries.length, unknown, keptArea: Math.round(area * 1000) / 1000 };
    return stats;
  };

  const remove = (object: THREE.Object3D) => {
    const i = entries.findIndex((e) => e.object === object);
    if (i >= 0) entries.splice(i, 1);
  };

  return {
    add,
    remove,
    clear: () => {
      entries.length = 0;
      stats = { kept: 0, total: 0, unknown: 0, keptArea: 0 };
    },
    cull,
    lastStats: () => stats,
    size: () => entries.length,
    setPad: (ratio: number, min?: number) => {
      padRatio = Math.max(0, ratio);
      if (typeof min === 'number') padMin = Math.max(0, min);
    },
    setMaxDistance: (d: number) => { maxDistance = Math.max(0, d); },
    getPad: () => ({ ratio: padRatio, min: padMin, maxDistance }),
  };
}

