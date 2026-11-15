/**
 * VRLab · 镜头参数桥（模型库 → 实验台相机）
 * ---------------------------------------------------------------------------
 * 背景：模型库每条记录带 `camera_params`（生产里 4 种历史形状混存），
 * 不按它取景就会出现"点开是一团点云/整个模型缩成一小块"（项目历史实锤）。
 *
 * ★ 不重新发明解析：直接复用生产唯一真源 `src/utils/cameraParams.ts`
 *   （那边已按 viewer26 / CameraManager 源码核对过欧拉角约定：forward = Rx(pitch)·Ry(yaw)·(0,0,-1)）。
 *   这里只做两件事：①包装成实验台用的 `{position,target,fov}`；②提供 URL 编码与"取景是否合理"的度量。
 */
import * as THREE from 'three';
import { parseCameraConfig } from '../utils/cameraParams';

export interface LabCamera {
  position: [number, number, number];
  target: [number, number, number];
  /** 垂直 fov（度）；缺省由调用方决定 */
  fov?: number;
}

/** 从 DB 的 `camera_params` 原串解析；失败返回 null（调用方必须回退自动取景） */
export function cameraFromParams(raw?: string | null): LabCamera | null {
  const cfg = parseCameraConfig(raw ?? null);
  if (!cfg) return null;
  const { position, target, fov } = cfg as {
    position: [number, number, number];
    target: [number, number, number];
    fov?: number;
  };
  if (!isVec3(position) || !isVec3(target)) return null;
  return {
    position: [position[0], position[1], position[2]],
    target: [target[0], target[1], target[2]],
    ...(typeof fov === 'number' && Number.isFinite(fov) ? { fov } : {}),
  };
}

function isVec3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((n) => typeof n === 'number' && Number.isFinite(n));
}

/** 相机 → `?pose=` 参数（`x,y,z,tx,ty,tz`，供 URL 复现） */
export function toPoseParam(cam: LabCamera): string {
  return [...cam.position, ...cam.target].map((n) => Math.round(n * 1e4) / 1e4).join(',');
}

export interface FrameStats {
  /** 模型包围盒在视口内的投影面积占比（0–1；>1 表示溢出视口） */
  coverage: number;
  /** 投影包围盒中心（NDC，-1–1；0,0 = 屏幕正中） */
  center: [number, number];
  /** 有角点在相机后方的数量（0–8；>0 说明相机穿模/物体横跨近平面） */
  behind: number;
}

/**
 * 取景度量：判断"模型是否被人眼合理地框在屏幕里"。
 * 用于自动验证"点模型后不是缩成一小块/怼进点云内部"，比截图人眼判断更可回归。
 */
export function bboxScreenStats(camera: THREE.PerspectiveCamera, box: THREE.Box3): FrameStats {
  const corners: THREE.Vector3[] = [
    new THREE.Vector3(box.min.x, box.min.y, box.min.z),
    new THREE.Vector3(box.min.x, box.min.y, box.max.z),
    new THREE.Vector3(box.min.x, box.max.y, box.min.z),
    new THREE.Vector3(box.min.x, box.max.y, box.max.z),
    new THREE.Vector3(box.max.x, box.min.y, box.min.z),
    new THREE.Vector3(box.max.x, box.min.y, box.max.z),
    new THREE.Vector3(box.max.x, box.max.y, box.min.z),
    new THREE.Vector3(box.max.x, box.max.y, box.max.z),
  ];
  camera.updateMatrixWorld(true);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let behind = 0;
  for (const c of corners) {
    const v = c.clone().applyMatrix4(camera.matrixWorldInverse);
    // 相机前向 -Z：局部 z >= -near 视为"在相机后方/穿模"
    if (v.z >= -camera.near) behind += 1;
    const p = c.clone().project(camera);
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  // 与视口 [-1,1]² 求交，避免"溢出视口"被算成 coverage>1
  const ix = Math.max(0, Math.min(1, maxX) - Math.max(-1, minX));
  const iy = Math.max(0, Math.min(1, maxY) - Math.max(-1, minY));
  return {
    coverage: Math.round(((ix * iy) / 4) * 1e4) / 1e4, // NDC 面积(4) → 视口占比
    center: [
      Math.round(((minX + maxX) / 2) * 1e3) / 1e3,
      Math.round(((minY + maxY) / 2) * 1e3) / 1e3,
    ],
    behind,
  };
}

/** 相机是否在模型包围盒内（室内/包厢类场景的正常情况：人站在房间里） */
export function isCameraInsideBox(camera: THREE.Camera, box: THREE.Box3): boolean {
  const p = camera.getWorldPosition(new THREE.Vector3());
  return box.containsPoint(p);
}

/**
 * 取景形态：
 *  - `inside`  ：相机在包围盒内部（包厢/室内）→ 覆盖率必然≈100%，用物体阈值判会误报
 *  - `closeup` ：在盒外但距离 ≤ 1.2×对角线（贴着看/紧邻）→ 角点可能落在相机后方，同样不该用物体阈值
 *  - `object`  ：标准"看一个物体"→ 覆盖/偏心/穿模三判据都成立
 * ★ 2026-10-30 实测：包厢模型的库镜头落在 bbox 表面外侧一点点（inside=false），
 *   但 4 个角点仍在相机后方、覆盖=100%——正是"必须分形态"的证据。
 */
export type FramingMode = 'inside' | 'closeup' | 'object';

export function framingMode(camera: THREE.Camera, box: THREE.Box3): FramingMode {
  if (isCameraInsideBox(camera, box)) return 'inside';
  const p = camera.getWorldPosition(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const dist = p.distanceTo(center);
  const diag = box.getSize(new THREE.Vector3()).length();
  return dist <= diag * 1.2 ? 'closeup' : 'object';
}

/**
 * 取景判决（按形态区分）：`inside`/`closeup` 只要求"画面有内容"，`object` 才用覆盖/偏心/穿模。
 */
export function judgeFraming(s: FrameStats, mode: FramingMode): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (mode !== 'object') {
    // 内部/贴脸视角：覆盖率必然接近 1，只排除"完全看不到东西"
    if (!(s.coverage > 0)) reasons.push('画面全空（覆盖率 0）');
    return { ok: reasons.length === 0, reasons };
  }
  if (s.behind !== 0) reasons.push(`${s.behind} 个包围盒角点在相机后方（穿模）`);
  if (s.coverage < 0.03) reasons.push(`覆盖率过低 ${s.coverage}（缩成一团）`);
  if (s.coverage > 0.95) reasons.push(`覆盖率过高 ${s.coverage}（溢出视口）`);
  if (Math.abs(s.center[0]) > 0.6 || Math.abs(s.center[1]) > 0.6) reasons.push(`取景偏心 [${s.center}]`);
  return { ok: reasons.length === 0, reasons };
}

/** 兼容旧判据（按"看一个物体"判） */
export function isReasonableFraming(s: FrameStats): boolean {
  return judgeFraming(s, 'object').ok;
}

export interface GrayStats {
  mean: number;
  /** 灰度标准差：太低 = 几乎单色（黑屏/糊成一片） */
  std: number;
  /** 非背景像素占比（亮度 > 12 视作有内容） */
  nonBg: number;
}

/** 帧快照的"有没有内容"统计（64×36 灰度即可；用于兜住黑屏/糊成一团） */
export function grayStats(gray: number[] | ArrayLike<number>): GrayStats {
  const n = gray.length;
  if (!n) return { mean: 0, std: 0, nonBg: 0 };
  let sum = 0;
  let sq = 0;
  let nonBg = 0;
  for (let i = 0; i < n; i += 1) {
    const v = Number(gray[i]) || 0;
    sum += v;
    sq += v * v;
    if (v > 12) nonBg += 1;
  }
  const mean = sum / n;
  const variance = Math.max(0, sq / n - mean * mean);
  return {
    mean: Math.round(mean * 100) / 100,
    std: Math.round(Math.sqrt(variance) * 100) / 100,
    nonBg: Math.round((nonBg / n) * 1e4) / 1e4,
  };
}
