/**
 * project —— 世界坐标 → CSS 像素（内核唯一的一份投影数学）
 * ============================================================================
 * ★ 为什么单独成文件：仓内曾有 **四份** 各写各的 world→screen
 *   （useHotspotProjection / ScenePanelLayer / AnnotationLayer / screenRenderer），
 *   它们在"空闲跳过、30fps 上限、是否含 modelTransform、是否每帧 setState"上
 *   各不相同 —— 同一份场景数据在不同界面位置对不齐，就是这么来的。
 *   现在起：要投影，调这里；新写的第四份应当被 review 挡掉。
 *
 * 语义对齐 three.js `Vector3.project(camera)`（NDC 右手系，y 向上），
 * 再按"容器左上角为原点"转 CSS 像素 —— 与 Google Maps OverlayView
 * `fromLatLngToDivPixel` 的容器原点约定一致，别混成视口原点。
 *
 * @date 2026-11-07
 */
import * as THREE from 'three';
import type { OverlayAnchor9 } from './types';

export interface ScreenRect {
  width: number;
  height: number;
}

export interface ProjectedPoint {
  /** 容器左上角原点像素 */
  x: number;
  y: number;
  /** 目标点在相机前方（点积判定，不是 ndc 判定 —— 背后投影会得到镜像坐标） */
  inFront: boolean;
  /** NDC z（[-1,1] 之外 = 出近/远裁剪面） */
  ndcZ: number;
  /** 相机到该点的距离（米），LOD 与剔除都用它 */
  distM: number;
  /** 视线深度（米，沿相机前向的分量）——像素/米换算必须用它，欧氏距离会让偏离画面中心的点 ppm 偏小 */
  viewDepth: number;
}

// 模块级 scratch：投影每帧每个元素都要跑，逐次 new Vector3 会制造大量短命对象
// （GC 抖动在 40+ 元素时肉眼可见）。复用同一对象，调用方不得持有返回的引用。
const _v = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _camPos = new THREE.Vector3();

/**
 * 世界点 → 容器像素。
 * ★ 与 useHotspotProjection 同判据：`inFront` 用「点 - 相机」·「相机前向」> 0，
 *   而不是只看 ndc.z —— 点在相机背后时 project() 仍会给出有限值（镜像），
 *   只看 ndc 会让卡片"反着贴在屏幕另一侧"。
 */
export function projectPoint(cam: THREE.Camera, wx: number, wy: number, wz: number, rect: ScreenRect): ProjectedPoint {
  _camPos.set(cam.position.x, cam.position.y, cam.position.z);
  _v.set(wx, wy, wz);
  const dx = _v.x - _camPos.x;
  const dy = _v.y - _camPos.y;
  const dz = _v.z - _camPos.z;
  const distM = Math.hypot(dx, dy, dz);

  // 相机前向 = 单位 Z 轴经相机四元数旋转（three 约定相机看向 -Z，故取 -Z 列）
  _fwd.set(0, 0, -1).applyQuaternion(cam.quaternion);
  const viewDepth = dx * _fwd.x + dy * _fwd.y + dz * _fwd.z;
  const inFront = viewDepth > 0;

  _v.project(cam);
  return {
    x: (_v.x * 0.5 + 0.5) * rect.width,
    y: (-_v.y * 0.5 + 0.5) * rect.height,
    inFront,
    ndcZ: _v.z,
    distM,
    viewDepth,
  };
}

/** 视口内判定（含边距）：出屏太远就不必写 DOM 了（Mapbox/OL 同款裁剪思路） */
export function isInsideViewport(x: number, y: number, w: number, h: number, marginPx = 240): boolean {
  return x >= -marginPx && x <= w + marginPx && y >= -marginPx && y <= h + marginPx;
}

/**
 * 像素/米换算：在距离 distM 处，1 米占多少 CSS 像素。
 * `rect.height / (2 · dist · tan(fov/2))` —— 透视相机的屏幕空间高度公式。
 *
 * ★ 这是 surface(米) ↔ overlay(像素) **双模式所见即所得**的唯一支点：
 *   同一个面板在同一个距离下，切到 overlay 必须看起来一样大。
 */
export function pxPerMeter(fovDeg: number, rectHeightPx: number, distM: number): number {
  if (!(fovDeg > 0) || !(rectHeightPx > 0) || !(distM > 0)) return 0;
  // ★ 半视角弧度 = (fov/2)·π/180 = fov·π/360。这里曾多除一次 2（写成 fov·π/360/2），
  //   结果是每米像素数被放大 ~2.3 倍，surface↔overlay 换算整体错位。
  return rectHeightPx / (2 * distM * Math.tan((fovDeg * Math.PI) / 360));
}

/** 米 → 像素（在给定距离处）；fov/尺寸非法时回 0 而不是 NaN */
export function metersToPx(fovDeg: number, rectHeightPx: number, distM: number, meters: number): number {
  const k = pxPerMeter(fovDeg, rectHeightPx, distM);
  return k > 0 ? k * meters : 0;
}

/** 像素 → 米（作者把 overlay 尺寸换算回 surface 用） */
export function pxToMeters(fovDeg: number, rectHeightPx: number, distM: number, px: number): number {
  const k = pxPerMeter(fovDeg, rectHeightPx, distM);
  return k > 0 ? px / k : 0;
}

/**
 * 九点锚定 → 盒左上角相对投影点的偏移（照 Google Maps OverlayView 的定位约定：
 * 锚点是盒子的某个角/边中点，而不是中心 —— 否则"钉在设备上"的卡会压住设备）。
 */
export function anchorOffsetPx(anchor9: OverlayAnchor9, w: number, h: number): [number, number] {
  const halfW = -w / 2;
  const halfH = -h / 2;
  switch (anchor9) {
    case 'top': return [halfW, 0];
    case 'bottom': return [halfW, -h];
    case 'left': return [0, halfH];
    case 'right': return [-w, halfH];
    case 'top-left': return [0, 0];
    case 'top-right': return [-w, 0];
    case 'bottom-left': return [0, -h];
    case 'bottom-right': return [-w, -h];
    case 'center':
    default: return [halfW, halfH];
  }
}

/**
 * 出屏贴边（placement='screen-edge'）：把盒夹进视口，并返回**引线起点**（真实投影点）
 * 与**引线终点**（盒子离投影点最近的边中点）。参考帧左侧那排跟随式设备列表就是这个行为。
 *
 * ★ 纯函数、不碰 DOM：这样"贴边后引线指不回锚点"这类错误能被单测钉住。
 */
export function clampToViewport(
  boxX: number,
  boxY: number,
  w: number,
  h: number,
  rect: ScreenRect,
  anchorX: number,
  anchorY: number,
  padPx = 12,
): { x: number; y: number; leadFrom: [number, number]; leadTo: [number, number]; clamped: boolean } {
  const maxX = Math.max(padPx, rect.width - w - padPx);
  const maxY = Math.max(padPx, rect.height - h - padPx);
  const x = Math.min(Math.max(boxX, padPx), maxX);
  const y = Math.min(Math.max(boxY, padPx), maxY);
  const clamped = Math.abs(x - boxX) > 0.5 || Math.abs(y - boxY) > 0.5;
  // 引线终点：锚点相对盒心的**主轴**那条边的中点。
  // ★ 不能用「四个独立距离取最小」—— 那样一个在盒左侧 468px、垂直只偏 40px 的锚点
  //   会被判成"接顶边"，引线就横着穿过半张卡（本函数初版即如此，测试当场抓到）。
  //   归一化比较（|dx|/半宽 vs |dy|/半高）才是"哪一侧"的正确判据，也与气泡库的通用做法一致。
  const halfW = w / 2;
  const halfH = h / 2;
  const dx = anchorX - (x + halfW);
  const dy = anchorY - (y + halfH);
  const rx = halfW > 0 ? Math.abs(dx) / halfW : Infinity;
  const ry = halfH > 0 ? Math.abs(dy) / halfH : Infinity;
  const leadTo: [number, number] = rx >= ry
    ? (dx >= 0 ? [x + w, y + halfH] : [x, y + halfH])
    : (dy >= 0 ? [x + halfW, y + h] : [x + halfW, y]);
  return { x, y, leadFrom: [anchorX, anchorY], leadTo, clamped };
}

/**
 * 相机键：位置 + 姿态 + fov + 视口尺寸。没变 = 这一帧的投影结果必然一样 = 可以整帧跳过。
 * ★ 精度取 4 位小数（与 useHotspotProjection 一致）：更粗会在缓慢自转时漏判，
 *   更细则等于每帧都算（空闲跳过形同虚设）。
 */
export function cameraKey(cam: THREE.Camera, rect: ScreenRect): string {
  const p = cam.position;
  const q = cam.quaternion;
  const fov = (cam as unknown as { fov?: number }).fov ?? '';
  const zoom = (cam as unknown as { zoom?: number }).zoom ?? '';
  return `${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}|`
    + `${q.x.toFixed(4)},${q.y.toFixed(4)},${q.z.toFixed(4)},${q.w.toFixed(4)}|`
    + `${fov}|${zoom}|${Math.round(rect.width)}x${Math.round(rect.height)}`;
}
