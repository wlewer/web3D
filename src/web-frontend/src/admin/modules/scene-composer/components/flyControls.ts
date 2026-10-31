/**
 * Fly 模式（P2-3）纯函数层 —— 位移/看向数学，与 three 相机对象解耦，便于单测。
 *
 * 设计约束（见 SceneCanvas 接线）：
 *   · 复用引擎原生飞行模式（Base3DViewer.setCameraMode('fly')），但进入后**关闭引擎自带
 *     OrbitControls/FlyControls**，改由本层自管 WASD + 拖拽看向。
 *   · 位移用「相机基向量 × 按键 × 速度 × dt」，up 固定世界朝上 (0,1,0) 避免累积滚转。
 *   · 看向用 YXZ 欧拉（yaw/pitch），拖拽增量叠加，pitch 钳制 ±90° 防翻转。
 *
 * ★ 2026-10-28 对齐 SuperSplat 官方（src/supersplat/src/controllers.ts + camera.ts）：
 *   官方 fly 的相机模型与轨道同构（focalPoint + azim/elev/distance），因此：
 *   ① look 保持「相机位置不动、只转自身」——本层 yaw/pitch 写法与之等价；
 *   ② 灵敏度取官方 orbitSensitivity = 0.3°/px（原 0.0025 rad/px ≈ 0.14°/px，只有官方一半）；
 *   ③ WASD 前后/左右必须把相机视线**压平到 y=0 再归一化**（官方 `zAxis.y=0; normalize()`），
 *      否则低头看一眼地面就变成往地里钻、抬头就飞上天（用户「完全不是官方效果」）；
 *   ④ 加减速取官方 Shift ×10 / Alt ×0.1（原 Shift ×3 且无慢档）；
 *   ⑤ 滚轮官方是「沿视线推进/后退焦点」，不是调速 —— 见 flyWheelDolly。
 */
import { Euler, Quaternion, Vector3 } from 'three';

export interface FlyKeyState {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  boost: boolean;
  slow: boolean;
}

export interface FlyBasis {
  forward: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
}

/** 基础移动速度（米/秒），Shift 加速 ×10、Alt 减速 ×0.1 */
export const FLY_SPEED = 4;
/** 鼠标看向灵敏度（弧度/像素）= 官方 orbitSensitivity 0.3°/px */
export const LOOK_SPEED = (0.3 * Math.PI) / 180;
/** 加速倍率（官方 fastDown → 10） */
export const FLY_BOOST = 10;
/** 减速倍率（官方 slowDown → 0.1） */
export const FLY_SLOW = 0.1;

/**
 * 由按键状态与相机基向量计算本帧位移（世界坐标增量，未加到相机上）。
 * 纯函数：`(forward−back)·forward + (right−left)·right + (up−down)·up`，
 * 整体 × speed × (Shift?10 : Alt?0.1 : 1) × dt。
 */
export function flyMoveVector(basis: FlyBasis, input: FlyKeyState, speed: number, dt: number): [number, number, number] {
  const s = speed * (input.boost ? FLY_BOOST : input.slow ? FLY_SLOW : 1) * dt;
  const f = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
  const r = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const u = (input.up ? 1 : 0) - (input.down ? 1 : 0);
  return [
    (basis.forward[0] * f + basis.right[0] * r + basis.up[0] * u) * s,
    (basis.forward[1] * f + basis.right[1] * r + basis.up[1] * u) * s,
    (basis.forward[2] * f + basis.right[2] * r + basis.up[2] * u) * s,
  ];
}

/**
 * 由右键拖拽像素增量更新 yaw/pitch。dx→yaw，dy→pitch；pitch 钳制 ±(90°−ε) 防万向锁翻转。
 * 纯函数：返回新 {yaw, pitch}，不修改入参。
 */
export function flyLook(yaw: number, pitch: number, dx: number, dy: number, lookSpeed: number): { yaw: number; pitch: number } {
  const lim = Math.PI / 2 - 0.001;
  const nYaw = yaw - dx * lookSpeed;
  const nPitch = pitch - dy * lookSpeed;
  return { yaw: nYaw, pitch: Math.max(-lim, Math.min(lim, nPitch)) };
}

/**
 * 由相机当前四元数反解 yaw/pitch（YXZ 顺序），用于进入飞行时保持当前视线方向不跳变。
 * 纯函数。
 */
export function flyInitAngles(q: { x: number; y: number; z: number; w: number }): { yaw: number; pitch: number } {
  const e = new Euler().setFromQuaternion(new Quaternion(q.x, q.y, q.z, q.w), 'YXZ');
  return { yaw: e.y, pitch: e.x };
}

/**
 * 由相机世界朝向与世界上向量算出 flyMoveVector 所需的基向量（forward/right/up）。
 * ★ 对齐官方：前后/左右位移走**水平投影基**（`zAxis.y = 0` 后归一化），上下走世界上向量。
 *   官方 fly 里俯仰只改变视线、不改变「在地面上滑行」的平面，所以低头按 W 不会往地里钻。
 *   退化（视线严格垂直 ⇒ 水平投影长度 0）时保留零向量，与官方 normalize() 行为一致。
 */
export function flyBasisOf(camForward: Vector3, worldUp: Vector3 = new Vector3(0, 1, 0)): FlyBasis {
  const flatForward = new Vector3(camForward.x, 0, camForward.z);
  if (flatForward.lengthSq() > 1e-12) flatForward.normalize();
  const right = new Vector3().crossVectors(flatForward, worldUp).normalize();
  return {
    forward: [flatForward.x, flatForward.y, flatForward.z],
    right: [right.x, right.y, right.z],
    up: [worldUp.x, worldUp.y, worldUp.z],
  };
}

/** 场景包围盒（结构对齐 SceneCanvas 的 SceneBounds，本地声明以避免反向依赖） */
export interface FlyBounds {
  min: [number, number, number];
  max: [number, number, number];
}

/** 自适应飞行速度下限 / 上限（米/秒） */
export const FLY_SPEED_MIN = 0.3;
export const FLY_SPEED_MAX = 30;
/** 自适应系数：以包围盒对角线为基准（约 1.7s 可穿过整个场景） */
export const FLY_SPEED_K = 0.6;

/**
 * 由场景包围盒推算飞行速度（米/秒）：对角线 × K，再钳制到 [MIN, MAX]。
 *
 * 背景（P2-3 回审）：项目场景尺度跨度极大——茶馆≈±0.5m 微缩 vs 巨石阵 828m。
 * 固定速度 4m/s 在微缩场景一秒就冲出房间，在巨石阵又几乎感觉不到在动。
 * bounds 退化（null / 零尺寸）时退回默认 FLY_SPEED，与旧行为一致。
 */
export function flySpeedOf(bounds: FlyBounds | null): number {
  if (!bounds) return FLY_SPEED;
  const dx = bounds.max[0] - bounds.min[0];
  const dy = bounds.max[1] - bounds.min[1];
  const dz = bounds.max[2] - bounds.min[2];
  const diag = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (!Number.isFinite(diag) || diag <= 0) return FLY_SPEED;
  const s = diag * FLY_SPEED_K;
  return Math.min(FLY_SPEED_MAX, Math.max(FLY_SPEED_MIN, s));
}

/** 滚轮推进系数（官方：`moveVec = cameraZ × wheelDelta × flySpeed × 0.01`） */
export const FLY_WHEEL_K = 0.01;

/**
 * 滚轮 → 沿**相机视线**（不压平，官方同样用完整 3D 视线）推进的有符号距离。
 * 返回正数 = 前进（向上滚 deltaY<0），负数 = 后退。
 *
 * ★ 对齐官方：官方 fly 的滚轮是「推/拉焦点」= 朝视线方向平移整机，**不是调速**。
 *   原先把滚轮做成实时调速（2026-10-24 为「大场景贴近小模型冲太快」而加）与官方手感
 *   冲突，且让用户以为滚轮坏了。现由官方同款修饰键承担精细作业：Alt 按住 = ×0.1。
 *   为覆盖 0.5m 微缩 ~ 828m 巨石阵的跨度，滚轮同样吃 Shift/Alt 修饰（官方 flySpeed
 *   本身按场景尺度归一，我们没有这个前提，这一处是有意的偏离）。
 */
export function flyWheelDolly(deltaY: number, speed: number, boost = false, slow = false): number {
  return -deltaY * speed * (boost ? FLY_BOOST : slow ? FLY_SLOW : 1) * FLY_WHEEL_K;
}
