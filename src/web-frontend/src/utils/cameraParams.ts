/**
 * 模型镜头参数（`models_3d.camera_params`）解析 —— 单一真源
 *
 * 背景（2026-09-14 落库实测，105/137 个模型有值）：同一列里混着**四种**生产者写入的形状：
 *   ① `{ position, target, zoom }`                  ← Base3DViewer.saveCameraConfig（44 个）
 *   ② `{ p, a, d, f, ap, at, cm }`                  ← supersplat 引擎快照（28 个；p=位置、a=欧拉角(度)、d=距离）
 *   ③ `{ position, angles, distance, fov, mode }`   ← supersplat 另一种导出（26 个）
 *   ④ `{ position, target }`（无 zoom）              ← 早期版本（7 个）
 *
 * 旧实现（仅存在于 GalleryPage 内联）只认 ①②，且**强制要求 `zoom` 为 number**——
 * 于是 ③④ 共 **33 个模型解析失败**，调用方回退到引擎自动取景，表现为
 * 「镜头怼进点云内部、画面糊成一团」（用户实测反馈：选郴州别墅后中栏一片混沌）。
 *
 * 本模块统一收口：任何形状都还原为 `{ position, target, zoom }`。
 *
 * 几何约定（与引擎 snapshot 一致，2026-09-25 按 viewer26 Camera.calcFocusPoint 源码核对）：
 * 相机前向为 `-Z`，欧拉角按 `(pitch, yaw, roll)`·度，则 `target = position + forward(pitch, yaw) × distance`，
 * 其中 `forward = Rx(pitch)·Ry(yaw)·(0,0,-1) = (-sinY, cosY·sinP, -cosY·cosP)`。
 * 此约定不可在此二次发明，与 `Base3DViewer` / `CameraManager` / viewer26 同源。
 *
 * @date 2026-09-14
 */
import type { CameraConfig } from '@/components/3d/engines/CameraManager';

/** 三元数值向量判定（长度 ≥3 且前三位均为有限数） */
function isVec3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length >= 3 &&
    v.slice(0, 3).every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

/** 位置 + 欧拉角(度) + 距离 → 注视点
 *  ★ 前向公式（2026-09-25 对齐引擎源码修正）：forward = Rx(P)·Ry(Y)·(0,0,-1)
 *    = (-sinY, cosY·sinP, -cosY·cosP)。PlayCanvas Quat.setFromEulerAngles 与
 *    three.js Euler 'XYZ' 均为 **先 Y 后 X**（R = Rx·Ry·Rz，roll=0 时 Rx·Ry）——
 *    旧公式 (-cosP·sinY, sinP, -cosP·cosY) 是 Ry·Rx 序，yaw≠0 时视角偏转。 */
function targetFromOrbit(
  position: [number, number, number],
  angles: [number, number, number],
  distance: number,
): [number, number, number] {
  const pitch = ((angles[0] || 0) * Math.PI) / 180;
  const yaw = ((angles[1] || 0) * Math.PI) / 180;
  const forward: [number, number, number] = [
    -Math.sin(yaw),
    Math.cos(yaw) * Math.sin(pitch),
    -Math.cos(yaw) * Math.cos(pitch),
  ];
  return [
    position[0] + forward[0] * distance,
    position[1] + forward[1] * distance,
    position[2] + forward[2] * distance,
  ];
}

/**
 * 宽容解析 camera_params 字符串（2026-10-18 修「保存了镜头却永不生效」实锤）：
 * DB 存量 197 条中 196 条是合法 JSON，但存在**无引号键的 JS 对象字面量**脏数据
 * （诚品生活艺术展实证：`{position:[...],angles:[...],mode:orbit}`——历史上引擎回传
 * 未加引号的串、前端 parse 失败后原样存库）⇒ 严格 JSON.parse 抛错 ⇒
 * isCameraParamsUsable/savedCam/parseCameraConfig 全部判 false ⇒ 保存的镜头
 * **永不还原**（用户实锤「坐标镜头没有准确获取到保存镜头坐标」）。
 * 策略：先标准 parse；失败则给裸标识符键与裸字符串值补双引号后重试；仍失败返回 null。
 */
export function parseCameraParamsLoose(raw?: string | null): any | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    try {
      const fixed = raw
        .replace(/([{,]\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*:/g, '$1"$2":')          // 裸键补引号
        .replace(/:\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*([,}\]])/g, (m, v, tail) =>   // 裸字符串值补引号
          (/^(true|false|null)$/.test(v) ? m : `:"${v}"${tail}`));
      return JSON.parse(fixed);
    } catch {
      return null;
    }
  }
}

/**
 * 解析模型保存的镜头参数。
 * @returns 归一后的 `CameraConfig`；无法识别（空串 / 非法 JSON / 缺关键字段）时返回 `null`，
 *          调用方应回退到引擎自动取景。
 */
export function parseCameraConfig(raw?: string | null): CameraConfig | null {
  if (!raw || typeof raw !== 'string') return null;

  let obj: any;
  try {
    obj = parseCameraParamsLoose(raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;

  // 位置：长键 position / 短键 p
  const pos = isVec3(obj.position) ? obj.position : isVec3(obj.p) ? obj.p : null;
  if (!pos) return null;
  const position: [number, number, number] = [pos[0], pos[1], pos[2]];

  // ①④ 已含注视点（zoom 可缺省，缺省按 1）
  if (isVec3(obj.target)) {
    return {
      position,
      target: [obj.target[0], obj.target[1], obj.target[2]],
      zoom: typeof obj.zoom === 'number' && Number.isFinite(obj.zoom) ? obj.zoom : 1,
      ...(typeof obj.fov === 'number' && Number.isFinite(obj.fov) ? { fov: obj.fov } : {}),
    };
  }

  // ②③ orbit 形态：欧拉角(度) + 距离 → 反算注视点
  //   注：② 里的 `at` 是标志位（观测到恒为 0），**不是**注视点向量，故 isVec3 天然排除。
  const angles = isVec3(obj.angles) ? obj.angles : isVec3(obj.a) ? obj.a : null;
  const distance =
    typeof obj.distance === 'number' ? obj.distance : typeof obj.d === 'number' ? obj.d : null;
  if (angles && distance !== null && Number.isFinite(distance) && distance > 0) {
    const fov = typeof obj.fov === 'number' && Number.isFinite(obj.fov) ? obj.fov : typeof obj.f === 'number' && Number.isFinite(obj.f) ? obj.f : undefined;
    return {
      position,
      target: targetFromOrbit(position, angles, distance),
      zoom: 1,
      ...(fov !== undefined ? { fov } : {}),
    };
  }

  return null;
}
