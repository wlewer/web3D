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
