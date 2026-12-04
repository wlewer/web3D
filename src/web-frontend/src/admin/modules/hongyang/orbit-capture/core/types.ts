// orbit-capture 模块共享类型定义
// 纯类型文件：模块零污染官方代码，所有类型在本文件收敛。
import type { FrameQuality } from './quality';

/** 模型类型：网格（mesh）或高斯（gaussian） */
export type ModelKind = 'mesh' | 'gaussian';

/** 轨迹模式 */
export type TrajectoryMode = 'horizontal' | 'spherical' | 'fibonacci';

/** 画幅比例 */
export type AspectRatio = '16:9' | '1:1' | '9:16';

/** 单帧相机位姿（世界坐标） */
export interface CameraPose {
  /** 相机位置 */
  position: [number, number, number];
  /** 观察目标（通常为模型中心） */
  target: [number, number, number];
  /** 上方向 */
  up: [number, number, number];
  /** 该机位对应的俯仰角（度，用于可视化与筛选） */
  elevationDeg: number;
  /** 该机位对应的方位角（度） */
  azimuthDeg: number;
}

/** 模型包围信息 */
export interface ModelBounds {
  center: [number, number, number];
  /** 包围球半径 */
  radius: number;
  /**
   * ★ 自动取景（framingPreset）专用：包围盒三轴尺寸（模型本地数值单位）。
   *   可选，兼容既有构造点；缺失时推荐引擎安全降级为不推荐。
   *   注意 radius 仍是 max(size)/2，现有距离/可视化行为不变。
   */
  size?: [number, number, number];
}

/** 轨迹配置 */
export interface TrajectoryConfig {
  mode: TrajectoryMode;
  /** 球面环绕：相邻环绕圈俯仰角差（度）。10/15/30，默认 30 */
  bandGapDeg: number;
  /** 每圈方位采样数 */
  samplesPerRing: number;
  /** 俯仰范围（度），如 -75 ~ 75 */
  elevationMinDeg: number;
  elevationMaxDeg: number;
  /** Fibonacci 均匀采样点数 */
  fibonacciCount: number;
  /** 距离系数：最终机位距离 = 全貌安全距离 × 该系数（1.0 = 刚好全貌入镜） */
  radiusScale: number;
  /** 方位覆盖范围（度）：360 = 整圈，180 = 半圈（水平/球面模式生效） */
  azimuthSpanDeg: number;
  /**
   * ★ 显式层数：0 = 自动（由 bandGapDeg 与俯仰范围推导）；2~12 = 固定层数，
   * 此时层俯仰在 [elevationMinDeg, elevationMaxDeg] 上均分，bandGapDeg 降为只读派生值。
   * 让「这个模型需要球体多少层」变成一等参数（3DGS 与 4DGS 同一口径）。
   */
  tierCount: number;
}

/** 单帧捕获结果 */
export interface CapturedFrame {
  /** 文件名，如 frame_0001.png */
  name: string;
  /** PNG blob */
  blob: Blob;
  /** 缩略图 objectURL（小 JPEG Blob；替换/销毁帧列表时必须 revokeObjectURL） */
  thumb: string;
  /** 该帧相机位姿 */
  pose: CameraPose;
  /** 原始分辨率 */
  width: number;
  height: number;
  // ── 以下仅 4D 多机位采集会填（3DGS 环绕帧保持 undefined）──
  /** 所属固定机位 id（cam_00 …），同时是 ZIP 里的目录名 images/cam_00/ */
  camId?: string;
  /** 时刻序号（同一序号的所有帧必须是同一时间点，否则时间维度被污染） */
  moment?: number;
  /** 该时刻在动态时间轴上的秒数（写入 poses/*.txt 与 times.txt） */
  timeSec?: number;
  /** 取景质检：覆盖 / 触边 / 清晰度 / 亮度（抽帧时逐帧计算，写进 ZIP 的 quality_report） */
  quality?: FrameQuality;
}

/** 画质 / 输出配置 */
export interface CaptureOptions {
  /** 捕获时背景色（训练素材多为纯色） */
  background: string;
  /** 捕获时是否隐藏世界网格（保证背景干净） */
  hideGridOnCapture: boolean;
  /**
   * 灯光强度：环境光 / 主光（各 0~2，补光随主光比例）；rim = 轮廓光（三点布光第三盏）。
   * 默认 1/1 = 历史行为（0.7/1.1）；「明亮」预设约 1.5/1.8，深色模型在黑底上不再一片暗。
   */
  /**
   * ★ §52 灯光设置。ambient/key/rim 为基础强度（各 0~2）；
   *   elevation/direction = 主光角度（度，固定后全流程锁定，不产生视角漂移）；
   *   gloss/env/color/groundRefl 为展示模式专用（对标 dx.gl 灯光工具，仅展示、不用于训练）。
   */
  lighting?: {
    ambient: number;
    key: number;
    rim?: number;
    /** 主光仰角（度，10~80），默认 55 */
    elevation?: number;
    /** 主光方位角（度，0~360），默认 35 */
    direction?: number;
    /** 展示：光泽（0~1，越高越亮镜面） */
    gloss?: number;
    /** 展示：环境反射强度 %（0~100） */
    env?: number;
    /** 展示：色调 Neutral / Filmic */
    color?: 'neutral' | 'filmic';
    /** 展示：地面反射 None / Shadow / Reflect */
    groundRefl?: 'none' | 'shadow' | 'reflect';
  };
  /** 输出画幅 */
  aspect: AspectRatio;
  /** 每帧像素高度（宽度由画幅推导）；正式训练素材短边硬下限 1080px，竖屏最低 1920 高 */
  captureHeight: number;
  /** 帧图格式：png（无损）/ jpeg（体积小，背景必须不透明） */
  format?: 'png' | 'jpeg';
  /** 帧率（写入元数据，供后续视频合成节奏） */
  fps?: number;
  /** 相机垂直视场角（度），用于计算全貌安全距离；默认 50 */
  fovDeg?: number;
  /** 透明背景（仅 PNG 生效）：alpha 通道为 0，供 masks 抠图 / 合成使用 */
  transparent?: boolean;
}
