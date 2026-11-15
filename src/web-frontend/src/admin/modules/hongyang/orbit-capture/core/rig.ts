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
  /** ring：整圈统一俯仰；dome：从最低带开始的俯仰 */
  elevationDeg: number;
  /** dome：相邻俯仰带的角度差 */
  bandGapDeg: number;
  /** 时间轴时长（秒）：决定需要多少个时刻 */
  durationSec: number;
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

/** 可选机位数：少于 4 台基本无法分离运动与视差，故不提供更低档 */
export const RIG_COUNT_OPTIONS = [4, 8, 12, 16, 24] as const;
export const RIG_DURATION_OPTIONS = [2, 4, 8] as const;
/** 时间轴帧率：4D 数据集常见 10~15fps（30fps 只在短时长时用，否则帧数炸内存） */
export const RIG_TIMELINE_FPS_OPTIONS = [10, 15, 30] as const;
export const RIG_LAYOUT_OPTIONS: { key: RigLayout; label: 'ring' | 'dome' }[] = [
  { key: 'ring', label: 'ring' },
  { key: 'dome', label: 'dome' },
];

/**
 * 4D 单次出帧硬上限。
 * 4D 帧数 = 机位 × 时刻，8 台 × 4s@30 就是 960 张 720p PNG（≈ 300~600MB），
 * 浏览器内存与 ZIP 打包峰值都撑不住。超出时**只截断时刻数**（机位是全套骨架，不能动），
 * 并在界面明确提示「已按上限截断」，避免用户以为拍了完整的 4 秒。
 */
export const RIG_MAX_FRAMES = 480;


const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * 按布局生成一组均匀分布的固定机位。
 * ring：整圈等分；dome：整圈等分后按 bandGapDeg 逐层降/升俯仰，层内方位错开半格避免同轴。
 */
export function buildRigCameras(
  layout: RigLayout,
  count: number,
  elevationDeg: number,
  bandGapDeg: number,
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
  // ★ 均匀分层：层数封顶 5 层（行业 dome 的合理极限），大机位数靠**加宽每层**消化：
  //   12→6+6、24→8+8+8、100→20×5 层（对齐 4dv.ai/OBSBOT 的 70~100 台实体阵列形态）。
  // ★ 底层含**负俯仰（仰视环）**：真实 4D 摄影棚的底层相机接近地面、微仰视，
  //   用于拍摄物体底面/下半身——没有这层，重建出的 4D 模型底部是空洞。
  //   层俯仰 = -elevationDeg + bandGap × r：12 台（elev15/gap30）→ -15°/15°，
  //   24 台 → -15°/15°/45°，100 台 → -15°/15°/45°/75°/85°（封顶防"贴脸俯拍"）。
  const rings = Math.max(1, Math.min(Math.ceil(n / 8), 5));
  const perRing = Math.ceil(n / rings);
  let idx = 0;
  for (let r = 0; r < rings; r++) {
    const elev = -elevationDeg + bandGapDeg * r;
    const count = Math.min(perRing, n - idx); // 最后一层可能不满员
    const offset = (360 / perRing / 2) * r; // 层间错开半格
    for (let i = 0; i < count; i++, idx++) {
      out.push({
        id: `cam_${pad2(idx)}`,
        azimuthDeg: Math.round((360 / count) * i + offset) % 360,
        elevationDeg: Math.round(Math.max(-89, Math.min(elev, 85))),
        distanceScale: 1,
        enabled: true,
      });
    }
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

/** 时刻数：4D 素材按「时刻 × 机位」出帧，时刻由时长 × 帧率决定 */
export function rigMomentCount(rig: RigSettings): number {
  return Math.max(1, Math.round(rig.durationSec * rig.timelineFps));
}

/** 参与采集的机位（enabled） */
export function rigEnabledCameras(rig: RigSettings): RigCamera[] {
  return rig.cameras.filter((c) => c.enabled);
}

/**
 * 实际采集计划：机位数 × 时刻数，并在超过 RIG_MAX_FRAMES 时截断时刻。
 * 返回的 truncated=true 时界面必须提示，否则用户会以为拍满了整段时长。
 */
export function rigMomentPlan(rig: RigSettings): {
  cams: number; moments: number; frames: number; truncated: boolean;
} {
  const cams = Math.max(1, rigEnabledCameras(rig).length);
  const want = rigMomentCount(rig);
  const maxMoments = Math.max(1, Math.floor(RIG_MAX_FRAMES / cams));
  const moments = Math.min(want, maxMoments);
  return { cams, moments, frames: cams * moments, truncated: moments < want };
}

/** 4D 素材总帧数 = 启用机位数 × 时刻数（截断前口径，仅用于展示原始配置规模） */
export function rigTotalFrames(rig: RigSettings): number {
  return Math.max(1, rigEnabledCameras(rig).length) * rigMomentCount(rig);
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

/** 整套阵列的固定机位列表（顺序即出帧顺序） */
export function rigPoseList(
  rig: RigSettings, bounds: ModelBounds, baseDist: number,
): { camId: string; pose: CameraPose }[] {
  return rigEnabledCameras(rig).map((c) => ({ camId: c.id, pose: rigCameraPose(c, bounds, baseDist) }));
}

/**
 * 默认 4D 配置：**半球 12 台（6+6 两层）+ 2s @ 10fps = 240 帧**。
 * 为什么默认 dome 而不是 ring：4D 的核心价值是"多视角"，单层 ring 在预览里只是一个圈，
 * 用户无法直观确认阵列覆盖；两层球状（低层平视 + 高层俯视）才是 4D 行业阵列的标准形态，
 * 且 12 台是接近研究级的最小实用规模（4DGaussians 社区下限 4~6 台）。
 */
export function defaultRig(): RigSettings {
  const count = 12;
  return {
    layout: 'dome',
    cameraCount: count,
    elevationDeg: 15,
    bandGapDeg: 30,
    durationSec: 2,
    timelineFps: 10,
    cameras: buildRigCameras('dome', count, 15, 30),
    sync: 'virtual',
  };
}

/** 单行摘要：给输出面板/弹框底部显示「几台 × 几时刻 = 多少帧」 */
export function rigSummary(rig: RigSettings, t: (k: string, v?: Record<string, string | number>) => string): string {
  const plan = rigMomentPlan(rig);
  return t('rig.summary', {
    cams: plan.cams,
    moments: plan.moments,
    frames: plan.frames,
    sec: rig.durationSec,
    fps: rig.timelineFps,
  });
}
