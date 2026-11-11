/**
 * 实例摆放 ↔ 挂载对象 姿态换算（纯函数，可单测）
 * ================================================
 *
 * 坐标系约定（与 useSceneInstances.buildMatrix 严格同构）：
 *   挂载对象矩阵 = 实例摆放 ∘ 资产基准（modelTransform 校正，如倒立 π 翻转）
 *   即：objMatrix = compose(pos, quat(euler), scale) × basis
 *
 * ★ 为什么必须做逆变换（2026-09-12 实测踩坑）：
 *   Gizmo 拖拽回读时若直接把 obj 的旋转写回实例 `rotation`，资产基准会被**二次相乘**，
 *   表现为：每拖一下模型就翻转/左右摇摆一次、旋转数值乱跳（"拖箭头时旋转值应该不变"）。
 *   正确做法：objMatrix × basis⁻¹ 之后再 decompose。
 */
import * as THREE from 'three';

/** 实例摆放数值（位置米 / 欧拉角·度 / 统一缩放） */
export interface InstanceTransformValues {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: number;
}

const DEG = 180 / Math.PI;

/** 实例摆放 → 世界矩阵（与 useSceneInstances.buildMatrix 同构，供测试与复用） */
export function instanceMatrix(t: InstanceTransformValues, basis?: THREE.Matrix4 | null): THREE.Matrix4 {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...t.position),
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(t.rotation[0] / DEG, t.rotation[1] / DEG, t.rotation[2] / DEG),
    ),
    new THREE.Vector3(t.scale, t.scale, t.scale),
  );
  return basis ? m.multiply(basis) : m;
}

/**
 * 挂载对象姿态 → 实例摆放数值（先除资产基准，再分解）。
 * @param obj 被 Gizmo 拖拽的挂载对象（其本地矩阵含基准校正）
 * @param basis 该实例的资产基准矩阵；无校正传 null
 */
export function readInstanceTransform(obj: THREE.Object3D, basis: THREE.Matrix4 | null): InstanceTransformValues {
  const m = new THREE.Matrix4().compose(obj.position, obj.quaternion, obj.scale);
  if (basis) m.multiply(basis.clone().invert());

  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  m.decompose(p, q, s);
  const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');

  return {
    position: [Number(p.x.toFixed(4)), Number(p.y.toFixed(4)), Number(p.z.toFixed(4))],
    rotation: [
      Number((e.x * DEG).toFixed(2)),
      Number((e.y * DEG).toFixed(2)),
      Number((e.z * DEG).toFixed(2)),
    ],
    scale: Number(s.x.toFixed(4)),
  };
}

/** 把实例摆放写到挂载对象（含基准复合），供测试构造与外部复用 */
export function applyInstanceTransform(obj: THREE.Object3D, t: InstanceTransformValues, basis: THREE.Matrix4 | null): void {
  instanceMatrix(t, basis).decompose(obj.position, obj.quaternion, obj.scale);
}

/**
 * ★ 枢轴补偿（单源公式）：存量实例坐标迁移用。
 * doc 位置' = position + R(rotation·度)·scale·pivot —— 使枢轴归一前后**视觉完全一致**。
 * 消费方：SceneCanvas.handlePivotFix（编辑器存量迁移）、ShowroomPage（旧发布快照只读补偿）。
 * 禁止再手写第二份（项目「同物异名/双实现」铁律）。
 */
export function compensatePivot(t: InstanceTransformValues, pivot: [number, number, number]): InstanceTransformValues {
  const q = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(t.rotation[0] / DEG, t.rotation[1] / DEG, t.rotation[2] / DEG),
  );
  const off = new THREE.Vector3(pivot[0], pivot[1], pivot[2]).applyQuaternion(q).multiplyScalar(t.scale);
  const r4 = (v: number) => Number(v.toFixed(4));
  return {
    position: [r4(t.position[0] + off.x), r4(t.position[1] + off.y), r4(t.position[2] + off.z)],
    rotation: t.rotation,
    scale: t.scale,
  };
}

/**
 * ★ 枢轴重生根（P1-2「双击表面设原点」专用）：把实例枢轴从 oldPivot 改到 newPivot，
 * 同时补偿摆放位置使**视觉完全一致**（世界锚点不变）。
 *
 * 推导（与 anchorWorldOf / contentMatrix 同链）：内容链世界 = 实例摆放 ∘ 内容(基准,枢轴)；
 * 枢轴变更对世界的贡献仅经外层 R·scale 透传，故改 pivot 引起的世界位移 = −R·scale·(new−old)。
 * 补偿 = 把该位移加回 position ⇒ position' = position + R·scale·(new−old)
 *      = compensatePivot(t, new − old)。
 * 既复用单源公式 `compensatePivot`（项目「同物异名/双实现」铁律），又令：
 *   - 首次设原点（old=0）⇒ 与 S2-6 `handlePivotFix` 语义一致；
 *   - 重复设原点（old≠0）⇒ 位置重补偿，原点在命中表面自由迁移，无需重建。
 * 消费方：SceneCanvas.setPivotAtSurface（双击已选中实例表面 → 命中局部点 → 重生根）。
 */
export function reRootPivot(
  t: InstanceTransformValues,
  oldPivot: [number, number, number],
  newPivot: [number, number, number],
): InstanceTransformValues {
  const diff: [number, number, number] = [
    newPivot[0] - oldPivot[0],
    newPivot[1] - oldPivot[1],
    newPivot[2] - oldPivot[2],
  ];
  return compensatePivot(t, diff);
}

/** 模型库资产基准参数（modelTransform：rotation 为弧度 / position 米 / scale 统一或逐轴） */
export interface BasisParams {
  position?: [number, number, number] | null;
  rotation?: [number, number, number] | null;
  scale?: number | [number, number, number] | null;
}

/** 「盒底面中心」阈值单源：偏移 <1cm（lengthSq≤1e-4）视为几何居中，不做归一（防数值漂移） */
export const PIVOT_MIN_OFFSET_SQ = 1e-4;

/**
 * ★ SSOG/means 盒 → 枢轴 pivot（S2-6「Gizmo 与模型分离」修复的纯函数核）。
 *
 * means.mins/maxs 是模型局部域的真实几何盒（SSOG meta 直接给出，早于瓦片上屏）。
 * 流式模型挂载瞬间 content 空壳、Box3.setFromObject 量到空盒 ⇒ 枢轴归一链失效
 * ⇒ Gizmo/落点在 wrapper 原点、高斯视觉在烘焙域偏移处。本函数把「means 盒 → 盒底面
 * 中心 pivot」收成单源（挂载同步路径与 onMeansBBox 延迟路径共用）：
 *   - 先套资产基准（倒立翻转等会改变局部盒朝向）；
 *   - 取「盒底面中心」（x/z 取中心、y 取 min——与 measureMetrics/贴地吸附同口径）；
 *   - 偏移 <1cm 或盒退化/含非有限值 ⇒ null（视为几何居中，不折腾）。
 * 禁止在调用方手写第二份同义计算（项目「同物异名/双实现」铁律）。
 */
export function pivotFromMeansBox(
  mins: [number, number, number],
  maxs: [number, number, number],
  basis?: BasisParams | null,
): [number, number, number] | null {
  const finite = [...mins, ...maxs].every((v) => typeof v === 'number' && Number.isFinite(v));
  if (!finite) return null;
  const box = new THREE.Box3(new THREE.Vector3(...mins), new THREE.Vector3(...maxs));
  if (basis) {
    const pos = basis.position ?? [0, 0, 0];
    const rot = basis.rotation ?? [0, 0, 0];
    const s = basis.scale ?? 1;
    const scaleVec = Array.isArray(s) ? new THREE.Vector3(...s) : new THREE.Vector3(s, s, s);
    box.applyMatrix4(
      new THREE.Matrix4().compose(
        new THREE.Vector3(...pos),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])),
        scaleVec,
      ),
    );
  }
  if (box.isEmpty()) return null;
  const c = box.getCenter(new THREE.Vector3());
  const p = new THREE.Vector3(c.x, box.min.y, c.z);
  if (p.lengthSq() <= PIVOT_MIN_OFFSET_SQ) return null;
  return [p.x, p.y, p.z];
}

/**
 * ★ 内容节点矩阵 = T(bp − pivot)·R_b·S_b（＝基准 ∘ T(−(R_bS_b)⁻¹·pivot) 的等价形）。
 *
 * 枢轴归一挂载链（2026-09-16，修「XYZ 世界坐标与实际模型不在一个点位」）的第二段：
 *   全链世界矩阵 = instanceMatrix(摆放, null) × contentMatrix(资产基准, 枢轴偏移)
 * 与 useSceneInstances 挂载、服务端 scene_manifest.local_to_world **三方严格同构**——
 * 任何一处改动必须同步其余两处（项目「同物异名/双实现」铁律）。
 */
/**
 * 锚点 → 世界坐标（「摆放 ∘ 内容」全链：实例变换 ∘ 资产基准 ∘ 枢轴归一）。
 *
 * ★ 单一真源（2026-09-19 S1.5 从 ShowroomPage 提取）：
 *   编辑器画布（usePanelSurfaces 挂真 3D 面板）、展厅预览（manifestFromDoc 派生 worldAnchor）
 *   与服务端 scene_manifest.local_to_world 三方同构 —— **禁止在本文件之外手写第二份矩阵公式**。
 */
export function anchorWorldOf(
  t: InstanceTransformValues,
  anchor: [number, number, number],
  basis?: BasisParams | null,
  pivot?: [number, number, number] | null,
): [number, number, number] {
  const m = instanceMatrix({ position: t.position, rotation: t.rotation, scale: t.scale }, null)
    .multiply(contentMatrix(basis, pivot));
  const v = new THREE.Vector3(...anchor).applyMatrix4(m);
  return [Number(v.x.toFixed(4)), Number(v.y.toFixed(4)), Number(v.z.toFixed(4))];
}

/**
 * 世界坐标 → 实例局部锚点（`anchorWorldOf` 的**严格逆**）。
 *
 * 用途：把卡片/展签从「场景级（世界坐标）」改挂到某台设备上时，必须在**视觉不动**的前提下
 * 换口径 —— 否则用户点一下「挂到设备」卡片就飞走，等于惩罚正确操作。
 * 与 anchorWorldOf 共用同一条 摆放∘基准∘枢轴 链（禁止另写一份矩阵公式）。
 */
export function anchorLocalOfWorld(
  t: InstanceTransformValues,
  world: [number, number, number],
  basis?: BasisParams | null,
  pivot?: [number, number, number] | null,
): [number, number, number] {
  const m = instanceMatrix({ position: t.position, rotation: t.rotation, scale: t.scale }, null)
    .multiply(contentMatrix(basis, pivot))
    .invert();
  const v = new THREE.Vector3(...world).applyMatrix4(m);
  return [Number(v.x.toFixed(4)), Number(v.y.toFixed(4)), Number(v.z.toFixed(4))];
}

export function contentMatrix(basis?: BasisParams | null, pivot?: [number, number, number] | null): THREE.Matrix4 {
  const rot = basis?.rotation ?? [0, 0, 0];
  const pos = basis?.position ?? [0, 0, 0];
  const s = basis?.scale ?? 1;
  const sv = Array.isArray(s)
    ? new THREE.Vector3(s[0] ?? 1, s[1] ?? 1, s[2] ?? 1)
    : new THREE.Vector3(s, s, s);
  const p = pivot ?? [0, 0, 0];
  return new THREE.Matrix4().compose(
    new THREE.Vector3(pos[0] - p[0], pos[1] - p[1], pos[2] - p[2]),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0] ?? 0, rot[1] ?? 0, rot[2] ?? 0)),
    sv,
  );
}

/* ==========================================================================
 * 资产级变换（modelTransform）复合 —— 2026-11-09
 * ========================================================================== */

/** 资产级变换参数（与 render-config.ts 的 ModelTransformParams 同形） */
export interface ModelTransformParamsLite {
  rotation?: [number, number, number];
  position?: [number, number, number];
  scale?: [number, number, number] | number;
}

function mtMatrix(mt?: ModelTransformParamsLite | null): THREE.Matrix4 {
  const rot = mt?.rotation ?? [0, 0, 0];
  const pos = mt?.position ?? [0, 0, 0];
  const s = mt?.scale ?? 1;
  const sv = Array.isArray(s)
    ? new THREE.Vector3(s[0] ?? 1, s[1] ?? 1, s[2] ?? 1)
    : new THREE.Vector3(s, s, s);
  return new THREE.Matrix4().compose(
    new THREE.Vector3(pos[0], pos[1], pos[2]),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])),
    sv,
  );
}

/**
 * 复合两个资产级变换：**world = extra ∘ base**（先 base 再 extra）。
 *
 * 为什么需要：底模「倒立校正」是对**已按模型库校正过**的模型再做一次朝向修正。
 * 旧实现 `overrideTransform ?? model.modelTransform` 是**覆盖**语义 —— 一旦模型库
 * 带了任意欧拉角（如 X97.3° Y−84.3° Z173.3°），按一下校正当场把库的校正整块丢掉。
 * 现改为在外层再乘一次（extra 为世界系修正），视觉语义是"在校正好的模型上翻一下"。
 */
export function composeModelTransforms(
  base?: ModelTransformParamsLite | null,
  extra?: ModelTransformParamsLite | null,
): ModelTransformParamsLite | undefined {
  if (!extra) return base ?? undefined;
  if (!base) return extra;
  const m = mtMatrix(extra).multiply(mtMatrix(base));
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  m.decompose(p, q, s);
  const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
  return { rotation: [e.x, e.y, e.z], position: [p.x, p.y, p.z], scale: [s.x, s.y, s.z] };
}

/**
 * ★ 2026-11-10（用户：缩放工具拉扯必须等比例，避免拉长压短）：
 * 面板缩放统一走"等比系数 k"，并在合法域内**同时收/放两轴**，绝不单轴越界破比例。
 */
export function proportionalPanelSize(
  w: number,
  h: number,
  k: number,
): { w: number; h: number } {
  const safeW = Math.max(0.05, w);
  const safeH = Math.max(0.02, h);
  // 合法 k 区间：两轴都不越域
  const kMin = Math.max(0.05 / safeW, 0.02 / safeH, 0.02);
  const kMax = Math.min(1000 / safeW, 600 / safeH, 50);
  const kk = Math.min(kMax, Math.max(kMin, Number.isFinite(k) ? k : 1));
  return { w: +(safeW * kk).toFixed(3), h: +(safeH * kk).toFixed(3) };
}
