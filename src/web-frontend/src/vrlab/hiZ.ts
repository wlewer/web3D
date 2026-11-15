/**
 * VRLab · Hi-Z（深度金字塔）遮挡剔除的**纯数学层**
 * ---------------------------------------------------------------------------
 * 为什么需要它：v1 用"包围盒互相穿"判遮挡，室内场景过度剔除（SSIM 0.28）。
 * Hi-Z 改用**真实深度**判定"这块的屏幕矩形是不是完全被更近的几何盖住"，这是标准做法。
 *
 * 三个概念：
 *   ① 深度 → 视距：GPU 深度是非线性的，必须先线性化再比较；
 *   ② **max-mip**：判定需要"矩形内**最远**的那个已知深度"，所以金字塔取 max（不是 min）；
 *   ③ 保守判据：`maxSceneDepth(rect) < targetNearestDepth - margin` ⇒ 完全被挡 ⇒ 可剔。
 *      只要矩形里有一个像素"后面没东西"（深度=远平面），max 就会很大 ⇒ 判不遮挡（宁可不剔）。
 */

export interface DepthImage {
  w: number;
  h: number;
  /** 行优先，长度 w*h；单位=视距（负数/0 视为"天空/无效"，按"最远"处理） */
  viewZ: Float32Array;
}

/** GPU 深度 [0,1] → 视距（正值，近平面 → 远平面） */
export function depthToViewZ(depth: number, near: number, far: number): number {
  if (!Number.isFinite(depth) || depth <= 0) return Infinity; // 0 = 没有几何（天空）
  if (depth >= 1) return far;
  const zNdc = depth * 2 - 1;
  const zView = (2 * near * far) / (far + near - zNdc * (far - near));
  return zView > 0 ? zView : Infinity;
}

/** 完整转换一张深度图 */
export function buildDepthImage(
  raw: Float32Array | Uint32Array,
  w: number,
  h: number,
  near: number,
  far: number,
  /** raw 是 [0,1] 浮点还是"已线性化的视距" */
  alreadyViewZ = false,
): DepthImage {
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i += 1) {
    const v = (raw as Float32Array)[i];
    out[i] = alreadyViewZ ? (v > 0 ? v : Infinity) : depthToViewZ(v, near, far);
  }
  return { w, h, viewZ: out };
}

export interface MaxMip {
  levels: Array<{ w: number; h: number; data: Float32Array }>;
}

/** 逐级 2× 下采样取 **max**（"矩形内最远的已知深度"） */
export function buildMaxMip(img: DepthImage): MaxMip {
  const levels: MaxMip['levels'] = [{ w: img.w, h: img.h, data: img.viewZ }];
  let cur = img.viewZ;
  let w = img.w;
  let h = img.h;
  while (w > 1 || h > 1) {
    const nw = Math.max(1, Math.floor(w / 2));
    const nh = Math.max(1, Math.floor(h / 2));
    const next = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y += 1) {
      for (let x = 0; x < nw; x += 1) {
        let m = -Infinity;
        for (let dy = 0; dy < 2; dy += 1) {
          for (let dx = 0; dx < 2; dx += 1) {
            const sx = Math.min(w - 1, x * 2 + dx);
            const sy = Math.min(h - 1, y * 2 + dy);
            const v = cur[sy * w + sx];
            if (v > m) m = v;
          }
        }
        next[y * nw + x] = m;
      }
    }
    levels.push({ w: nw, h: nh, data: next });
    cur = next;
    w = nw;
    h = nh;
  }
  return { levels };
}

/** 每次下采样是 2× 缩小 ⇒ 用几级 mip 让"矩形最多覆盖 ~4×4 像素" */
export function mipLevelForRect(rectWpx: number, rectHpx: number): number {
  const side = Math.max(1, Math.min(rectWpx, rectHpx));
  return Math.max(0, Math.floor(Math.log2(side)));
}

/**
 * 取屏幕矩形内的**最远**深度（值越大=越远=越"空"）。
 * @param rect 归一化坐标（0–1，左上原点）
 * @param margin 采样内缩：避免块边缘刚好压线导致误判
 */
export function rectMaxDepth(
  mip: MaxMip,
  rect: { x0: number; y0: number; x1: number; y1: number },
  margin = 0,
): number {
  const lv = mipLevelForRect((rect.x1 - rect.x0) * mip.levels[0].w, (rect.y1 - rect.y0) * mip.levels[0].h);
  const level = mip.levels[Math.min(lv, mip.levels.length - 1)];
  const x0 = Math.max(0, Math.min(1, rect.x0 + margin));
  const y0 = Math.max(0, Math.min(1, rect.y0 + margin));
  const x1 = Math.max(0, Math.min(1, rect.x1 - margin));
  const y1 = Math.max(0, Math.min(1, rect.y1 - margin));
  if (x1 <= x0 || y1 <= y0) return Infinity;
  const px0 = Math.max(0, Math.floor(x0 * level.w));
  const py0 = Math.max(0, Math.floor(y0 * level.h));
  const px1 = Math.min(level.w - 1, Math.ceil(x1 * level.w) - 1);
  const py1 = Math.min(level.h - 1, Math.ceil(y1 * level.h) - 1);
  let m = -Infinity;
  for (let y = py0; y <= py1; y += 1) {
    for (let x = px0; x <= px1; x += 1) {
      const v = level.data[y * level.w + x];
      if (v > m) m = v;
    }
  }
  return m === -Infinity ? Infinity : m;
}

/**
 * 保守遮挡判据：矩形内最远深度 **明显近于**目标最近点 ⇒ 完全被挡。
 * @param farEpsilon 容许"几乎贴住"的余量（视距单位）
 */
export function isFullyOccludedByDepth(rectMax: number, targetNearest: number, farEpsilon: number): boolean {
  if (!Number.isFinite(rectMax) || !Number.isFinite(targetNearest)) return false;
  if (rectMax >= targetNearest * 0.5 + 1e6) return false; // 天空/无效值一律不剔
  return rectMax < targetNearest - Math.abs(farEpsilon);
}
