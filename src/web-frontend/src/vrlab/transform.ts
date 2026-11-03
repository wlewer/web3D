/**
 * VRLab · 模型朝向变换（`metadata_json.renderConfig.modelTransform`）
 * ---------------------------------------------------------------------------
 * 为什么必须处理（用户实锤过）：原始 3DGS 数据是 **Y-down**；生产 viewer26 对没有
 * `modelTransform` 的高斯资产会做 Z 轴 180° 兜底。不照抄这条规则，VRLab 里模型就是**倒立的**
 * （历史现象：沙发树朝下挂、地板朝上）。
 *
 * ★ 更关键：模型库里的 `camera_params` 是**在 viewer26 显示空间**里保存的。
 *   如果模型不套同一条变换，相机坐标与模型就对不上 → 表现为"镜头飘了/模型翻转"。
 *   ⇒ 正确顺序必须是：**先套模型变换 → 再套相机**（本文件的 applyModelTransform 就是为此）。
 */

import * as THREE from 'three';

export interface ModelTransform {
  /** 欧拉角（度），XYZ 序（与生产 ModelTransformParams 一致） */
  rotation: [number, number, number];
  position: [number, number, number];
  /** 统一缩放（生产只支持单值 scale） */
  scale: number;
}

/** 生产同款兜底（SparkEngineAdapter.DEFAULT_GAUSSIAN_FLIP，2026-09-25 实证定稿）：Z 轴 180° */
export const DEFAULT_GAUSSIAN_FLIP: ModelTransform = {
  rotation: [0, 0, 180], // 度
  position: [0, 0, 0],
  scale: 1,
};

const isVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((n) => typeof n === 'number' && Number.isFinite(n));

/** 从 DB 的 `metadata_json`（可能是字符串或对象）里取 `renderConfig.modelTransform` */
export function parseModelTransform(meta: unknown): ModelTransform | null {
  let obj: unknown = meta;
  if (typeof meta === 'string') {
    try {
      obj = JSON.parse(meta);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const renderConfig = (obj as { renderConfig?: unknown }).renderConfig;
  if (!renderConfig || typeof renderConfig !== 'object') return null;
  const mt = (renderConfig as { modelTransform?: unknown }).modelTransform;
  if (!mt || typeof mt !== 'object') return null;
  const t = mt as { rotation?: unknown; position?: unknown; scale?: unknown };
  const rotation = isVec3(t.rotation) ? t.rotation : [0, 0, 0];
  const position = isVec3(t.position) ? t.position : [0, 0, 0];
  const scale = typeof t.scale === 'number' && Number.isFinite(t.scale) && t.scale > 0 ? t.scale : 1;
  return {
    rotation: [rotation[0], rotation[1], rotation[2]],
    position: [position[0], position[1], position[2]],
    scale,
  };
}

/** 把变换写到 Object3D（旋转按度→弧度，XYZ 序） */
export function applyModelTransform(obj: THREE.Object3D, t: ModelTransform): void {
  const deg = Math.PI / 180;
  obj.rotation.set(t.rotation[0] * deg, t.rotation[1] * deg, t.rotation[2] * deg, 'XYZ');
  obj.position.set(t.position[0], t.position[1], t.position[2]);
  obj.scale.setScalar(t.scale);
  obj.updateMatrixWorld(true);
}

/** 变换是否"实际有效"（默认值等价于不做事，HUD 用来区分"模型自带/默认翻转/无"） */
export function isIdentityTransform(t: ModelTransform): boolean {
  return t.rotation.every((v) => Math.abs(v) < 1e-6) && t.position.every((v) => Math.abs(v) < 1e-6) && Math.abs(t.scale - 1) < 1e-6;
}

/** `?tf=rx,ry,rz,px,py,pz,s`（度 / 世界单位 / 倍率）——让"套了哪个朝向"可分享复现 */
export function encodeTransformParam(t: ModelTransform): string {
  return [...t.rotation, ...t.position, t.scale].map((n) => Math.round(n * 1e4) / 1e4).join(',');
}

export function parseTransformParam(raw?: string | null): ModelTransform | null {
  if (!raw) return null;
  const p = raw.split(',').map((s) => Number(s.trim()));
  if (p.length !== 7 || p.some((n) => !Number.isFinite(n))) return null;
  if (!(p[6] > 0)) return null;
  return {
    rotation: [p[0], p[1], p[2]],
    position: [p[3], p[4], p[5]],
    scale: p[6],
  };
}
