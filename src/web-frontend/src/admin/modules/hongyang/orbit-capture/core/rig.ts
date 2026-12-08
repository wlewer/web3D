// 4DGS 采集阵列（多机位）配置 —— 纯素材侧数据结构
//
// 【为什么需要这个文件】
// 4D 高斯（4DGS / FreeTimeGS / 4D4D 等）与 3DGS 的本质差别是「时间」这一个维度：
//   3DGS：一张静态场景，环绕拍一圈即可。
//   4DGS：同一时刻必须有多台相机同时拍到，才能把「运动」和「视差」分离开。
// 因此 4D 素材的最小单元不是「一帧」，而是「一个时刻 × N 台相机」的一整组帧。
//
// 【事实约束（不可在前端话术里含糊）】
// - 多机位是硬要求：公开 benchmark 用 18~31 台；社区实践下限约 5 台固定机位。
// - 相机必须固定：全程不能移动，位姿靠标定（COLMAP / 标定板）一次性求出。
// - 必须逐帧同步：每台相机的第 k 帧必须是同一时刻，否则时间维度被污染。
// - 单相机拍不出 4D：4DV.ai 官方已明确否认「单相机 4D 拍摄」的说法。
//
// 【本模块边界】
// 只负责产出「配置 + 渲染出的多机位同步帧 + 每机位位姿」，不做 SfM、不做训练、不做
// 4D 重建与渲染引擎集成。输出目录结构对齐 4DGaussians 自定义数据集的组织习惯
// （images/view_x/*.png + poses/view_x.txt + times.txt），便于直接交给训练侧。

import type { CameraPose, ModelBounds } from './types';

/** 阵列布局：ring = 水平单圈；dome = 多层半球（带俯仰带间距） */
export type RigLayout = 'ring' | 'dome';

/** 4D 阵列形状 → 三态环绕方式（4D 只有两种：ring=平面环绕 / dome=全包裹半球；与 trajectory.wayOfTraj 配对 §35） */
export function wayFromLayout(layout: RigLayout): 'plane' | 'full' {
  return layout === 'ring' ? 'plane' : 'full';
}

/** 阵列中的一台相机（固定机位） */
export interface RigCamera {
  /** 机位标识，同时作为导出目录名（cam_00 / cam_01 …） */
  id: string;
  /** 方位角（度）：0 = 模型正前方，顺时针增加 */
  azimuthDeg: number;
  /** 俯仰角（度）：0 = 水平，正值 = 相机在模型上方俯视 */
  elevationDeg: number;
  /** 距离系数：最终距离 = 3DGS 全貌安全距离 × 该系数（1.0 = 刚好全貌入镜） */
  distanceScale: number;
  /** 是否参与采集（关掉的机位只保留配置，不渲染） */
  enabled: boolean;
}

/** 4D 采集配置 */
export interface RigSettings {
  layout: RigLayout;
  /** 目标机位数（生成阵列时使用；允许随后手工增删） */
  cameraCount: number;
  /** ring：整圈统一俯仰；dome：底层仰视环的俯仰（取绝对值，实际为 -elevationDeg） */
  elevationDeg: number;
  /** dome 自动模式下的层距参考（度）；显式 tierCount>0 时层俯仰改为均分，此值仅作记录 */
  bandGapDeg: number;
  /**
   * ★ 显式层数：0/缺省 = 自动（ceil(机位数/8)，封顶 5 层）；2~8 = 固定层数。
   * 这是「这个模型球体要几层」的一等参数，与 3DGS 轨迹的 tierCount 同一口径。
   */
  tierCount?: number;
  /**
   * ★ dome 最高层俯仰（度）：默认 45，可选 60（行业建议上限）/75（虚拟资产拍极点）。
   * 旧实现会算到 85°，此时纬圈半径 cos85°≈0.09 —— 20 多台相机挤成一个点，
   * 视角高度冗余且远超 XGRIDS 采集指南的 ±60° 上限。这是「4D 顶层没有圈」的根因。
   */
  elevationMaxDeg?: number;
  /** 时间轴时长（秒）：决定需要多少个时刻 */
  durationSec: number;
  /** 分段起始时间（秒）：从动画/时间轴的第几秒开始采样；0=从头 */
  startSec?: number;
  /** 时间轴采样帧率：时刻数 ≈ durationSec × timelineFps */
  timelineFps: number;
  /** 机位列表（真正的采集清单） */
  cameras: RigCamera[];
  /**
   * 同步方式：virtual = 同一引擎时钟逐帧推进（离线渲染天然同步）。
   * 真实拍摄时该字段应写 hardware，靠硬件触发同步。
   */
  sync: 'virtual' | 'hardware';
  /**
   * ★ 阵列半径手动设定（米）。舞台模式（P2）第一块砖：
   * 虚拟机位的默认距离由模型包围球推导（"刚好全貌入镜"），但舞台/元宇宙场景
   * 是场景级的（10~50m），包围球推导不再适用——填入正数则机位固定在该半径的
   * 球面上（写成 metadata.radiusM，训练侧可直接复现）；0/缺省 = 自动推导。
   */
  radiusOverride?: number;
}

/** 高覆盖档位：默认 24；手动输入仍可降到 12（更低只作稀疏研究，不再作为快捷档） */
export const RIG_COUNT_OPTIONS = [12, 16, 24, 32, 48] as const;
export const RIG_DURATION_OPTIONS = [2, 4, 8] as const;
/** 时间轴帧率：10/15 为旧 T1 档；24/30 为 4D 交付契约档（端点采样） */
export const RIG_TIMELINE_FPS_OPTIONS = [10, 15, 24, 30] as const;
/**
 * 4D 默认/推荐机位数：24 台 × 4 层 = 每层 6 台，层内约 24% 重叠。
 * 开源常规 4DGS 数据集：N3DV 18~21 台、ENeRF-Outdoor 18 台、MobileStage 24 台；
 * 3~4 台是 4C4D/SparseCam4D 的稀疏研究档，存在严重遮挡盲区，不能作为默认。
 */
export const RIG_RECOMMENDED_CAMERAS = 24;
/** 推荐绝不低于 12 台（2 层 × 6 台）；更低只允许用户手动调。 */
export const RIG_MIN_RECOMMENDED_CAMERAS = 12;
/** 层数档位：0 = 自动（跟随机位数，封顶 5）；显式 2~5 覆盖绝大多数 dome 形态 */
export const RIG_TIER_OPTIONS = [0, 2, 3, 4, 5] as const;
/** 顶层俯仰档位：45 = 行业预设；60 = 采集指南建议上限；75 = 虚拟资产拍极点 */
export const RIG_TOP_ELEV_OPTIONS = [45, 60, 75] as const;

/**
 * 4D 单次出帧硬上限。
 * 4D 帧数 = 机位 × 时刻，8 台 × 4s@30 就是 960 张 1080p PNG（≈ 1~2GB），
 * 浏览器内存与 ZIP 打包峰值都撑不住。超出时**只截断时刻数**（机位是全套骨架，不能动），
 * 并在界面明确提示「已按上限截断」，避免用户以为拍了完整的 4 秒。
 */
export const RIG_MAX_FRAMES = 480;
/**
 * 4D 录制独立帧预算：P0 目标 24 台 × 49 时刻 = 1176 帧（2s@24）。
 * 3D/旧 10fps 仍走 RIG_MAX_FRAMES=480，避免改变既有行为。
 * 8s@24 的 4632 帧属于后续分卷/流式阶段，不在本轮预算内。
 */
export const RIG_FRAME_BUDGET_4D = 1280;

/**
 * ★ P3 时刻数联合求解：默认高覆盖机位，480 帧放不下时截短周期。
 *   - 周期 × fps 得到想要时刻数（8~120）；
 *   - minCameras=24 的 4D 高覆盖档不降机位，时刻截到 480/24=20；
 *   - 通用调用 minCameras=12，绝不再降到 8/4 台；
 *   - 不静默：reducedCameras 或 moments<wantedMoments 时 UI 必须提示取舍。
 */
/**
 * 时刻数受 RIG_MAX_FRAMES 硬上限钳制（机位×时刻）。
 * 用于「机位被手动锁定」时的推荐落地，避免写出 16×40=640 这种会被录制静默截断的配置。
 */
export function clampMomentsToFrames(moments: number, cameras: number, maxFrames = RIG_MAX_FRAMES): number {
  const m = Math.max(1, Math.round(moments) || 1);
  const c = Math.max(1, Math.round(cameras) || 1);
  return Math.max(1, Math.min(m, Math.floor(maxFrames / c)));
}

export interface RigTimingPlan {
  cameraCount: number;
  moments: number;
  timelineFps: number;
  /** 按周期算出的期望时刻数（可能 > moments） */
  wantedMoments: number;
  reducedCameras: boolean;
}

export function recommendRigTiming(  baseCameras: number,
  periodSec: number,
  timelineFps = 10,
  maxFrames = RIG_MAX_FRAMES,
  minCameras = RIG_MIN_RECOMMENDED_CAMERAS,
): RigTimingPlan {
  const base = Math.max(minCameras, Math.round(baseCameras) || RIG_RECOMMENDED_CAMERAS);
  const period = isFinite(periodSec) && periodSec > 0 ? periodSec : 0;
  const endpoint = timelineFps >= 24;
  const wanted = Math.max(8, Math.min(endpoint ? 240 : 120, Math.round(period * timelineFps) + (endpoint ? 1 : 0)));
  const candidates = [...new Set([24, 16, 12, base].filter((c) => c >= minCameras && c <= base))]
    .sort((a, b) => b - a);
  for (const c of candidates) {
    if (c * wanted <= maxFrames) {
      return { cameraCount: c, moments: wanted, timelineFps, wantedMoments: wanted, reducedCameras: c < base };
    }
  }
  // 放不下时保最低机位，宁可截短周期；不再降到 4/8 台
  const cams = minCameras;
  const moments = Math.max(1, Math.min(wanted, Math.floor(maxFrames / cams)));
  return { cameraCount: cams, moments, timelineFps, wantedMoments: wanted, reducedCameras: cams < base };
}


const pad2 = (n: number) => String(n).padStart(2, '0');
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** dome 实际层数：显式优先；自动 = ceil(n/8) 封顶 5；每层至少留 2 台才能成环 */
export function domeTierCount(count: number, tierOverride = 0): number {
  const n = Math.max(1, Math.round(count));
  const auto = Math.max(1, Math.min(Math.ceil(n / 8), 5));
  const t = Math.round(Number(tierOverride) || 0);
  const want = t > 0 ? Math.min(8, t) : auto;
  return Math.max(1, Math.min(want, Math.max(1, Math.floor(n / 2))));
}

/** dome 层俯仰（度）：在 [low, high] 上均分 tiers 层 */
export function domeTierElevations(low: number, high: number, tiers: number): number[] {
  const n = Math.max(1, Math.round(tiers));
  if (n === 1) return [Math.round((low + high) / 2)];
  return Array.from({ length: n }, (_, r) =>
    Math.round(low + (r / (n - 1)) * (high - low)));
}

/**
 * ★ 每层机位配额：按球面面积权重 cos(俯仰) 分配，最大余数法保证总数恰好 = n、每层 ≥2。
 * 3DGS 的 spherical 轨迹早就用 cos 缩放每圈采样（±75° 层只排 9 张）；
 * 4D 旧实现每层固定 ceil(n/层数) 台，导致高纬层过采样 —— 这是顶层挤成一团的根因。
 */
export function domeTierQuota(n: number, elevs: number[]): number[] {
  const m = Math.max(1, elevs.length);
  const w = elevs.map((e) => Math.max(0.2, Math.cos((e * Math.PI) / 180)));
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  const raw = w.map((x) => (n * x) / sum);
  // ★ 每层下限：平均台数允许时至少 6 台——50° FOV 下 4 台环步进 90° > hFOV（重叠 0），
  //   5 台仅 9%，6 台约 24%。10 台 2 层曾被分成 6/4，推荐阵列自己带一层"零重叠"；
  //   12 台也会被加权分成 7/5。n 不足以支撑 6 台/层时才退回可行下限。
  const minPer = Math.min(6, Math.max(2, Math.floor(n / m)));
  const q = raw.map((x) => Math.max(minPer, Math.floor(x)));
  const order = raw.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac);
  let diff = n - q.reduce((a, b) => a + b, 0);
  let k = 0;
  while (diff > 0 && k < n * 4) {
    q[order[k % m].i]++;
    diff--;
    k++;
  }
  while (diff < 0) {
    const cand = q.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v).find((x) => x.v > minPer);
    if (!cand) break;
    q[cand.i]--;
    diff++;
  }
  return q;
}

/** dome 实际层距（度）：供 UI 只读显示，避免「层数」与「层距」两个可编辑量形成双真源 */
export function domeTierGap(
  count: number, elevationDeg: number, bandGapDeg: number,
  tierOverride = 0, elevationMaxDeg = 45,
): number {
  const tiers = domeTierCount(count, tierOverride);
  if (tiers <= 1) return 0;
  void bandGapDeg; // §47：层距改由俯仰范围派生，此参仅兼容旧签名
  const low = -Math.abs(Number.isFinite(elevationDeg) ? elevationDeg : 15);
  const cap = clamp(elevationMaxDeg || 45, low + 10, 75);
  // ★ §47：层距由「底层→行业俯仰上限」均分推导（与 buildRigCameras 同口径）。
  //   旧实现自动模式用 bandGapDeg 反推顶层（12台→只有±15°），导致 4D「全包裹」画成两个扁盘。
  //   DESIGN §16/§23.5 行业规范：顶层到 elevationMaxDeg(45°)，层距是派生只读量。
  return (cap - low) / (tiers - 1);
}

/**
 * 按布局生成一组均匀分布的固定机位。
 * ring：整圈等分；dome：多层球状，层俯仰均分、层内方位错开半格、每层台数按 cos 权重分配。
 *
 * 兼容旧调用：buildRigCameras('dome', n, 15, 30) 仍得到 -15/15（12 台）与
 * -15/15/45（24 台）；新增第 5/6 参数控制显式层数与顶层俯仰上限。
 */
export function buildRigCameras(
  layout: RigLayout,
  count: number,
  elevationDeg: number,
  bandGapDeg = 30,
  tierOverride = 0,
  elevationMaxDeg = 45,
): RigCamera[] {
  const n = Math.max(1, Math.round(count));
  const out: RigCamera[] = [];
  if (layout === 'ring') {
    for (let i = 0; i < n; i++) {
      out.push({
        id: `cam_${pad2(i)}`,
        azimuthDeg: Math.round((360 / n) * i),
        elevationDeg,
        distanceScale: 1,
        enabled: true,
      });
    }
    return out;
  }

  // dome：多层球状阵列。
  // ★ 底层保留**负俯仰（仰视环）**：真实 4D 摄影棚的底层相机接近地面、微仰视，
  //   用于拍摄物体底面/下半身——没有这层，重建出的 4D 模型底部是空洞。
  // ★ 顶层俯仰封顶（默认 45°，可选 60/75）：纬圈半径 = R·cos(俯仰)，
  //   85° 时只剩 9%，20+ 台相机会挤成一个点且视角冗余；行业采集指南上限 ±60°。
  // ★ §47：顶层一律铺到 cap（行业俯仰上限），层数由 tierCount 自定义；
  //   bandGapDeg 参数保留仅为兼容旧调用签名，层距现由 (cap-low)/(tiers-1) 派生。
  void bandGapDeg;
  const low = -Math.abs(Number.isFinite(elevationDeg) ? elevationDeg : 15);
  const cap = clamp(elevationMaxDeg || 45, low + 10, 75);
  const tiers = domeTierCount(n, tierOverride);
  // ★ §47：顶层一律铺到行业俯仰上限 cap（DESIGN §16 ±45° / §23.5 −15°~45°）。
  //   旧自动模式 `min(cap, low+bandGap*(tiers-1))` 把顶层锁在 low+30=15°，
  //   12/16 台只有 −15°/15°，两个等大扁圈——用户截图「4D 全包裹不像球」的根因。
  //   层数 tierCount 仍可自定义（domeTierCount），层距变成 (cap-low)/(tiers-1) 的派生量。
  const high = cap;
  const elevs = domeTierElevations(low, high, tiers);
  const quota = domeTierQuota(n, elevs);

  let idx = 0;
  for (let r = 0; r < tiers; r++) {
    const elev = clamp(elevs[r], -89, 85);
    const c = Math.min(quota[r], n - idx);
    if (c <= 0) break;
    const offset = (360 / c / 2) * r; // 层间错开半格，避免同轴
    for (let i = 0; i < c; i++, idx++) {
      out.push({
        id: `cam_${pad2(idx)}`,
        azimuthDeg: Math.round((360 / c) * i + offset) % 360,
        elevationDeg: Math.round(elev),
        distanceScale: 1,
        enabled: true,
      });
    }
  }
  // 防御性补齐：配额算法理论上恰好等于 n，异常输入时也不允许少机位
  while (idx < n) {
    out.push({
      id: `cam_${pad2(idx)}`,
      azimuthDeg: Math.round((360 / n) * idx),
      elevationDeg: clamp(elevs[tiers - 1], -89, 85),
      distanceScale: 1,
      enabled: true,
    });
    idx++;
  }
  return out;
}

/** 新机位：接在现有阵列末尾，方位角取相邻两台的中间值，避免与已有重叠 */
export function nextRigCamera(cameras: RigCamera[], fallbackElevation: number): RigCamera {
  const maxIdx = cameras.reduce((m, c) => {
    const n = Number(c.id.replace(/\D/g, ''));
    return Number.isFinite(n) ? Math.max(m, n) : m;
  }, -1);
  const az = cameras.length
    ? (cameras[cameras.length - 1].azimuthDeg + 180) % 360
    : 0;
  return {
    id: `cam_${pad2(maxIdx + 1)}`,
    azimuthDeg: az,
    elevationDeg: fallbackElevation,
    distanceScale: 1,
    enabled: true,
  };
}

/** 4D 实际采集秒数：24/30fps 为端点采样，(N-1)/fps；旧 10/15fps 保持 N/fps。 */
export function rigCapturedSec(moments: number, fps: number): number {
  const m = Math.max(1, Math.round(moments) || 1);
  const f = fps > 0 ? fps : 15;
  return (f >= 24 ? Math.max(1, m - 1) : m) / f;
}

/** 时刻数：4D 素材按「时刻 × 机位」出帧，时刻由时长 × 帧率决定。
 *  24/30fps 使用交付契约的端点采样（2s@24=49、8s@24=193）；
 *  10/15fps 保留旧 interval 口径，避免改变既有 T1 素材。 */
export function rigMomentCount(rig: RigSettings): number {
  const base = Math.max(1, Math.round(rig.durationSec * rig.timelineFps));
  return base + (rig.timelineFps >= 24 ? 1 : 0);
}

/** 参与采集的机位（enabled） */
export function rigEnabledCameras(rig: RigSettings): RigCamera[] {
  return rig.cameras.filter((c) => c.enabled);
}

/**
 * 实际采集计划：机位数 × 时刻数，并在超过 RIG_MAX_FRAMES 时截断时刻。
 * 返回的 truncated=true 时界面必须提示，否则用户会以为拍满了整段时长。
 */
export function rigMomentPlan(rig: RigSettings, maxFrames = RIG_MAX_FRAMES): {
  cams: number; moments: number; frames: number; truncated: boolean;
} {
  const cams = Math.max(1, rigEnabledCameras(rig).length);
  const want = rigMomentCount(rig);
  const maxMoments = Math.max(1, Math.floor(maxFrames / cams));
  const moments = Math.min(want, maxMoments);
  return { cams, moments, frames: cams * moments, truncated: moments < want };
}

/**
 * 4D 机位层内重叠率：按俯仰层分组，取层内**最大相邻方位间隔**与水平 FOV 反算。
 * 用最大间隔而不是平均，能识别手工把机位挤在一侧的情况（平均会让偏置阵列看起来合格）。
 * 4D 固定阵列受台数限制，通常低于 3D 采集的 70%；<15% 时 UI 才提示「基本无重叠」。
 */
export function rigTierOverlap(
  cameras: { azimuthDeg: number; elevationDeg: number; enabled: boolean }[],
  fovDeg: number,
  aspect: number,
): { elevationDeg: number; count: number; overlap: number }[] {
  const fov = Math.max(1, Math.min(179, isFinite(fovDeg) ? fovDeg : 50));
  const asp = isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const hfovDeg = (Math.atan(Math.tan((fov * Math.PI) / 360) * asp) * 360) / Math.PI;
  const layers = new Map<number, number[]>();
  for (const c of cameras) {
    if (!c.enabled) continue;
    const key = Math.round(c.elevationDeg);
    const arr = layers.get(key) ?? [];
    arr.push(((c.azimuthDeg % 360) + 360) % 360);
    layers.set(key, arr);
  }
  return [...layers.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([elevationDeg, azs]) => {
      const sorted = [...azs].sort((a, b) => a - b);
      let maxGap = 360;
      if (sorted.length > 1) {
        let worst = 0;
        for (let i = 0; i < sorted.length; i++) {
          const next = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + 360;
          worst = Math.max(worst, next - sorted[i]);
        }
        maxGap = worst;
      }
      return {
        elevationDeg,
        count: sorted.length,
        overlap: +Math.max(0, Math.min(0.98, 1 - maxGap / hfovDeg)).toFixed(4),
      };
    });
}

/**
 * 单台机位的相机位姿（固定机位，全程不动）。
 * 方位/俯仰 → 球面坐标；距离 = 全貌安全距离 × 该机位 distanceScale。
 * 说明：4D 的相机必须固定，所以这里**只由配置决定**，与时间轴、与观察相机都无关。
 */
export function rigCameraPose(cam: RigCamera, bounds: ModelBounds, baseDist: number): CameraPose {
  const [cx, cy, cz] = bounds.center;
  const el = (cam.elevationDeg * Math.PI) / 180;
  const az = (cam.azimuthDeg * Math.PI) / 180;
  const dist = Math.max(0.0001, baseDist * (cam.distanceScale || 1));
  const horiz = Math.cos(el) * dist;
  return {
    position: [cx + horiz * Math.cos(az), cy + Math.sin(el) * dist, cz + horiz * Math.sin(az)],
    target: [cx, cy, cz],
    up: [0, 1, 0],
    elevationDeg: cam.elevationDeg,
    azimuthDeg: cam.azimuthDeg,
  };
}

/**
 * 4D「全包裹」预设：真实棚口径的多层半球。
 * 12 台只能分 2 层（每层 6 台）；全包裹需要 4 层 + 每层 ≥6 台 → 至少 24 台。
 * 顶层按行业上限 60°（不做 3D 的 ±75° 极点，4D 实体相机层数/俯角冗余）。
 */
export const FULL_DOME_PRESET = {
  cameraCount: 24,
  tierCount: 4,
  elevationDeg: 15,
  elevationMaxDeg: 60,
} as const;

/** 把当前 4D 阵列切到「全包裹」：24 台 × 4 层 × 底层 −15°/顶层 60°，并按 480 帧上限收紧时长 */
export function applyFullDomePreset(rig: RigSettings): RigSettings {
  const cameraCount = Math.max(FULL_DOME_PRESET.cameraCount, Math.round(Number(rig.cameraCount) || 0));
  const tierCount = FULL_DOME_PRESET.tierCount;
  const elevationDeg = FULL_DOME_PRESET.elevationDeg;
  const elevationMaxDeg = FULL_DOME_PRESET.elevationMaxDeg;
  const fps = Math.max(1, Math.round(Number(rig.timelineFps) || 10));
  const maxMoments = Math.max(1, Math.floor(RIG_FRAME_BUDGET_4D / cameraCount));
  const endpoint = fps >= 24;
  const wantedMoments = Math.max(1, Math.round((Number(rig.durationSec) || 2) * fps) + (endpoint ? 1 : 0));
  const moments = Math.min(wantedMoments, maxMoments);
  return {
    ...rig,
    layout: 'dome',
    cameraCount,
    tierCount,
    elevationDeg,
    elevationMaxDeg,
    // 预设同时收紧时长，避免“切全包裹后立刻显示超 480 帧截断”
    durationSec: +((endpoint ? moments - 1 : moments) / fps).toFixed(2),
    cameras: buildRigCameras(
      'dome', cameraCount, elevationDeg, rig.bandGapDeg, tierCount, elevationMaxDeg,
    ),
  };
}

/** 整套阵列的固定机位列表（顺序即出帧顺序） */
export function rigPoseList(
  rig: RigSettings, bounds: ModelBounds, baseDist: number,
): { camId: string; pose: CameraPose }[] {
  return rigEnabledCameras(rig).map((c) => ({ camId: c.id, pose: rigCameraPose(c, bounds, baseDist) }));
}

/**
 * 默认 4D 配置：**半球 24 台 × 4 层（-15°~60°）+ 2s @ 10fps = 480 帧**。
 * 开源密集 4DGS 数据集普遍 18~24 台（N3DV 18~21、ENeRF-Outdoor 18、MobileStage 24）；
 * 3~4 台只是稀疏研究档（4C4D/SparseCam4D），遮挡盲区大，不能做产品默认。
 * 24 台 × 4 层 = 每层 6 台，层内约 24% 重叠；用户可在高级参数手动降到 12 台换更长时长。
 */
export function defaultRig(): RigSettings {
  const count = RIG_RECOMMENDED_CAMERAS;
  const tierCount = FULL_DOME_PRESET.tierCount;
  const elevationMaxDeg = FULL_DOME_PRESET.elevationMaxDeg;
  return {
    layout: 'dome',
    cameraCount: count,
    elevationDeg: FULL_DOME_PRESET.elevationDeg,
    bandGapDeg: 30,
    tierCount,
    elevationMaxDeg,
    durationSec: 2,
    timelineFps: 10,
    cameras: buildRigCameras(
      'dome', count, FULL_DOME_PRESET.elevationDeg, 30, tierCount, elevationMaxDeg,
    ),
    sync: 'virtual',
  };
}

/** 单行摘要：给输出面板/弹框底部显示「几台 × 几时刻 = 多少帧」 */
export function rigSummary(rig: RigSettings, t: (k: string, v?: Record<string, string | number>) => string): string {
  const plan = rigMomentPlan(rig, RIG_FRAME_BUDGET_4D);
  return t('rig.summary', {
    cams: plan.cams,
    moments: plan.moments,
    frames: plan.frames,
    sec: rig.durationSec,
    fps: rig.timelineFps,
  });
}
