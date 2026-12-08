// 动态来源（motion source）—— 4D 素材的「时间维度」到底由谁提供
//
// 【为什么必须有这个文件】
// 4D 素材的最小单元是「一个时刻 × N 台固定相机」。要做到这一点，场景里必须有**随时间变化的东西**，
// 否则 N 台相机拍到的每个时刻都是同一张静止画面，标成 4D 就是骗训练侧。
// 本模块只做素材生产，因此时间维度只有三条合法来源，按落地成本从低到高：
//
//   ① skeletal（骨骼动画 glTF）：加载带 Skin + AnimationClip 的 .glb/.gltf，
//      用 three.AnimationMixer 把时间轴推到 t，再逐机位出帧。零侵入、可复现、最贴近真实运动。
//      —— **glTF 是「格式文件」，不是插件**：.glb 是单文件二进制容器（JSON + BIN + 贴图），
//         .gltf 是 JSON + 外部 .bin/贴图；动画就写在 animations / skins 两个数组里。
//         three.js 的 GLTFLoader 是解析器（也不需要额外插件，核心包自带）。
//   ② procedural（程序化运动）：模型没有骨骼动画时，按时间对根节点做旋转/浮动，
//      产出「有真实逐帧变化、但运动是程序生成」的时序素材。**必须标记 motion_source: procedural**，
//      训练侧有权知道这不是真实拍摄的运动。
//   ③ static（静态）：没有时间维度，只能做 3DGS。4D 页签选它等于配置无效，开拍前直接拦住。
//
// 真实阵列拍摄（真相机、硬件同步）不在本前端能力内，只保留配置字段 sync: 'hardware' 供外部回填。
//
// 【开源素材从哪来（界面内置示例引用的就是这些）】
//   - three.js 官方示例模型：examples/models/gltf/**（RobotExpressive / Fox / Soldier …）
//   - Khronos glTF-Sample-Assets：Models/**/glTF-Binary/*.glb（CesiumMan / BrainStem / Fox …）
//   两者都是可直接下载的 .glb，许可为 CC0 / CC-BY，须在界面注明来源与许可。
/** 时间维度来源：静态 / 骨骼动画 / 程序化运动 */
export type MotionSource = 'static' | 'skeletal' | 'procedural';

/** 模型里解析出的一段动画（glTF animations[i]） */
export interface MotionClip {
  index: number;
  name: string;
  durationSec: number;
}

/** 动态来源配置（随录制参数一起保存，并写进 ZIP 的 metadata.motion） */
export interface MotionSettings {
  source: MotionSource;
  /** skeletal：使用第几段 clip（越界时由视口夹到合法范围） */
  clipIndex: number;
  /** procedural：每秒绕 Y 轴转几圈（0 = 不转） */
  spinTurnsPerSec: number;
  /** procedural：上下浮动幅度（包围球半径的比例，0 = 不浮动） */
  bobAmpRatio: number;
  /** procedural：浮动频率（Hz） */
  bobHz: number;
}

/** 可选参数档位（UI 只给离散档，避免用户调出「一帧转 3 圈」这种训练侧无法用的素材） */
export const MOTION_SPIN_OPTIONS = [0, 0.125, 0.25, 0.5] as const;
export const MOTION_BOB_OPTIONS = [0, 0.04, 0.1] as const;

// 开源示例资产见 core/gltfAssets.ts（Khronos glTF-Sample-Assets + three.js 官方示例）：
// 那里集中维护「哪些 .glb 带 animations / 许可 / 下载地址」，本文件只负责动态语义。

/** 默认：程序化关闭旋转/浮动，来源取 static（与 3DGS 页签语义一致） */
export function defaultMotion(): MotionSettings {
  return { source: 'static', clipIndex: 0, spinTurnsPerSec: 0.25, bobAmpRatio: 0, bobHz: 0.5 };
}

/**
 * 4D 采集用的默认动态来源：
 * 模型有骨骼动画 → 用骨骼动画；没有 → 直接落到程序化（保证「能拍出真实的逐帧变化」而不是空配置）。
 */
export function preferredMotion(clips: MotionClip[]): MotionSettings {
  return clips.length > 0
    ? { source: 'skeletal', clipIndex: 0, spinTurnsPerSec: 0.25, bobAmpRatio: 0, bobHz: 0.5 }
    : { source: 'procedural', clipIndex: 0, spinTurnsPerSec: 0.25, bobAmpRatio: 0, bobHz: 0.5 };
}

/** 该配置能否真正产出「随时间变化」的素材 */
export function motionIsDynamic(m: MotionSettings): boolean {
  if (m.source === 'skeletal') return true; // clip 是否真的存在由调用方用 clips 校验
  if (m.source === 'procedural') return m.spinTurnsPerSec !== 0 || m.bobAmpRatio !== 0;
  return false;
}

/**
 * ★ P3：动作周期（秒）——4D 时刻数推荐依据「至少覆盖一个完整周期」。
 *   骨骼：clip 时长；程序化：旋转一圈 1/spin 秒，或浮动一个周期 1/bobHz 秒；静态无周期。
 */
export function motionPeriodSec(m: MotionSettings, clips: MotionClip[]): number | undefined {
  if (m.source === 'skeletal') {
    const d = clips[m.clipIndex]?.durationSec;
    return typeof d === 'number' && isFinite(d) && d > 0 ? d : undefined;
  }
  if (m.source === 'procedural') {
    if (m.spinTurnsPerSec > 0) return 1 / m.spinTurnsPerSec;
    if (m.bobAmpRatio > 0 && m.bobHz > 0) return 1 / m.bobHz;
  }
  return undefined;
}

/** 程序化运动在一个时刻 t 的根节点变换（纯函数，便于单测与文档复现） */
export function proceduralAt(tSec: number, m: MotionSettings, radius: number): {
  spinRad: number;
  bobY: number;
} {
  const spinRad = m.spinTurnsPerSec * Math.PI * 2 * tSec;
  const bobY = m.bobAmpRatio > 0 ? Math.sin(m.bobHz * Math.PI * 2 * tSec) * m.bobAmpRatio * radius : 0;
  return { spinRad, bobY };
}

/**
 * clip 覆盖情况：时间轴长于 clip 时，seekMotion 会把姿态钳在末帧（不循环）。
 * UI 必须在开拍前告诉用户「后 holdLastSec 秒是静态保持」，否则会被误当成完整动作。
 */
export function clipCoverageAt(
  motion: MotionSettings,
  clips: MotionClip[],
  axisSec: number,
  startSec = 0,
): { clipDurationSec: number | null; axisSec: number; holdLastSec: number } {
  const axis = isFinite(axisSec) && axisSec > 0 ? axisSec : 0;
  if (motion.source !== 'skeletal' || clips.length === 0) {
    return { clipDurationSec: null, axisSec: axis, holdLastSec: 0 };
  }
  const idx = Math.max(0, Math.min(motion.clipIndex, clips.length - 1));
  const dur = clips[idx]?.durationSec;
  if (typeof dur !== 'number' || !isFinite(dur) || dur <= 0) {
    return { clipDurationSec: null, axisSec: axis, holdLastSec: 0 };
  }
  const start = Number.isFinite(startSec) && startSec > 0 ? startSec : 0;
  return {
    clipDurationSec: dur,
    axisSec: axis,
    // 起始时间超出 clip 时整段都保持末姿态；hold 不能超过实际录像长度
    holdLastSec: +Math.min(axis, Math.max(0, start + axis - dur)).toFixed(3),
  };
}

/** 4D 时间轴：每个时刻的秒数（时刻数由采集配置决定，帧率与时间轴帧率严格同源） */
export function momentTimes(moments: number, timelineFps: number, startSec = 0): number[] {
  const n = Math.max(1, Math.round(moments));
  const fps = timelineFps > 0 ? timelineFps : 15;
  const start = Number.isFinite(startSec) && startSec > 0 ? startSec : 0;
  return Array.from({ length: n }, (_, i) => +(start + i / fps).toFixed(6));
}
