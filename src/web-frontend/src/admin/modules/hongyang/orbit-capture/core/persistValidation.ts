// 持久化快照的字段级校验（session / profile 共用）。
// 原则：不信任 localStorage 里的任何 JSON；非法字段回退默认或整块丢弃，
// 绝不让 NaN / 旧 schema / 手改对象直接流进出帧与位姿计算。
import type { AspectRatio, CaptureOptions, TrajectoryConfig } from './types';
import type { MotionSettings, MotionSource } from './motion';
import type { RigCamera, RigLayout, RigSettings } from './rig';
import { buildRigCameras } from './rig';
import { normalizeCaptureHeight } from './resolution';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

function num(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
}
function int(v: unknown, lo: number, hi: number, fallback: number): number {
  return Math.round(num(v, lo, hi, fallback));
}
function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}
function str(v: unknown, maxLen = 128): string | undefined {
  return typeof v === 'string' && v.length > 0 && v.length <= maxLen ? v : undefined;
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? v as T : fallback;
}

const TRAJ_DEFAULT: TrajectoryConfig = {
  mode: 'spherical', bandGapDeg: 30, samplesPerRing: 24,
  elevationMinDeg: -45, elevationMaxDeg: 45, fibonacciCount: 200,
  radiusScale: 1, azimuthSpanDeg: 360, tierCount: 0,
};

export function sanitizeTrajectory(raw: unknown): TrajectoryConfig | null {
  if (!isObj(raw)) return null;
  const hasSignal = ['mode', 'samplesPerRing', 'bandGapDeg', 'radiusScale', 'elevationMinDeg']
    .some((k) => typeof raw[k] === 'number' || typeof raw[k] === 'string');
  if (!hasSignal) return null;
  let lo = num(raw.elevationMinDeg, -89, 89, TRAJ_DEFAULT.elevationMinDeg);
  let hi = num(raw.elevationMaxDeg, -89, 89, TRAJ_DEFAULT.elevationMaxDeg);
  if (lo > hi) [lo, hi] = [hi, lo];
  return {
    mode: oneOf(raw.mode, ['horizontal', 'spherical', 'fibonacci'] as const, 'spherical'),
    bandGapDeg: num(raw.bandGapDeg, 1, 90, TRAJ_DEFAULT.bandGapDeg),
    samplesPerRing: int(raw.samplesPerRing, 1, 360, TRAJ_DEFAULT.samplesPerRing),
    elevationMinDeg: lo,
    elevationMaxDeg: hi,
    fibonacciCount: int(raw.fibonacciCount, 8, 2000, TRAJ_DEFAULT.fibonacciCount),
    radiusScale: num(raw.radiusScale, 0.2, 5, TRAJ_DEFAULT.radiusScale),
    azimuthSpanDeg: num(raw.azimuthSpanDeg, 30, 360, TRAJ_DEFAULT.azimuthSpanDeg),
    tierCount: int(raw.tierCount, 0, 12, 0),
  };
}

export function sanitizeOptions(raw: unknown): CaptureOptions | null {
  if (!isObj(raw)) return null;
  const hasSignal = ['captureHeight', 'aspect', 'format', 'fovDeg', 'background']
    .some((k) => k in raw);
  if (!hasSignal) return null;
  const lightingRaw = isObj(raw.lighting) ? raw.lighting : null;
  const lighting = lightingRaw ? {
    ambient: num(lightingRaw.ambient, 0, 2, 1),
    key: num(lightingRaw.key, 0, 2, 1),
    rim: num(lightingRaw.rim, 0, 2, 0),
    elevation: num(lightingRaw.elevation, 10, 80, 55),
    direction: num(lightingRaw.direction, 0, 360, 35),
    gloss: num(lightingRaw.gloss, 0, 1, 0),
    env: num(lightingRaw.env, 0, 100, 0),
    color: oneOf(lightingRaw.color, ['neutral', 'filmic'] as const, 'neutral'),
    groundRefl: oneOf(lightingRaw.groundRefl, ['none', 'shadow', 'reflect'] as const, 'none'),
  } : undefined;
  const aspect = oneOf(raw.aspect, ['16:9', '1:1', '9:16'] as const, '16:9');
  return {
    background: str(raw.background, 48) ?? '#000000',
    hideGridOnCapture: bool(raw.hideGridOnCapture, true),
    aspect,
    captureHeight: normalizeCaptureHeight(aspect, int(raw.captureHeight, 256, 4096, 1080)),
    format: oneOf(raw.format, ['png', 'jpeg'] as const, 'png'),
    fps: int(raw.fps, 1, 120, 30),
    fovDeg: num(raw.fovDeg, 1, 179, 50),
    transparent: bool(raw.transparent, false),
    lighting,
  };
}

function sanitizeCamera(raw: unknown): RigCamera | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 32);
  if (!id) return null;
  return {
    id,
    azimuthDeg: ((num(raw.azimuthDeg, -3600, 3600, 0) % 360) + 360) % 360,
    elevationDeg: num(raw.elevationDeg, -89, 89, 0),
    distanceScale: num(raw.distanceScale, 0.1, 5, 1),
    enabled: bool(raw.enabled, true),
  };
}

export function sanitizeRig(raw: unknown): RigSettings | null {
  if (!isObj(raw)) return null;
  const layout: RigLayout = oneOf(raw.layout, ['ring', 'dome'] as const, 'dome');
  const elevationDeg = num(raw.elevationDeg, -89, 89, 15);
  const elevationMaxDeg = num(raw.elevationMaxDeg, 10, 89, 45);
  const tierCount = int(raw.tierCount, 0, 8, 0);
  const cameraCount = int(raw.cameraCount, 1, 128, 12);
  const seen = new Set<string>();
  const cameras = Array.isArray(raw.cameras)
    ? raw.cameras.slice(0, 128).map(sanitizeCamera)
      .filter((c): c is RigCamera => !!c && !seen.has(c.id) && !!seen.add(c.id))
    : [];
  const countValid = typeof raw.cameraCount === 'number' && Number.isFinite(raw.cameraCount);
  // 列表为空，或与机位数不一致（损坏/旧 schema）→ 按机位数重建。
  // 不能把「声称 12 台、实际只剩 1 个合法项」的阵列静默缩成 1 台。
  if (cameras.length === 0 || (countValid && cameras.length !== cameraCount)) {
    if (!countValid) return null;
    cameras.length = 0;
    cameras.push(...buildRigCameras(layout, cameraCount, elevationDeg, num(raw.bandGapDeg, 1, 90, 30), tierCount, elevationMaxDeg));
  }
  return {
    layout,
    cameraCount: cameras.length,
    elevationDeg,
    bandGapDeg: num(raw.bandGapDeg, 1, 90, 30),
    tierCount,
    elevationMaxDeg,
    durationSec: num(raw.durationSec, 1, 600, 2),
    startSec: num(raw.startSec, 0, 3600, 0),
    timelineFps: int(raw.timelineFps, 1, 60, 10),
    cameras,
    sync: oneOf(raw.sync, ['virtual', 'hardware'] as const, 'virtual'),
    radiusOverride: num(raw.radiusOverride, 0, 1000, 0) || undefined,
  };
}

export function sanitizeMotion(raw: unknown): MotionSettings | null {
  if (!isObj(raw)) return null;
  const source = oneOf(raw.source, ['static', 'skeletal', 'procedural'] as const, 'static') as MotionSource;
  if (raw.source !== undefined && typeof raw.source === 'string'
    && !['static', 'skeletal', 'procedural'].includes(raw.source)) return null;
  return {
    source,
    clipIndex: int(raw.clipIndex, 0, 999, 0),
    spinTurnsPerSec: num(raw.spinTurnsPerSec, 0, 10, 0.25),
    bobAmpRatio: num(raw.bobAmpRatio, 0, 1, 0),
    bobHz: num(raw.bobHz, 0, 10, 0.5),
  };
}

/** RecSettings 的结构镜像（避免 core 反向 import .tsx） */
export interface PersistedRecSettings {
  mode: '3dgs' | '4dgs';
  output: 'frames' | 'dataset';
  height: number;
  aspect: AspectRatio;
  format: 'png' | 'jpeg';
  fps: number;
  video: boolean;
  transparent: boolean;
  rig: RigSettings;
  motion: MotionSettings;
  exportMode: 'merged' | 'perCamera';
  camVideo: boolean;
}

export function sanitizeRecLike(raw: unknown): PersistedRecSettings | null {
  if (!isObj(raw)) return null;
  const rig = sanitizeRig(raw.rig);
  const motion = sanitizeMotion(raw.motion);
  if (!rig || !motion) return null;
  const mode = oneOf(raw.mode, ['3dgs', '4dgs'] as const, '3dgs');
  const aspect = oneOf(raw.aspect, ['16:9', '1:1', '9:16'] as const, '16:9');
  return {
    mode,
    output: oneOf(raw.output, ['frames', 'dataset'] as const, 'frames'),
    height: normalizeCaptureHeight(aspect, int(raw.height, 256, 4096, 1080)),
    aspect,
    format: oneOf(raw.format, ['png', 'jpeg'] as const, 'png'),
    fps: int(raw.fps, 1, 120, 30),
    video: bool(raw.video, false),
    transparent: bool(raw.transparent, false),
    rig,
    motion,
    exportMode: oneOf(raw.exportMode, ['merged', 'perCamera'] as const, 'perCamera'),
    camVideo: bool(raw.camVideo, false),
  };
}
