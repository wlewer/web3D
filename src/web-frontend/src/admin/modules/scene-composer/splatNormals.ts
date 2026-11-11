/**
 * 点云表面法线估计（3DGS 贴墙吸附的唯一可信证据源）
 *
 * 背景（2026-11-10 用户："还是没有贴墙吸附上"）：
 *   3DGS 半透明混合不写深度缓冲 ⇒ `pickPoint` 在底模上恒返回 null，
 *   `pickPoint` 里的「深度邻域法线」对高斯永远拿不到 —— 这就是面板/展签
 *   「永远面向相机、从不贴墙」的根因（不是贴面逻辑写错，而是**没有法线**）。
 *   底模已有 CPU 体素索引（见 SceneCanvas ensureRoomSplatIndex），
 *   这里对命中点邻域的点做**平面拟合**拿到真实法线：
 *     墙面是薄壳 ⇒ 局部点云协方差的最小特征向量 = 墙面法线。
 *
 * ★ 纯函数、只吃 number[]，与 THREE 解耦：可单测、可在 Node 里跑。
 */

export type Pt3 = [number, number, number];

/** 3×3 对称矩阵 Jacobi 特征分解（返回特征值升序 + 对应特征向量） */
function symEigen3(m: number[][]): { values: number[]; vectors: Pt3[] } {
  const a = m.map((r) => r.slice());
  const v: number[][] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const pairs: Array<[number, number]> = [
    [0, 1],
    [0, 2],
    [1, 2],
  ];
  for (let sweep = 0; sweep < 16; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-14) break;
    for (const [p, q] of pairs) {
      if (Math.abs(a[p][q]) < 1e-15) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      // A ← Jᵀ A J
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p];
        const akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k];
        const aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      // V ← V J
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p];
        const vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const idx = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  return {
    values: idx.map((i) => a[i][i]),
    vectors: idx.map((i) => [v[0][i], v[1][i], v[2][i]] as Pt3),
  };
}

export interface PlaneFit {
  /** 单位法线（方向未定 —— 调用方按观察者一侧翻转） */
  normal: Pt3;
  /**
   * 平面上的一点（内点重心）：把粗糙命中点**投影到该平面**，
   * 可消掉射线步进的体素粒度误差（实测可达 0.2m = 0.15m 体素 × 邻域容差）。
   */
  point: Pt3;
  /** λmin/λmid：越小越像平面（0.02 以下=薄壳墙面/地面，>0.5 视为杂乱不可信） */
  planarity: number;
  count: number;
}

interface RawFit {
  normal: Pt3;
  mean: Pt3;
  planarity: number;
}

/** 一次最小二乘平面拟合（协方差最小特征向量） */
function rawFit(points: Pt3[]): RawFit | null {
  const n = points.length;
  if (n < 3) return null;
  let mx = 0;
  let my = 0;
  let mz = 0;
  for (const p of points) {
    mx += p[0];
    my += p[1];
    mz += p[2];
  }
  mx /= n;
  my /= n;
  mz /= n;
  let cxx = 0;
  let cyy = 0;
  let czz = 0;
  let cxy = 0;
  let cxz = 0;
  let cyz = 0;
  for (const p of points) {
    const dx = p[0] - mx;
    const dy = p[1] - my;
    const dz = p[2] - mz;
    cxx += dx * dx;
    cyy += dy * dy;
    czz += dz * dz;
    cxy += dx * dy;
    cxz += dx * dz;
    cyz += dy * dz;
  }
  const inv = 1 / n;
  const { values, vectors } = symEigen3([
    [cxx * inv, cxy * inv, cxz * inv],
    [cxy * inv, cyy * inv, cyz * inv],
    [cxz * inv, cyz * inv, czz * inv],
  ]);
  // ★ 特征值升序：[0]=λmin 沿法线，[1]=λmid 面内较窄方向，[2]=λmax 面内较宽方向
  const l0 = values[0];
  const l1 = values[1];
  if (!(l1 > 1e-12)) return null; // 点全重合/共线：无平面可言
  // ★ 平面度 = λmin/λmid（2026-11-10：此前误写成 λmid/λmax，恒≈1 ⇒ 一切平面都被判成"不平"）
  const nv = vectors[0];
  const len = Math.hypot(nv[0], nv[1], nv[2]);
  if (!(len > 1e-9)) return null;
  return {
    normal: [nv[0] / len, nv[1] / len, nv[2] / len],
    mean: [mx, my, mz],
    planarity: Math.max(0, l0) / l1,
  };
}

const dot3 = (a: Pt3, b: Pt3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a: Pt3, b: Pt3): Pt3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/**
 * 局部点云平面拟合：返回最小特征值对应方向的法线。
 *
 * ★ 两遍拟合（2026-11-10 实测必要性）：扫描场景的点击位置常落在**墙与屋顶/柱子交界**，
 *   一遍 PCA 拿到的是"多面平均"（实测 planarity 0.3~0.5，法线歪），
 *   这里先拟合一次 → 用残差中位数 2 倍作阈值剔离群 → 再拟合，取更平的那次
 *   ⇒ 贴的是「点得最多的那面墙」，而不是夹在两面之间斜着飘。
 * @param points 世界坐标点集（邻域采样）
 * @param minPoints 少于该点数直接放弃（噪声点拟合出的法线会把面板甩歪）
 * @param maxPlanarity 平面度阈值，超过即视为「不是平面」（墙角/杂物缠绕）
 */
export function fitPlaneNormal(points: Pt3[], minPoints = 12, maxPlanarity = 0.5): PlaneFit | null {
  if (points.length < minPoints) return null;
  const first = rawFit(points);
  if (!first) return null;
  let best = first;
  if (first.planarity > 0.06) {
    const dists = points
      .map((p) => Math.abs(dot3(sub3(p, first.mean), first.normal)))
      .sort((x, y) => x - y);
    const med = dists[Math.floor(dists.length / 2)] || 0;
    const thr = Math.max(med * 2, 1e-3);
    const inliers = points.filter((p) => Math.abs(dot3(sub3(p, first.mean), first.normal)) <= thr);
    if (inliers.length >= minPoints) {
      const second = rawFit(inliers);
      if (second && second.planarity < best.planarity) best = second;
    }
  }
  if (best.planarity > maxPlanarity) return null;
  return { normal: best.normal, point: best.mean, planarity: best.planarity, count: points.length };
}

/**
 * RANSAC 平面（贴墙主用）：从邻域点云里找**最大的一片共面点**。
 *
 * ★ 为什么不是纯 PCA（2026-11-10 实测）：扫描房间的点击位置常在墙/屋顶/柱子交界，
 *   最小二乘会把两三面"平均"成一个斜法线（实测 planarity 0.3~0.5、法线歪 30°+），
 *   贴上去是"悬空斜板"。RANSAC 只认一片内点，命中最厚的那面墙，
 *   并且天然剔除扫描噪声/远飞点。
 *
 * @param tol 内点容差（米）——按邻域半径给（0.03~0.12 量级）
 * @returns 内点最小二乘精修后的法线；内点占比或绝对数量不足则 null
 */
export function ransacPlaneNormal(
  points: Pt3[],
  tol: number,
  opts: { iterations?: number; minInliers?: number; minRatio?: number; seed?: number } = {},
): PlaneFit | null {
  const n = points.length;
  const minInliers = Math.max(12, opts.minInliers ?? 12);
  const minRatio = opts.minRatio ?? 0.35;
  const iterations = opts.iterations ?? 120;
  if (n < minInliers || !(tol > 0)) return null;
  // 确定性伪随机（mulberry32）：同一点位每次点击给出同一结论，便于复现/验收
  let s = (opts.seed ?? 0x9e3779b9) >>> 0;
  const rnd = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (): Pt3 => points[Math.floor(rnd() * n) % n];
  let bestInliers: Pt3[] = [];
  for (let it = 0; it < iterations; it++) {
    const a = pick();
    const b = pick();
    const c = pick();
    const ab = sub3(b, a);
    const ac = sub3(c, a);
    const nrm: Pt3 = [
      ab[1] * ac[2] - ab[2] * ac[1],
      ab[2] * ac[0] - ab[0] * ac[2],
      ab[0] * ac[1] - ab[1] * ac[0],
    ];
    const len = Math.hypot(nrm[0], nrm[1], nrm[2]);
    if (!(len > 1e-6)) continue; // 三点近共线
    const unit: Pt3 = [nrm[0] / len, nrm[1] / len, nrm[2] / len];
    const inliers: Pt3[] = [];
    for (const p of points) if (Math.abs(dot3(sub3(p, a), unit)) <= tol) inliers.push(p);
    if (inliers.length > bestInliers.length) bestInliers = inliers;
  }
  if (bestInliers.length < minInliers || bestInliers.length < n * minRatio) return null;
  const refined = rawFit(bestInliers);
  if (!refined) return null;
  return { normal: refined.normal, point: refined.mean, planarity: refined.planarity, count: bestInliers.length };
}

/** 法线翻向观察者一侧（面板正面要朝着人看的那一面） */export function faceToward(normal: Pt3, point: Pt3, viewer: Pt3): Pt3 {
  const dx = viewer[0] - point[0];
  const dy = viewer[1] - point[1];
  const dz = viewer[2] - point[2];
  const d = normal[0] * dx + normal[1] * dy + normal[2] * dz;
  const out = d >= 0 ? normal : [-normal[0], -normal[1], -normal[2]];
  // 定点化：把 -0 归一为 0（下游严格比较/快照 diff 会因 -0 出假不等）
  return out.map((v) => (v === 0 ? 0 : v)) as Pt3;
}

/**
 * 盒体最近面法线（点云平面拟合失败时的兜底证据）：
 * 以「命中点到最近侧面的距离」判定用户点的是哪面墙 —— 房间点云的分位数盒
 * ≈ 墙面外沿，最近面即所点墙面；法线取该面朝向盒内（房间内侧）的方向。
 * @returns 法线；若点明显在盒外（>band 之外）返回 null（不硬贴）
 */
export function nearestBoxFaceNormal(
  point: Pt3,
  box: { min: Pt3; max: Pt3 },
  band: number,
): { normal: Pt3; dist: number } | null {
  const { min, max } = box;
  // 法线一律朝**盒内**（房间内侧）：点贴 +X 面 ⇒ 法线 -X，贴 -X 面 ⇒ 法线 +X
  const candidates: Array<{ normal: Pt3; dist: number }> = [
    { normal: [-1, 0, 0], dist: Math.abs(point[0] - max[0]) },
    { normal: [1, 0, 0], dist: Math.abs(point[0] - min[0]) },
    { normal: [0, 0, -1], dist: Math.abs(point[2] - max[2]) },
    { normal: [0, 0, 1], dist: Math.abs(point[2] - min[2]) },
  ];
  let best = candidates[0];
  for (const c of candidates) if (c.dist < best.dist) best = c;
  if (!(band > 0) || best.dist > band) return null;
  return best;
}
