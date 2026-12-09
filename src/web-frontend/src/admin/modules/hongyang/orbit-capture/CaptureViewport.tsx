// 环绕采集 3D 视口引擎（独立组件，零官方改动）
// 复用项目已验证范式：SparkRenderer + SplatMesh 渲染高斯；THREE 加载网格。
// ★ 第三人称视角（用户定调）：观察相机 viewCamera 永远不动，模型居中静止；
//   出帧相机 captureCamera 独立沿球面轨迹运动，场景里用「蓝色采集相机」可视化它的位置。
//   黄色 = 计划机位 / 轨迹环；蓝色 = 已执行抽帧 + 当前执行相机。两者绝不混色。
// 暴露命令式句柄：loadModel / setGridVisible / showTrajectoryViz / captureFrame / fitCamera 等。
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import type { CameraPose, CaptureOptions, ModelBounds, ModelKind } from './core/types';
import type { MotionClip, MotionSettings } from './core/motion';
import { proceduralAt } from './core/motion';
import { captureDistance } from './core/trajectory';
import { ocSoft, ocFail } from './core/diagnostics';
import { loadVizSettings, type OcVizSettings } from './core/vizSettings';
import { downsampleSrgb2x } from './core/supersample';
import { waitForCaptureTask } from './core/extractor';

/** 设置里的 hex 字符串 → THREE.Color（容错：解析不出回退默认色） */
function vizColor(hex: string, fallback: number): THREE.Color {
  const c = new THREE.Color(fallback);
  try { c.set(hex); } catch { /* 回退 */ }
  return c;
}
/** 同色系亮变体：active/高亮态用（旧 VIZ_BLUE_BRIGHT 的参数化版） */
function brighten(c: THREE.Color, amount = 0.28): THREE.Color {
  const o = c.clone();
  o.offsetHSL(0, 0, amount);
  return o;
}

export type TransformMode = 'none' | 'rotate' | 'translate' | 'scale';

export interface CaptureViewportHandle {
  /** sourceName：原始文件名/URL（blob: 链接无扩展名时用于类型判定） */
  /** 返回是否真的把本次模型挂载成功（过期/失败返回 false；§45 用返回值替代 hasModel 避免并发误判） */
  loadModel: (url: string, kind?: ModelKind, sourceName?: string) => Promise<boolean>;
  hasModel: () => boolean;
  /** ★ §44 诊断：当前场景里实际挂载的模型对象数（正常应为 0 或 1；>1 = 换模型残留重叠） */
  getModelCount: () => number;
  getBounds: () => ModelBounds | null;
  fitCamera: () => void;
  // ── 4D 动态来源（骨骼动画 / 程序化）──
  /** 应用动态来源：骨骼动画切 clip 并归零；程序化按公式摆位；静态回落到加载姿态 */
  setMotion: (m: MotionSettings) => void;
  /** ★ 确定性 seek：把动态场景精确推到 t 秒（4D 出帧时每个时刻调用一次） */
  seekMotion: (tSec: number) => void;
  /** 恢复正常姿态 / 动画起点（抽帧结束后调用，避免画面停在随机帧） */
  resetMotion: () => void;
  /** 变换工具：rotate=旋转手柄 / translate=移动手柄 / none=收起（对齐官方编辑器交互） */
  setTransformMode: (mode: TransformMode) => void;
  /** 复位模型到加载时的位置/姿态（纠正倒立等误操作） */
  resetModelTransform: () => void;
  setGridVisible: (v: boolean) => void;
  /** 灯光强度调节：环境光 / 主光各 0~2（画质面板控制）；rim = 轮廓光 */
  setLighting: (ambient: number, key: number, rim?: number) => void;
  /** 诊断：当前灯光强度 */
  getLighting: () => { ambient: number; key: number; rim: number };
  /** 诊断（ocdebug）：动态来源/mixer 是否在跑，用于 3D↔4D 切换回归 */
  getMotionDebug: () => {
    source: string; clips: number; mixerTime: number; actionTime: number; running: boolean;
  };
  /** 截取当前视口为 JPEG dataURL（上传模型库海报；无模型/渲染器时返回 null） */
  captureThumbnail: (maxEdge?: number) => string | null;
  /** ★ §52：主光角度（仰角/方位）——训练/展示都可调，固定后全流程锁定不漂移 */
  setLightPose: (elevation: number, direction: number) => void;
  /**
   * ★ §52 展示灯光（对标 dx.gl 灯光工具）：非 null=开启 ACES 色调 + 环境反射(PMREM) + 光泽/地面反射；
   *   null=关闭回到线性色调、移除环境贴图。仅展示用，训练模式勿开（高光会随视角漂移）。
   */
  setShowcaseLighting: (cfg: {
    gloss: number; env: number; color: 'neutral' | 'filmic'; groundRefl: 'none' | 'shadow' | 'reflect';
  } | null) => void;
  /**
   * ★ §50 训练采集灯光：金属材质在纯方向光下发黑（无 envMap），加了 IBL 又高光随视角漂移毁训练。
   *   训练模式 = 柔和均匀环境光 + 材质去镜面化（metalness↓ roughness↑），颜色稳定、不死黑、不漂移。
   */
  setTrainingLighting: (on: boolean) => void;
  getTrainingLighting: () => boolean;
  /** 轨迹穹顶可视化：机位点 + 俯仰带圈线（rings 由 ringSegments 生成，与真实机位同半径） */
  showTrajectoryViz: (poses: CameraPose[], rings?: [number, number, number][][]) => void;
  /** 已拍机位高亮：前 done 个点标成蓝色，并把蓝色采集相机移到当前执行机位 */
  setTrajectoryProgress: (done: number) => void;
  /** 预检阶段只移动蓝色采集相机，不把采样点误标成“已出帧” */
  setTrajectoryCursor: (poseIndex: number) => void;
  /**
   * ★ 4D 固定机位阵列可视化：把 N 台相机**全部摆出来并固定**（每台一个机身 + 视锥）。
   * 与 3DGS 的「一条环绕轨迹 + 一台飞行相机」是两套语义：
   * 4D 的相机从开拍前就固定在空中，全程不动，只有时间轴在推进。
   */
  showRigViz: (cams: { camId: string; pose: CameraPose }[]) => void;
  /** 4D 执行进度：高亮当前正在出帧的那台机位（其余保持待拍色） */
  setRigActive: (index: number) => void;
  /** 4D 采集完成：整圈机位全部标成「已拍」 */
  setRigAllDone: () => void;
  /** 诊断：机位台数 / 当前序号 / 闪烁灯 / 俯仰层数 / 红色尾灯数 / 蓝色视框数 / 红外感应状态 */
  getRigVizInfo: () => { cams: number; active: number; blink: boolean; tiers: number; rings: number; redTails: number; blueFrames: number; irOn: boolean; irShown: boolean };
  /** ★ 4D 录制中：每台机位的蓝色光点闪烁（呼吸灯），直观看到「哪几台在录、哪台正在出帧」 */
  setRigBlink: (on: boolean) => void;
  /**
   * ★ 4D 预览专用：全体固定机位同时呼吸闪烁，**不轮转高亮、不移动任何相机**。
   * 与 3D 预览（单机绕行）彻底区分：预览里有"一台亮着的相机在逐层走"就是错的
   * （用户实测："还是一个镜头从下到上环绕每一层"）。
   */
  setRigPreview: (on: boolean) => void;
  /**
   * ★ 红外感应：开启后点击画布里的机位标记 → 高亮该机位的视锥与拍摄覆盖区，
   * 直接看到「这台相机到底对准哪里、能拍到多大范围」；点空白处取消，关闭即清除。
   */
  setIrMode: (on: boolean) => void;
  /** ★ 可视化设置注入（显示面板统一控制：标记大小/轨迹点大小/呼吸闪烁/三色语义） */
  setVizSettings: (s: OcVizSettings) => void;
  /** 第三人称执行层：把轨迹机位投影到「观察相机」的归一化屏幕坐标（0~1） */
  projectTrajectory: () => {
    points: { x: number; y: number; visible: boolean }[];
    center: { x: number; y: number } | null;
  };
  clearTrajectoryViz: () => void;
  setInteractive: (v: boolean) => void;
  /** 录制中让 animate 让出 spark 串行队列（仍执行 controls.update，第三人称可拖拽） */
  setSuspended: (v: boolean) => void;
  /** 诊断/回归：观察相机是否可交互 + 当前位置（验证录制期间第三人称仍可自由拖拽） */
  getViewState: () => { enabled: boolean; position: [number, number, number] };
  /** 抽一帧：用独立出帧相机渲染，直接返回 Blob（不走 base64 dataURL）；取消中的在途帧返回 null */
  captureFrame: (pose: CameraPose, opts: {
    background?: string; hideGrid?: boolean; width?: number; height?: number;
    format?: 'png' | 'jpeg'; transparent?: boolean; fov?: number;
    /** Q1 真超采样：默认开（≤2.5MP 自动 2×）；显式 false 用于 A/B 对比探针 */
    ssaa?: boolean;
    /** 取消令牌：在 GPU 队列、像素读回、编码与观察重绘节点检查，不把在途帧混入素材 */
    signal?: { cancelled: boolean };
  }) => Promise<Blob | null>;
  /** 第三人称预览：观察相机不动，只让蓝色采集相机沿轨迹绕模型飞 */
  playPreview: (poses: CameraPose[], fps?: number) => void;
  stopPreview: () => void;
}

interface Props {
  options: CaptureOptions;
  onModelLoaded?: () => void;
  /** 视口自动识别出真实模型类型时回调（如 .ply 高斯被误选成网格）→ 页面纠正类型标签 */
  onModelKindDetected?: (k: ModelKind) => void;
  /** 模型解析出的 glTF 动画片段（无动画回调空数组）→ 页面据此判断能否做 4D 骨骼动画素材 */
  onMotionsDetected?: (clips: MotionClip[]) => void;
  onError?: (msg: string) => void;
  /** ★ §46：模型加载失败/被换掉导致变换工具目标丢失 → 页面复位工具按钮 state（防幽灵手柄/反向点击） */
  onTransformLost?: () => void;
  /** 拖拽变换结束（松手）后回调：包围球已重算，页面借此刷新轨迹可视化 */
  onBoundsChanged?: () => void;
  /** ★ §50：初始训练灯光开关（默认 true=训练友好）。页面 localStorage 记忆后传入。 */
  trainingLighting?: boolean;
  // —— 视口内浮层文案（由页面注入，视口按内部真实状态渲染）——
  /** 加载中提示文案：仅作 spinner 的悬停标题，画布中央不再出现任何说明文字 */
  loadingText?: string;
  /** 输出画幅宽高比（用于视口内取景安全框，DOM 浮层不进帧） */
  frameAspect?: number;
  /** 模块 i18n（视口内错误信息不再硬编码中文） */
  t?: (k: string) => string;
}

const BG_DEFAULT = '#0d1117';
/** 计划轨迹 / 未拍机位：琥珀黄 */
const VIZ_AMBER = 0xffb547;
/** 已执行抽帧 / 采集相机：蓝 */
const VIZ_BLUE = 0x2f81f7;
/** 当前执行机位：亮蓝 */
const VIZ_BLUE_BRIGHT = 0x8ecbff;
/**
 * ★ 机位录制灯：红色。只亮在相机**尾部的长方形机身**上，前面的视锥线框/光点恒蓝。
 *   选红色的理由：与底栏「红圈录制」按钮同语义（录制中 = 红），且不和
 *   「蓝色 = 执行抽帧」的轨迹语义撞色；一眼能区分「静态蓝阵列」与「正在录」。
 *   想换颜色只改这两个常量。
 */
const VIZ_REC_RED = 0xff4d4f;
const VIZ_REC_RED_HOT = 0xffb3b5;
/**
 * ★ 红外感应高亮：琥珀橙。选它而不是蓝色的理由：蓝色已被「执行/待拍」占用，
 *   红色是「录制中」——点击查看拍摄范围属于「计划检视」，与计划轨迹的琥珀黄同族但更饱和。
 */
const VIZ_IR = 0xff8c1a;
/** 红外感应视锥的视野口径：与默认出帧 FOV/画幅一致，看到的锥体 ≈ 真实取景范围 */
const IR_FOV = 50;
const IR_ASPECT = 16 / 9;
/** 程序化自转轴（Y-up）与复用四元数（每帧不新建对象，避免 GC 抖动） */
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const SPIN_Q = new THREE.Quaternion();

/** 卸载轨迹可视化组并释放 GPU 资源（反复切换轨迹时防几何体/材质泄漏） */
function disposeVizGroup(scene: THREE.Scene | null, group: THREE.Group | null): void {
  if (!scene || !group) return;
  scene.remove(group);
  group.traverse((o) => {
    const obj = o as THREE.Mesh | THREE.Points | THREE.Line;
    obj.geometry?.dispose?.();
    const mat = obj.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat?.dispose?.();
  });
}

/**
 * ★ §45：彻底释放模型对象（mesh 的 geometry/material/texture + splat 的 dispose）。
 *   THREE.Mesh/Group 没有 dispose()，仅 removeFromParent 会漏掉 GPU buffer → 反复换模型累积显存。
 *   SplatMesh 有自己的 dispose()，优先调用。
 */
/**
 * ★ §50 训练友好材质改造：把金属材质"去镜面化"——降低 metalness、提升 roughness。
 *   原理：3DGS 每个高斯学的是固定颜色，镜面高光随视角漂移会让同一表面在不同帧颜色不一致 →
 *   特征匹配失败 / 高斯颜色混乱。去镜面后颜色只取决于漫反射 + 固有色，视角稳定，训练才准。
 *   这是虚拟采集相对真实拍摄的独有优势（真实物体没法临时换材质）。
 *   apply=true 应用训练参数并备份原值；apply=false 用备份还原（展示模式）。
 */
function applyTrainingMaterials(
  root: THREE.Object3D | SplatMesh | null,
  backup: { mat: THREE.Material; metalness?: number; roughness?: number }[],
  apply: boolean,
): void {
  if (!root) return;
  if (!apply) {
    backup.forEach(({ mat, metalness, roughness }) => {
      const m = mat as THREE.MeshStandardMaterial;
      if (metalness !== undefined) m.metalness = metalness;
      if (roughness !== undefined) m.roughness = roughness;
      m.needsUpdate = true;
    });
    backup.length = 0;
    return;
  }
  if (backup.length) return; // 已应用过，避免重复备份
  // ★ §51：glTF 里多个 Mesh 共享同一 Material 实例很常见。不去重会：
  //   ①apply 阶段对同一材质连乘多次（1.0→0.3→0.09）；②backup 存多份，还原时后写覆盖先写，
  //   最终停在中间改造值而非原值（不可逆错误）。用 Set 按实例去重。
  const seen = new Set<THREE.Material>();
  (root as THREE.Object3D).traverse?.((o) => {
    const mesh = o as THREE.Mesh;
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    const list = Array.isArray(mat) ? mat : mat ? [mat] : [];
    list.forEach((m) => {
      if (seen.has(m)) return;
      seen.add(m);
      const std = m as THREE.MeshStandardMaterial;
      if (typeof std.metalness !== 'number' && typeof std.roughness !== 'number') return;
      backup.push({ mat: m, metalness: std.metalness, roughness: std.roughness });
      // 训练参数：metalness 压到 ≤0.35，roughness 抬到 ≥0.5（宽而柔的高光，视角稳定）
      if (typeof std.metalness === 'number') std.metalness = Math.min(0.35, std.metalness * 0.3);
      if (typeof std.roughness === 'number') std.roughness = Math.max(0.5, std.roughness);
      m.needsUpdate = true;
    });
  });
}

/**
 * ★ §54：设置/重置模型(envMapIntensity)——展示模式 gloss 用它，换模型后也要重跑。
 *   value=null 表示重置为默认 1。独立于 roughness/metalness（那是训练模式管辖）。
 */
function applyEnvIntensity(root: THREE.Object3D | SplatMesh | null, value: number | null): void {
  (root as THREE.Object3D | null)?.traverse?.((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    (Array.isArray(m) ? m : m ? [m] : []).forEach((mm) => {
      const std = mm as THREE.MeshStandardMaterial;
      if (typeof std.envMapIntensity === 'number') std.envMapIntensity = value ?? 1;
    });
  });
}

function disposeModelObject(obj: THREE.Object3D | SplatMesh): void {
  // SplatMesh / 自定义加载器可能提供 dispose
  try { (obj as unknown as { dispose?: () => void }).dispose?.(); } catch { /* noop */ }
  // 网格模型：递归释放 geometry + material + 纹理（贴图也在材质属性里）
  (obj as THREE.Object3D).traverse?.((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const mats = mesh.material as THREE.Material | THREE.Material[] | undefined;
    const list = Array.isArray(mats) ? mats : mats ? [mats] : [];
    list.forEach((m) => {
      // 常见贴图槽统一释放，避免纹理泄漏
      const withMaps = m as unknown as Record<string, THREE.Texture | undefined>;
      ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'envMap']
        .forEach((k) => { withMaps[k]?.dispose?.(); });
      m.dispose?.();
    });
  });
  (obj as THREE.Object3D).removeFromParent();
}

/**
 * 蓝色「采集相机」可视化模型：机身 + 镜头 + 视锥线 + 执行光点。
 * 仅用于第三人称观察，不参与任何出帧渲染；随当前执行机位绕模型运动。
 * Object3D.lookAt() 让本地 +Z 指向目标，因此镜头/视锥统一放在 +Z 侧。
 */
function makeCaptureRig(radius: number, markerScale = 1, frontHex?: string): THREE.Group {
  const s = Math.max(0.04, radius * 0.075) * Math.max(0.5, markerScale);
  const front = frontHex ? vizColor(frontHex, VIZ_BLUE) : new THREE.Color(VIZ_BLUE);
  const bright = frontHex ? brighten(front) : new THREE.Color(VIZ_BLUE_BRIGHT);
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(s * 1.3, s * 0.95, s * 1.5),
    new THREE.MeshBasicMaterial({ color: front }),
  );
  body.position.z = -s * 0.35;
  g.add(body);
  const lens = new THREE.Mesh(
    new THREE.CylinderGeometry(s * 0.42, s * 0.5, s * 0.6, 12),
    new THREE.MeshBasicMaterial({ color: bright }),
  );
  lens.rotation.x = Math.PI / 2; // 圆柱默认沿 Y，转成沿 Z（镜头朝 +Z 指向模型）
  lens.position.z = s * 0.68;
  g.add(lens);

  // 视锥：从镜头前端向目标方向张开的四棱锥线框（淡蓝，明确「正在朝模型拍」）
  const d = s * 2.8, w = s * 1.6, h = s * 1.1;
  const origin = new THREE.Vector3(0, 0, s * 0.98);
  const corners = [
    new THREE.Vector3(-w, -h, d), new THREE.Vector3(w, -h, d),
    new THREE.Vector3(w, h, d), new THREE.Vector3(-w, h, d),
  ];
  const seg: number[] = [];
  for (const c of corners) seg.push(origin.x, origin.y, origin.z, c.x, c.y, c.z);
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    seg.push(a.x, a.y, a.z, b.x, b.y, b.z);
  }
  const fg = new THREE.BufferGeometry();
  fg.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
  g.add(new THREE.LineSegments(fg, new THREE.LineBasicMaterial({ color: bright, transparent: true, opacity: 0.6 })));

  // 执行光点：当前正在抽帧的机位始终带一个亮蓝光球
  const core = new THREE.Mesh(
    new THREE.SphereGeometry(s * 0.3, 12, 10),
    new THREE.MeshBasicMaterial({ color: bright }),
  );
  core.position.z = s * 1.02;
  g.add(core);
  g.traverse((o) => { o.renderOrder = 3; });
  return g;
}

/** 4D 机位标记的三态：待拍 / 正在出帧 / 已拍 */
type RigMarkerState = 'idle' | 'active' | 'done';

/**
 * 4D 阵列里的单台机位标记（轻量版相机：机身 + 视锥线框 + 前部光点）。
 *
 * ★ 为什么要单独一个轻量实现、不复用 makeCaptureRig：
 *   4D 一屏要同时显示 4~24 台，makeCaptureRig 每台含 2 个 Mesh + 1 组线段 + 3 个材质，
 *   24 台就是上百个 draw call；这里每台只有 1 个 Mesh（机身）+ 1 组线段 + 1 个光点，
 *   材质独立（要单独改色），几何体尺寸由模型半径统一缩放。
 *
 * 朝向：机身本地 +Z 指向模型中心（由 showRigViz 里的 lookAt 设置），
 * 因此视锥统一往 +Z 张开 —— 一眼能看出「这台相机朝哪拍、拍多大范围」。
 */
function makeRigMarker(size: number, frontHex?: string): {
  group: THREE.Group;
  setState: (s: RigMarkerState) => void;
  /** 闪烁通道：录制/预览时由 animate 逐帧驱动整机呼吸（body/frame/core 三件套） */
  blink: (k: number, active: boolean) => void;
  /** 结束闪烁后恢复到指定状态色 */
  restore: (s: RigMarkerState) => void;
  /** 诊断：尾部矩形灯 / 前面视框当前颜色（验证「只有尾灯红、前面恒蓝」） */
  colors: () => { tail: number; frame: number };
} {
  const s = Math.max(0.02, size);
  const g = new THREE.Group();
  // ★ 颜色可调（vizSettings.colorDone）：设置缺省走原蓝；active 恒为同色亮变体
  const front = frontHex ? vizColor(frontHex, VIZ_BLUE) : new THREE.Color(VIZ_BLUE);
  const bright = frontHex ? brighten(front) : new THREE.Color(VIZ_BLUE_BRIGHT);
  const bodyMat = new THREE.MeshBasicMaterial({ color: front, transparent: true, opacity: 0.5 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(s * 1.2, s * 0.9, s * 1.4), bodyMat);
  g.add(body);

  const d = s * 2.6;
  const w = s * 1.35;
  const h = s * 0.95;
  const origin = new THREE.Vector3(0, 0, s * 0.7);
  const corners = [
    new THREE.Vector3(-w, -h, d), new THREE.Vector3(w, -h, d),
    new THREE.Vector3(w, h, d), new THREE.Vector3(-w, h, d),
  ];
  const seg: number[] = [];
  for (const c of corners) seg.push(origin.x, origin.y, origin.z, c.x, c.y, c.z);
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    seg.push(a.x, a.y, a.z, b.x, b.y, b.z);
  }
  const fg = new THREE.BufferGeometry();
  fg.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
  const frameMat = new THREE.LineBasicMaterial({ color: front, transparent: true, opacity: 0.38 });
  const frameLines = new THREE.LineSegments(fg, frameMat);
  // ★ 红外拾取修正：LineSegments 默认按 raycaster.params.Line.threshold（=1 世界单位！）
  //   的「粗管」参与射线检测 —— 点上层机位时视线先擦到近处下层标记的视框线，命中错机位
  //   （用户实测「点第二圈显示底部视锥」）。线框只做视觉不做拾取，拾取交给 body/core/隐形球。
  frameLines.raycast = () => { /* 拾取禁用 */ };
  g.add(frameLines);

  const coreMat = new THREE.MeshBasicMaterial({ color: front, transparent: true, opacity: 0.45 });
  const core = new THREE.Mesh(new THREE.SphereGeometry(s * 0.26, 10, 8), coreMat);
  core.position.z = s * 0.95;
  g.add(core);

  // ★ 隐形拾取球：把「点中机位」的容错半径放大到机身 1.8×（标记小的时候肉眼很难点准）。
  //   opacity 0 + depthWrite false + colorWrite false = 完全不可见但参与射线检测。
  const proxyMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
  const proxy = new THREE.Mesh(new THREE.SphereGeometry(s * 1.8, 8, 6), proxyMat);
  g.add(proxy);
  g.traverse((o) => { o.renderOrder = 3; });

  const applyBlue = (st: RigMarkerState): void => {
    // 只管「前面」：视锥线框 + 前部光点，恒为「已执行色」系（深浅表示待拍/已拍/当前）
    const col = st === 'active' ? bright : front;
    frameMat.color.copy(col);
    frameMat.opacity = st === 'active' ? 0.95 : st === 'done' ? 0.66 : 0.34;
    coreMat.color.copy(st === 'active' ? new THREE.Color(0xffffff) : col);
    coreMat.opacity = st === 'idle' ? 0.4 : 1;
    g.scale.setScalar(st === 'active' ? 1.45 : 1);
  };
  /** 尾部矩形灯恢复静态蓝（不录制时不留红灯） */
  const tailBlue = (): void => {
    bodyMat.color.copy(front);
    bodyMat.opacity = 0.5;
  };
  const setState = (st: RigMarkerState): void => {
    // ★ 录制中每帧都会 setState（逐台点亮），绝不在这里碰尾灯，否则红灯会被刷回蓝
    applyBlue(st);
  };
  setState('idle');
  tailBlue();
  return {
    group: g,
    setState,
    /**
     * ★ 录制/预览闪烁：**只有尾部矩形灯**呼吸变红，前面视锥与光点保持蓝色不动
     *   （用户定调：只在摄像机尾部长方形闪烁，其他前面保持蓝色，这样好区别）。
     *   k = 0~1 呼吸系数；当前正在出帧那台常亮亮红，不再忽明忽暗。
     */
    blink(k: number, isActive: boolean): void {
      if (isActive) {
        bodyMat.color.setHex(VIZ_REC_RED_HOT);
        bodyMat.opacity = 1;
      } else {
        bodyMat.color.setHex(VIZ_REC_RED);
        bodyMat.opacity = 0.22 + 0.78 * k;
      }
    },
    /** 结束闪烁：前面回状态蓝 + 尾部灯回静态蓝 */
    restore(st: RigMarkerState): void {
      applyBlue(st);
      tailBlue();
    },
    colors: () => ({ tail: bodyMat.color.getHex(), frame: frameMat.color.getHex() }),
  };
}

/** 探测 PLY 文件头是否 3DGS 高斯属性（供 .ply 二义性判定；导出以便独立验证） */export async function isGaussianPly(url: string): Promise<boolean> {
  try {
    // 只读文件头 64KB：大 PLY 可能几百 MB，整块 arrayBuffer() 会爆内存；读完立即 cancel 响应体
    const isBlob = url.startsWith('blob:');
    const resp = await fetch(url, isBlob ? undefined : { headers: { Range: 'bytes=0-65535' } });
    if (!resp.ok && resp.status !== 206) return false;
    const reader = resp.body?.getReader();
    let buf = new Uint8Array(0);
    if (reader) {
      while (buf.length < 65536) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        const merged = new Uint8Array(buf.length + value.length);
        merged.set(buf, 0);
        merged.set(value, buf.length);
        buf = merged.length > 65536 ? merged.subarray(0, 65536) : merged;
      }
      try { await reader.cancel(); } catch { /* 已读完或不支持取消，忽略 */ }
    } else {
      buf = new Uint8Array(await resp.arrayBuffer()).subarray(0, 65536);
    }
    const text = new TextDecoder('latin1').decode(buf);
    const h = text.toLowerCase();
    return h.includes('ply') && (h.includes('scale_0') || h.includes('rot_0') || h.includes('f_dc_0') || h.includes('opacity'));
  } catch (e) {
    // ★ 不裸吞（§33）：header 拉取失败会静默走错解析管线（.ply 高斯被当网格），必须留痕
    ocSoft('viewport', 'isGaussianPly', e instanceof Error ? e : new Error(String(e)));
    return false;
  }
}

/** 由对象（网格或高斯 SplatMesh）推包围球；高斯无标准几何，用 Spark 的 getBoundingBox() 方法 */
function computeObjectBounds(obj: THREE.Object3D | SplatMesh, isGauss: boolean): ModelBounds | null {
  const finalize = (b: THREE.Box3): ModelBounds | null => {
    const size = b.getSize(new THREE.Vector3());
    const center = b.getCenter(new THREE.Vector3());
    const radius = Math.max(size.x, size.y, size.z) / 2;
    if (!isFinite(radius) || radius <= 0) return null;
    return {
      center: [center.x, center.y, center.z],
      radius,
      // ★ 自动取景参数推荐需要真实三轴形状（高瘦/扁平/等轴）；radius 仍取 max/2 保持不变
      size: [size.x, size.y, size.z],
    };
  };

  if (isGauss) {
    const m = obj as unknown as {
      getBoundingBox?: (centersOnly?: boolean) => THREE.Box3;
      boundingBox?: THREE.Box3;
      boundingSphere?: THREE.Sphere;
    };
    let box: THREE.Box3 | null = null;
    // ★ Spark SplatMesh 的包围盒是**方法** getBoundingBox(centers_only)（非属性）；centers-only 低估外沿 → 半径补 10%
    const mb = m.getBoundingBox?.(true);
    if (mb && isFinite(mb.min.x)) box = mb.clone();
    if (!box && m.boundingBox && isFinite(m.boundingBox.min.x)) box = m.boundingBox.clone();
    if (box) {
      // 局部盒套世界变换（覆盖 SPZ Y-up 翻转与用户拖拽旋转/移动后的重算）
      (obj as THREE.Object3D).updateWorldMatrix(true, false);
      box.applyMatrix4((obj as THREE.Object3D).matrixWorld);
      const fin = finalize(box);
      if (fin) return { center: fin.center, radius: fin.radius * 1.1, size: fin.size }; // centers-only 低估外沿补偿
    }
    if (m.boundingSphere && isFinite(m.boundingSphere.radius)) {
      const c = m.boundingSphere.center;
      const rad = m.boundingSphere.radius;
      return finalize(new THREE.Box3(
        new THREE.Vector3(c.x - rad, c.y - rad, c.z - rad),
        new THREE.Vector3(c.x + rad, c.y + rad, c.z + rad),
      ));
    }
    // 退化兜底：拿不到任何包围信息时不中断流程，按单位球环绕（不遮不裁，可后续手动调整）
    const c = new THREE.Vector3();
    (obj as THREE.Object3D).getWorldPosition(c);
    return { center: [c.x, c.y, c.z], radius: 1 };
  }

  return finalize(new THREE.Box3().setFromObject(obj as THREE.Object3D));
}

export const CaptureViewport = forwardRef<CaptureViewportHandle, Props>(function CaptureViewport({ options, onModelLoaded, onModelKindDetected, onMotionsDetected, onError, onTransformLost, onBoundsChanged, trainingLighting = true, loadingText, frameAspect, t }, ref) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const sceneRef = useRef<THREE.Scene | null>(null);
  /** 观察相机（第三人称）：绑定 OrbitControls，抽帧/预览期间绝不移动 */
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  /** 出帧相机：独立于观察相机，逐帧沿轨迹摆位并渲染成素材 */
  const captureCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const sparkRef = useRef<SparkRenderer | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const axisXRef = useRef<THREE.Line | null>(null); // 红 X 轴（官方 SuperSplat 同款世界坐标面板）
  const axisZRef = useRef<THREE.Line | null>(null); // 蓝 Z 轴
  const modelRef = useRef<THREE.Object3D | SplatMesh | null>(null);
  /** ★ §44 加载竞态令牌：每次 loadModel 递增；await 回来后若令牌已变，说明用户又发了新请求，丢弃旧结果防重叠 */
  const loadTokenRef = useRef(0);
  const MODEL_TAG = '__ocModel'; // 模型对象标记，便于诊断数场景里到底挂了几个
  const boundsRef = useRef<ModelBounds | null>(null);
  // ── 动态来源（4D 的时间维度）──
  /** glTF 骨骼动画混合器（只有带 animations 的 glb/gltf 才会有） */
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  /** 模型自带动画片段（gltf.animations 原样保存，索引即 clipIndex） */
  const clipsRef = useRef<THREE.AnimationClip[]>([]);
  const actionRef = useRef<THREE.AnimationAction | null>(null);
  /** 当前动态来源配置（页面保存的 4D 参数） */
  const motionRef = useRef<MotionSettings>({ source: 'static', clipIndex: 0, spinTurnsPerSec: 0, bobAmpRatio: 0, bobHz: 0.5 });
  /** 程序化的「静止基准姿态」：浮动/自转都在它之上叠加，绝不覆盖用户手工调整 */
  const motionBaseRef = useRef<{ pos: THREE.Vector3; quat: THREE.Quaternion; scale: THREE.Vector3 } | null>(null);
  /** 程序化 / 实时播放用的自有时间轴（不受 spark 队列影响） */
  const motionTimeRef = useRef(0);
  const motionLastRef = useRef(0);
  const transformModeRef = useRef<TransformMode>('none');
  const vizRef = useRef<THREE.Group | null>(null);
  /** 蓝色采集相机（可视化，不参与出帧） */
  const rigRef = useRef<THREE.Group | null>(null);
  /** 轨迹机位点缓存（用于「已拍/未拍」着色） */
  const vizPosesRef = useRef<CameraPose[]>([]);
  const vizProgressRef = useRef<THREE.Points | null>(null);
  /** 4D 阵列的机位标记（与轨迹点互斥：4D 用标记组，3DGS 用点云） */
  const rigMarkersRef = useRef<{ setState: (s: RigMarkerState) => void; blink: (k: number, active: boolean) => void; restore: (s: RigMarkerState) => void; colors: () => { tail: number; frame: number } }[]>([]);
  /** 灯光三件套（环境/主/补），强度由画质面板的「灯光」调节 */
  const ambientRef = useRef<THREE.AmbientLight | null>(null);
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const fillLightRef = useRef<THREE.DirectionalLight | null>(null);
  /** 轮廓光（三点布光第三盏）：默认 0（不启用），三点布光预设拉起 */
  const rimLightRef = useRef<THREE.DirectionalLight | null>(null);
  /** ★ §50 训练灯光：当前是否开启、原始材质参数备份（切回展示模式可还原）、PMREM 环境资源 */
  const trainingLightRef = useRef(trainingLighting);
  const origMaterialsRef = useRef<{ mat: THREE.Material; metalness?: number; roughness?: number }[]>([]);
  /** ★ §52 展示灯光资源：PMREM 环境贴图 + 地面反射平面（仅展示模式创建，卸载/关闭时释放） */
  const envRTRef = useRef<THREE.WebGLRenderTarget | null>(null);
  const groundPlaneRef = useRef<THREE.Mesh | null>(null);
  const showcaseOnRef = useRef(false);
  /** §54：当前展示光泽值，换模型后据此对新模型重施 envMapIntensity */
  const showcaseGlossRef = useRef(0.3);
  /**
   * §50/§54：训练模式切换——只管材质去镜面化/还原。
   * ★ §54：灯光强度不再在这里写死（原 1.4/1.2），统一由页面 effect 从 options.lighting 装配，
   *   否则训练模式的 ambient/key 滑杆改了不生效（假控件）。userLightRef 备份逻辑一并移除。
   */
  function syncTrainingLight(on: boolean) {
    if (trainingLightRef.current === on) return;
    trainingLightRef.current = on;
    applyTrainingMaterials(modelRef.current, origMaterialsRef.current, on);
  }
  /** 当前正在出帧的机位序号（诊断/回归用；-1 = 无） */
  const rigActiveRef = useRef(-1);
  /** 画布阵列的俯仰层数（ring=1 / dome≥2）：诊断用，验证「平面/球面切换画布真的变了」 */
  const rigTiersRef = useRef(0);
  /** 画布实际画出的分层几何圆条数：诊断用，验证「顶层也有圈」（旧实现顶层会跳过） */
  const rigRingsRef = useRef(0);
  /** 整圈已拍完（闪烁结束后据此恢复"已拍"态而不是待拍态） */
  const rigDoneRef = useRef(false);
  /** ★ 机位闪烁灯开关：录制/预览时每台相机整机呼吸闪烁（一眼看出「每台都在各自位置录」） */
  const rigBlinkRef = useRef(false);
  const rafRef = useRef<number>(0);
  const previewStopRef = useRef(false);
  /** 预览步进定时器句柄（§37 真 bug：无句柄会导致重复调用产生多条并行链 + 卸载后永久循环） */
  const previewTimerRef = useRef<number | null>(null);
  const sparkFailedRef = useRef(false);
  // ★ spark 失败自动恢复（修复「模型莫名消失」）：旧实现 spark.update 一次瞬态失败
  //   （抽帧争抢 / WebGL 抖动 / 上下文短暂丢失）就永久闩锁降级为普通渲染 —— 而普通
  //   renderer 画不出 splat 高斯模型 → 模型从此隐身但网格线还在（轨迹环仍可见），
  //   用户看来就是「改参数 / 切轨迹后模型不见了」。改为：连续 8 帧失败才降级，
  //   成功一帧立即复位；降级期间每 ~2s 自动重试一次（成功即恢复 splat 渲染）。
  const sparkFailCountRef = useRef(0);
  const sparkRetryTickRef = useRef(0);
  const modelIsGaussianRef = useRef(false);
  const renderingLockRef = useRef(false); // 帧同步锁：防 spark.update() 异步堆积耗尽累加器池（SparkViewer 同款防护）
  const sparkQueueRef = useRef<Promise<void>>(Promise.resolve()); // Spark 渲染串行队列（animate 与 captureFrame 共用）
  const captureGenerationRef = useRef(0); // 取消/新采集使迟到 GPU 任务失效，避免污染下一帧
  const suspendRef = useRef(false); // 抽帧挂起：实时渲染让位给 captureFrame
  // ★ 离屏出帧（修复「录制时屏幕被拍照闪烁遮挡」）：出帧画面画进 RT，可见 canvas 全程只画观察相机
  const captureRTRef = useRef<THREE.WebGLRenderTarget | null>(null);
  /** 出帧像素复用缓冲：SSAA 2× 时 1080p 需要 ~33MB，逐帧 new 会造成 GC 抖动 */
  const captureBufRef = useRef<Uint8Array | null>(null);
  const capture2DRef = useRef<HTMLCanvasElement | null>(null);
  // ★ 红外感应：拾取开关 + 高亮视锥组 + 机位 group 索引（点击标记 → 反查位姿画视锥）
  const irModeRef = useRef(false);
  const irGroupRef = useRef<THREE.Group | null>(null);
  const rigMarkerGroupsRef = useRef<THREE.Group[]>([]);
  // ★ 可视化设置（显示面板可调）：标记大小/轨迹点大小/呼吸闪烁/三色语义。页面注入，绘制函数读 ref。
  const vizSetRef = useRef<OcVizSettings>(loadVizSettings());
  /** Line2 粗线材质登记表：窗口 resize 时同步 resolution（否则粗线会拉伸/消失），重建可视化时清空 */
  const vizLineMatsRef = useRef<LineMaterial[]>([]);
  /**
   * ★ 环绕线构建器（统一入口）：粗细由显示面板 lineWidth 控制。
   * WebGL 的 LineBasicMaterial.lineWidth 在主流平台恒为 1px（规格如此，不是 bug），
   * 所以「真粗线」必须走 three 的 Line2/LineMaterial（屏幕像素宽）；
   * lineWidth ≤ 1.3 时退回 LineBasic 省一条着色器开销，视觉等价。
   */
  const buildVizLine = (positions: Float32Array, color: THREE.Color | number, opacity: number): THREE.Object3D => {
    const w = vizSetRef.current.lineWidth;
    if (w <= 1.3) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      return new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
    }
    const geo = new LineGeometry();
    geo.setPositions(Array.from(positions));
    const mat = new LineMaterial({ color, transparent: true, opacity, linewidth: w });
    const el = rendererRef.current?.domElement;
    mat.resolution.set(el?.clientWidth ?? 1280, el?.clientHeight ?? 720);
    vizLineMatsRef.current.push(mat);
    return new Line2(geo, mat);
  };
  // ★ 视口内部真实状态：加载中 spinner 据此渲染（不依赖页面 state 跨组件同步）
  const [modelBusy, setModelBusy] = useState(false);
  const tcRef = useRef<TransformControls | null>(null); // 旋转/移动变换手柄（官方编辑器同款）
  const tcHelperRef = useRef<THREE.Object3D | null>(null);
  const initTransformRef = useRef<{ pos: THREE.Vector3; quat: THREE.Quaternion; scale: THREE.Vector3 } | null>(null); // 加载时初始姿态（供复位）
  // 输出画幅取景框：按输出宽高比在视口内画最大内接矩形（DOM 浮层，不进帧图）
  const [guideSize, setGuideSize] = useState<{ w: number; h: number } | null>(null);

  /** ★ 红外感应：清除当前高亮视锥（点空白 / 关闭模式 / 重建阵列时调用） */
  const irIdxRef = useRef(-1);
  const clearRigFrustum = (): void => {
    const scene = sceneRef.current;
    irIdxRef.current = -1;
    if (irGroupRef.current && scene) {
      disposeVizGroup(scene, irGroupRef.current);
      irGroupRef.current = null;
    }
  };

  /**
   * ★ 红外感应：高亮第 idx 台机位的实际拍摄范围（真实焦距清晰区口径）。
   * 相机对焦在模型上 → 只有模型所在深度范围「清晰」（亮琥珀锥段 = 模型包围球进入/离开视轴深度之间），
   * 模型前后的锥段是失焦模糊区（淡琥珀、低透明度），一眼分辨「拍得到」和「拍得清楚」。
   * FOV 50° / 16:9 与默认出帧口径一致；挂独立组，出帧时隐藏不污染素材。
   */
  const showRigFrustum = (idx: number): void => {
    const scene = sceneRef.current;
    const pose = vizPosesRef.current[idx];
    if (!scene || !pose) return;
    clearRigFrustum();
    irIdxRef.current = idx; // ★ 诊断：当前红外视锥对应第几台机位（探针验证点击↔视锥一一对应）
    const irCol = vizColor(vizSetRef.current.colorIr, VIZ_IR); // 红外色可调（显示面板）
    const P = new THREE.Vector3(...pose.position);
    const dir = new THREE.Vector3(...pose.target).sub(P).normalize();
    const up0 = Math.abs(dir.y) > 0.95 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(dir, up0).normalize();
    const trueUp = new THREE.Vector3().crossVectors(right, dir).normalize();
    // 视轴与模型包围球求交 → 清晰深度范围 [nearD, farD]（对焦中心 = 模型中心在视轴上的投影）
    const b = boundsRef.current;
    const radius = Math.max(0.05, b?.radius ?? 1);
    const center = b ? new THREE.Vector3(b.center[0], b.center[1], b.center[2]) : new THREE.Vector3(...pose.target);
    const toC = center.clone().sub(P);
    const tAxis = Math.max(0.05, toC.dot(dir));
    const perp2 = Math.max(0, toC.lengthSq() - tAxis * tAxis);
    const halfChord = Math.sqrt(Math.max(0, radius * radius - perp2));
    // 包围球整体在视轴侧面时退化为极小段：退回 ±30% 半径，保证仍有可读的清晰区
    const nearD = halfChord > radius * 0.05 ? Math.max(0.02, tAxis - halfChord) : Math.max(0.02, tAxis - radius * 0.3);
    const farD = halfChord > radius * 0.05 ? tAxis + halfChord : tAxis + radius * 0.3;
    const blurNear = Math.max(0.01, nearD - radius * 0.8); // 近端失焦模糊区
    const blurFar = farD + radius * 1.5; // 远端失焦模糊区（模型之后打到远处）

    /** 距相机 d 处的成像矩形四角（FOV/画幅恒定 → 矩形随距离线性放大） */
    const rectAt = (d: number): THREE.Vector3[] => {
      const c = P.clone().add(dir.clone().multiplyScalar(d));
      const halfH = Math.tan((IR_FOV * Math.PI) / 360) * d;
      const halfW = halfH * IR_ASPECT;
      return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
        c.clone()
          .add(right.clone().multiplyScalar(sx * halfW))
          .add(trueUp.clone().multiplyScalar(sy * halfH)));
    };
    const nearC = rectAt(nearD);
    const farC = rectAt(farD);
    const bFarC = rectAt(blurFar);
    const bNearC = rectAt(blurNear);
    const group = new THREE.Group();

    // ① 清晰区（亮）：4 条视线到清晰区近框 + 近/远两个成像框 + 侧棱
    const sharp: number[] = [];
    for (let i = 0; i < 4; i++) {
      const n = nearC[i];
      const f = farC[i];
      sharp.push(P.x, P.y, P.z, n.x, n.y, n.z);
      sharp.push(n.x, n.y, n.z, f.x, f.y, f.z);
    }
    for (const quad of [nearC, farC]) {
      for (let i = 0; i < 4; i++) {
        const a = quad[i];
        const c = quad[(i + 1) % 4];
        sharp.push(a.x, a.y, a.z, c.x, c.y, c.z);
      }
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(sharp, 3));
    group.add(new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ color: irCol, transparent: true, opacity: 0.9 })));

    // ② 清晰区侧面（亮，4 个四边形）：模型所在深度带真正「被拍到」的体感
    const sharpTri: number[] = [];
    for (let i = 0; i < 4; i++) {
      const n1 = nearC[i];
      const n2 = nearC[(i + 1) % 4];
      const f1 = farC[i];
      const f2 = farC[(i + 1) % 4];
      sharpTri.push(n1.x, n1.y, n1.z, n2.x, n2.y, n2.z, f2.x, f2.y, f2.z);
      sharpTri.push(n1.x, n1.y, n1.z, f2.x, f2.y, f2.z, f1.x, f1.y, f1.z);
    }
    const stg = new THREE.BufferGeometry();
    stg.setAttribute('position', new THREE.Float32BufferAttribute(sharpTri, 3));
    group.add(new THREE.Mesh(stg, new THREE.MeshBasicMaterial({
      color: irCol, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false,
    })));

    // ③ 模糊区（淡）：模型前后的锥段继续延伸但明显降透明度 —— 「拍得到但拍不清」
    const faint: number[] = [];
    for (let i = 0; i < 4; i++) {
      const n = bNearC[i];
      const s = nearC[i];
      const f = farC[i];
      const x = bFarC[i];
      faint.push(P.x, P.y, P.z, n.x, n.y, n.z); // 相机 → 近模糊框
      faint.push(n.x, n.y, n.z, s.x, s.y, s.z); // 近模糊框 → 清晰近框
      faint.push(f.x, f.y, f.z, x.x, x.y, x.z); // 清晰远框 → 远模糊框
      faint.push(P.x, P.y, P.z, x.x, x.y, x.z); // 相机 → 远模糊框（模糊区外缘视线）
    }
    for (const quad of [bNearC, bFarC]) {
      for (let i = 0; i < 4; i++) {
        const a = quad[i];
        const c = quad[(i + 1) % 4];
        faint.push(a.x, a.y, a.z, c.x, c.y, c.z);
      }
    }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(faint, 3));
    group.add(new THREE.LineSegments(fg, new THREE.LineBasicMaterial({ color: irCol, transparent: true, opacity: 0.22 })));
    const blurTri: number[] = [];
    for (let i = 0; i < 4; i++) {
      const a = bFarC[i];
      const c = bFarC[(i + 1) % 4];
      blurTri.push(P.x, P.y, P.z, a.x, a.y, a.z, c.x, c.y, c.z);
    }
    const btg = new THREE.BufferGeometry();
    btg.setAttribute('position', new THREE.Float32BufferAttribute(blurTri, 3));
    group.add(new THREE.Mesh(btg, new THREE.MeshBasicMaterial({
      color: irCol, transparent: true, opacity: 0.045, side: THREE.DoubleSide, depthWrite: false,
    })));

    // ④ 选中机位的高亮圈：红外色线框球套在标记外，一眼锁定「正在检视哪一台」
    //    尺寸随 markerScale 同步放大（标记放大后旧圈会小于标记，套不住）
    const ring = new THREE.Mesh(
      new THREE.SphereGeometry(Math.max(0.05, (boundsRef.current?.radius ?? 1) * 0.06) * vizSetRef.current.markerScale, 12, 10),
      new THREE.MeshBasicMaterial({ color: irCol, transparent: true, opacity: 0.55, wireframe: true, depthWrite: false }),
    );
    ring.position.copy(P);
    group.add(ring);
    group.traverse((o) => { o.renderOrder = 4; });
    irGroupRef.current = group;
    scene.add(group);
  };

  // —— 初始化场景（仅一次）——
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 500;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(options.background || BG_DEFAULT);
    sceneRef.current = scene;

    // 第三人称观察相机：用户可自由 Orbit，模型始终居中不动
    const camera = new THREE.PerspectiveCamera(50, width / height, 0.01, 5000);
    camera.position.set(0, 1.2, 4);
    camera.up.set(0, 1, 0);
    cameraRef.current = camera;

    // 出帧相机：只在 captureFrame 里被摆位/改分辨率，与观察相机完全解耦
    const captureCam = new THREE.PerspectiveCamera(50, width / height, 0.01, 5000);
    captureCam.up.set(0, 1, 0);
    captureCameraRef.current = captureCam;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true, // 支持「透明背景帧」（masks 抠图前提）；常规 scene.background 为纯色时仍不透明
      preserveDrawingBuffer: true, // 关键：保证 toDataURL/toBlob 捕获正确
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    rendererRef.current = renderer;

    // ★ 灯光三件套（可调）：环境光 + 主光 + 补光。强度由 options.lighting 控制，
    //   默认 0.7/1.1/0.4 —— 深色模型在纯黑背景下确实偏暗（用户实测反馈），
    //   「画质」面板提供 0~2 滑杆与暗/标准/明亮三档预设。
    const ambient = new THREE.AmbientLight(0xffffff, 0.7);
    ambientRef.current = ambient;
    scene.add(ambient);
    const dir = new THREE.DirectionalLight(0xffffff, 1.1);
    dir.position.set(5, 8, 5);
    keyLightRef.current = dir;
    scene.add(dir);
    const fill = new THREE.DirectionalLight(0xaabbff, 0.4);
    fill.position.set(-4, -2, -4);
    fillLightRef.current = fill;
    scene.add(fill);
    // ★ 轮廓光（rim）：从模型背后勾边——影视三点布光的第三盏灯，
    //   把主体从背景里"剥"出来，深色模型在黑底上的轮廓清晰度靠它。
    const rim = new THREE.DirectionalLight(0xdfe8ff, 0);
    rim.position.set(-3, 5, -6);
    rimLightRef.current = rim;
    scene.add(rim);
    // ★ §54：灯光强度由页面 effect 从 options.lighting 统一装配（含训练柔光），
    //   此处不再写死 1.4/1.2——否则与面板真源冲突、滑杆失效。

    // 世界坐标面板（借鉴官方 SuperSplat 编辑器观感）：暗色中性灰细网格 + 红 X 轴 / 蓝 Z 轴贯穿原点
    const grid = new THREE.GridHelper(40, 40, 0x3d434c, 0x282d34);
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.85;
    gridRef.current = grid;
    scene.add(grid);
    const mkAxisLine = (a: 'x' | 'z', color: number): THREE.Line => {
      const pts = a === 'x'
        ? [new THREE.Vector3(-20, 0, 0), new THREE.Vector3(20, 0, 0)]
        : [new THREE.Vector3(0, 0, -20), new THREE.Vector3(0, 0, 20)];
      const g = new THREE.BufferGeometry().setFromPoints(pts);
      const line = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 }));
      line.renderOrder = 1;
      return line;
    };
    axisXRef.current = mkAxisLine('x', 0xe23a3a);
    axisZRef.current = mkAxisLine('z', 0x2f6bff);
    scene.add(axisXRef.current, axisZRef.current);

    const spark = new SparkRenderer({ renderer });
    sparkRef.current = spark;
    scene.add(spark);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minDistance = 0.2;
    controls.maxDistance = 200;
    controlsRef.current = controls;

    // 旋转/移动变换手柄（官方编辑器同款）：拖拽时与 OrbitControls 互斥；松手重算包围球
    const tc = new TransformControls(camera, renderer.domElement);
    tc.setSize(0.85);
    tc.addEventListener('dragging-changed', (e) => {
      const dragging = (e as unknown as { value: boolean }).value;
      controls.enabled = !dragging;
      if (!dragging) {
        recomputeBounds();
        captureMotionBase(); // 用户手调后的姿态成为程序化运动的新基准
        onBoundsChanged?.();
      }
    });
    // ★ 缩放等比例约束（用户反馈：自由缩放容易拖乱比例）。
    //   Shift = 锁等比，是设计/3D 工具最通行惯例（PS/Figma/Blender）；松开 Shift 恢复单轴自由缩放。
    //   实现：按下时记起始 scale + 拖拽轴，拖拽中按该轴变化比对三轴同步，防止 XY 手柄单独拉扁。
    let shiftDown = false;
    let scaleStart: THREE.Vector3 | null = null;
    let scaleAxis = '';
    const onKeyShift = (e: KeyboardEvent) => { if (e.key === 'Shift') shiftDown = e.type === 'keydown'; };
    window.addEventListener('keydown', onKeyShift);
    window.addEventListener('keyup', onKeyShift);
    tc.addEventListener('mouseDown', () => {
      if (tc.mode === 'scale' && tc.object) {
        scaleStart = tc.object.scale.clone();
        scaleAxis = tc.axis || '';
      }
    });
    tc.addEventListener('mouseUp', () => { scaleStart = null; scaleAxis = ''; });
    tc.addEventListener('objectChange', () => {
      if (tc.mode !== 'scale' || !shiftDown || !scaleStart || !tc.object) return;
      const o = tc.object;
      const s = o.scale;
      // 变化比取自被拖拽的轴（含平面手柄 XY/XZ/YZ 时的主轴）；轴信息缺失则不干预
      let ratio = NaN;
      if (scaleAxis.includes('X')) ratio = s.x / scaleStart.x;
      else if (scaleAxis.includes('Y')) ratio = s.y / scaleStart.y;
      else if (scaleAxis.includes('Z')) ratio = s.z / scaleStart.z;
      if (Number.isFinite(ratio)) s.set(scaleStart.x * ratio, scaleStart.y * ratio, scaleStart.z * ratio);
    });
    const tcHelper = typeof (tc as unknown as { getHelper?: () => THREE.Object3D }).getHelper === 'function'
      ? (tc as unknown as { getHelper: () => THREE.Object3D }).getHelper()
      : (tc as unknown as THREE.Object3D);
    tcHelper.visible = false;
    tcHelper.traverse((o) => { o.renderOrder = 999; });
    scene.add(tcHelper);
    tcRef.current = tc;
    tcHelperRef.current = tcHelper;
    (window as unknown as { __ocTc?: TransformControls }).__ocTc = tc; // 探针/诊断：变换手柄句柄（仅调试）

    const animate = () => {
      rafRef.current = requestAnimationFrame(animate);
      // ★ 4D 机位录制灯：录制/预览中每台相机的**尾部矩形**按各自相位呼吸变红，
      //   前面视锥线框与光点恒蓝；当前正在出帧那台尾灯常亮亮红。
      if (rigBlinkRef.current && vizSetRef.current.blinkOn && rigMarkersRef.current.length > 0) {
        const now = performance.now() / 1000;
        rigMarkersRef.current.forEach((m, i) => {
          m.blink(0.5 + 0.5 * Math.sin(now * 2.8 + i * 0.9), i === rigActiveRef.current);
        });
      }
      // ★ 录制中：animate 让出 spark 串行队列给 captureFrame（每帧末由 captureFrame 重绘观察相机），
      //   但仍执行 controls.update() → 第三人称观察镜头在录制期间可以正常拖拽 / 缩放。
      if (suspendRef.current) {
        controls.update();
        return;
      }
      const cam = cameraRef.current;
      const r = rendererRef.current;
      const sc = sceneRef.current;
      if (!cam || !r || !sc) return;
      controls.update();
      // ★ 动态来源实时预览：不抽帧时让用户直接看到「时间在走」（骨骼动画 / 程序化）。
      //   只读 refs，不依赖 state，挂在首帧闭包里也不会读到过期值。
      syncLiveMotion();
      if (modelIsGaussianRef.current && sparkRef.current && !sparkFailedRef.current && !renderingLockRef.current) {
        // 帧同步锁 + 串行队列：前一次 spark.update 未完成则本帧走普通渲染（对齐项目 SparkViewer 同款防护）
        renderingLockRef.current = true;
        sparkQueueRef.current = sparkQueueRef.current
          .then(() => {
            const sp = sparkRef.current!;
            return sp.update({ scene: sc, camera: cam }).then(() => sp.render(sc, cam));
          })
          // ★ 成功一帧即复位：瞬态失败（抽帧争抢等）下一帧自动重试，不再永久隐身模型
          .then(() => { sparkFailCountRef.current = 0; sparkFailedRef.current = false; })
          .catch((e) => {
            sparkFailCountRef.current += 1;
            // 连续 8 帧真失败才降级（隔离瞬态抖动）；降级也要留痕
            if (sparkFailCountRef.current >= 8 && !sparkFailedRef.current) {
              sparkFailedRef.current = true;
              ocSoft('viewport', 'spark 连续多帧失败（临时降级普通渲染，将自动重试恢复）', e);
            }
          })
          .finally(() => { renderingLockRef.current = false; });
      } else if (modelIsGaussianRef.current && sparkRef.current && sparkFailedRef.current && !renderingLockRef.current) {
        // ★ 降级期间每 ~2s（120 帧）静默重试一次：成功即自动恢复 splat 渲染（上下文恢复 / 瞬态故障自愈）
        sparkRetryTickRef.current += 1;
        if (sparkRetryTickRef.current >= 120) {
          sparkRetryTickRef.current = 0;
          renderingLockRef.current = true;
          sparkQueueRef.current = sparkQueueRef.current
            .then(() => {
              const sp = sparkRef.current!;
              return sp.update({ scene: sc, camera: cam }).then(() => sp.render(sc, cam));
            })
            .then(() => { sparkFailedRef.current = false; sparkFailCountRef.current = 0; })
            .catch(() => { /* 重试失败保持降级，不刷日志 */ })
            .finally(() => { renderingLockRef.current = false; });
        } else {
          r.render(sc, cam);
        }
      } else {
        r.render(sc, cam);
      }
    };
    animate();

    const ro = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (cameraRef.current && rendererRef.current && w > 0 && h > 0) {
        cameraRef.current.aspect = w / h;
        cameraRef.current.updateProjectionMatrix();
        rendererRef.current.setSize(w, h);
        // ★ Line2 粗线材质按屏幕像素取宽：尺寸变了必须同步 resolution，否则粗线错位/消失
        for (const m of vizLineMatsRef.current) m.resolution.set(w, h);
      }
    });
    ro.observe(container);

    // ★ 红外感应拾取：IR 开启时点击机位标记 → 高亮该机位的拍摄视锥；点空白取消。
    //   「按下/抬起位移 <6px」视为点击（拖拽旋转视角不触发），与 OrbitControls 互不打扰。
    const raycaster = new THREE.Raycaster();
    let irDownX = 0;
    let irDownY = 0;
    const onIrPointerDown = (e: PointerEvent) => { irDownX = e.clientX; irDownY = e.clientY; };
    const onIrPointerUp = (e: PointerEvent) => {
      if (!irModeRef.current) return;
      if (Math.hypot(e.clientX - irDownX, e.clientY - irDownY) > 6) return;
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      // ★ 阈值钳制：three 默认 Line/Points 射线阈值 = 1 世界单位，在这个尺度的场景里
      //   等于把所有标记的线都变成 1 单位粗的可点区 → 点上层命中下层（牛头不对马嘴）。
      //   标记拾取只靠 Mesh（机身/光点/隐形球），线与点不参与。
      raycaster.params.Line.threshold = 0.001;
      raycaster.params.Points.threshold = 0.001;
      const targets = rigMarkerGroupsRef.current;
      if (targets.length === 0) return;
      const hits = raycaster.intersectObjects(targets, true);
      let obj: THREE.Object3D | null = hits.length > 0 ? hits[0].object : null;
      while (obj && !targets.includes(obj as THREE.Group)) obj = obj.parent;
      const idx = obj ? targets.indexOf(obj as THREE.Group) : -1;
      if (idx >= 0) showRigFrustum(idx);
      else clearRigFrustum();
    };
    renderer.domElement.addEventListener('pointerdown', onIrPointerDown);
    renderer.domElement.addEventListener('pointerup', onIrPointerUp);

    return () => {
      cancelAnimationFrame(rafRef.current);
      // ★ §37 真 bug：卸载时必须停掉预览链 + 释放离屏 RT，否则卸载后 step 永久循环、显存泄漏
      previewStopRef.current = true;
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      captureRTRef.current?.dispose();
      captureRTRef.current = null;
      captureBufRef.current = null;
      // ★ §52：展示灯光资源释放（envMap PMREM + 地面平面）
      envRTRef.current?.dispose(); envRTRef.current = null;
      if (groundPlaneRef.current) { groundPlaneRef.current.geometry.dispose(); (groundPlaneRef.current.material as THREE.Material).dispose(); groundPlaneRef.current = null; }
      vizLineMatsRef.current.length = 0;
      disposeVizGroup(scene, vizRef.current);
      disposeVizGroup(scene, irGroupRef.current);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onIrPointerDown);
      renderer.domElement.removeEventListener('pointerup', onIrPointerUp);
      tcRef.current?.detach();
      tcRef.current?.dispose();
      (window as unknown as { __ocTc?: TransformControls | null }).__ocTc = null;
      window.removeEventListener('keydown', onKeyShift);
      window.removeEventListener('keyup', onKeyShift);
      controls.dispose();
      // ★ §46：与换模型路径统一走 disposeModelObject（mesh 的 geometry/material/纹理也释放，不再只 dispose?.()）
      if (modelRef.current) disposeModelObject(modelRef.current);
      modelRef.current = null;
      sparkRef.current = null;
      renderer.dispose();
      scene.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !frameAspect) return;
    const compute = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (w <= 0 || h <= 0) return;
      let fw = w, fh = w / frameAspect;
      if (fh > h) { fh = h; fw = h * frameAspect; }
      setGuideSize({ w: Math.round(fw), h: Math.round(fh) });
    };
    compute();
    const roGuide = new ResizeObserver(compute);
    roGuide.observe(el);
    return () => roGuide.disconnect();
  }, [frameAspect]);

  useEffect(() => {
    if (sceneRef.current) sceneRef.current.background = new THREE.Color(options.background || BG_DEFAULT);
  }, [options.background]);

  // ★ §50：外部（页面 localStorage）传入的训练灯光开关变化时同步到视口（共用 syncTrainingLight）
  useEffect(() => { syncTrainingLight(trainingLighting); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [trainingLighting]);

  /** 把蓝色采集相机摆到某个机位（第三人称：只动它，不动观察相机） */
  function moveRigTo(pose?: CameraPose): void {
    const rig = rigRef.current;
    if (!rig) return;
    if (!pose) { rig.visible = false; return; }
    rig.visible = true;
    rig.position.set(...pose.position);
    rig.lookAt(new THREE.Vector3(...pose.target)); // 普通 Object3D 的 +Z 指向目标
  }

  /** 4D：把第 index 台机位标成「正在出帧」，已过的那几台标成「已拍」 */
  function applyRigActive(index: number): void {
    rigActiveRef.current = index;
    rigMarkersRef.current.forEach((m, i) => {
      m.setState(i === index ? 'active' : i < index ? 'done' : 'idle');
    });
  }

  /** 世界点 → 观察相机的归一化屏幕坐标（0~1）。用于录制冻结画面上的蓝色执行层 */
  function projectToScreen(p: [number, number, number]): { x: number; y: number; visible: boolean } {
    const cam = cameraRef.current;
    if (!cam) return { x: 0.5, y: 0.5, visible: false };
    cam.updateMatrixWorld();
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    const v = new THREE.Vector3(...p).project(cam);
    return { x: (v.x + 1) / 2, y: (1 - v.y) / 2, visible: v.z > -1 && v.z < 1 };
  }

  /** 由当前模型对象重算包围球（拖拽移动/旋转后轨迹中心必须跟随，否则环绕拍偏） */
  function recomputeBounds(): void {
    const m = modelRef.current;
    if (!m) return;
    const b = computeObjectBounds(m, modelIsGaussianRef.current);
    if (!b) return;
    boundsRef.current = b;
    const controls = controlsRef.current;
    if (controls) controls.target.set(b.center[0], b.center[1], b.center[2]);
  }

  function fitCamera(): void {
    const cam = cameraRef.current;
    const controls = controlsRef.current;
    const b = boundsRef.current;
    if (!cam || !controls || !b) return;
    const [cx, cy, cz] = b.center;
    // ★ 第三人称总览距离：观察相机必须退到「轨迹球半径的约 2.5 倍」之外，
    //   才能把整圈黄色轨迹环 + 绕行的蓝色采集相机完整收进画面（旧值 1.18 与抽帧距离几乎相同，
    //   机位点会投影到视口外，看起来就像模型自己在转 —— 正是用户要求纠正的观感）。
    // ★ 用观察相机自身的 aspect（容器画幅），而不是输出画幅：出帧相机已独立，两者不再耦合。
    const d = captureDistance(b, cam.fov, cam.aspect, 2.9);
    // 轻微俯视增强球面层次；轴心严格取模型中心，保证轨迹球居中
    cam.position.set(cx, cy + b.radius * 0.35, cz + d);
    cam.lookAt(cx, cy, cz);
    cam.updateProjectionMatrix();
    controls.target.set(cx, cy, cz);
    controls.update();
  }

  // ── 动态来源（4D 时间维度）──

  /** 记录「静止基准姿态」：程序化的自转/浮动都在它之上叠加，不会吃掉用户手工调整 */
  function captureMotionBase(): void {
    const m = modelRef.current;
    if (!m) return;
    motionBaseRef.current = { pos: m.position.clone(), quat: m.quaternion.clone(), scale: m.scale.clone() };
  }

  function restoreBaseTransform(): void {
    const m = modelRef.current;
    const base = motionBaseRef.current;
    if (!m || !base) return;
    m.position.copy(base.pos);
    m.quaternion.copy(base.quat);
    m.scale.copy(base.scale);
    m.updateMatrixWorld(true);
  }

  /** 程序化运动在 t 秒的根节点变换（纯公式，4D 出帧与实时预览共用同一套） */
  function applyProceduralAt(t: number): void {
    const m = modelRef.current;
    const base = motionBaseRef.current;
    if (!m || !base) return;
    const cfg = motionRef.current;
    const { spinRad, bobY } = proceduralAt(t, cfg, boundsRef.current?.radius ?? 1);
    m.position.set(base.pos.x, base.pos.y + bobY, base.pos.z);
    m.quaternion.copy(base.quat);
    if (spinRad) m.quaternion.multiply(SPIN_Q.setFromAxisAngle(Y_AXIS, spinRad));
    m.updateMatrixWorld(true);
  }

  /** 实时预览：骨骼动画按帧推进 mixer；程序化按自有时间轴摆位（拖拽手柄时让位给用户） */
  function syncLiveMotion(): void {
    const cfg = motionRef.current;
    if (cfg.source === 'static') return;
    const now = performance.now();
    if (!motionLastRef.current) motionLastRef.current = now;
    // 上限 100ms：切标签页/暂停回来后不让动画一次跳过好几秒
    const dt = Math.min(0.1, (now - motionLastRef.current) / 1000);
    motionLastRef.current = now;
    if (cfg.source === 'skeletal') {
      mixerRef.current?.update(dt);
      return;
    }
    if (transformModeRef.current !== 'none') return;
    motionTimeRef.current += dt;
    applyProceduralAt(motionTimeRef.current);
  }

  useImperativeHandle(ref, () => ({
    async loadModel(url: string, kind?: ModelKind, sourceName?: string) {
      const scene = sceneRef.current;
      const spark = sparkRef.current;
      if (!scene || !spark) return false;
      // ★ §44 竞态令牌：并发换模型时，旧请求 await 回来后令牌已变 → 丢弃它，防止多个模型叠加重叠
      const token = ++loadTokenRef.current;
      setModelBusy(true);
      /** ★ §46：try 外持有本次加载对象引用——computeObjectBounds 抛错时 catch 要 dispose 它，防止坏模型残留 */
      let pendingLoaded: THREE.Object3D | SplatMesh | null = null;
      try {
        if (modelRef.current) {
          // ★ §37 真 bug：换模型必须先 detach 变换手柄，否则 tc.object 仍指向即将 dispose 的
          //   旧对象 → 拖「幽灵手柄」操作的不是当前模型，而 recomputeBounds 却在为新模型重算。
          tcRef.current?.detach();
          // ★ 换模型必须先停掉旧 mixer：否则旧动画继续驱动已移除对象的骨骼（报错 + 内存泄漏）
          mixerRef.current?.stopAllAction();
          mixerRef.current = null;
          actionRef.current = null;
          clipsRef.current = [];
          // ★ §45：splat 挂 spark 下、mesh 挂 scene 下，统一用 disposeModelObject 释放 + 摘除（含 geometry/material/纹理）
          disposeModelObject(modelRef.current);
          modelRef.current = null;
        }
        // ★ 类型判定（修复：.ply 二义性 + blob: URL 无扩展名 → 旧探测只在 kind===undefined 时才跑，等于死代码）
        // .ply 既可为网格点云也可为 3DGS 高斯（含 scale_0/f_dc_0 等属性），必须读文件头判定，
        // 否则用户选「网格」加载高斯 PLY 会走 PLYLoader → 空几何/报错，模型一片空白。
        const hint = (sourceName || url).toLowerCase();
        const knownMesh = /\.(glb|gltf|obj)(\?|#|$)/i.test(hint);
        const knownSplat = /\.(spz|splat)(\?|#|$)/i.test(hint);
        let isGauss = kind === 'gaussian';
        // ★ 扩展名是硬证据，优先于用户可能选错的类型（也优先于会话快照里的旧 kind）：
        //   .spz 被标成 mesh 会掉进 PLYLoader → 「解析为空」报错；.glb 被标成 gaussian 会喂给 SplatMesh 失败。
        if (knownSplat) isGauss = true;
        else if (knownMesh) isGauss = false;
        else if (!isGauss && await isGaussianPly(url)) isGauss = true; // .ply 二义性：读文件头判定
        // §44：涉文件头读取的 await 后检查令牌，过期就别再往下加载
        if (token !== loadTokenRef.current) return false;
        const isMesh = !isGauss;

        modelIsGaussianRef.current = isGauss;
        // ★ 新模型 = 新的 spark 会话：清掉旧失败闩锁（旧模型把 spark 搞挂不代表新模型也不行）
        sparkFailedRef.current = false;
        sparkFailCountRef.current = 0;
        sparkRetryTickRef.current = 0;
        onModelKindDetected?.(isGauss ? 'gaussian' : 'mesh');

        let loaded: THREE.Object3D | SplatMesh;
        /** glTF 自带的动画片段（骨骼动画 / 节点动画都在这里；.obj/.ply/.spz 恒为空） */
        let loadedClips: THREE.AnimationClip[] = [];
        if (isGauss) {
          const splat = new SplatMesh({ url });
          await splat.initialized;
          if (/\.(spz)(\?|#|$)/i.test(hint)) splat.quaternion.set(1, 0, 0, 0); // SPZ Y-up 翻转（SparkViewer 已验证范式）
          spark.add(splat);
          loaded = splat;
          pendingLoaded = splat; // §46：尽早登记，后续任何抛错 catch 都能释放
        } else if (isMesh) {
          let obj: THREE.Object3D;
          if (/\.(glb|gltf)(\?|#|$)/i.test(hint)) {
            const gltf = await new GLTFLoader().loadAsync(url);
            obj = gltf.scene;
            loadedClips = gltf.animations ?? [];
          } else if (/\.(obj)(\?|#|$)/i.test(hint)) {
            obj = await new OBJLoader().loadAsync(url);
          } else {
            const geo = await new PLYLoader().loadAsync(url);
            if (!geo.attributes.position || geo.attributes.position.count === 0) {
              // 关键：PLYLoader 对 .spz/.splat 等非 PLY 数据会静默返回空几何（不抛错）→ 必须显式报错，否则出现"空壳模型"
              throw new Error(t?.('msg.plyEmpty') ?? 'PLY parse returned empty geometry');
            }
            geo.computeVertexNormals();
            obj = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x9aa7b5, metalness: 0.1, roughness: 0.8, side: THREE.DoubleSide }));
          }
          scene.add(obj);
          loaded = obj;
          pendingLoaded = obj; // §46：尽早登记
        } else {
          throw new Error(t?.('msg.unsupported') ?? 'Unsupported model type');
        }
        // ★ §44 竞态核心检查：await 加载期间用户又换了模型 → 本结果已过期。
        //   此时对象可能已 add 到场景（1142/1152），必须彻底 dispose + 摘除，绝不残留 → 杜绝重叠 + 显存泄漏。
        if (token !== loadTokenRef.current) {
          disposeModelObject(loaded);
          return false;
        }
        // 打标记：诊断用（getModelCount 数场景里 __ocModel 对象数，正常 0/1）
        (loaded as THREE.Object3D).userData[MODEL_TAG] = true;
        modelRef.current = loaded;
        // ★ §50：训练灯光开启时对网格模型做"去镜面化"（高斯/点云无 PBR 材质，跳过）
        origMaterialsRef.current = [];
        if (isMesh && trainingLightRef.current) applyTrainingMaterials(loaded, origMaterialsRef.current, true);
        // ★ §54：展示模式开着时换模型，新模型材质默认 envMapIntensity=1，需按当前 gloss 重施，
        //   否则光泽滑杆对新模型失效（scene.environment 仍在但强度不对）。
        if (isMesh && showcaseOnRef.current) applyEnvIntensity(loaded, 0.6 + showcaseGlossRef.current);
        // ★ §37：换模型前 detach 了手柄，这里若为变换模式必须重 attach 到新模型，
        //   否则手柄消失（用户得手动切一次模式才回来）。内联 setTransformMode 的非 none 分支
        //   （setTransformMode 是命令句柄方法，非局部函数，此处无法直接调用）。
        if (transformModeRef.current !== 'none' && tcRef.current) {
          tcRef.current.attach(loaded as THREE.Object3D);
          const m = transformModeRef.current;
          tcRef.current.setMode(m === 'rotate' ? 'rotate' : m === 'scale' ? 'scale' : 'translate');
          if (tcHelperRef.current) tcHelperRef.current.visible = true;
        }
        // 记录加载时初始姿态（供「复位」一键纠正倒立/误拖）
        initTransformRef.current = {
          pos: loaded.position.clone(),
          quat: loaded.quaternion.clone(),
          scale: loaded.scale.clone(),
        };
        // ★ 动态来源接线：把 glTF 的 animations 交给 AnimationMixer（4D 逐时刻出帧的基础）
        clipsRef.current = loadedClips;
        if (loadedClips.length > 0) mixerRef.current = new THREE.AnimationMixer(loaded);
        motionTimeRef.current = 0;
        motionLastRef.current = 0;
        captureMotionBase();
        onMotionsDetected?.(loadedClips.map((c, i) => ({
          index: i,
          name: c.name || `clip_${i}`,
          durationSec: Number.isFinite(c.duration) ? c.duration : 0,
        })));

        const b = computeObjectBounds(loaded, isGauss);
        if (!b) throw new Error(t?.('msg.badBounds') ?? 'Cannot resolve model bounds');
        boundsRef.current = b;
        if (controlsRef.current) controlsRef.current.target.set(b.center[0], b.center[1], b.center[2]);
        fitCamera();
        setModelBusy(false);
        onModelLoaded?.();
        return true; // §45：本请求确实挂载成功（供调用方替代 hasModel 判定）
      } catch (e) {
        // ★ §44：过期请求（用户已换别的模型）抛错就静默忽略，别清状态/报错干扰新请求
        if (token !== loadTokenRef.current) return false;
        // ★ §46 真 bug：computeObjectBounds 抛错时 modelRef 已指向坏对象（1189），
        //   必须 dispose + 置 null，否则 hasModel()=true 而 getBounds()=null，坏模型残留场景。
        if (pendingLoaded) {
          disposeModelObject(pendingLoaded);
          pendingLoaded = null;
        }
        if (modelRef.current) { modelRef.current = null; }
        // ★ §39 真 bug：新模型加载失败时旧模型已在 1084-1093 被 dispose，但 boundsRef 仍指向旧包围球
        //   → hasModel()=false 却 getBounds() 有值，视口内部状态不自洽。显式清空 + 清可视化引用。
        boundsRef.current = null;
        vizPosesRef.current = [];
        rigMarkersRef.current = [];
        rigMarkerGroupsRef.current = [];
        clearRigFrustum();
        // ★ §46：变换工具目标已丢失 → 视口侧收起手柄 + 通知页面复位按钮 state（防幽灵手柄/反向点击）
        if (transformModeRef.current !== 'none') {
          tcRef.current?.detach();
          if (tcHelperRef.current) tcHelperRef.current.visible = false;
          transformModeRef.current = 'none';
          onTransformLost?.();
        }
        setModelBusy(false);
        onError?.(e instanceof Error ? e.message : String(e));
        return false;
      }
    },
    hasModel: () => !!modelRef.current,
    getModelCount: () => {
      // 数 scene 与 spark 两棵子树里带 __ocModel 标记的对象（mesh 挂 scene，splat 挂 spark）
      let n = 0;
      const walk = (root: THREE.Object3D) => root.traverse((o) => { if (o.userData?.[MODEL_TAG]) n++; });
      if (sceneRef.current) walk(sceneRef.current);
      return n;
    },
    getBounds: () => boundsRef.current,
    fitCamera,
    setMotion(m: MotionSettings) {
      motionRef.current = m;
      motionTimeRef.current = 0;
      motionLastRef.current = 0;
      const mixer = mixerRef.current;
      const clips = clipsRef.current;
      if (mixer) {
        mixer.stopAllAction();
        actionRef.current = null;
      }
      if (m.source === 'skeletal' && mixer && clips.length > 0) {
        const idx = Math.min(Math.max(0, m.clipIndex), clips.length - 1);
        const action = mixer.clipAction(clips[idx]);
        action.reset();
        action.setLoop(THREE.LoopRepeat, Infinity);
        action.play();
        actionRef.current = action;
        mixer.setTime(0);
      } else if (m.source === 'procedural') {
        applyProceduralAt(0);
      } else {
        restoreBaseTransform();
      }
    },
    seekMotion(tSec: number) {
      const cfg = motionRef.current;
      const m = modelRef.current;
      if (!m) return;
      if (cfg.source === 'skeletal') {
        const mixer = mixerRef.current;
        const action = actionRef.current;
        if (mixer && action) {
          const dur = action.getClip().duration;
          // ★ 时间轴长于 clip 时**钳制在末姿态**，不取模循环：
          //   tSec % dur 会在循环边界让模型从末帧瞬间跳回首帧（用户实测"录制 4D 模型跳动"），
          //   那种硬切写进素材就是无法解释的瞬移。播完保持末姿态是诚实且可复现的行为。
          //   ★ §60 真 bug：action 是 LoopRepeat，mixer.setTime(dur) 会被 _updateTime 取模回 0（首帧），
          //     与"保持末姿态"注释相反——4D 时间轴长于 clip 时后半段全拍成首帧。
          //     修法：钳制目标取 dur 前一个极小步（1e-4s），避开取模边界，落在末帧姿态。
          if (dur > 0) {
            const t = Math.min(Math.max(tSec, 0), dur - 1e-4);
            mixer.setTime(Math.max(0, t));
          } else {
            mixer.setTime(tSec);
          }
        }
      } else if (cfg.source === 'procedural') {
        applyProceduralAt(tSec);
      }
      m.updateMatrixWorld(true);
    },
    resetMotion() {
      motionTimeRef.current = 0;
      motionLastRef.current = 0;
      const mixer = mixerRef.current;
      if (mixer) mixer.setTime(0);
      restoreBaseTransform();
    },
    setTransformMode(mode: TransformMode) {
      transformModeRef.current = mode;
      const tc = tcRef.current;
      const m = modelRef.current;
      if (!tc) return;
      if (mode === 'none' || !m) {
        tc.detach();
        if (tcHelperRef.current) tcHelperRef.current.visible = false;
        // 松手/收起手柄后把当前姿态作为新的基准（程序化叠加不会被「撤销」用户的手调）
        captureMotionBase();
        return;
      }
      tc.attach(m as THREE.Object3D);
      tc.setMode(mode === 'rotate' ? 'rotate' : mode === 'scale' ? 'scale' : 'translate');
      if (tcHelperRef.current) tcHelperRef.current.visible = true;
    },
    resetModelTransform() {
      const m = modelRef.current;
      const init = initTransformRef.current;
      if (!m || !init) return;
      m.position.copy(init.pos);
      m.quaternion.copy(init.quat);
      m.scale.copy(init.scale);
      m.updateWorldMatrix(true, false);
      captureMotionBase();
      recomputeBounds();
      onBoundsChanged?.();
    },
    setGridVisible(v: boolean) {
      if (gridRef.current) gridRef.current.visible = v;
      if (axisXRef.current) axisXRef.current.visible = v;
      if (axisZRef.current) axisZRef.current.visible = v;
    },
    /** 灯光强度：ambient/key 各 0~2（画质面板滑杆与预设共用）；rim = 轮廓光（三点布光） */
    setLighting(ambient: number, key: number, rim?: number) {
      if (ambientRef.current) ambientRef.current.intensity = ambient;
      if (keyLightRef.current) keyLightRef.current.intensity = key;
      if (fillLightRef.current) fillLightRef.current.intensity = key * 0.36; // 补光随主光比例走
      if (rimLightRef.current) rimLightRef.current.intensity = rim ?? 0;
    },
    /**
     * ★ §52：主光角度。仰角 10~80°、方位 0~360°，映射到球坐标。
     *   固定后全流程不变 → 不产生视角相关的颜色漂移，训练/展示都安全。
     */
    setLightPose(elevation: number, direction: number) {
      const light = keyLightRef.current;
      const sc = sceneRef.current;
      if (!light || !sc) return;
      const el = Math.max(5, Math.min(85, elevation)) * Math.PI / 180;
      const az = direction * Math.PI / 180;
      const R = 10; // 方向光位置只取方向，距离固定够远即可
      light.position.set(
        Math.cos(el) * Math.cos(az) * R,
        Math.sin(el) * R,
        Math.cos(el) * Math.sin(az) * R,
      );
      // 补光/轮廓光跟随主光相对方位，保持三点布光关系
      if (fillLightRef.current) fillLightRef.current.position.set(-light.position.x, light.position.y * 0.4, -light.position.z);
      if (rimLightRef.current) rimLightRef.current.position.set(-light.position.x, light.position.y, -light.position.z);
    },
    setShowcaseLighting(cfg) {
      const r = rendererRef.current;
      const sc = sceneRef.current;
      if (!r || !sc) return;
      if (!cfg) {
        // 关展示：回线性色调、移除 envMap、移除地面、释放资源
        r.toneMapping = THREE.NoToneMapping;
        sc.environment = null;
        sc.environmentIntensity = 1;
        // 重置展示期改过的 envMapIntensity（不碰 roughness/metalness，那是训练模式管辖）
        applyEnvIntensity(modelRef.current, null);
        if (groundPlaneRef.current) { sc.remove(groundPlaneRef.current); groundPlaneRef.current.geometry.dispose(); (groundPlaneRef.current.material as THREE.Material).dispose(); groundPlaneRef.current = null; }
        envRTRef.current?.dispose(); envRTRef.current = null;
        showcaseOnRef.current = false;
        return;
      }
      showcaseOnRef.current = true;
      showcaseGlossRef.current = cfg.gloss;
      // 色调：Filmic=ACES（官方默认观感），Neutral=线性
      r.toneMapping = cfg.color === 'filmic' ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
      // 环境反射：PMREM(RoomEnvironment) 作 IBL，env% 控强度（这是 gloss/金属反射的来源）
      if (!envRTRef.current) {
        const pmrem = new THREE.PMREMGenerator(r);
        const room = new RoomEnvironment();
        envRTRef.current = pmrem.fromScene(room, 0.04);
        // ★ §54：RoomEnvironment 是临时 Scene，其 geometry/material 需显式释放（three 0.180 无自动回收）
        room.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (mesh.geometry) mesh.geometry.dispose();
          const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
          (Array.isArray(m) ? m : m ? [m] : []).forEach((mm) => mm.dispose());
        });
        pmrem.dispose();
      }
      sc.environment = envRTRef.current.texture;
      sc.environmentIntensity = (cfg.env / 100) * 1.5;
      // 光泽：只调 envMapIntensity（反射强度），不碰 roughness/metalness——
      //   那两个是训练模式去镜面化的管辖范围，展示模式碰了会和 §50/§51 的还原链打架。
      applyEnvIntensity(modelRef.current, 0.6 + cfg.gloss);
      // 地面反射：用半透明渐变平面模拟（reflect=可见倒影色带，shadow=暗地面，none=无）
      if (groundPlaneRef.current) { sc.remove(groundPlaneRef.current); groundPlaneRef.current.geometry.dispose(); (groundPlaneRef.current.material as THREE.Material).dispose(); groundPlaneRef.current = null; }
      if (cfg.groundRefl !== 'none') {
        const gp = new THREE.Mesh(
          new THREE.PlaneGeometry(60, 60),
          new THREE.MeshBasicMaterial({
            color: cfg.groundRefl === 'reflect' ? 0x2a3340 : 0x11161f,
            transparent: true, opacity: cfg.groundRefl === 'reflect' ? 0.5 : 0.75,
            side: THREE.DoubleSide, depthWrite: false,
          }),
        );
        gp.rotation.x = -Math.PI / 2;
        gp.position.y = -2;
        sc.add(gp);
        groundPlaneRef.current = gp;
      }
    },
    /** 诊断：当前灯光强度 */
    getLighting: () => ({
      ambient: +(ambientRef.current?.intensity ?? 0).toFixed(2),
      key: +(keyLightRef.current?.intensity ?? 0).toFixed(2),
      rim: +(rimLightRef.current?.intensity ?? 0).toFixed(2),
    }),
    /**
     * ★ §50 训练灯光开关：on=去镜面材质 + 强环境柔光（颜色视角稳定、不死黑）；
     *   off=还原材质 + 恢复用户原本的灯光值。实验 _probe_lighting_research 实证漂移最低。
     */
    setTrainingLighting: (on: boolean) => syncTrainingLight(on),
    getTrainingLighting: () => trainingLightRef.current,
    showTrajectoryViz(poses: CameraPose[], rings?: [number, number, number][][]) {
      const scene = sceneRef.current;
      if (!scene) return;
      // 先清旧对象（含 GPU 资源），避免反复改轨迹时几何体泄漏；粗线材质登记表同步清空
      disposeVizGroup(scene, vizRef.current);
      vizLineMatsRef.current = [];
      const group = new THREE.Group();
      const pts = new Float32Array(poses.length * 3);
      poses.forEach((p, i) => {
        pts[i * 3] = p.position[0];
        pts[i * 3 + 1] = p.position[1];
        pts[i * 3 + 2] = p.position[2];
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pts, 3));
      // 黄色 = 计划机位（尚未执行）；点径与颜色由显示面板统一控制
      const vs = vizSetRef.current;
      const idleCol = vizColor(vs.colorIdle, VIZ_AMBER);
      group.add(new THREE.Points(g, new THREE.PointsMaterial({ color: idleCol, size: vs.pointSize, sizeAttenuation: true })));
      // 计划轨迹连线：粗细由显示面板「环绕线粗细」控制（Line2 真粗线）
      group.add(buildVizLine(pts.slice(), idleCol, 0.18));

      // 俯仰带圈线（穹顶骨架）：同为「待拍色」系，避免把「计划轨迹」误读成蓝色执行
      for (const ring of rings ?? []) {
        if (ring.length < 2) continue;
        const arr = new Float32Array(ring.length * 3);
        ring.forEach((p, i) => { arr[i * 3] = p[0]; arr[i * 3 + 1] = p[1]; arr[i * 3 + 2] = p[2]; });
        group.add(buildVizLine(arr, idleCol, 0.1));
      }

      // 蓝色 = 已执行抽帧：drawRange 随进度增长，叠加在黄色计划点上（点径 = 采样点 × 1.1 保持比例感）
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(pts.slice(), 3));
      pg.setDrawRange(0, 0);
      const progress = new THREE.Points(pg, new THREE.PointsMaterial({ color: vizColor(vs.colorDone, VIZ_BLUE), size: vs.pointSize * 1.1, sizeAttenuation: true }));
      group.add(progress);
      vizProgressRef.current = progress;

      // ★ 蓝色采集相机：第三人称视角里绕模型飞的那台「正在拍照的相机」
      const rig = makeCaptureRig(boundsRef.current?.radius ?? 1, vs.markerScale, vs.colorDone);
      group.add(rig);
      rigRef.current = rig;

      vizPosesRef.current = poses;
      vizRef.current = group;
      scene.add(group);
      // ★ §37 真 bug：3DGS 轨迹模式与 4D 阵列互斥，切回 3D 必须同时清掉 4D 的
      //   机位标记「两组引用」+ IR 高亮视锥。旧实现只清 rigMarkersRef，残留的
      //   rigMarkerGroupsRef 是已 dispose 的幽灵对象，Raycaster 仍会命中 → IR 画出错语义视锥。
      rigMarkersRef.current = [];
      rigMarkerGroupsRef.current = [];
      clearRigFrustum();
      moveRigTo(poses[0]);
    },
    setTrajectoryProgress(done: number) {
      const p = vizProgressRef.current;
      const n = Math.max(0, Math.min(vizPosesRef.current.length, Math.floor(done)));
      if (p) (p.geometry as THREE.BufferGeometry).setDrawRange(0, n);
      // 当前执行机位：蓝色采集相机跟着走（不动观察相机 → 模型始终居中静止）
      moveRigTo(n > 0 ? vizPosesRef.current[n - 1] : undefined);
    },
    setTrajectoryCursor(poseIndex: number) {
      const i = Math.max(0, Math.min(vizPosesRef.current.length - 1, Math.floor(poseIndex)));
      moveRigTo(vizPosesRef.current[i]);
    },
    /** ★ 红外感应模式开关：开启后画布可点击机位查看拍摄范围；关闭时清除高亮 */
    setIrMode(on: boolean) {
      irModeRef.current = on;
      if (!on) clearRigFrustum();
    },
    /** ★ 可视化设置注入（显示面板改动时调用；随后的 showRigViz/showTrajectoryViz 按新值绘制） */
    setVizSettings(s: OcVizSettings) {
      const prev = vizSetRef.current;
      vizSetRef.current = s;
      // 呼吸闪烁被关掉时立即恢复静态状态色（否则尾灯停在上一帧呼吸色）
      if (prev.blinkOn && !s.blinkOn && rigBlinkRef.current) {
        rigMarkersRef.current.forEach((m, i) => {
          m.restore(rigDoneRef.current ? 'done' : i === rigActiveRef.current ? 'active' : 'idle');
        });
      }
    },
    /**
     * ★ 4D 阵列：N 台相机全部摆出来、全部固定。
     * 环线只是「它们属于同一个刚性阵列」的视觉提示，不代表相机在移动。
     */
    showRigViz(cams: { camId: string; pose: CameraPose }[]) {
      const scene = sceneRef.current;
      if (!scene) return;
      disposeVizGroup(scene, vizRef.current);
      vizLineMatsRef.current = [];
      const group = new THREE.Group();
      const radius = boundsRef.current?.radius ?? 1;
      const vs = vizSetRef.current;
      // 标记尺寸跟着模型半径走：大模型的小相机在远处根本看不见，小模型的大相机会糊住模型。
      // ★ markerScale 由显示面板统一控制（默认 2×——用户反馈 1× 时看不出轮廓、红外点不着）。
      const size = Math.max(0.012, radius * 0.05) * vs.markerScale;
      const frontHex = vs.colorDone;
      const markers: { setState: (s: RigMarkerState) => void; blink: (k: number, active: boolean) => void; restore: (s: RigMarkerState) => void; colors: () => { tail: number; frame: number } }[] = [];
      const markerGroups: THREE.Group[] = []; // ★ 红外感应拾取目标：group 顺序 = vizPoses 顺序
      for (const c of cams) {
        const m = makeRigMarker(size, frontHex);
        m.group.position.set(c.pose.position[0], c.pose.position[1], c.pose.position[2]);
        m.group.lookAt(new THREE.Vector3(...c.pose.target));
        group.add(m.group);
        markerGroups.push(m.group);
        markers.push({ setState: m.setState, blink: m.blink, restore: m.restore, colors: m.colors });
      }
      rigMarkerGroupsRef.current = markerGroups;
      clearRigFrustum(); // 阵列重建（改机位/切换布局）后旧视锥已失效，立即清掉
      // ★ 分层环线（几何圆）：按俯仰带画 72 段平滑闭合圆，与 3D ringSegments 同口径。
      //   旧实现拿「机位坐标」连折线，且 layer.length<3 直接跳过 → 顶层不满员时圈线整条消失；
      //   高俯仰层纬圈半径本就 = R·cos(el)，折线更看不出，用户反馈「4D 顶层没有圈」。
      //   改成几何圆后每层必有圈：机位再少也画（不足 3 台用更淡的线），层间不连。
      //   ring 单层 = 一个圈；dome 多层 = 球体骨架，一眼看出"这是球面阵列不是平面圈"。
      rigRingsRef.current = 0;
      if (cams.length >= 2) {
        const layers = new Map<number, { camId: string; pose: CameraPose }[]>();
        for (const c of cams) {
          const key = c.pose.elevationDeg;
          const arr = layers.get(key) ?? [];
          arr.push(c);
          layers.set(key, arr);
        }
        let li = 0;
        for (const [elevDeg, layer] of layers) {
          const probe = layer[0].pose;
          const [tx, ty, tz] = probe.target;
          const [px, py, pz] = probe.position;
          const dist = Math.hypot(px - tx, py - ty, pz - tz) || radius * 2.4;
          const el = (elevDeg * Math.PI) / 180;
          const horiz = Math.cos(el) * dist;
          const y = Math.sin(el) * dist;
          const segCount = 72;
          const arr = new Float32Array((segCount + 1) * 3);
          for (let a = 0; a <= segCount; a++) {
            const az = (a / segCount) * Math.PI * 2;
            arr[a * 3] = tx + horiz * Math.cos(az);
            arr[a * 3 + 1] = ty + y;
            arr[a * 3 + 2] = tz + horiz * Math.sin(az);
          }
          const lg = new THREE.BufferGeometry();
          lg.setAttribute('position', new THREE.BufferAttribute(arr, 3));
          group.add(buildVizLine(arr, vizColor(vs.colorDone, VIZ_BLUE), layer.length < 3 ? 0.1 : 0.14 + 0.04 * li));
          li++;
        }
        rigRingsRef.current = li;
      }
      rigMarkersRef.current = markers;
      rigTiersRef.current = new Set(cams.map((c) => c.pose.elevationDeg)).size;
      vizPosesRef.current = cams.map((c) => c.pose);
      vizProgressRef.current = null;
      // 4D 没有「绕行采集相机」这台对象，置空避免 setTrajectoryProgress 误移动它
      rigRef.current = null;
      vizRef.current = group;
      scene.add(group);
      rigDoneRef.current = false;
      if (markers.length > 0) applyRigActive(0);
    },
    setRigActive(index: number) {
      applyRigActive(index);
    },
    setRigAllDone() {
      rigActiveRef.current = -1;
      rigDoneRef.current = true;
      rigMarkersRef.current.forEach((m) => m.setState('done'));
    },
    getRigVizInfo() {
      const cols = rigMarkersRef.current.map((m) => m.colors());
      const first = cols[0];
      return {
        cams: rigMarkersRef.current.length,
        active: rigActiveRef.current,
        blink: rigBlinkRef.current,
        tiers: rigTiersRef.current,
        rings: rigRingsRef.current,
        redTails: cols.filter((c) => c.tail === VIZ_REC_RED || c.tail === VIZ_REC_RED_HOT).length,
        blueFrames: cols.filter((c) => c.frame === VIZ_BLUE || c.frame === VIZ_BLUE_BRIGHT).length,
        irOn: irModeRef.current,
        irShown: irGroupRef.current !== null,
        irIdx: irIdxRef.current,
        // ★ 显示设置诊断：标记缩放 + 首台标记前面色（探针验证大小/颜色改动真实生效）
        markerScale: vizSetRef.current.markerScale,
        frameColor: first ? '#' + first.frame.toString(16).padStart(6, '0') : null,
        // ★ 线宽/粗线诊断：lineW=当前设置值，fatLines=场景里 Line2 真粗线材质数（>0 即粗线已生效）
        lineW: vizSetRef.current.lineWidth,
        fatLines: vizLineMatsRef.current.length,
        // ★ 动态模型诊断：motionSource ≠ static 即动画在播（探针验证「保存 3D 参数不再冻结」）
        motionSource: motionRef.current.source,
        // ★ spark 健康诊断（§35 模型消失排查）：闩锁状态 + 连败计数 —— 巡检/探针可直接观测
        sparkFailed: sparkFailedRef.current,
        sparkFailCount: sparkFailCountRef.current,
      };
    },
    /** 录制/预览中开启机位闪烁灯；关闭时把整机恢复到正确状态色（已拍/待拍/当前） */
    setRigBlink(on: boolean) {
      rigBlinkRef.current = on;
      if (!on) {
        rigMarkersRef.current.forEach((m, i) => {
          m.restore(rigDoneRef.current ? 'done' : i === rigActiveRef.current ? 'active' : 'idle');
        });
      }
    },
    /** 4D 预览：所有相机同时闪、无"当前机位"高亮轮转（高亮轮转只在真实录制里有意义） */
    setRigPreview(on: boolean) {
      rigBlinkRef.current = on;
      if (on) {
        rigActiveRef.current = -1;   // -1 = 没有任何一台是"唯一亮着"的
        rigDoneRef.current = false;
        rigMarkersRef.current.forEach((m) => m.setState('idle'));
      } else {
        rigMarkersRef.current.forEach((m) => m.restore('idle'));
      }
    },
    projectTrajectory() {
      const points = vizPosesRef.current.map((p) => projectToScreen(p.position));
      const b = boundsRef.current;
      const c = b ? projectToScreen(b.center) : null;
      return { points, center: c ? { x: c.x, y: c.y } : null };
    },
    clearTrajectoryViz() {
      disposeVizGroup(sceneRef.current, vizRef.current);
      vizRef.current = null;
      vizProgressRef.current = null;
      vizPosesRef.current = [];
      rigRef.current = null;
      rigMarkersRef.current = [];
      rigMarkerGroupsRef.current = [];
      clearRigFrustum();
    },
    setInteractive(v: boolean) {
      if (controlsRef.current) controlsRef.current.enabled = v;
    },
    setSuspended(v: boolean) {
      suspendRef.current = v;
      // 挂起/恢复都不累计时间：否则录制结束后动画会突然往前跳一大段
      motionLastRef.current = 0;
    },
    getViewState() {
      const cam = cameraRef.current;
      return {
        enabled: controlsRef.current?.enabled ?? false,
        position: cam
          ? [cam.position.x, cam.position.y, cam.position.z] as [number, number, number]
          : [0, 0, 0] as [number, number, number],
      };
    },
    getMotionDebug() {
      const mixer = mixerRef.current;
      const action = actionRef.current;
      return {
        source: motionRef.current.source,
        clips: clipsRef.current.length,
        mixerTime: +(mixer?.time ?? 0).toFixed(3),
        actionTime: +(action?.time ?? 0).toFixed(3),
        running: action?.isRunning() ?? false,
      };
    },
    captureThumbnail(maxEdge = 640) {
      const r = rendererRef.current;
      const sc = sceneRef.current;
      const cam = cameraRef.current;
      if (!r || !sc || !cam) return null;
      const helpers = [gridRef.current, axisXRef.current, axisZRef.current, vizRef.current, tcHelperRef.current, irGroupRef.current];
      const restore = helpers.map((o) => o?.visible);
      try {
        helpers.forEach((o) => { if (o) o.visible = false; });
        r.render(sc, cam);
        const src = r.domElement;
        const scale = Math.min(1, maxEdge / Math.max(1, src.width, src.height));
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(src.width * scale));
        cv.height = Math.max(1, Math.round(src.height * scale));
        const ctx = cv.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(src, 0, 0, cv.width, cv.height);
        return cv.toDataURL('image/jpeg', 0.85);
      } finally {
        helpers.forEach((o, i) => { if (o) o.visible = restore[i] ?? false; });
      }
    },
    async captureFrame(pose: CameraPose, opts): Promise<Blob | null> {
      const generation = ++captureGenerationRef.current;
      const isCurrent = () => !opts.signal?.cancelled && captureGenerationRef.current === generation;
      if (!isCurrent()) return null;
      // ★ 只用出帧相机；观察相机（第三人称）完全不受影响。
      //   每帧克隆相机，取消后迟到的 Spark 任务不会读到下一帧改写的 pose/FOV。
      const cam = captureCameraRef.current?.clone();
      const r = rendererRef.current;
      const sc = sceneRef.current;
      if (!cam || !r || !sc) throw new Error('viewport not ready');
      const restoreBg = (sc.background as THREE.Color)?.getStyle?.() ?? (options.background || BG_DEFAULT);
      const restoreGrid = gridRef.current ? gridRef.current.visible : true;
      const restoreViz = vizRef.current ? vizRef.current.visible : true; // ★ 轨迹环/蓝色相机录制瞬间隐藏，不污染素材
      const restoreGizmo = tcHelperRef.current ? tcHelperRef.current.visible : false; // ★ 变换手柄同样不进帧
      const restoreIr = irGroupRef.current ? irGroupRef.current.visible : false; // ★ IR 视锥声明移到 try 外，供 restoreScene 兜底引用
      const prevClearColor = new THREE.Color();
      r.getClearColor(prevClearColor);
      const prevClearAlpha = r.getClearAlpha();
      // 离屏渲染后可见 canvas 分辨率不再被改动，这里只留屏幕尺寸兜底与清屏色还原
      const prevSize = new THREE.Vector2();
      r.getSize(prevSize);
      // 透明背景只对 PNG 有意义（JPEG 无 alpha 通道）
      const transparent = !!opts.transparent && opts.format !== 'jpeg';

      // ★ 出帧会临时改动 7 处场景共享状态（背景/清屏色/grid/axis/viz/gizmo/IR 可见性 + RT 绑定）。
      //   任何一步抛错（toBlob 失败 / WebGL 上下文丢失 / 像素分配失败）都必须完整还原，
      //   否则后续观察重绘会画进离屏 RT，或辅助元素永久隐藏 → 黑屏 / 模型消失（§37 真 bug）。
      //   统一封装为幂等函数，正常路径先还原一次供观察重绘用，finally 再兜底一次。
      const restoreScene = () => {
        r.setRenderTarget(null);
        sc.background = new THREE.Color(restoreBg);
        r.setClearColor(prevClearColor, prevClearAlpha);
        if (opts.hideGrid && gridRef.current) gridRef.current.visible = restoreGrid;
        if (opts.hideGrid && axisXRef.current) axisXRef.current.visible = restoreGrid;
        if (opts.hideGrid && axisZRef.current) axisZRef.current.visible = restoreGrid;
        if (vizRef.current) vizRef.current.visible = restoreViz;
        if (tcHelperRef.current) tcHelperRef.current.visible = restoreGizmo;
        if (irGroupRef.current) irGroupRef.current.visible = restoreIr;
      };

      try {
      if (transparent) {
        sc.background = null;
        r.setClearColor(0x000000, 0);
      } else if (opts.background) {
        sc.background = new THREE.Color(opts.background);
      }
      if (opts.hideGrid && gridRef.current) gridRef.current.visible = false;
      if (opts.hideGrid && axisXRef.current) axisXRef.current.visible = false;
      if (opts.hideGrid && axisZRef.current) axisZRef.current.visible = false;
      if (vizRef.current) vizRef.current.visible = false;
      if (tcHelperRef.current) tcHelperRef.current.visible = false;

      // 目标分辨率：按配置的画幅 + 每帧高度输出（而非屏幕分辨率）
      const targetW = opts.width;
      const targetH = opts.height;
      if (targetW && targetH) {
        cam.fov = opts.fov ?? 50;
        cam.aspect = targetW / targetH;
        cam.updateProjectionMatrix();
      }

      cam.position.set(...pose.position);
      cam.up.set(...pose.up);
      cam.lookAt(new THREE.Vector3(...pose.target));
      cam.updateProjectionMatrix();

      // ★ 红外感应视锥属于「检视辅助」，不属于素材：出帧瞬间隐藏
      //   （restoreIr 已在 try 外声明，供异常恢复使用）
      if (irGroupRef.current) irGroupRef.current.visible = false;

      // ★ 离屏渲染（根治「录制时屏幕被拍照闪烁遮挡」）：
      //   旧实现把共享可见 canvas 临时改成出帧分辨率、渲染采集视角再还原 —— 每帧屏幕都会
      //   闪一下出帧相机的画面，录制中用户根本没法拖拽观察模型轨迹（用户实测反馈）。
      //   现在把出帧画面画进 WebGLRenderTarget（离屏），readRenderTargetPixels 读回像素，
      //   在独立 2D canvas 上合成 Blob；可见 canvas 全程只画观察相机 → 录制中可自由拖拽、零闪烁。
      const w = targetW ?? prevSize.x;
      const h = targetH ?? prevSize.y;
      // ★ Q1 真超采样（SSAA 2×）：RT 按 2× 目标尺寸渲染，再盒式降采样到目标。
      //   MSAA 只抗三角形边缘，无法解决 splat/高频混叠；SSAA 是训练素材真正的画质增益。
      //   仅在小/中尺寸启用：>2.5MP（约 4K）时 2× RT 的内存与 SwiftShader 耗时不可接受，
      //   且下游 3DGS 默认会把 >1600px 缩回，4K 本身已等效超采样。
      const ssaa = opts.ssaa !== false && w * h <= 2_500_000;
      const rw = ssaa ? Math.round(w * 2) : Math.round(w);
      const rh = ssaa ? Math.round(h * 2) : Math.round(h);
      let rt = captureRTRef.current;
      if (rt && (rt.width !== rw || rt.height !== rh)) {
        const stale = rt;
        rt = null;
        captureRTRef.current = null;
        // 取消后的旧 Spark 任务可能仍持有这个 RT；等串行队列真正空闲再释放，避免新尺寸帧 dispose 在途资源。
        void sparkQueueRef.current.then(() => stale.dispose(), () => stale.dispose());
      }
      if (!rt) {
        // ★ §38 P0：离屏出帧开 MSAA 抗锯齿（画质只往上、不往下）。
        //   观察画布 antialias:true，但出帧 RT 原本 samples=0 → 导出的帧反而有锯齿；
        //   锯齿边缘进 3DGS 训练会被拟合成漂浮噪点，dx.gl 训练数据集也用 GPU 超采样抗锯齿。
        //   three r180 强制 WebGL2，MSAA RT 是核心能力；用 MAX_SAMPLES 钳制到 ≤4，
        //   极老设备若只报 0 则自动降级 samples=0（不崩，画质回到改造前而非更差）。
        const gl = r.getContext();
        // MAX_SAMPLES = 0x8D57（WebGL2 常量；r180 的 getContext 类型联合 WebGL1，故用数值字面量）
        const MAX_SAMPLES_ENUM = 0x8d57;
        const maxSamples = typeof gl.getParameter === 'function'
          ? Math.max(0, Number(gl.getParameter(MAX_SAMPLES_ENUM)) || 0)
          : 0;
        const samples = Math.min(4, maxSamples);
        rt = new THREE.WebGLRenderTarget(rw, rh, { depthBuffer: true, samples });
        rt.texture.colorSpace = r.outputColorSpace; // 与可见 canvas 同色域，Blob 观感一致
        captureRTRef.current = rt;
      }
      // ★ spark 出帧必真试 + 逐帧自愈（§35 模型消失根因修复）：
      //   录制中 animate 被挂起（suspendRef），animate 里的「每 2s 重试」永不运行；
      //   旧实现 useSpark 只信闩锁 → 开拍前偶发 8 连败被闩锁后，整段录制 splat 全程隐身
      //   （网格/轨迹环是普通 Mesh 照常显示，用户看到的就是"模型又自动消失了"）。
      //   改为：出帧每帧真试 spark，成功即清闩锁/计数；失败计数留痕并当帧回退普通渲染。
      const sparkAlive = modelIsGaussianRef.current && !!sparkRef.current;
      const renderToRT = () => {
        if (!isCurrent()) return Promise.resolve();
        r.setRenderTarget(rt!);
        if (!sparkAlive) {
          r.render(sc, cam);
          return Promise.resolve();
        }
        const sp = sparkRef.current!;
        return sp.update({ scene: sc, camera: cam })
          .then(() => (isCurrent() ? sp.render(sc, cam) : undefined))
          .then(() => { if (isCurrent()) { sparkFailedRef.current = false; sparkFailCountRef.current = 0; } })
          .catch((e) => {
            if (!isCurrent()) return;
            sparkFailCountRef.current += 1;
            // ★ §59：出帧路径（交付素材）与预览路径(self-heal)标准不同——
            //   普通 renderer 画不出 splat，回退渲染只会产出「纯背景空帧」，静默混入素材 = 训练废数据。
            //   这里直接抛错让 runCapture 中止本轮，明确告知用户重录；宁可失败也不产空帧。
            //   （预览 animate 路径仍保留逐帧自愈，不受影响——那里只是观察，不交付数据。）
            ocFail('viewport', 'spark 出帧失败（已中止，避免空帧混入素材）', e);
            throw e;
          });
      };
      // 与 animate 共用串行队列：防 spark.update 并发冲突（累加器池耗尽）
      sparkQueueRef.current = sparkQueueRef.current.then(renderToRT, renderToRT);
      const rendered = await waitForCaptureTask(sparkQueueRef.current, opts.signal);
      if (rendered === null || !isCurrent()) return null;
      r.setRenderTarget(null);

      // 读回像素（WebGL 帧缓冲行序自下而上）→ 翻转 / SSAA 盒式降采样 → 独立 2D canvas 合成
      let buf = captureBufRef.current;
      const need = rw * rh * 4;
      if (!buf || buf.length !== need) { buf = new Uint8Array(need); captureBufRef.current = buf; }
      r.readRenderTargetPixels(rt, 0, 0, rw, rh, buf);
      if (!capture2DRef.current) capture2DRef.current = document.createElement('canvas');
      const c2d = capture2DRef.current;
      if (c2d.width !== w || c2d.height !== h) { c2d.width = w; c2d.height = h; }
      const ctx2d = c2d.getContext('2d');
      if (!ctx2d) throw new Error('capture 2d context failed');
      const img = ctx2d.createImageData(w, h);
      const dst = img.data;
      if (ssaa) {
        // 2×2 盒式降采样：sRGB 解码 → 线性光平均 → sRGB 编码；透明图用预乘 alpha 防暗边
        downsampleSrgb2x(buf, rw, rh, dst, w, h, { flipY: true, premultiply: transparent });
      } else {
        for (let y = 0; y < h; y++) {
          const srcRow = (h - 1 - y) * w * 4;
          dst.set(buf.subarray(srcRow, srcRow + w * 4), y * w * 4);
        }
      }
      ctx2d.putImageData(img, 0, 0);
      if (opts.signal?.cancelled) return null;

      // ★ PNG/JPEG 本身就是压缩格式，避免 dataURL base64 再复制一份并二次解码
      const mime = transparent || opts.format !== 'jpeg' ? 'image/png' : 'image/jpeg';
      const encoded = new Promise<Blob>((resolve, reject) => {
        c2d.toBlob(
          (b) => {
            if (b) resolve(b);
            else reject(new Error('canvas.toBlob failed'));
          },
          mime,
          mime === 'image/jpeg' ? 0.92 : undefined,
        );
      });
      const blob = await waitForCaptureTask(encoded, opts.signal);
      if (!blob || !isCurrent()) return null;

      // 还原场景可见性与背景（离屏渲染不改可见 canvas 尺寸，无需还原分辨率）
      // 正常路径在这里还原一次，让紧随其后的观察重绘看到完整场景；异常则由 finally 兜底。
      restoreScene();
      if (opts.signal?.cancelled) return null;

      // ★ 关键：把「世界坐标系观察视角」同步画回主 canvas 后才返回。
      //   若只排出帧相机画面，屏幕会跟着采集机位走 → 看起来像模型在自转 / 界面闪烁。
      //   这里 await 队列完成（不能只排队不等待），且用当前观察相机 → 用户拖拽后立刻反映新角度。
      //   录制中 animate 仍被挂起（只 controls.update），所以每帧恰好 1 次出帧 + 1 次观察重绘，速度稳定。
      const observeCam = cameraRef.current;
      const sp = sparkRef.current;
      if (observeCam && r && sc) {
        if (modelIsGaussianRef.current && sp) {
          // ★ 观察重绘同样逐帧真试 spark（录制中唯一的实时画面来源，失败/成功都自愈并留痕）
          const drawLive = () => {
            if (!isCurrent()) return Promise.resolve();
            return sp.update({ scene: sc, camera: observeCam })
              .then(() => (isCurrent() ? sp.render(sc, observeCam) : undefined))
              .then(() => { if (isCurrent()) { sparkFailedRef.current = false; sparkFailCountRef.current = 0; } })
              .catch((e) => {
                if (!isCurrent()) return;
                sparkFailCountRef.current += 1;
                if (sparkFailCountRef.current >= 8 && !sparkFailedRef.current) {
                  sparkFailedRef.current = true;
                  ocSoft('viewport', 'spark 观察重绘连续失败（录制期间逐帧自愈重试）', e);
                }
                r.render(sc, observeCam);
              });
          };
          sparkQueueRef.current = sparkQueueRef.current.then(drawLive, drawLive);
          const observed = await waitForCaptureTask(sparkQueueRef.current, opts.signal);
          if (observed === null || !isCurrent()) return null;
        } else {
          r.render(sc, observeCam);
        }
      }
      return isCurrent() ? blob : null;
      } finally {
        // ★ 异常兜底：任何一步抛错都完整还原场景（幂等，正常路径已提前还原一次）。
        //   保证录制中途即使某帧失败，后续观察画面与下一帧出帧仍是干净场景。
        restoreScene();
      }
    },
    /** ★ 第三人称预览：观察相机不动，蓝色采集相机绕模型飞；4D 阵列则逐台点亮 */
    playPreview(poses: CameraPose[], fps = 12) {
      // ★ 单飞保护：重复调用先掐掉上一条链的定时器，否则两条 step 链并行双倍频率推进（§37）
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      previewStopRef.current = false;
      if (poses.length === 0) return;
      let i = 0;
      const step = () => {
        if (previewStopRef.current) return;
        const k = i % poses.length;
        moveRigTo(poses[k]);
        // 4D：没有飞行相机，改成依次点亮阵列里的每一台 —— 明确「相机是固定的」
        if (rigMarkersRef.current.length > 0) applyRigActive(k);
        i++;
        previewTimerRef.current = window.setTimeout(step, 1000 / fps);
      };
      step();
    },
    stopPreview() {
      // 不碰 controls.enabled：录制前的互斥锁由页面 setInteractive(false) 负责，这里恢复会破坏互斥
      previewStopRef.current = true;
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
    },
  }), [options.background, onModelLoaded, onModelKindDetected, onMotionsDetected, onError, onTransformLost, onBoundsChanged, t, frameAspect]);

  return (
    <div ref={containerRef} style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%' }} />
      {/* 输出画幅取景框：框外淡遮罩，一眼看清实际会被拍进帧图的范围（DOM 浮层不进帧） */}
      {guideSize && frameAspect && (
        <div className="oc-frame-guide" style={{ width: guideSize.w, height: guideSize.h }}>
          <span className="oc-frame-guide-label">{t?.('guide.frame') ?? 'Capture frame'}</span>
        </div>
      )}
      {/*
       * ★ 视口左上角两个常驻胶囊（「高斯 · Butterfly」模型标签 / 第三人称图例）已移除：
       *   右面板「当前模型」已有名字，底栏图标自带悬停说明；画布只留模型本身与机位阵列
       *   （用户实测定调：左上角这里没必要体现）。
       * ★ 画布中央也不显示「尚未加载 / 支持格式」空态文字：空态 = 干净画布，
       *   加载中只留一个小旋转点（悬停才有文字）。
       */}
      {modelBusy && <div className="oc-load-dot" title={loadingText} />}
    </div>
  );
});
