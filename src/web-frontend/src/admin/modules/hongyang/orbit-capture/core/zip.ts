// 素材交付：帧图 + 逐帧位姿/内参 + 采集配置快照 → ZIP。
// ★ 范围边界：本模块只生产「训练前素材」，不做 SfM 重建、训练优化或模型评估；
//   sparse/0/ 只是把已知位姿写成 COLMAP 文本格式，points3D.txt 恒为空。
// 依赖项目已安装的 jszip（package.json: "jszip": "^3.10.1"）。
// ★ 图像本身已是 PNG/JPEG 压缩格式，用 STORE 写入 ZIP，跳过 DEFLATE 的整体复制与 CPU 开销（4K 关键优化）。
import JSZip from 'jszip';
import type { CameraPose, CapturedFrame, TrajectoryConfig } from './types';
import { domeTierCount, rigTierOverlap, rigCapturedSec, type RigSettings } from './rig';

import { assessTrainingGrade } from './trainingGrade';
import { planRigSegments } from './segments';
import type { MotionClip, MotionSettings } from './motion';
import { buildQualityReport, QUALITY_4D } from './quality';
import { triggerDownload } from './download';
import { datasetFov, pinholeIntrinsics } from './datasetIntrinsics';

export interface DatasetOptions {
  modelUrl: string;
  fovDeg: number;
  fps?: number;
  /** 画幅（写入元数据，便于溯源） */
  aspect?: string;
  format?: 'png' | 'jpeg';
  background?: string;
  transparent?: boolean;
  trajectoryMode?: string;
  /** 相机到模型中心的距离（米 / 世界单位），由页面按 orbitDistance 传入 */
  radiusM?: number;
  /** ★ 采集配置快照：写入 metadata.capture.trajectory，保证素材可精确复现（不含训练侧产物） */
  trajectory?: TrajectoryConfig;
  /** 打包进度回调（0~100） */
  onProgress?: (pct: number) => void;
}

/** 每帧完整素材字段（位姿 + 内参索引，不含训练结果） */
export interface FrameMeta {
  file: string;
  index: number;
  timestamp_sec: number;
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  elevationDeg: number;
  azimuthDeg: number;
  distance_m: number;
  /** COLMAP 姿态：world→camera 四元数 [w,x,y,z] 与平移 [x,y,z] */
  quat_w2c: [number, number, number, number];
  translation_w2c: [number, number, number];
}

export interface DatasetMeta {
  generator: string;
  createdAt: string;
  modelUrl: string;
  frameCount: number;
  width: number;
  height: number;
  fovDeg: number;
  fps: number;
  camera: {
    projection_type: 'perspective';
    colmap_model: 'PINHOLE';
    focal_length_px: [number, number];
    principal_point_px: [number, number];
    fov_vertical_deg: number;
    fov_horizontal_deg: number;
    has_alpha_mask: boolean;
  };
  capture: {
    aspect: string;
    format: 'png' | 'jpeg';
    background: string;
    transparent: boolean;
    trajectory_mode: string;
    radius_m: number | null;
    /** 完整轨迹参数快照（带间距/采样数/俯仰范围/方位跨度/距离系数），用于精确复现同一批素材 */
    trajectory: TrajectoryConfig | null;
    coordinate_system: string;
    /** 逐帧清晰度（Laplacian 方差）均值：真实值来自取景质检，未算时为 null */
    blur_laplacian_var: number | null;
    note: string;
  };
  frames: FrameMeta[];
}

const DEG2RAD = Math.PI / 180;

// ——— 向量小工具（纯函数，不依赖 three，便于单测） ———
type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/**
 * three.js 相机位姿 → COLMAP world→camera 四元数 + 平移。
 * camera.lookAt(target) 的相机基向量：z = 视线反向，x = up × z，y = z × x。
 * R_cw 以 x/y/z 为行；t = -R_cw · C（C 为相机世界坐标）。
 */
export function poseToColmap(pose: CameraPose): { q: [number, number, number, number]; t: V3 } {
  const P = pose.position as V3;
  const z = norm(sub(P, pose.target as V3));
  let x = cross(pose.up as V3, z);
  if (Math.hypot(...x) < 1e-6) x = cross([0, 0, 1], z); // up 与 z 平行时换基准
  x = norm(x);
  const y = cross(z, x);
  // R_cw（行向量）→ 四元数：标准 trace 公式
  const m = [
    [x[0], x[1], x[2]],
    [y[0], y[1], y[2]],
    [z[0], z[1], z[2]],
  ];
  const trace = m[0][0] + m[1][1] + m[2][2];
  let qw: number, qx: number, qy: number, qz: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    qw = 0.25 * s;
    qx = (m[2][1] - m[1][2]) / s;
    qy = (m[0][2] - m[2][0]) / s;
    qz = (m[1][0] - m[0][1]) / s;
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
    qw = (m[2][1] - m[1][2]) / s;
    qx = 0.25 * s;
    qy = (m[0][1] + m[1][0]) / s;
    qz = (m[0][2] + m[2][0]) / s;
  } else if (m[1][1] > m[2][2]) {
    const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
    qw = (m[0][2] - m[2][0]) / s;
    qx = (m[0][1] + m[1][0]) / s;
    qy = 0.25 * s;
    qz = (m[1][2] + m[2][1]) / s;
  } else {
    const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
    qw = (m[1][0] - m[0][1]) / s;
    qx = (m[0][2] + m[2][0]) / s;
    qy = (m[1][2] + m[2][1]) / s;
    qz = 0.25 * s;
  }
  const qlen = Math.hypot(qw, qx, qy, qz) || 1;
  const q: [number, number, number, number] = [qw / qlen, qx / qlen, qy / qlen, qz / qlen];
  const t: V3 = [-dot(x, P), -dot(y, P), -dot(z, P)];
  return { q, t };
}

/** 兼容旧引用：内参实现已抽到 datasetIntrinsics（ZIP 与探针共用） */
export { pinholeIntrinsics } from './datasetIntrinsics';

/**
 * three.js 相机位姿 → NeRF / nerfstudio / 4DGaussians 风格的 camera→world 4x4 矩阵。
 * 前三列为相机基向量（x 右 / y 上 / z 背后 —— OpenGL=Blender 约定），第四列为相机世界坐标。
 * 与 poseToColmap 同源（同一组基向量），保证 transforms.json 与 sparse/0 两种格式位姿严格一致。
 */
export function poseToC2W(pose: CameraPose): number[][] {
  const P = pose.position as V3;
  const z = norm(sub(P, pose.target as V3));
  let x = cross(pose.up as V3, z);
  if (Math.hypot(...x) < 1e-6) x = cross([0, 0, 1], z); // up 与 z 平行时换基准
  x = norm(x);
  const y = cross(z, x);
  const r = (v: number) => +v.toFixed(8);
  return [
    [r(x[0]), r(y[0]), r(z[0]), r(P[0])],
    [r(x[1]), r(y[1]), r(z[1]), r(P[1])],
    [r(x[2]), r(y[2]), r(z[2]), r(P[2])],
    [0, 0, 0, 1],
  ];
}

/** file_path 去 png/jpg 扩展名 —— NeRF 系 loader 会自行追加图像后缀 */
function stripImgExt(name: string): string {
  return name.replace(/\.(png|jpe?g)$/i, '');
}

/**
 * 实际采集半径（米 / 世界单位）：以首帧位姿反推，而不是复用配置基准。
 * 自动取景会对整圈同比例推拉；若元数据仍写基准距离，会与真实位姿不一致（不可复现）。
 * 4D 传入 distanceScales 时先除掉该机位系数，还原阵列基准半径。
 */
export function actualRadiusM(
  frames: CapturedFrame[],
  distanceScales?: Map<string, number>,
): number | null {
  const f = frames[0];
  if (!f) return null;
  const d = Math.hypot(
    f.pose.position[0] - f.pose.target[0],
    f.pose.position[1] - f.pose.target[1],
    f.pose.position[2] - f.pose.target[2],
  );
  if (!isFinite(d) || d <= 0) return null;
  const scale = distanceScales?.get(f.camId ?? 'cam_00') ?? 1;
  return +(d / (scale > 0 ? scale : 1)).toFixed(6);
}

/**
 * 3D 静态数据集的 transforms.json（NeRF Blender / nerfstudio / 4DGaussians Blender 模式兼容）。
 * ★ camera_angle_x = 水平 FOV 弧度（NeRF/Blender 标准：focal = 0.5 * W / tan(camera_angle_x / 2)）；
 *   camera_angle_y 额外给出垂直 FOV，避免不同 loader 对字段口径的理解差异。
 */
export function buildStaticTransforms(meta: DatasetMeta, fovDeg: number): string {
  const { vRad, hRad, fx, fy, cx, cy } = datasetFov(fovDeg, meta.width, meta.height);
  const body = {
    generator: 'web3D orbit-capture (HONGYANG module)',
    camera_angle_x: +hRad.toFixed(8),
    camera_angle_y: +vRad.toFixed(8),
    camera_model: 'PINHOLE',
    fl_x: +fx.toFixed(6),
    fl_y: +fy.toFixed(6),
    cx: +cx.toFixed(6),
    cy: +cy.toFixed(6),
    w: meta.width,
    h: meta.height,
    focal_length_px: meta.camera.focal_length_px,
    coordinate_system:
      'three.js right-handed Y-up; transform_matrix is camera->world (OpenGL axes: x right, y up, z backward)',
    frame_count: meta.frameCount,
    frames: meta.frames.map((f) => ({
      file_path: `images/${stripImgExt(f.file)}`,
      transform_matrix: poseToC2W({ position: f.position, target: f.target, up: f.up } as CameraPose),
    })),
  };
  return JSON.stringify(body, null, 2);
}

/**
 * 4D 多机位数据集的 transforms_train.json：NeRF 字段 + 时间维度。
 * time 为归一化时刻 [0,1]（4DGaussians 动态数据约定），time_sec 为真实秒。
 * file_path 无扩展名（NeRF 约定，loader 自行追加后缀；jpeg 包请按 metadata.capture.format 替换）。
 */
export function buildRigTransforms(frames: CapturedFrame[], opts: RigDatasetOptions, w: number, h: number): string {
  const moments = Math.max(1, opts.moments);
  const { vRad, hRad, fx, fy, cx, cy } = datasetFov(opts.fovDeg, w || 1, h || 1);
  const body = {
    generator: 'web3D orbit-capture (HONGYANG module)',
    camera_angle_x: +hRad.toFixed(8),
    camera_angle_y: +vRad.toFixed(8),
    camera_model: 'PINHOLE',
    fl_x: +fx.toFixed(6),
    fl_y: +fy.toFixed(6),
    cx: +cx.toFixed(6),
    cy: +cy.toFixed(6),
    w: w || 1,
    h: h || 1,
    focal_length_px: [fx, fy],
    coordinate_system:
      'three.js right-handed Y-up; transform_matrix is camera->world (OpenGL axes: x right, y up, z backward)',
    time_norm: 'time = moment / max(1, moments-1) in [0,1]; time_sec = real seconds',
    frame_count: frames.length,
    frames: frames.map((f) => ({
      file_path: `images/${stripImgExt(f.name)}`,
      transform_matrix: poseToC2W(f.pose),
      time: +((f.moment ?? 0) / (moments > 1 ? moments - 1 : 1)).toFixed(6),
      time_sec: +(f.timeSec ?? 0).toFixed(6),
      cam_id: f.camId ?? 'cam_00',
    })),
  };
  return JSON.stringify(body, null, 2);
}

function num(n: number, digits = 8): string {
  return Number.isFinite(n) ? n.toFixed(digits).replace(/\.0+$/, '') : '0';
}

function buildColmap(meta: DatasetMeta, intrinsics: number[]): { cameras: string; images: string; points: string } {
  const [fx, fy, cx, cy] = intrinsics;
  const cameras = [
    '# Camera list with one line of data per camera:',
    '#   CAMERA_ID, MODEL, WIDTH, HEIGHT, PARAMS[]',
    `# Number of cameras: 1`,
    `1 PINHOLE ${meta.width} ${meta.height} ${num(fx)} ${num(fy)} ${num(cx)} ${num(cy)}`,
    '',
  ].join('\n');
  const lines = [
    '# Image list with two lines of data per image:',
    '#   IMAGE_ID, QW, QX, QY, QZ, TX, TY, TZ, CAMERA_ID, NAME',
    '#   POINTS2D[] as (X, Y, POINT3D_ID)',
    `# Number of images: ${meta.frameCount}`,
  ];
  meta.frames.forEach((f, i) => {
    const [qw, qx, qy, qz] = f.quat_w2c;
    const [tx, ty, tz] = f.translation_w2c;
    lines.push(
      // ★ §60：图片实际打包在 images/ 下（见 :729 zip.file(`images/${...}`)），
      //   NAME 必须是包内相对路径，且与同包 transforms.json 的 file_path 口径一致。
      //   旧版写裸 f.file（frame_0001.png）→ 以 ZIP 根为 image_path 时全部找不到图。
      `${i + 1} ${num(qw)} ${num(qx)} ${num(qy)} ${num(qz)} ${num(tx)} ${num(ty)} ${num(tz)} 1 images/${f.file}`,
      '', // POINTS2D 空（未做特征点提取）
    );
  });
  const points = [
    '# 3D point list with one line of data per point:',
    '#   POINT3D_ID, X, Y, Z, R, G, B, ERROR, TRACK[] as (IMAGE_ID, POINT2D_IDX)',
    '# Number of points: 0',
    '',
  ].join('\n');
  return { cameras, images: lines.join('\n'), points };
}

function toMeta(frames: CapturedFrame[], opts: DatasetOptions): DatasetMeta {
  const w = frames[0]?.width ?? 0;
  const h = frames[0]?.height ?? 0;
  const fps = opts.fps ?? 30;
  const vHalf = (opts.fovDeg * DEG2RAD) / 2;
  const [fx, fy] = pinholeIntrinsics(w || 1, h || 1, opts.fovDeg);
  return {
    generator: 'web3D orbit-capture (HONGYANG module)',
    createdAt: new Date().toISOString(),
    modelUrl: opts.modelUrl,
    frameCount: frames.length,
    width: w,
    height: h,
    fovDeg: opts.fovDeg,
    fps,
    camera: {
      projection_type: 'perspective',
      colmap_model: 'PINHOLE',
      focal_length_px: [fx, fy],
      principal_point_px: [w / 2, h / 2],
      fov_vertical_deg: opts.fovDeg,
      fov_horizontal_deg: (Math.atan(Math.tan(vHalf) * (w / (h || 1))) / DEG2RAD) * 2,
      has_alpha_mask: !!opts.transparent && opts.format !== 'jpeg',
    },
    capture: {
      aspect: opts.aspect ?? '16:9',
      format: opts.format ?? 'png',
      background: opts.background ?? '#000000',
      transparent: !!opts.transparent,
      trajectory_mode: opts.trajectoryMode ?? 'spherical',
      // 以实际出帧位姿为准（自动取景推拉后配置基准不再等于真实距离）
      radius_m: actualRadiusM(frames) ?? opts.radiusM ?? null,
      trajectory: opts.trajectory ? { ...opts.trajectory } : null,
      coordinate_system: 'three.js right-handed Y-up; COLMAP q/t are world->camera',
      blur_laplacian_var: null,
      note: 'Material-side dataset only: no SfM/3DGS training. Per-frame framing QA (coverage / edge / Laplacian blur / brightness) IS computed and shipped in quality_report.json; foreground alpha is embedded in transparent PNG frames when camera.has_alpha_mask=true (no separate masks/ directory).',
    },
    frames: frames.map((f, i) => {
      const p: CameraPose = f.pose;
      const { q, t } = poseToColmap(p);
      const d = sub(p.position as V3, p.target as V3);
      return {
        file: f.name,
        index: i,
        timestamp_sec: +(i / (fps || 30)).toFixed(6),
        position: p.position,
        target: p.target,
        up: p.up,
        elevationDeg: p.elevationDeg,
        azimuthDeg: p.azimuthDeg,
        distance_m: +Math.hypot(...d).toFixed(6),
        quat_w2c: q.map((v) => +v.toFixed(8)) as [number, number, number, number],
        translation_w2c: t.map((v) => +v.toFixed(8)) as V3,
      };
    }),
  };
}

/** 生成带模型名 + 时间戳的文件名，避免多次下载互相覆盖 */
export function datasetFilename(modelUrl: string, ext = 'zip', prefix = 'orbit'): string {
  const raw = (modelUrl.split('/').pop() || 'model').replace(/\.[^.]+$/, '');
  const safe = raw.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_').slice(0, 32) || 'model';
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${prefix}-${safe}-${stamp}.${ext}`;
}

/**
 * 一个 4D 包 = 一个动作片段（clip + 时间段）。文件名必须带 clip 名与分段号，
 * 否则多个动作各自的包只差时间戳，训练时无法对应「这是第几个动作」。
 */
export function rigClipTag(opts: RigDatasetOptions): string {
  const idx = Math.min(Math.max(0, opts.motion.clipIndex), Math.max(0, (opts.clips?.length ?? 1) - 1));
  const clip = opts.clips?.[idx];
  const base = clip?.name
    || (opts.motion.source === 'procedural' ? 'procedural' : opts.motion.source === 'static' ? 'static' : 'clip');
  const safe = base.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_').slice(0, 24) || 'clip';
  const fps = opts.fps > 0 ? opts.fps : 15;
  const capturedSec = rigCapturedSec(opts.moments, fps);
  const startSec = Math.max(0, Number(opts.rig.startSec) || 0);
  if (!clip?.durationSec) return safe;
  const plan = planRigSegments(clip.durationSec, capturedSec, startSec, Math.min(2, capturedSec));
  const total = plan.segments.length;
  return total > 1 ? `${safe}-S${String(Math.max(0, plan.currentIndex) + 1).padStart(2, '0')}of${total}` : safe;
}

// ───────────────────────── 4D 多机位数据集 ─────────────────────────

export interface RigDatasetOptions {
  modelUrl: string;
  fovDeg: number;
  /** 时间轴帧率（= 时刻采样率，写进 metadata.timeline_fps） */
  fps: number;
  aspect?: string;
  format?: 'png' | 'jpeg';
  background?: string;
  transparent?: boolean;
  /** 相机到模型中心的基准距离（米 / 世界单位） */
  radiusM?: number;
  rig: RigSettings;
  motion: MotionSettings;
  /** 当前模型解析出的 clip 列表（写进 metadata.motion，便于复现） */
  clips?: MotionClip[];
  /** 实际采集时刻数（可能因帧上限被截断） */
  moments: number;
  /** 每个时刻的秒数 */
  times: number[];
  /**
   * 单机位包（per-camera 导出）时填该机位 id。
   * 用途：让训练侧一眼知道「这一包只是阵列里的一台相机」，而不是整个阵列被裁掉了。
   */
  viewId?: string;
  /** 多机位遮挡：入镜但被同场演员挡住的演员（可选；空机位不写） */
  occlusion?: Array<{ camId: string; actors: string[] }>;
  /** P1b 多演员：逐演员动作快照（可选；单模型包不写） */
  actors?: Array<{
    id: string;
    name: string;
    motion?: { clip?: string; startSec?: number; speed?: number };
  }>;
  onProgress?: (pct: number) => void;
}

/** 单机位固定位姿（写进 metadata.rig.cameras 与 COLMAP cameras.txt） */
interface RigCamMeta {
  id: string;
  azimuthDeg: number;
  elevationDeg: number;
  distanceScale: number;
  position: V3;
  target: V3;
  quatW2C: [number, number, number, number];
  translationW2C: V3;
}

function rigCamerasMeta(frames: CapturedFrame[], rig: RigSettings): RigCamMeta[] {
  const order: string[] = [];
  const seen = new Map<string, CameraPose>();
  for (const f of frames) {
    const id = f.camId ?? 'cam_00';
    if (!seen.has(id)) { seen.set(id, f.pose); order.push(id); }
  }
  const cfg = new Map(rig.cameras.map((c) => [c.id, c]));
  return order.map((id) => {
    const pose = seen.get(id)!;
    const { q, t } = poseToColmap(pose);
    const c = cfg.get(id);
    return {
      id,
      azimuthDeg: pose.azimuthDeg,
      elevationDeg: pose.elevationDeg,
      distanceScale: c?.distanceScale ?? 1,
      position: pose.position as V3,
      target: pose.target as V3,
      quatW2C: q,
      translationW2C: t,
    };
  });
}

/** 4D 专用 COLMAP：**每台固定机位一个 camera 条目**（同一套内参），image 引用各自 camera_id */
function buildRigColmap(frames: CapturedFrame[], cams: RigCamMeta[], w: number, h: number, fovDeg: number): {
  cameras: string; images: string; points: string;
} {
  const [fx, fy, cx, cy] = pinholeIntrinsics(w || 1, h || 1, fovDeg);
  const camIdOf = new Map(cams.map((c, i) => [c.id, i + 1]));
  const cameras = [
    '# Camera list with one line of data per camera:',
    '#   CAMERA_ID, MODEL, WIDTH, HEIGHT, PARAMS[]',
    `# Number of cameras: ${cams.length}`,
    ...cams.map((_c, i) => `${i + 1} PINHOLE ${w} ${h} ${num(fx)} ${num(fy)} ${num(cx)} ${num(cy)}`),
    '',
  ].join('\n');
  const lines = [
    '# Image list with two lines of data per image:',
    '#   IMAGE_ID, QW, QX, QY, QZ, TX, TY, TZ, CAMERA_ID, NAME',
    '#   POINTS2D[] as (X, Y, POINT3D_ID)',
    `# Number of images: ${frames.length}`,
  ];
  frames.forEach((f, i) => {
    const { q, t } = poseToColmap(f.pose);
    const [qw, qx, qy, qz] = q;
    const [tx, ty, tz] = t;
    const cid = camIdOf.get(f.camId ?? 'cam_00') ?? 1;
    // 文件名与 ZIP 内相对路径一致（images/cam_xx/00000.png），方便 COLMAP 直接读到图
    lines.push(
      `${i + 1} ${num(qw)} ${num(qx)} ${num(qy)} ${num(qz)} ${num(tx)} ${num(ty)} ${num(tz)} ${cid} images/${f.name}`,
      '',
    );
  });
  const points = [
    '# 3D point list with one line of data per point:',
    '#   POINT3D_ID, X, Y, Z, R, G, B, ERROR, TRACK[] as (IMAGE_ID, POINT2D_IDX)',
    '# Number of points: 0',
    '',
  ].join('\n');
  return { cameras, images: lines.join('\n'), points };
}

/**
 * 构建 4D 多机位数据集 ZIP 并触发下载。
 *
 * 目录（对齐 4DGaussians / EasyVolcap 自定义数据集的习惯）：
 *   images/cam_00/00000.png … images/cam_07/00039.png   一个时刻 × N 台固定机位
 *   poses/cam_00.txt …                                  每机位逐帧 w2c 位姿 + 时间戳
 *   times.txt                                           时刻表（与帧序号一一对应）
 *   sparse/0/                                           已知位姿 COLMAP（N 个相机条目）
 *   metadata.json                                       机位阵列 + 动态来源 + 逐帧元数据
 */
export async function buildRigDatasetZip(
  frames: CapturedFrame[],
  opts: RigDatasetOptions,
  filename?: string,
): Promise<number> {
  const blob = await buildRigZipBlob(frames, opts);
  triggerDownload(blob, filename ?? datasetFilename(`${opts.modelUrl}-${rigClipTag(opts)}`, 'zip', '4d'));
  return blob.size;
}

/**
 * 只构建 4D 数据集 ZIP（不下载）——供「合并包 / 每机位独立包 / 抽屉单机位导出」共用同一套目录契约。
 * 保证无论导出成几个包，内部结构、字段、命名完全一致，训练侧只需要写一份读取逻辑。
 */
export async function buildRigZipBlob(
  frames: CapturedFrame[],
  opts: RigDatasetOptions,
): Promise<Blob> {
  const zip = new JSZip();
  for (const f of frames) {
    // 帧名形如 cam_00/00000.png：直接挂在 images/ 下，jszip 会自动建子目录
    zip.file(`images/${f.name}`, f.blob, { compression: 'STORE' });
  }

  const cams = rigCamerasMeta(frames, opts.rig);
  const times = opts.times.slice(0, opts.moments);
  // 每机位逐帧位姿（4DGaussians 的 poses/view_x.txt 风格：timestamp tx ty tz qw qx qy qz）
  for (const c of cams) {
    const rows = frames
      .filter((f) => (f.camId ?? 'cam_00') === c.id)
      .sort((a, b) => (a.moment ?? 0) - (b.moment ?? 0))
      .map((f) => {
        const { q, t } = poseToColmap(f.pose);
        return `${(f.timeSec ?? 0).toFixed(6)} ${num(t[0])} ${num(t[1])} ${num(t[2])} ${num(q[0])} ${num(q[1])} ${num(q[2])} ${num(q[3])}`;
      });
    zip.file(`poses/${c.id}.txt`, ['# timestamp tx ty tz qw qx qy qz', ...rows, ''].join('\n'));
  }
  zip.file('times.txt', ['# seconds', ...times.map((t) => t.toFixed(6)), ''].join('\n'));

  const w = frames[0]?.width ?? 0;
  const h = frames[0]?.height ?? 0;
  const vHalf = (opts.fovDeg * DEG2RAD) / 2;
  const [fx, fy] = pinholeIntrinsics(w || 1, h || 1, opts.fovDeg);
  // 4D 用全身体覆盖阈值（3% 起），3D 物体仍用 15%；触边/模糊/亮度/时间变化不解禁
  const report = buildQualityReport(frames, undefined, QUALITY_4D);
  const clip = opts.clips?.[Math.min(Math.max(0, opts.motion.clipIndex), Math.max(0, (opts.clips?.length ?? 1) - 1))];
  const fps = opts.fps > 0 ? opts.fps : 15;
  const camScales = new Map(opts.rig.cameras.map((c) => [c.id, c.distanceScale]));
  const radiusM = actualRadiusM(frames, camScales) ?? opts.radiusM ?? null;
  // 实际采集时长：24/30fps 端点采样为 (N-1)/fps；旧档保持 moments/fps
  const capturedSec = rigCapturedSec(opts.moments, fps);
  const startSec = Math.max(0, Number(opts.rig.startSec) || 0);
  const segmentPlan = clip?.durationSec
    ? planRigSegments(clip.durationSec, capturedSec, startSec, Math.min(2, capturedSec))
    : null;
  const segment = segmentPlan && segmentPlan.currentIndex >= 0
    ? segmentPlan.segments[segmentPlan.currentIndex]
    : null;
  // 训练等级：只按实际导出的帧/时长/机位算，不按 UI 配置值算
  const aspectRatio = opts.aspect === '1:1' ? 1 : opts.aspect === '9:16' ? 9 / 16 : 16 / 9;
  // 按实际导出的机位（帧位姿）算，不按 UI 配置值算
  const tierCount = opts.rig.layout === 'dome' ? domeTierCount(cams.length, opts.rig.tierCount) : 1;
  const tierOv = rigTierOverlap(
    cams.map((c) => ({ azimuthDeg: c.azimuthDeg, elevationDeg: c.elevationDeg, enabled: true })),
    opts.fovDeg,
    aspectRatio,
  );
  const minOverlap = tierOv.length ? Math.min(...tierOv.map((o) => o.overlap)) : 0;
  const trainingGrade = assessTrainingGrade({
    cameraCount: cams.length,
    tierCount,
    width: w,
    height: h,
    fps,
    durationSec: capturedSec,
    // 骨骼 clip 短于配置时长时，尾段 hold_last_pose 不算有效运动；分段起始时间也要扣掉
    effectiveMotionSec: clip?.durationSec
      ? Math.min(capturedSec, Math.max(0, clip.durationSec - startSec))
      : capturedSec,
    minOverlap,
    motionSource: opts.motion.source,
    sync: opts.rig.sync,
    qualityPassRate: report.analyzed > 0 ? report.passRate : null,
    isPerCameraView: !!opts.viewId,
  });

  const occByCam = new Map((opts.occlusion ?? []).map((o) => [o.camId, o.actors]));
  const meta = {
    generator: 'web3D orbit-capture (HONGYANG module)',
    createdAt: new Date().toISOString(),
    // merged = 整个阵列一个包；per_camera_view = 只含一台机位（其余机位在别的包里）
    dataset_type: opts.viewId ? '4dgs_multicam_view' : '4dgs_multicam',
    view_id: opts.viewId ?? null,
    modelUrl: opts.modelUrl,
    frameCount: frames.length,
    width: w,
    height: h,
    fovDeg: opts.fovDeg,
    timeline_fps: fps,
    camera: {
      projection_type: 'perspective',
      colmap_model: 'PINHOLE',
      focal_length_px: [fx, fy],
      principal_point_px: [w / 2, h / 2],
      fov_vertical_deg: opts.fovDeg,
      fov_horizontal_deg: (Math.atan(Math.tan(vHalf) * (w / (h || 1))) / DEG2RAD) * 2,
      has_alpha_mask: !!opts.transparent && opts.format !== 'jpeg',
    },
    rig: {
      layout: opts.rig.layout,
      sync: opts.rig.sync,
      camera_count: cams.length,
      moment_count: opts.moments,
      total_frames: frames.length,
      duration_sec: opts.rig.durationSec,
      timeline_fps: opts.rig.timelineFps,
      // 同 3D：自动取景推拉后写真实基准半径，而不是开拍前的配置值
      radius_m: radiusM,
      cameras: cams.map((c) => ({
        id: c.id,
        azimuth_deg: c.azimuthDeg,
        elevation_deg: c.elevationDeg,
        distance_scale: c.distanceScale,
        position: c.position,
        target: c.target,
        quat_w2c: c.quatW2C,
        translation_w2c: c.translationW2C,
      })),
    },
    ...(opts.occlusion?.length ? { occlusion: opts.occlusion } : {}),
    ...(opts.actors?.length ? {
      actors: opts.actors.map((a) => ({
        id: a.id,
        name: a.name,
        motion: {
          clip: a.motion?.clip ?? null,
          start_sec: a.motion?.startSec ?? 0,
          speed: a.motion?.speed ?? 1,
        },
      })),
    } : {}),
    motion: {
      // ★ 训练侧必须能看到这个字段：procedural 表示「逐帧变化是真的，但运动是程序生成的」
      source: opts.motion.source,
      clip_name: clip?.name ?? null,
      clip_duration_sec: clip?.durationSec ?? null,
      clip_start_sec: startSec,
      clip_end_sec: +(startSec + capturedSec).toFixed(3),
      segment_index: segment?.index ?? null,
      segment_count: segmentPlan?.segments.length ?? null,
      segment_overlap_prev_sec: segment?.overlapPrevSec ?? null,
      clip_loop: !!clip && clip.durationSec > 0 ? +(capturedSec / clip.durationSec).toFixed(3) : null,
      // 实际播放语义：seekMotion 超出 clip 时长时钳在末姿态（不取模循环），
      // clip_loop>1 只是「实际采集时长相当于几个 clip」，不能据此假设画面会循环。
      clip_playback: clip
        ? (startSec + capturedSec <= clip.durationSec + 1e-6 ? 'once' : 'hold_last_pose')
        : null,
      spin_turns_per_sec: opts.motion.source === 'procedural' ? opts.motion.spinTurnsPerSec : null,
      bob_amp_ratio: opts.motion.source === 'procedural' ? opts.motion.bobAmpRatio : null,
      bob_hz: opts.motion.source === 'procedural' ? opts.motion.bobHz : null,
      sampled_fps: fps,
      note: opts.motion.source === 'skeletal'
        ? 'Motion from the asset\'s own glTF skeletal animation clips, sampled deterministically at each moment. Beyond clip duration the pose is clamped to the last frame (no looping).'
        : opts.motion.source === 'procedural'
          ? 'Procedural motion (program-generated rotation/bob), NOT real-world capture. Time axis is virtual and perfectly synced across cameras.'
          : 'Static scene: no time axis. This should not be used as 4D material.',
    },
    // ★ 数据集粒度（训练侧一眼可辨）：一个包只对应一个动作片段；多动作请分多个包，禁止混训。
    recorded: {
      clip: clip?.name ?? null,
      segment_index: segment?.index ?? null,
      segment_count: segmentPlan?.segments.length ?? null,
      start_sec: startSec,
      end_sec: +(startSec + capturedSec).toFixed(3),
      moments: opts.moments,
      cameras: cams.length,
      cameras_kind: opts.viewId ? 'single_view_pack' : 'merged_all_cameras',
      one_action_per_zip: true,
    },
    capture: {
      aspect: opts.aspect ?? '16:9',
      format: opts.format ?? 'png',
      background: opts.background ?? '#000000',
      transparent: !!opts.transparent,
      coordinate_system: 'three.js right-handed Y-up; COLMAP q/t are world->camera',
      blur_laplacian_var: report.analyzed > 0 ? report.blurAvg : null,
      note: 'Material-side 4D dataset only: fixed multi-camera rig + per-moment frames. No SfM, no 4DGS training, no evaluation.',
    },
    training_grade: trainingGrade,
    frames: frames.map((f, i) => {
      const { q, t } = poseToColmap(f.pose);
      const d = sub(f.pose.position as V3, f.pose.target as V3);
      const hid = occByCam.get(f.camId ?? 'cam_00');
      return {
        file: f.name,
        index: i,
        cam_id: f.camId ?? 'cam_00',
        moment: f.moment ?? 0,
        timestamp_sec: f.timeSec ?? +(i / fps).toFixed(6),
        position: f.pose.position,
        target: f.pose.target,
        up: f.pose.up,
        elevationDeg: f.pose.elevationDeg,
        azimuthDeg: f.pose.azimuthDeg,
        distance_m: +Math.hypot(...d).toFixed(6),
        quat_w2c: q.map((v) => +v.toFixed(8)) as [number, number, number, number],
        translation_w2c: t.map((v) => +v.toFixed(8)) as V3,
        ...(hid?.length ? { occluded_actors: hid } : {}),
      };
    }),
  };
  zip.file('metadata.json', JSON.stringify(meta, null, 2));
  zip.file('quality_report.json', JSON.stringify(report, null, 2));
  // 训练侧 manifest：片段/机位/等级/循环语义；split 留空，训练前必须显式划分
  const manifest = {
    schema: 'orbit-capture-4dgs/v1',
    generator: meta.generator,
    createdAt: meta.createdAt,
    model: { url: opts.modelUrl },
    clip: {
      id: `${opts.modelUrl}@${meta.createdAt}`,
      motion_source: meta.motion.source,
      name: meta.motion.clip_name,
      duration_sec: +capturedSec.toFixed(3),
      start_sec: startSec,
      end_sec: +(startSec + capturedSec).toFixed(3),
      segment_index: segment?.index ?? null,
      segment_count: segmentPlan?.segments.length ?? null,
      effective_motion_sec: trainingGrade.metrics.motionDurationSec,
      fps,
      moments: opts.moments,
      // 不能自动声称“无缝循环”；只记录实际播放语义
      playback: meta.motion.clip_playback,
      loop_count: meta.motion.clip_loop,
    },
    rig: {
      layout: meta.rig.layout,
      camera_count: cams.length,
      tier_count: tierCount,
      sync: meta.rig.sync,
      min_overlap_pct: Math.round(minOverlap * 1000) / 10,
    },
    training_grade: trainingGrade,
    split: {
      test_cameras: [],
      test_time_frames: [],
      note: 'Fill before training: hold out 1-2 cameras and 10-20% time frames; never let the same frame appear in train and test.',
    },
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));

  const colmap = buildRigColmap(frames, cams, meta.width, meta.height, opts.fovDeg);
  const sparse = zip.folder('sparse')!.folder('0')!;
  sparse.file('cameras.txt', colmap.cameras);
  sparse.file('images.txt', colmap.images);
  sparse.file('points3D.txt', colmap.points);
  // NeRF/nerfstudio/4DGaussians Blender 模式兼容位姿（camera→world 4x4 + time）
  zip.file('transforms_train.json', buildRigTransforms(frames, opts, meta.width, meta.height));

  const motionDesc = opts.motion.source === 'skeletal'
    ? `skeletal · ${clip?.name ?? '-'} (${clip ? clip.durationSec.toFixed(2) + 's' : '-'})`
    : opts.motion.source === 'procedural'
      ? `procedural · spin ${opts.motion.spinTurnsPerSec}/s · bob ${(opts.motion.bobAmpRatio * 100).toFixed(0)}% @ ${opts.motion.bobHz}Hz`
      : 'static (无时间维度 / no time axis)';

  zip.file(
    'README.txt',
    [
      'web3D 4D 多机位采集数据集 / 4D Multi-Camera Dataset',
      '================================================',
      `生成时间 / created  : ${meta.createdAt}`,
      `模型 / model        : ${opts.modelUrl}`,
      `机位 / cameras      : ${cams.length}（${opts.rig.layout} 布局 / ${opts.rig.sync} 同步）`,
      ...(opts.viewId
        ? [
          `view_id             : ${opts.viewId}（单机位独立包 / per-camera pack）`,
          '说明                 : 本包只含阵列中的这一台固定机位；其余机位是同批次导出的其他同名包。',
        ]
        : []),
      `时刻 / moments      : ${opts.moments} @ ${fps}fps（实际 ${capturedSec.toFixed(2)}s / 配置 ${opts.rig.durationSec}s）`,
      `起始时间 / start    : ${startSec.toFixed(3)}s（clip 内 ${startSec.toFixed(2)}~${(startSec + capturedSec).toFixed(2)}s）`,
      `帧数 / frames       : ${frames.length} = ${cams.length} × ${opts.moments}`,
      '数据集粒度 / granularity: 一个 ZIP = 一个动作片段（clip + 分段）的全部机位与时刻；不同动作请分不同 ZIP，不要混训。',
      'Granularity          : one ZIP = one action clip segment (all cameras × all moments). Use one ZIP per action; never mix actions in training.',
      `分辨率 / size       : ${meta.width}x${meta.height}`,
      `FOV(垂直)           : ${opts.fovDeg}°`,
      `动态来源 / motion   : ${motionDesc}`,
      `motion_source       : ${opts.motion.source}`,
      `背景 / background   : ${meta.capture.background}${meta.capture.transparent ? ' (transparent PNG)' : ''}`,
      `训练等级 / training : ${trainingGrade.grade} · ${trainingGrade.label}`,
      `训练阻断 / blockers  : ${trainingGrade.blockers.length ? trainingGrade.blockers.join('；') : '无'}`,
      `训练告警 / warnings  : ${trainingGrade.warnings.length ? trainingGrade.warnings.join('；') : '无'}`,
      ...(opts.actors?.length
        ? ['', '演员动作 / Actors', ...opts.actors.map((a) => `  ${a.id} · ${a.name}: clip=${a.motion?.clip ?? '-'} start=${(a.motion?.startSec ?? 0).toFixed(2)}s speed=${a.motion?.speed ?? 1}x`)]
        : []),
      ...(opts.occlusion?.length
        ? ['', '遮挡 / Occlusion', ...opts.occlusion.map((o) => `  ${o.camId}: ${o.actors.join(', ')} (in frame but hidden behind another actor; filter these frames for that actor)`), '  metadata.frames[].occluded_actors mirrors this per frame.']
        : []),
      '',
      '训练等级指标 / Training grade metrics',
      `  cams=${trainingGrade.metrics.cameraCount} tiers=${trainingGrade.metrics.tierCount} res=${trainingGrade.metrics.resolution} fps=${trainingGrade.metrics.fps} duration=${trainingGrade.metrics.durationSec}s effective_motion=${trainingGrade.metrics.motionDurationSec}s overlap=${trainingGrade.metrics.minOverlapPct}% quality=${trainingGrade.metrics.qualityPassRatePct ?? 'n/a'}% motion=${trainingGrade.metrics.motionSource} sync=${trainingGrade.metrics.sync}`,
      '  T2=旗舰训练级；T1=紧凑可训练级；T0=仅管线烟测；reject=不可用于 4DGS。',
      '  规范见 TRAINING-DATA-SPEC.md（orbit-capture 模块）。',
      '',
      '范围 / Scope',
      '  本 ZIP 仅含「训练前素材」：多机位逐时刻帧、固定机位位姿、相机内参、采集与动态来源配置。',
      '  不含 SfM 重建、不含 4DGS 训练产物、不含评估结果。',
      '',
      '目录 / Layout',
      '  images/cam_XX/0MMMMM.png    第 XX 台固定机位、第 MMMMM 个时刻的帧（所有机位时刻严格对齐）',
      '  poses/cam_XX.txt            该机位逐帧 world→camera 位姿：timestamp tx ty tz qw qx qy qz',
      '  times.txt                   时刻表（秒），与帧序号一一对应',
      '  sparse/0/                   已知位姿 COLMAP：每台机位一个 camera 条目',
      '  transforms_train.json       NeRF/nerfstudio/4DGaussians 兼容位姿（camera→world 4x4 + 归一化 time）',
      '  metadata.json                rig（阵列/位姿）+ motion（动态来源）+ actors（逐演员动作）+ occlusion（遮挡）+ 逐帧元数据',
      '  manifest.json               训练侧 manifest：clip / rig / training_grade / split（split 需训练前填写）',
      `  quality_report.json         取景质检：覆盖 ${(report.coverMin * 100).toFixed(1)}~${(report.coverMax * 100).toFixed(1)}% · 合格率 ${(report.passRate * 100).toFixed(0)}%`,
      '',
      '动态来源 / Motion source',
      '  skeletal   —— 帧间差异来自资产自带的 glTF 骨骼动画（animations/skins），逐时刻确定性采样；',
      '                时间轴超过 clip 时长后保持末姿态（metadata.motion.clip_playback=hold_last_pose，不循环）。',
      '  procedural —— 帧间差异来自程序生成的旋转/浮动，**不是真实拍摄的运动**，训练侧需自行判断可用性。',
      '  static     —— 没有时间维度，仅可用于 3DGS。',
      '',
      '注意 / Notes',
      '  - 相机全程固定：位姿只在 metadata.rig.cameras 与 sparse/0 出现，不随时刻变化。',
      '  - transforms_train.json：camera_angle_x 为水平 FOV（NeRF 标准 focal=0.5*W/tan(x/2)）；camera_angle_y 为垂直 FOV；',
      '    file_path 无扩展名（NeRF 约定，loader 自行追加 .png）；time 归一化 [0,1]。',
      '  - 同一时刻的 N 帧由同一引擎时钟推进后连续渲染，天然同步（sync=virtual）。',
      '  - 真实阵列拍摄请改用 sync=hardware 并在采集侧做硬件触发。',
      '',
      '—— 宏阳科技 HONGYANG 独立模块，与官方开源主线零耦合 ——',
    ].join('\n'),
  );

  const blob = await zip.generateAsync(
    { type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 5 }, streamFiles: true },
    (m) => opts.onProgress?.(Math.round(m.percent)),
  );
  return blob;
}

/** 单机位包的导出结果（camId + 文件名 + 字节数） */
export interface CameraPackResult {
  camId: string;
  filename: string;
  size: number;
}

/**
 * ★ 单机位数据集包：只打包这一台相机的时间序列。
 *
 * 为什么需要它：
 *   - 4D 训练（4DGaussians / EasyVolcap）常见组织方式是「每个视角一个目录 / 一个序列」，
 *     逐机位交付最省事；
 *   - 单机位包体积只有合并包的 1/N，用户可以先拿一台试训，再决定要不要全部；
 *   - 校验也更简单：一个包对应一台固定机位，不会出现「哪个目录是哪台」的歧义。
 *
 * 目录契约与合并包**完全一致**（images/cam_XX/*.png + poses/cam_XX.txt + times.txt +
 * sparse/0 + metadata.json + quality_report.json），只是 camera_count = 1、moments = 该机位帧数，
 * 并在 metadata.view_id / README 里标明这是单机位包。
 */
export async function buildRigCameraZip(
  frames: CapturedFrame[],
  opts: RigDatasetOptions,
  camId: string,
  download = true,
): Promise<CameraPackResult & { blob: Blob }> {
  const own = frames
    .filter((f) => (f.camId ?? 'cam_00') === camId)
    .sort((a, b) => (a.moment ?? 0) - (b.moment ?? 0));
  if (own.length === 0) throw new Error(`no frames for ${camId}`);
  const times = own.map((f) => f.timeSec ?? 0);
  const blob = await buildRigZipBlob(own, { ...opts, moments: own.length, times, viewId: camId });
  const filename = datasetFilename(`${opts.modelUrl}-${rigClipTag(opts)}-${camId}`, 'zip', '4d');
  if (download) triggerDownload(blob, filename);
  return { camId, filename, size: blob.size, blob };
}

/**
 * ★ 每台机位一个独立数据集包（顺序打包 + 顺序下载）。
 *
 * 两个必须注意的现实约束：
 *   1) **顺序**而不是 Promise.all：24 台 × 20 帧的 PNG 同时进 JSZip 会把标签页内存打爆；
 *   2) 浏览器对「连续自动下载」有节流，会在地址栏右侧提示「允许多个下载」——
 *      所以每包之间留 260ms 间隔，并在界面明确提示用户允许，避免用户以为只下了一个。
 */
export async function buildRigPerCameraZips(
  frames: CapturedFrame[],
  opts: RigDatasetOptions,
  onEach?: (done: number, total: number, camId: string) => void,
): Promise<CameraPackResult[]> {
  const ids: string[] = [];
  for (const f of frames) {
    const id = f.camId ?? 'cam_00';
    if (!ids.includes(id)) ids.push(id);
  }
  const out: CameraPackResult[] = [];
  for (const id of ids) {
    const r = await buildRigCameraZip(frames, opts, id, true);
    out.push({ camId: r.camId, filename: r.filename, size: r.size });
    onEach?.(out.length, ids.length, id);
    await new Promise((resolve) => setTimeout(resolve, 260));
  }
  return out;
}

/** 构建并触发下载 ZIP。返回生成的字节数。 */
export async function buildDatasetZip(
  frames: CapturedFrame[],
  opts: DatasetOptions,
  filename?: string,
): Promise<number> {
  const zip = new JSZip();
  const img = zip.folder('images')!;
  for (const f of frames) {
    // STORE：PNG/JPEG 已压缩，DEFLATE 只会整体复制一份并吃 CPU（4K 打包峰值翻倍的根因）
    img.file(f.name, f.blob, { compression: 'STORE' });
  }
  const meta = toMeta(frames, opts);
  // ★ 取景质检报告：覆盖 / 触边 / 清晰度 / 亮度 + 方位·俯仰覆盖直方图
  const report = buildQualityReport(frames);
  if (report.analyzed > 0) meta.capture.blur_laplacian_var = report.blurAvg;
  zip.file('quality_report.json', JSON.stringify(report, null, 2));
  zip.file('metadata.json', JSON.stringify(meta, null, 2));
  const trajSummary = meta.capture.trajectory
    ? `${meta.capture.trajectory.mode} / gap ${meta.capture.trajectory.bandGapDeg}deg / ${meta.capture.trajectory.samplesPerRing} per ring / az ${meta.capture.trajectory.azimuthSpanDeg}deg / scale ${meta.capture.trajectory.radiusScale}`
    : meta.capture.trajectory_mode;

  const intrinsics = pinholeIntrinsics(meta.width || 1, meta.height || 1, opts.fovDeg);
  const colmap = buildColmap(meta, intrinsics);
  const sparse = zip.folder('sparse')!.folder('0')!;
  sparse.file('cameras.txt', colmap.cameras);
  sparse.file('images.txt', colmap.images);
  sparse.file('points3D.txt', colmap.points);
  // NeRF/nerfstudio/4DGaussians Blender 模式兼容位姿（camera→world 4x4）
  zip.file('transforms.json', buildStaticTransforms(meta, opts.fovDeg));

  zip.file(
    'README.txt',
    [
      'web3D 环绕采集数据集 / Orbit Capture Dataset',
      '==========================================',
      `生成时间 / created : ${meta.createdAt}`,
      `模型 / model       : ${opts.modelUrl}`,
      `帧数 / frames      : ${meta.frameCount}`,
      `分辨率 / size      : ${meta.width}x${meta.height}`,
      `帧率 / fps         : ${meta.fps}`,
      `FOV(垂直)          : ${meta.fovDeg}°`,
      `轨迹 / trajectory  : ${trajSummary}`,
      `背景 / background  : ${meta.capture.background}${meta.capture.transparent ? ' (transparent PNG)' : ''}`,
      '',
      '范围 / Scope',
      '  本 ZIP 仅含「训练前素材」：帧图、逐帧位姿、相机内参、采集配置。',
      '  不含 SfM 重建结果、稀疏点云、训练产物或模型评估。',
      '',
      '目录 / Layout',
      '  images/           逐机位渲染帧（统一画幅 / 分辨率 / 背景，无网格与手柄）',
      '  metadata.json     每帧位姿 + 相机内参 + 采集配置快照',
      `  quality_report.json 取景质检：覆盖 ${(report.coverMin * 100).toFixed(1)}~${(report.coverMax * 100).toFixed(1)}% · 合格率 ${(report.passRate * 100).toFixed(0)}%`,
      '  sparse/0/         已知位姿的 COLMAP 文本格式：cameras / images / points3D',
      '  transforms.json   NeRF/nerfstudio/4DGaussians 兼容位姿（camera→world 4x4）',
      '',
      '已知位姿 / Known poses',
      '  PINHOLE 内参 fx fy cx cy 由 fovDeg + 分辨率反推，已写入 cameras.txt。',
      '  images.txt 为 world→camera 四元数与平移，供支持已知位姿的工具直接读取。',
      '  本包不做特征提取 / 匹配 / 稀疏重建，如需重建请在训练侧自行处理。',
      '',
      '注意 / Notes',
      '  - points3D.txt 恒为空；坐标系 three.js 右手 Y-up，与 COLMAP q/t 约定一致。',
      '  - transforms.json：camera_angle_x 为水平 FOV（NeRF 标准 focal=0.5*W/tan(x/2)）；camera_angle_y 为垂直 FOV；',
      '    file_path 无扩展名（loader 自行追加 .png）；transform_matrix 为 camera→world。',
      '  - 完整轨迹参数见 metadata.capture.trajectory，可据此精确复现同一批素材。',
      '  - 取景质检见 quality_report.json：主体占画面 15~75%、无触边裁切、Laplacian 方差达阈值为合格。',
      '  - 前景 alpha 在透明 PNG 帧中（metadata.camera.has_alpha_mask=true），本包不单独输出 masks/ 目录；下游如需二值 mask 可从 alpha 通道直接提取。',
      '',
      '—— 宏阳科技 HONGYANG 独立模块，与官方开源主线零耦合 ——',
    ].join('\n'),
  );

  const blob = await zip.generateAsync(
    { type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 5 }, streamFiles: true },
    (m) => opts.onProgress?.(Math.round(m.percent)),
  );
  triggerDownload(blob, filename ?? datasetFilename(opts.modelUrl));
  return blob.size;
}
