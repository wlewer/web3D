import * as THREE from 'three';

/**
 * ★★★ 全格式统一轮廓标准（2026-09-27 定稿，单一真源）
 *
 * PLY / .splat / SPZ / SOG / meta.json 五条格式路径**必须共用本文件的数值与判据**——
 * 这是"标准统一管线"的最后一环：此前三套骨架各自为政（门控只在 PLY、点径定标基座不同）
 * → 同一套参数下 PLY 糊成白块、SPZ/SOG 保持颗粒，用户看到"同参数不同格式效果不同"。
 *
 * 判据分工（用户定稿，对齐首页轮播蝴蝶基准图）：
 *   ① 骨架完整度（有 ≥1 点的格 / 轮廓格）→ **硬门控 ≥0.8**：轮廓必须布满点（"轮廓完整体现"）
 *   ② 像素覆盖（观感填满度）→ 目标 **0.5~0.6**：颗粒可辨，**不是越满越好**
 *      （实测反例：场景76M 冲到 0.999 反而糊成白面 = "大片白色体现不出效果"）
 *   ③ 颗粒度天花板：点径 ≤ maxDotPx、密度 ≤ maxDensity（超出不画）
 */
export const OUTLINE_STD = {
  /** 薄膜（第①层）目标像素覆盖：暗尘颗粒、不糊白 */
  filmCov: 0.42,
  /** 薄膜屏幕点径下限：每颗尘至少占 1 个清晰像素（低于此退化成亚像素灰雾） */
  filmMinPx: 1.3,
  /** 定标：无视口时的经验「模型占屏比」（真实测量可用时以实测轮廓面积为准） */
  frameFill: 0.3,
  /** 填充（第②层）目标像素覆盖：定稿 0.55（颗粒观感 50~60%，与 FILL_MAX_PX 天花板同向；0.85 会把闭环推向糊面） */
  fillCov: 0.55,
  /** ★ 颗粒度天花板：屏幕点径上限（px）——超过就不是"微尘"而是"面片" */
  maxDotPx: 1.5,
  /** ★ 点密度上限（点/屏幕像素）——超出不画（密度过量是糊白的真因，不是点径） */
  maxDensity: 0.6,
  /** ★ 骨架完整度硬门控（轮廓是否布满点） */
  minSkelCov: 0.8,
} as const;

export interface OutlineViewport {
  camera: THREE.Camera;
  width: number;
  height: number;
}

export interface OutlineAudit {
  /** ① 骨架完整度：有 ≥1 点的格 / 轮廓格（门控用） */
  skelCov: number;
  /** ② 像素覆盖：按实际点密度 + 点径反推的观感填满度（50~60% 为颗粒观感） */
  pixCov: number;
  /** 真实轮廓屏幕面积（px）——闭环定标用真值 */
  silPx: number;
  /** 当前屏幕点径（px） */
  dotPx: number;
  /** 实际上屏点数（已含密度截断） */
  drawnPts: number;
  cells: number;
  sampled: number;
  /** 可达密度覆盖率：池内全部点若均匀铺开的每格占据概率（数据物理上限） */
  availableCov: number;
  /** 16×16 占据分布图（ '#'=有点 '·'=轮廓内无点 ' '=轮廓外）——定位成团/空洞模式用 */
  map: string;
}

export interface OutlineAuditInput {
  /** 取 matrixWorld（投影用） */
  points: THREE.Object3D;
  posArr: Float32Array;
  /** 已上屏点数 */
  count: number;
  /** 稀疏序（PLY/.splat：第 k 个上屏点是 idxArr[k]）；不传 = 密集序（SPZ/SOG：第 k 个点） */
  idxArr?: Uint32Array | null;
  vp: OutlineViewport;
  dotPx: number;
  /** 上屏点数上限（0 = 不限） */
  drawCap: number;
  /** ★ 可参与覆盖的总点数（池容量；缺省 = count）——用于「可达密度覆盖率」 */
  availableCount?: number;
}

/**
 * 真实屏幕投影覆盖测量（全格式共用）：把已上屏的点投影到屏幕栅格，形态学闭运算求出
 * 「轮廓区域」，再算骨架完整度 / 像素覆盖 / 真实轮廓面积。
 *
 * ★ 为什么必须真投影：早期用「0.3×视口面积」估值反推点径，与真实轮廓面积差数倍 →
 *   实测覆盖率只有 29%，门控形同虚设。
 * ★ 栅格粒度必须粗于采样数，否则「有≥1点的格」被采样上限锁死（表现为调参纹丝不动）。
 */
export function auditOutlineCoverage(inp: OutlineAuditInput): OutlineAudit | null {
  const { points, posArr, count, idxArr, vp, dotPx, drawCap } = inp;
  if (count <= 0) return null;
  const { camera, width, height } = vp;
  if (!(width > 0 && height > 0)) return null;

  const SAMPLES = 40_000;
  const MAX_CELLS = 30_000;
  const CELL = Math.max(2, Math.ceil(Math.sqrt((width * height) / MAX_CELLS)));
  const gw = Math.max(1, Math.ceil(width / CELL));
  const gh = Math.max(1, Math.ceil(height / CELL));
  const n = gw * gh;
  const occ = new Uint8Array(n);

  const drawn = drawCap > 0 ? Math.min(drawCap, count) : count;
  const availableCount = Math.max(drawn, inp.availableCount ?? count);
  const step = Math.max(1, Math.floor(drawn / SAMPLES));
  const e = points.matrixWorld.elements;
  const v = new THREE.Vector3();
  let sampled = 0;
  for (let k = 0; k < drawn; k += step) {
    const i = idxArr ? idxArr[k] : k;
    const x = posArr[i * 3];
    const y = posArr[i * 3 + 1];
    const z = posArr[i * 3 + 2];
    const wx = e[0] * x + e[4] * y + e[8] * z + e[12];
    const wy = e[1] * x + e[5] * y + e[9] * z + e[13];
    const wz = e[2] * x + e[6] * y + e[10] * z + e[14];
    v.set(wx, wy, wz).project(camera);
    sampled += 1;
    if (v.z < -1 || v.z > 1) continue;
    const cx = Math.floor(((v.x + 1) / 2) * gw);
    const cy = Math.floor(((1 - v.y) / 2) * gh);
    if (cx < 0 || cy < 0 || cx >= gw || cy >= gh) continue;
    occ[cy * gw + cx] = 1;
  }
  if (sampled === 0) return null;

  // 形态学闭运算（膨胀 R → 腐蚀 R）= 填平 ≤2R 的空隙 → 得到「轮廓区域」
  const R = 3;
  const dil = new Uint8Array(n);
  for (let y = 0; y < gh; y += 1) {
    for (let x = 0; x < gw; x += 1) {
      if (!occ[y * gw + x]) continue;
      const y0 = Math.max(0, y - R);
      const y1 = Math.min(gh - 1, y + R);
      const x0 = Math.max(0, x - R);
      const x1 = Math.min(gw - 1, x + R);
      for (let yy = y0; yy <= y1; yy += 1) dil.fill(1, yy * gw + x0, yy * gw + x1 + 1);
    }
  }
  const sil = new Uint8Array(n);
  for (let y = 0; y < gh; y += 1) {
    for (let x = 0; x < gw; x += 1) {
      if (!dil[y * gw + x]) continue;
      let all = 1;
      for (let yy = Math.max(0, y - R); yy <= Math.min(gh - 1, y + R) && all; yy += 1) {
        for (let xx = Math.max(0, x - R); xx <= Math.min(gw - 1, x + R); xx += 1) {
          if (!dil[yy * gw + xx]) { all = 0; break; }
        }
      }
      if (all) sil[y * gw + x] = 1;
    }
  }
  let occN = 0;
  let silN = 0;
  for (let i = 0; i < n; i += 1) { if (occ[i]) occN += 1; if (sil[i]) silN += 1; }
  if (silN === 0) return null;
  // 16×16 占据分布图（诊断用）：一眼看出「洞在哪」——单侧缺失=取景偏，中心空=内部无点，
  // 边缘亮内部空=只有剪影，碎斑=成团。字符串进探针，e2e JSON 直接留档。
  let map = '';
  for (let my = 0; my < 16; my += 1) {
    for (let mx = 0; mx < 16; mx += 1) {
      const x0 = Math.floor((mx * gw) / 16);
      const x1 = Math.max(x0 + 1, Math.floor(((mx + 1) * gw) / 16));
      const y0 = Math.floor((my * gh) / 16);
      const y1 = Math.max(y0 + 1, Math.floor(((my + 1) * gh) / 16));
      let hasOcc = false;
      let hasSil = false;
      for (let yy = y0; yy < y1 && !hasOcc; yy += 1) {
        for (let xx = x0; xx < x1; xx += 1) {
          if (occ[yy * gw + xx]) { hasOcc = true; hasSil = true; break; }
          if (sil[yy * gw + xx]) hasSil = true;
        }
      }
      map += hasOcc ? '#' : (hasSil ? '·' : ' ');
    }
    map += '\n';
  }

  const skelCov = Math.min(1, occN / silN);
  const silPx = silN * CELL * CELL;
  // 像素覆盖：随机重叠模型 c = 1 − exp(−密度 × π/4 × 点径²)，密度用**实际上屏点数**
  const ptsPerPx = drawn / Math.max(1, silPx);
  const px = Math.max(1, dotPx);
  const pixCov = Math.min(1, 1 - Math.exp(-ptsPerPx * (Math.PI / 4) * px * px));
  // ★ 可达密度覆盖率：池内全部点若**均匀**铺开时每格有点的概率（Poisson）——
  //   数据物理上限。skelCov 远低于它 = 分布问题（成团）；它本身低 = 数据不足。
  const availableCov = Math.min(1, 1 - Math.exp(-(availableCount / Math.max(1, silPx)) * CELL * CELL));
  return { skelCov, pixCov, availableCov, silPx, dotPx: dotPx, drawnPts: drawn, cells: occN, sampled, map };
}

/**
 * ★ 世界点径 → 屏幕像素（**精确换算**，全格式同口径，2026-09-27 校准修复）：
 *   透视相机下 px = worldSize × (height/2) / (dist × tan(fov/2))，再按屏幕钳制 [min,max] 收敛。
 *   ★ 此前 SPZ 用「worldSize/diag × √silPx」估算 → 实测报像素覆盖 92% 而截图只有 35~52%
 *     （高估一倍以上，指标不可信）。与 PLY 用同一换算与钳制后，跨格式数字才可横向比较。
 */
export function screenDotPxFor(
  worldSize: number,
  vp: OutlineViewport,
  worldPos: THREE.Vector3,
  clampMin: number,
  clampMax: number,
): number {
  const cam = vp.camera as THREE.PerspectiveCamera;
  const fovDeg = typeof cam.fov === 'number' ? cam.fov : 50;
  const dist = Math.max(1e-6, cam.position.distanceTo(worldPos));
  const natural = worldSize * (vp.height / 2) / (dist * Math.tan((fovDeg * Math.PI) / 360));
  return Math.min(clampMax, Math.max(clampMin, natural));
}

/** 闭环反解点径：给定点密度与目标像素覆盖，求所需屏幕点径（px） */
export function targetDotPx(density: number, cov: number): number {
  const c = Math.min(0.92, Math.max(0.05, cov));
  return Math.sqrt((-4 * Math.log(1 - c)) / (Math.PI * Math.max(density, 1e-6)));
}

/** 密度上限对应的上屏点数（超出不画，保颗粒感） */
export function drawCapFor(silPx: number, maxDensity: number = OUTLINE_STD.maxDensity): number {
  return Math.floor(maxDensity * Math.max(1, silPx));
}
