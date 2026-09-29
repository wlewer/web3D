/**
 * SparkLodDemo —— Spark 2.x 渐进加载验证页（2026-09-24）
 *
 * ★ 本页已改为复用产品级共享模块 `components/3d/utils/pointCloudSkeleton.ts`
 *   （与 Base3DViewer 主链路 / ModelLoader .splat 分支同一条管线）——
 *   在这里验证通过的行为，就是主链路的行为。此前页内自带解析器已删除
 *   （其 props[字节偏移] 取 getter 的 bug 由共享模块的单测抓出并修复）。
 *
 * 验证点：骨架先行（毫秒级轮廓）→ 泼溅交叉淡化接管 → LoD 后台细化；LoD on/off 对照；翻转测试。
 * 用法：/test/spark-lod-demo —— 预设 URL 走 vite 代理 `/models/*` → 后端静态服务（根 models/）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// ★ 后处理锐化（unsharp mask）：拉回 Spark 默认预模糊造成的边缘软化。
//   同 harness 控制实验（_probe-post.mjs）实测 amount=0.6 时清晰度 +67%，且无二次编码风险
//   （Spark 写 linear 进 composer RT，由 OutputPass 统一做 ACES+sRGB）。resolution 须随
//   绘制缓冲尺寸更新（见 resize），否则 kernel 尺寸错配导致锐化强度随窗口缩放漂移。
const UnsharpShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    amount: { value: 0.6 },
    resolution: { value: new THREE.Vector2(1, 1) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float amount;
    uniform vec2 resolution;
    varying vec2 vUv;
    void main() {
      vec2 texel = 1.0 / resolution;
      vec4 c = texture2D(tDiffuse, vUv);
      vec4 n = texture2D(tDiffuse, vUv + vec2(0.0, texel.y));
      vec4 s = texture2D(tDiffuse, vUv + vec2(0.0, -texel.y));
      vec4 e = texture2D(tDiffuse, vUv + vec2(texel.x, 0.0));
      vec4 w = texture2D(tDiffuse, vUv + vec2(-texel.x, 0.0));
      vec4 blur = (n + s + e + w) * 0.25;
      gl_FragColor = c + (c - blur) * amount;
    }
  `,
};
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SplatFileType, SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { SmartCenteringEngine } from '../../components/3d/engines/SmartCenteringEngine';
import { ModelLoader } from '../../components/3d/engines/ModelLoader';
import { parseCameraConfig } from '../../utils/cameraParams';
import { detectDeviceProfile } from '../../components/3d/utils/deviceProfile';
import {
  animateCameraTo, boxesSimilar, loadGaussianProgressive, type SkeletonLike,
  getSkeletonDotTuning, setSkeletonDotTuning, DEFAULT_SKELETON_DOT_TUNING,
  getProgressiveSpeed, setProgressiveSpeed, DEFAULT_PROGRESSIVE_SPEED, fillBatchSize,
} from '../../components/3d/utils/pointCloudSkeleton';
import TWEEN, { Tween, Easing } from '@tweenjs/tween.js';   // ★ 双击镜头重焦的平滑过渡（与 Base3DViewer 同库）

/**
 * ★ 点径调参持久化（作用域 = 本 demo 页生命周期，2026-09-26 定稿）：
 * dotTuning/progressiveSpeed 是模块级单例、生产查看器只读不写——demo 必须在卸载时
 * 还原出厂值（见下方 cleanup effect），否则调参值残留会作用于同标签页后续打开的
 * 生产加载。localStorage 记忆仅供 demo 自己回读。
 */
const DOT_TUNE_STORAGE_KEY = 'wb:skel-dot-tuning';
/**
 * ★ 滑块安全域（2026-09-26 第二次收紧）：历史上滑块可拖到破坏性最低值并被 localStorage
 * 永久记住 → 剪影亚像素隐身 =「黑屏消失」（用户实测：0.001×0.5增益×1.6倍率 =
 * 设计点径的 1/23，投影像素压到下限再乘暗部系数 → 肉眼不可见）。
 * 下限原则：**最小值组合也必须清晰可见**（0.0029×0.75 = 设计值 37%，hold 期投影 ≥4px）；
 * holdScale 下限 = 2.0 实测定稿值（1.6 曾实测剪影偏稀，禁止回落）；
 * minPx 下限 = 1.25（亚像素兜底真源，再低点云消失）。
 * 低于下限的值剪影必然碎裂/隐身，直接不许拖到——下限即安全域。
 */
const DOT_SAFE_DOMAIN = {
  // ★ 安全域必须与 DEFAULT_SKELETON_DOT_TUNING 同步（2026-09-26 修真实缺陷）：
  //   观感重定标后（holdScale 2.0→1.1、maxPx 20→2.5、minPx 1.25→1.0）安全域未跟着改，
  //   结果「默认值落在滑块范围之外」→ 面板显示 A、滑块只能表达 B，且坏值自愈逻辑会
  //   把默认配置判为越界丢弃。★ 改 DEFAULT 必须同步改这里（下限 ≤ 默认 ≤ 上限）。
  sizeCoef: [0.0025, 0.012],
  holdScale: [1.0, 3.0],
  gain: [0.75, 3.0],
  maxPx: [1.5, 24],
  minPx: [0.75, 3],
} as const;

function loadStoredDotTuning(): Partial<typeof DEFAULT_SKELETON_DOT_TUNING> {
  try {
    const raw = localStorage.getItem(DOT_TUNE_STORAGE_KEY);
    if (!raw) return {};
    const p = JSON.parse(raw) as Record<string, unknown>;
    // ★ 坏值自愈：任一字段越出安全域（含旧版脏数据/NaN）= 整份不可信，丢弃回默认
    for (const k of Object.keys(DEFAULT_SKELETON_DOT_TUNING) as Array<keyof typeof DEFAULT_SKELETON_DOT_TUNING>) {
      const v = p[k];
      const [lo, hi] = DOT_SAFE_DOMAIN[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
        localStorage.removeItem(DOT_TUNE_STORAGE_KEY);
        return {};
      }
    }
    return p as Partial<typeof DEFAULT_SKELETON_DOT_TUNING>;
  } catch { return {}; }
}

/** 滑块行（紧凑、读数齐全——用户调参不看代码就能定位马赛克/糊屏） */
/** 「?」提示图标（悬停显示完整说明；避免说明文字跨行占空间——用户 09-26 要求） */
function HintIcon({ tip }: { tip: string }) {
  return (
    <span
      title={tip}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 13, height: 13, marginLeft: 4, borderRadius: '50%', flex: '0 0 13px',
        border: '1px solid #2a2f42', background: '#0f1119', color: '#8a90a3',
        fontSize: 9, lineHeight: 1, cursor: 'help', userSelect: 'none',
      }}
    >?</span>
  );
}

function DotSlider(props: {
  label: string; value: number; min: number; max: number; step: number;
  text: string; hint: string;
  onChange: (v: number) => void;
}) {
  const { label, value, min, max, step, text, hint, onChange } = props;
  return (
    <div style={{ marginBottom: 7 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 2 }}>
        <span style={{ color: '#a7adc0', display: 'inline-flex', alignItems: 'center' }}>
          {label}
          <HintIcon tip={hint} />
        </span>
        <span style={{ color: '#5b7cfa', fontFamily: 'ui-monospace, monospace' }}>{text}</span>
      </div>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        title={hint}
        style={{ width: '100%', accentColor: '#5b7cfa' }}
      />
    </div>
  );
}

/** 预设素材（走 /models 代理 → 根 models/；从小到大覆盖典型场景）。
 *  ★ flip180：预设文件没有库记录，此标记 = 套用 viewer26 无配置兜底（Z 轴 180°，
 *  见 DEFAULT_GAUSSIAN_FLIP）——与「模型库坐标镜头」同一空间，不再手点翻转按钮。 */
const PRESETS: Array<{ label: string; url: string; size: string; flip180?: boolean }> = [
  { label: '小猫 47M', url: '/models/cat-new.ply', size: '47M', flip180: true },   // 09-25 实测倒立
  { label: '场景 76M', url: '/models/scene.ply', size: '76M' },
  { label: '大场景 435M', url: '/models/4aa7e495_output.ply', size: '435M' },
  // ★ SOG ZIP 包直测（用户指定：西红柿首富.sog，597 万点，SogsSplat 自解码全链路）
  //   同数据的库模型 DB 配置即转正项（metadata backfilled）→ 预设同标
  { label: 'SOG包 西红柿首富', url: '/static-models/ztx/%E8%A5%BF%E7%BA%A2%E6%9F%BF%E9%A6%96%E5%AF%8C.sog', size: '86M', flip180: true },
];

type LogLine = { t: string; msg: string };

/** 模型库条目（GET /api/v1/models/public，免鉴权） */
interface LibModel {
  id: string;
  name: string;
  format: string;
  model_url: string;
  /** ★ 已解包流式目录（meta.json）——有值时优先于 model_url（原生流式 + SOG 骨架） */
  stream_url?: string | null;
  thumbnail_url: string | null;
  file_size: number;
  /** ★ 模型自带镜头参数 JSON（四种历史形状，经 parseCameraConfig 归一）——
   *  有值时加载即飞到保存机位，避免「默认机位看着倒立/不正」（2026-09-24 用户反馈） */
  camera_params?: string | null;
  /** ★ 方向校正（2026-09-25「每个都倒立」实锤）：生产端按 metadata_json.renderConfig.modelTransform
   *  把原始 3DGS 数据（Y-down）转正后渲染，库机位也是在**转正空间**里保存的——
   *  demo 必须应用同一变换，否则模型倒立 + 机位视角错位（rotation: [3.1416,0,0] 即 π=180°） */
  metadata_json?: {
    renderConfig?: { modelTransform?: { rotation?: number[]; position?: number[]; scale?: number } };
  } | string | null;
}

/** ★ 高斯族无配置时的兜底朝向（2026-09-25 实证定稿）：
 *  「模型库坐标镜头」的真源是 viewer26 引擎（展厅流式卡片 iframe 它）——
 *  backend/static/supersplat-viewer26/mods/m12-entry.js：有 modelTransform 按库配置应用，
 *  **无配置时硬编码兜底 setLocalEulerAngles(0,0,180)（Z 轴 180°，历史行为）**。
 *  viewer26 同一 meta.json 渲染正立、three.js+Spark 原始渲染倒立（浏览器截图实证），
 *  库机位全部保存在 viewer26 显示空间 → demo 必须照抄这条规则，机位才能对准。 */
const DEFAULT_GAUSSIAN_FLIP: { rotation: [number, number, number]; position: [number, number, number]; scale: number } = {
  rotation: [0, 0, Math.PI],
  position: [0, 0, 0],
  scale: 1,
};

/** 高斯族格式判定（与 Base3DViewer isGaussianFormat 同口径） */
function isGaussianFormat(format?: string | null): boolean {
  return ['spz', 'ply', 'splat', 'ksplat', 'rad', 'sog', 'streaming'].includes((format || '').toLowerCase());
}

/** 解析数据库 renderConfig.modelTransform → { rotation(弧度), position, scale }；无/恒等返回 null */
function parseModelTransform(
  raw: LibModel['metadata_json'],
): { rotation: [number, number, number]; position: [number, number, number]; scale: number } | null {
  let meta: unknown = raw;
  if (typeof meta === 'string') {
    try { meta = JSON.parse(meta); } catch { return null; }
  }
  const t = (meta as {
    renderConfig?: { modelTransform?: { rotation?: unknown; position?: unknown; scale?: unknown } };
  })?.renderConfig?.modelTransform;
  if (!t || typeof t !== 'object') return null;
  const isVec3 = (v: unknown): v is [number, number, number] =>
    Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((n) => typeof n === 'number' && Number.isFinite(n));
  const rot: [number, number, number] = isVec3(t.rotation) ? t.rotation : [0, 0, 0];
  const pos: [number, number, number] = isVec3(t.position) ? t.position : [0, 0, 0];
  const scale = typeof t.scale === 'number' && Number.isFinite(t.scale) && t.scale > 0 ? t.scale : 1;
  if (rot.every((v) => v === 0) && pos.every((v) => v === 0) && scale === 1) return null;
  return { rotation: rot, position: pos, scale };
}

const FORMAT_COLORS: Record<string, string> = {
  ply: '#8a6ff0', splat: '#36cfc9', spz: '#f59e0b', sog: '#5b8cff',
  rad: '#f87171', ksplat: '#94a3b8', glb: '#4ade80', gltf: '#4ade80',
};

/** 行级日志（带相对时间戳，ms 精度——验证"首帧可见时间"的关键读数） */
function useLog() {
  const [lines, setLines] = useState<LogLine[]>([]);
  const t0Ref = useRef<number>(performance.now());
  const log = useCallback((msg: string) => {
    const t = `${((performance.now() - t0Ref.current) / 1000).toFixed(2)}s`;
    setLines((prev) => [...prev.slice(-80), { t, msg }]);
  }, []);
  const reset = useCallback(() => {
    t0Ref.current = performance.now();
    setLines([]);
  }, []);
  return { lines, log, reset };
}

export default function SparkLodDemo() {
  const mountRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const sparkRef = useRef<SparkRenderer | null>(null);
  const composerRef = useRef<EffectComposer | null>(null);
  const unsharpPassRef = useRef<ShaderPass | null>(null);
  const splatRef = useRef<SplatMesh | null>(null);
  /** ★ 双击镜头重焦的活跃 Tween（2026-09-29）：连续双击需先 stop 旧 tween 防止抖动；卸载时清理 */
  const dblClickTweenRef = useRef<{ stop: () => void } | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const rafRef = useRef(0);
  /** ★ 加载序号令牌：React 18 StrictMode 下 effect 双执行，旧加载完成后必须自弃（项目既有教训） */
  const loadSeqRef = useRef(0);
  /** ★ 加载中止器（2026-09-24「切换即消掉」）：切换模型时 abort 上一轮——下载/解码立即停止、中间产物立即释放，不再后台排队占显存 */
  const abortRef = useRef<AbortController | null>(null);
  /** ★ 骨架点云（渐进解析期显示，交叉淡化自毁） */
  const skeletonRef = useRef<SkeletonLike | null>(null);
  /** ★ 翻转计数（测试态：只影响当前画布对象，不写数据库/模型库） */
  const flipCountRef = useRef(0);
  /** ★ 点径读数日志只打一次（换模型重置：loadModel 开头复位） */
  const dotLoggedRef = useRef(false);
  /** ★ 当前模型的数据库方向校正（renderConfig.modelTransform）：骨架与泼溅都要应用同一变换 */
  const baseTransformRef = useRef<{ rotation: [number, number, number]; position: [number, number, number]; scale: number } | null>(null);
  /** ★ 重新加载按钮的参数记忆：库模型点击时存下镜头+方向校正，重载不丢（丢了又会倒立） */
  const lastLoadArgsRef = useRef<{
    cfg: { position: [number, number, number]; target: [number, number, number] } | null;
    mt: { rotation: [number, number, number]; position: [number, number, number]; scale: number } | null;
  }>({ cfg: null, mt: null });
  /** ★ 模型视觉中心（翻转的旋转枢轴——绕原点转会让模型甩出视野，实测教训） */
  const pivotRef = useRef(new THREE.Vector3(0, 0, 0));
  /** ★ 模型库镜头参数（本次加载生效：有值时跳过自动取景，直接飞到保存机位） */
  const cameraOverrideRef = useRef<{ position: [number, number, number]; target: [number, number, number] } | null>(null);
  const [url, setUrl] = useState(PRESETS[0].url);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [fps, setFps] = useState(0);
  const [splatCount, setSplatCount] = useState<number | null>(null);
  const { lines, log, reset } = useLog();
  /** ★ 场景 effect ↔ 加载器桥接（2026-09-25）：WebGL 崩溃自动恢复后重载当前模型用，
   *  避免 scene effect 直接依赖 loadModel 造成依赖循环 */
  const loadModelRef = useRef<((targetUrl: string, camCfg?: { position: [number, number, number]; target: [number, number, number] } | null, modelTransform?: { rotation: [number, number, number]; position: [number, number, number]; scale: number } | null) => Promise<void>) | null>(null);
  const urlRef = useRef(url);
  urlRef.current = url;
  /** ★ 模型库（右侧面板）：随时点选库里任意格式的模型做渲染体验测试 */
  const [libModels, setLibModels] = useState<LibModel[]>([]);
  /**
   * ★ 渐进模式（2026-09-24 用户定稿两档，PLY/.splat/.spz 生效）：
   * - outline=true「轮廓骨架」：Range 采样先出全模型剪影（顺序流 hold 暂不上屏），
   *   剪影完整呈现后再开始写实充实；
   * - outline=false「逐渐写实」：纯顺序流一点点显现（截图那种部分点云逐渐渲染的效果）。
   * SOG/meta.json 走自解码管线，解码阶段天然分批渐进（两种观感合一），无需选择。
   */
  const [outlineFirst, setOutlineFirst] = useState(true);
  /** ★ 骨架点径调参（逐模型自动定标 + 手动微调；滑块即时生效，不重载模型） */
  const [dot, setDot] = useState(() => ({ ...DEFAULT_SKELETON_DOT_TUNING, ...loadStoredDotTuning() }));
  /** ★ 点径实测读数：当前模型的密集盒对角线 → 世界点径 → 屏幕投影像素 */
  const [dotRead, setDotRead] = useState<{ diag: number; world: number; px: number } | null>(null);
  /** ★ 左右面板收缩（2026-09-26 用户要求）：收起后画布占满全宽，方便整体看渲染效果
   *  ★ 手机端适配（2026-09-28）：窄视口（<760px）默认折叠两侧——否则 320px 控制栏 +
   *     250px 模型库把画布挤成 0 宽（实测 clientWidth=0，四层画面完全不可见）。
   *     折叠后仍可经边缘 ‹/› 按钮展开（既有交互不变）。 */
  const [leftOpen, setLeftOpen] = useState(() => !detectDeviceProfile().isNarrow);
  const [rightOpen, setRightOpen] = useState(() => !detectDeviceProfile().isNarrow);
  /**
   * ★ 真源回读（「面板不管用」的侦探工具）：模块真源 = setSkeletonDotTuning 实际落地的
   * 值（可能被上层按模型自适应覆盖）。与面板滑块状态对账——不一致即说明有代码在面板
   * 之外改了参数，画面表现与滑块对不上号时先看这里，而不是怀疑滑块链路坏掉。
   */
  const effectiveDot = getSkeletonDotTuning();
  const dotMismatch = (['sizeCoef', 'holdScale', 'maxPx', 'minPx', 'gain'] as const).filter(
    (k) => Math.abs(effectiveDot[k] - dot[k]) > 1e-9,
  );

  // ──★ 加载速度倍率（2026-09-26 用户「让速度可控」）：只压时间轴，不动任何画质参数。
  //   生效后【下一次加载】开始生效（回放/实测：速度改变会同步作用于切片步长与渐现窗口）。
  const SPEED_STORAGE_KEY = 'wb:progressive-speed';
  const SPEED_OPTIONS = [0.5, 1, 2, 4] as const;
  const [speed, setSpeed] = useState<number>(() => {
    const raw = Number(localStorage.getItem(SPEED_STORAGE_KEY));
    return SPEED_OPTIONS.includes(raw as (typeof SPEED_OPTIONS)[number]) ? raw : DEFAULT_PROGRESSIVE_SPEED;
  });
  const applySpeed = useCallback((v: number) => {
    setSpeed(v);
    setProgressiveSpeed(v);
    try { localStorage.setItem(SPEED_STORAGE_KEY, String(v)); } catch { /* 隐私模式忽略 */ }
  }, []);
  useEffect(() => {
    const raw = Number(localStorage.getItem(SPEED_STORAGE_KEY));
    if (SPEED_OPTIONS.includes(raw as (typeof SPEED_OPTIONS)[number])) setProgressiveSpeed(raw);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const applyDot = useCallback((patch: Partial<typeof dot>) => {
    setDot((prev) => {
      const next = { ...prev, ...patch };
      setSkeletonDotTuning(next);
      try { localStorage.setItem(DOT_TUNE_STORAGE_KEY, JSON.stringify(next)); } catch { /* 隐私模式忽略 */ }
      return next;
    });
  }, []);

  /** ★ 挂载同步：面板状态（含 localStorage 记忆值）立刻生效为模块真源——
   *  否则「面板显示 A、实际生效 B」不一致，用户看到的效果和参数对不上号 */
  useEffect(() => {
    setSkeletonDotTuning(dot);
    // 只在挂载时同步一次（此后滑块 onChange 已经实时双向同步）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // ★★ 卸载还原出厂值（2026-09-26 修 P0 泄漏）：单例真源若残留 demo 调参值，
  //   用户离开本页后同标签页打开的生产查看器（Base3DViewer → loadGaussianProgressive）
  //   会读到 demo 的点径/速度。挂载恢复记忆值 → 卸载还原默认 = 作用域严格限定本页。
  useEffect((): (() => void) => (): void => {
    setSkeletonDotTuning(DEFAULT_SKELETON_DOT_TUNING);
    setProgressiveSpeed(DEFAULT_PROGRESSIVE_SPEED);
  }, []);

  // 拉取模型库（公开接口免鉴权；只留高斯族 + glb，点选即测。
  // ★ 拉满两页：接口 page_size 上限 100，库超过 100 条时单页会漏模型）
  useEffect(() => {
    const fetchPage = (page: number) =>
      fetch(`/api/v1/models/public?page=${page}&page_size=100`)
        .then((r) => r.json())
        .then((j) => (j?.data ?? []) as LibModel[]);
    Promise.all([fetchPage(1), fetchPage(2)])
      .then(([a, b]) => {
        const list = [...a, ...b].filter((m) =>
          ['ply', 'splat', 'spz', 'sog', 'rad', 'ksplat', 'glb', 'gltf', 'streaming'].includes((m.format || '').toLowerCase()),
        );
        setLibModels(list);
      })
      .catch(() => { /* 模型库拉取失败不阻塞 demo（可手输 URL） */ });
  }, []);

  // ── 场景初始化（一次）：渲染器 / 相机 / Spark / 渲染循环 ──
  const [fatal, setFatal] = useState<string | null>(null);
  /** ★ GPU 崩溃自动恢复中（2026-09-25）：等 Chrome 重启 GPU 进程后原地重建场景 */
  const [recovering, setRecovering] = useState(false);
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;

    let disposed = false;
    let cleanupScene: () => void = () => {};
    const FATAL_TEXT = 'WebGL 上下文多次恢复失败：本机为集成显卡、显存有限。\n请【完全退出并重新打开浏览器】让 GPU 进程彻底重建（仅刷新/关标签页可能无效）；复测时建议一次只测一个模型。';

    /** 重建整套 WebGL 场景（首次初始化与 GPU 崩溃恢复共用同一份代码，可重复执行） */
    const initScene = (): boolean => {
      cleanupScene();
      // ★ WebGL 上下文防护：连续加载大泼溅后浏览器可能拒绝新上下文（上限/GPU 崩溃恢复期）
      // ★ 手机端降配（2026-09-28）：对齐 Base3DViewer 既有约定——coarse pointer 关 MSAA /
      //   low-power 供电 / DPR 封顶 1.5。桌面行为完全不变（antialias:true · 2.5）。
      const profile = detectDeviceProfile();
      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: profile.antialias,
          powerPreference: profile.powerPreference,
        });
      } catch {
        try {
          renderer = new THREE.WebGLRenderer({ antialias: false });
        } catch {
          return false;
        }
      }
      renderer.setSize(mount.clientWidth || 800, mount.clientHeight || 600);
      // ★ DPR 与色彩管理对齐 Base3DViewer（2026-09-25）——「demo 与前台同内核同传参」铁律：
      //   桌面 DPR 封顶从 2 提到 2.5（4K/Retina 低密度发糊）；手机端封顶 1.5（2026-09-28）：
      //   DPR 2.625 全开 = 后备缓冲 ×6.9 像素，手机 GPU 扛不住。
      //   2026-09-29：色调改 ACESFilmic（与 Base3DViewer 同链路，经后处理 OutputPass 生效，
      //   three 的 renderer.toneMapping 对 Spark ShaderMaterial 本身无效）。
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, profile.maxDpr));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;
      mount.appendChild(renderer.domElement);
      rendererRef.current = renderer;

      // ★ WebGL 上下文运行时丢失 → 自动恢复（2026-09-25 重写）：不再只弹「请重启浏览器」死路——
      //   preventDefault 后 Chrome 会自动重启 GPU 进程，稍候即可重新创建上下文；
      //   重建成功就地恢复渲染并自动重载当前模型，失败自动重试（最多 3 次），仍失败才降级为重启指引。
      //   （背景：本机集成显卡显存有限，连续加载 597 万点级大模型会打崩 GPU 进程 CONTEXT_LOST_WEBGL）
      const onContextLost = (e: Event) => {
        e.preventDefault();
        abortRef.current?.abort();            // 立即中止在途下载/解码，别再向已死的 GPU 压数据
        cancelAnimationFrame(rafRef.current);
        setRecovering(true);
        window.setTimeout(() => { tryRecover(0); }, 3500);
      };

      /** 恢复尝试：GPU 进程重启有时需要多等几秒，最多试 3 次（每次间隔 4s） */
      const tryRecover = (attempt: number) => {
        if (disposed) return;
        const ok = initScene();
        if (ok) {
          setRecovering(false);
          log('🛠️ WebGL 已自动恢复（GPU 进程重建完成），重新加载当前模型…');
          // ★ 必须带上镜头+方向校正（2026-09-09 代码审查修复）：只传 url 会让恢复后的模型
          //   丢掉库机位与 modelTransform → 倒立复位 + 视角跑偏，与崩溃前不是同一个画面
          void loadModelRef.current?.(
            urlRef.current,
            lastLoadArgsRef.current.cfg ?? undefined,
            lastLoadArgsRef.current.mt,
          );
          return;
        }
        if (attempt < 2) {
          window.setTimeout(() => tryRecover(attempt + 1), 4000);
          return;
        }
        setRecovering(false);
        setFatal(FATAL_TEXT);
      };

      renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x0d0f16);
      sceneRef.current = scene;
      // ★ 调试出口（测试页专用）：控制台排查渲染层——scene 遍历 / 相机位置 / 骨架材质读数
      (window as unknown as { __wbDebug: unknown }).__wbDebug = {
        getScene: () => sceneRef.current,
        getCamera: () => cameraRef.current,
      };

      // ★ 网格格式（GLB/GLTF/STL/OBJ）灯光（2026-09-25 质量审计修复）：此前场景只有背景色、
      //   无任何光源 → 这类用 MeshStandardMaterial 的模型渲染成全黑（"格式没法加载处理"假象）。
      //   高斯族由 Spark 自带着色器，不受场景光影响；这里只补网格格式所需的基础照明。
      const ambient = new THREE.AmbientLight(0xffffff, 0.85);
      scene.add(ambient);
      const keyLight = new THREE.DirectionalLight(0xffffff, 1.1);
      keyLight.position.set(5, 8, 5);
      scene.add(keyLight);
      const fillLight = new THREE.DirectionalLight(0xbcd0ff, 0.5);
      fillLight.position.set(-4, -2, -3);
      scene.add(fillLight);
      const hemi = new THREE.HemisphereLight(0xffffff, 0x202535, 0.6);
      scene.add(hemi);

      const camera = new THREE.PerspectiveCamera(50, mount.clientWidth / Math.max(1, mount.clientHeight), 0.05, 2000);
      camera.position.set(0, 1.2, 2.5);
      cameraRef.current = camera;

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.set(0, 0.4, 0);
      controls.update();
      controlsRef.current = controls;

      // ★ 双击镜头重焦（2026-09-29，对齐 SuperSplat 习惯）：双击模型 → 以当前相机位置为镜头中心，
      //   把环绕中心（controls.target）平滑迁移到双击命中点；相机 position 保持不变。
      //   高斯泼溅 SplatMesh 无三角面、标准 raycaster 打不中 → 退化为包围球/盒近似交点
      //   （与 Base3DViewer.getClickPoint 同口径，命中落在模型包围几何上，观感足够自然）。
      const onDblClick = (e: MouseEvent) => {
        const canvas = renderer.domElement;
        const rect = canvas.getBoundingClientRect();
        const ndc = new THREE.Vector2(
          ((e.clientX - rect.left) / rect.width) * 2 - 1,
          -((e.clientY - rect.top) / rect.height) * 2 + 1,
        );
        const cam = cameraRef.current;
        const ct = controlsRef.current;
        const model = splatRef.current;
        if (!cam || !ct || !model) return;

        const ray = new THREE.Raycaster();
        ray.setFromCamera(ndc, cam);
        let point: THREE.Vector3 | null = null;

        // 方案 1：标准 raycaster（GLB / 网格族格式有效）
        const hits = ray.intersectObject(model, true);
        if (hits.length > 0) point = hits[0].point.clone();
        else {
          // 方案 2/3：SplatMesh 无三角面 → 包围球/盒近似
          const box = new THREE.Box3().setFromObject(model);
          if (!box.isEmpty()) {
            const center = box.getCenter(new THREE.Vector3());
            const size = box.getSize(new THREE.Vector3());
            const radius = Math.max(size.x, size.y, size.z) / 2;
            const spherePt = new THREE.Vector3();
            if (ray.ray.intersectSphere(new THREE.Sphere(center, radius), spherePt)) point = spherePt;
            else {
              const boxPt = new THREE.Vector3();
              if (ray.ray.intersectBox(box, boxPt)) point = boxPt;
            }
          }
        }
        // 终极兜底：沿视线方向、以当前 target 距离放置（保证任何点击都能重焦，不抛空）
        if (!point) {
          point = cam.position.clone().add(
            ray.ray.direction.clone().normalize().multiplyScalar(cam.position.distanceTo(ct.target)),
          );
        }

        // ★ 停止旧 tween，避免连续双击叠加抖动
        dblClickTweenRef.current?.stop();
        const cur = ct.target.clone();
        const tween = new Tween({ x: cur.x, y: cur.y, z: cur.z })
          .to({ x: point.x, y: point.y, z: point.z }, 450)
          .easing(Easing.Quadratic.InOut)
          .onUpdate(({ x, y, z }) => { ct.target.set(x, y, z); ct.update(); })
          .onComplete(() => { ct.target.copy(point!); ct.update(); })
          .start();
        dblClickTweenRef.current = tween;
        TWEEN.add(tween);
      };
      renderer.domElement.addEventListener('dblclick', onDblClick);

      // ★ 对齐 Base3DViewer（2026-09-29 三栈 A/B 实测铁律）：demo 与前台必须同内核同传参，
      //   demo 此前裸 `new SparkRenderer({ renderer })` 用 Spark 默认 blur=0.3（最糊档），
      //   导致「测试界面」终态画面与真实前台观感脱节、被误判为四层管线降质。
      //   blur 0.30→1.34 / 0.12→1.57 / 0.00→1.94（同模型梯度清晰度，viewer26=6.02）。
      //   0.12 在保留 AA 前提下 +17%，是稳妥起点；maxStdDev √5 防颗粒、minAlpha 0.008 防斑秃。
      const spark = new SparkRenderer({
        renderer,
        maxStdDev: Math.sqrt(5),
        minAlpha: 0.008,
        blurAmount: 0.12,
        premultipliedAlpha: true,
        depthWrite: false,
        depthTest: true,
      });
      sparkRef.current = spark;
      scene.add(spark);

      // ★ 后处理链（2026-09-29 深度评估，见 MEMORY §4 + _probe-post.mjs 控制实验）：
      //   RenderPass(场景) → OutputPass(ACES 色调+色彩管理) → unsharp 锐化。
      //   Spark 渲染进 composer RT 时按 RT 的 linear 色空间自动输出线性（spark.module.js:13828），
      //   由 OutputPass 统一做 ACES + sRGB 编码，无二次编码风险；unsharp amount=0.6 实测 +67% 清晰度。
      const composer = new EffectComposer(renderer);
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(mount.clientWidth, mount.clientHeight);
      composer.addPass(new RenderPass(scene, camera));
      composer.addPass(new OutputPass());
      const unsharp = new ShaderPass(UnsharpShader);
      unsharp.uniforms.amount.value = 0.6;
      unsharp.uniforms.resolution.value.set(renderer.domElement.width, renderer.domElement.height);
      composer.addPass(unsharp);
      composerRef.current = composer;
      unsharpPassRef.current = unsharp;
      // ★ 不放地面网格（用户要求：纯测试技术效果，网格面板干扰观察）

      // ★ 渲染循环全部走 refs（而非闭包局部变量）：GPU 崩溃恢复重建场景后，
      //   新场景/新相机/新 Spark 无缝接入同一段循环代码
      let frames = 0;
      let last = performance.now();
      const loop = () => {
        rafRef.current = requestAnimationFrame(loop);
        const sc = sceneRef.current;
        const cam = cameraRef.current;
        const sp = sparkRef.current;
        const ct = controlsRef.current;
        if (!sc || !cam || !sp || !ct) return;
        // ★ 权威用法（Base3DViewer:1630 同款）：必须传 scene —— 缺 scene 会每帧抛「No next accumulator」
        sp.update({ scene: sc, camera: cam });
        // ★ 屏幕空间深度边缘（视角无关轮廓）：舱内自带节流，与列高判定取并集
        skeletonRef.current?.refreshDepthEdges?.(cam);
        const composer = composerRef.current;
        if (composer) composer.render();
        else renderer.render(sc, cam);
        ct.update();
        TWEEN.update();   // ★ 双击重焦 tween 推进（2026-09-29）
        frames += 1;
        const now = performance.now();
        if (now - last >= 500) {
          setFps(Math.round((frames * 1000) / (now - last)));
          frames = 0;
          last = now;
        }
      };
      rafRef.current = requestAnimationFrame(loop);

      const onResize = () => {
        if (!mount) return;
        camera.aspect = mount.clientWidth / Math.max(1, mount.clientHeight);
        camera.updateProjectionMatrix();
        renderer.setSize(mount.clientWidth, mount.clientHeight);
        const composer = composerRef.current;
        if (composer) {
          composer.setPixelRatio(renderer.getPixelRatio());
          composer.setSize(mount.clientWidth, mount.clientHeight);
          unsharpPassRef.current?.uniforms.resolution.value.set(
            renderer.domElement.width,
            renderer.domElement.height,
          );
        }
      };
      window.addEventListener('resize', onResize);
      // ★ 容器尺寸观察（2026-09-26 面板收缩配套）：收起/展开面板只改容器宽度、
      //   window 尺寸不变 → window resize 不触发，画布会留在旧尺寸。ResizeObserver 补位。
      const panelRo = new ResizeObserver(() => onResize());
      panelRo.observe(mount);

      cleanupScene = () => {
        window.removeEventListener('resize', onResize);
        panelRo.disconnect();
        renderer.domElement.removeEventListener('webglcontextlost', onContextLost, false);
        renderer.domElement.removeEventListener('dblclick', onDblClick);   // ★ 双击重焦监听清理（2026-09-29）
        dblClickTweenRef.current?.stop();
        dblClickTweenRef.current = null;
        cancelAnimationFrame(rafRef.current);
        controls.dispose();
        spark.dispose();
        // ★ 与 Base3DViewer 对齐（forceContextLoss）：dispose() 只释放 three 资源、不归还
        //   WebGL 上下文槽位。GPU 崩溃恢复 / 反复切换模型会一次次新建上下文，
        //   不强制丢失的话很快撞上浏览器上下文上限（~16）→ 之后所有 3D 页面报 context lost。
        try { renderer.forceContextLoss(); } catch { /* 上下文已丢失时忽略 */ }
        renderer.dispose();
        composerRef.current?.dispose();
        composerRef.current = null;
        unsharpPassRef.current = null;
        if (renderer.domElement.parentElement === mount) mount.removeChild(renderer.domElement);
      };
      return true;
    };

    if (!initScene()) {
      setFatal(FATAL_TEXT);
    }
    return () => {
      disposed = true;
      cleanupScene();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 应用「数据库方向校正 + 测试态翻转」（2026-09-25 定稿）：
   *  基础 = modelTransform（rotation/position/scale，与生产端 Base3DViewer 同源）；
   *  翻转 = 在基础 rotation.z 上叠加 π×n 并按视觉中心平移（调试态，加载即复位）。 */
  const applyFlip = useCallback((obj: THREE.Object3D | null) => {
    if (!obj) return;
    const t = baseTransformRef.current;
    const br = t?.rotation ?? [0, 0, 0];
    const bp = t?.position ?? [0, 0, 0];
    const bs = t?.scale ?? 1;
    const n = ((flipCountRef.current % 2) + 2) % 2;   // 只区分正/反（0 或 1 个 π）
    obj.rotation.set(br[0], br[1], br[2] + Math.PI * n);
    obj.scale.setScalar(bs);
    if (n === 0) {
      obj.position.set(bp[0], bp[1], bp[2]);
    } else {
      // 绕视觉中心翻转：p → R·p + position，令 R·pivot + position = pivot → position = 2·pivot（父空间近似，调试够用）
      const pivot = pivotRef.current;
      obj.position.set(bp[0] + pivot.x * 2, bp[1] + pivot.y * 2, bp[2]);
    }
  }, []);

  /** ★ 一键翻转 180°（测试用，不写数据库、不改模型库） */
  const flipModel = useCallback(() => {
    flipCountRef.current += 1;
    applyFlip(splatRef.current);
    applyFlip(skeletonRef.current?.points ?? null);
    log(`↻ 已翻转 180°（第 ${flipCountRef.current} 次；仅调试·绕视觉中心·不落库·加载新模型自动复位）`);
  }, [applyFlip, log]);

  /** 清理当前 SplatMesh + 骨架点云 */
  const clearAll = useCallback(() => {
    const scene = sceneRef.current;
    if (scene && splatRef.current) {
      scene.remove(splatRef.current);
      try { splatRef.current.dispose(); } catch { /* ignore */ }
      splatRef.current = null;
    }
    skeletonRef.current?.disposeNow();
    skeletonRef.current = null;
    // ★ 禁止清扫场景根上的 _SparkRenderer（2026-09-26 回归撤销）：那不是「残留」，
    //   而是本组件挂载时创建的常驻泼溅渲染体（scene.add(spark)，sparkRef 持有）。
    //   按类名摘除它 ⇒ 泼溅接管后无人渲染 SplatMesh ⇒ 加载完成黑屏（FPS 正常、
    //   readPixels 全黑、场景根无渲染体，实测定位）。「加载期巨盘」的真凶是骨架
    //   着色器把 minPx 钳制写在 sizeAttenuation 之前（pointCloudSkeleton v4 已修），
    //   幽灵渲染体属误判。切换模型 dispose SplatMesh 即可，Spark 会自行跳过已释放数据。
  }, []);

  /** ★ 用实时包围盒取景。平坦场景自动抬仰角。 */
  const fitCameraToBox = useCallback(async (box: THREE.Box3, tag: string) => {
    const canvas = rendererRef.current?.domElement;
    const cam = cameraRef.current;
    const controls = controlsRef.current;
    if (!canvas || !cam || !controls) return;
    for (let i = 0; i < 30 && canvas.clientWidth === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 100));   // 等画布有尺寸（aspect=NaN 会取景错）
    }
    const fit = SmartCenteringEngine.calculateFit(new THREE.Object3D(), canvas, {
      margin: 1.6, trimThreshold: 0.05, preferAxis: 'auto', autoCenter: true,
      boundsOverride: box,   // ★ 字节流解析的真实盒（最可靠）
    });
    // 平坦场景（高 << 水平跨度）：仰角抬到 ~38°，避免"细线"贴边视角
    const size = box.getSize(new THREE.Vector3());
    // ★ far 自适应（2026-09-24 实测）：西红柿首富 bbox 达 37 万单位（means min/max 域大），
    //   固定 far=2000 时模型整体落在远裁剪面之外 → 画面全空（"白屏"假象之一）。
    //   超大 bbox 模型必须按对角线扩远裁剪面。
    const diag = size.length();
    if (cam.far < diag * 10) {
      cam.far = diag * 10;
      cam.updateProjectionMatrix();
    }
    const hMax = Math.max(size.x, size.z);
    if (size.y > 0 && size.y < hMax * 0.35) {
      const dir = fit.cameraPosition.clone().sub(fit.modelCenter);
      const horiz = Math.hypot(dir.x, dir.z);
      if (horiz > 1e-6) {
        const dist = dir.length();
        dir.y = Math.tan(THREE.MathUtils.degToRad(38)) * horiz;
        dir.setLength(dist);
        fit.cameraPosition.copy(fit.modelCenter).add(dir);
        log('平坦场景：仰角自动抬到 ~38°');
      }
    }
    // ★ 相机动画飞向取景点（700ms）：取景框变化不再表现为"模型坐标跳了"（用户实测反馈）
    animateCameraTo(cam, controls, fit.cameraPosition, fit.modelCenter, 700);
    pivotRef.current.copy(fit.modelCenter);   // 翻转枢轴 = 视觉中心
    const s = box.getSize(new THREE.Vector3());
    log(`${tag}：尺寸 (${s.x.toFixed(2)}, ${s.y.toFixed(2)}, ${s.z.toFixed(2)})，中心 (${fit.modelCenter.x.toFixed(2)}, ${fit.modelCenter.y.toFixed(2)}, ${fit.modelCenter.z.toFixed(2)})`);
    // ★ console 镜像（2026-09-27）：e2e harness 只收 console 不收页面日志面板——
    //   取景次数/落点轨迹进 harness 日志，「相机俯冲/二次飞行」类问题不用猜。
    console.info(`[FIT] ${tag} size=(${s.x.toFixed(1)},${s.y.toFixed(1)},${s.z.toFixed(1)}) center=(${fit.modelCenter.x.toFixed(1)},${fit.modelCenter.y.toFixed(1)},${fit.modelCenter.z.toFixed(1)}) cam=(${fit.cameraPosition.x.toFixed(1)},${fit.cameraPosition.y.toFixed(1)},${fit.cameraPosition.z.toFixed(1)})`);
  }, [log]);

  /** 加载模型：共享渐进管线（与主链路同源）→ 骨架先行 → 泼溅接管。
   *  ★ 刻意不用运行时 lod（实测：建树阻塞接管 ~20s/193 万点，且帧率无可测收益）——
   *    泼溅级渐进细化走 .RAD 离线路线（方案 P2）。
   *  ★ camCfg（模型库镜头参数）：有值 → 开载即飞到保存机位，并跳过骨架/完整盒自动取景
   *    （模型自带镜头就是"正立不倒"的权威视角，2026-09-24 用户反馈）。 */
  const loadModel = useCallback(async (targetUrl: string, camCfg?: { position: [number, number, number]; target: [number, number, number] } | null, modelTransform?: { rotation: [number, number, number]; position: [number, number, number]; scale: number } | null) => {
    // ★ 切换即消掉：先中止上一轮加载（停下载/停解码/释放中间缓冲），再清场景
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const signal = ac.signal;
    clearAll();
    flipCountRef.current = 0;   // ★ 加载新模型即复位翻转（调试态不跨模型残留，避免"每个模型都歪"的误读）
    dotLoggedRef.current = false;   // ★ 点径读数随模型换届（每模型重新报一次自适应值）
    setSplatCount(null);
    setLoading(true);
    setProgress(0);
    reset();
    log(`开始加载 ${targetUrl}`);
    log(`渐进模式：${outlineFirst ? '轮廓骨架（全模型剪影先呈现，再写实充实）' : '逐渐写实（顺序点云一点点显现）'}`);
    const t0 = performance.now();
    const seq = ++loadSeqRef.current;

    cameraOverrideRef.current = camCfg ?? null;
    baseTransformRef.current = modelTransform ?? null;   // ★ 方向校正与生产端同源（不应用=倒立）
    lastLoadArgsRef.current = { cfg: camCfg ?? null, mt: modelTransform ?? null };
    const cam0 = cameraRef.current;
    const ctl0 = controlsRef.current;
    if (camCfg && cam0 && ctl0) {
      // ★ 机位距离决定 far 下限（保存机位可能很远；far 不够整个模型被裁剪）
      const dist = Math.hypot(camCfg.position[0] - camCfg.target[0], camCfg.position[1] - camCfg.target[1], camCfg.position[2] - camCfg.target[2]);
      if (cam0.far < dist * 10) {
        cam0.far = dist * 10;
        cam0.updateProjectionMatrix();
      }
      // ★ 保存 fov 一并还原 —— ★★ 视场语义必须对齐 viewer26（2026-09-25 实测不一致根因）：
      //   viewer26 applyCamera（m10-renderer.js）横屏时 horizontalFov=true，即保存的 fov 75
      //   是【水平】视场（等效垂直 fov 仅 ~46-50°）；three.js fov 是【垂直】视场。
      //   直接赋值=超广角，取景比展厅参照「拉远+畸变」（用户截图对比实锤）。
      //   横屏：vfov = 2·atan(tan(hfov/2)/aspect)；竖屏 viewer26 本身就按垂直用，原样还原。
      const fov = (camCfg as { fov?: number }).fov;
      if (typeof fov === 'number' && fov >= 20 && fov <= 120) {
        const aspect = cam0.aspect || 1;
        const vfov = aspect > 1
          ? (2 * Math.atan(Math.tan((fov * Math.PI) / 360) / aspect) * 180) / Math.PI
          : fov;
        if (Math.abs(cam0.fov - vfov) > 0.01) {
          cam0.fov = vfov;
          cam0.updateProjectionMatrix();
        }
      }
      animateCameraTo(cam0, ctl0, new THREE.Vector3(...camCfg.position), new THREE.Vector3(...camCfg.target), 700);
      pivotRef.current.set(...camCfg.target);
      log('🎯 已采用模型库镜头参数（跳过自动取景；机位/注视点/fov 原样还原）');
    }

    try {
      let lastBox: THREE.Box3 | null = null;
      let earlyFitBox: THREE.Box3 | null = null;
      // ★★ 密集盒精化一次性开关（2026-09-27 floater 取景修复）：
      //   起点取景用的 means 盒包含离群 floater splat（西红柿 means 盒对角线 ~37 vs
      //   密集盒 ~13）→ 按 means 取景相机偏远、floater 泼溅挂在相机与场景之间，
      //   渐现期糊满屏（终态模糊特写实证）。精化时机 = 密集盒【收敛稳定】后
      //   （剪影点里 floater 份额被体素去重放大，过早的密集盒仍被撑大——实测
      //   西红柿 30% 填充时 915 单位 vs 真实 ~13；填充点把 floater 稀释到 2% 分位
      //   以下盒子才可信）。稳定后、泼溅上屏前完成飞行 → 无模糊窗口。
      let denseFitRefined = false;
      /**
       * 骨架生命周期：创建→挂场景（同翻转态）；null=无缝衔接开始仅清引用。
       * ★ skeletonUsed 必须在这里置位（2026-09-25）：此前只在 ply/splat/spz 分支从
       *   返回值读取，SOG/meta.json 走 ModelLoader 分支恒 false → 明明骨架已上屏
       *   却打印「未走骨架：原生解码路径」，误导排查方向。
       */
      let skeletonUsed = false;
      const handleSkeleton = (sk: SkeletonLike | null) => {
        if (seq !== loadSeqRef.current) return;
        if (!sk) {
          // 骨架退场（无缝衔接开始）：完整盒与早取景盒**相近就不再二次取景**（避免坐标跳变感知）
          skeletonRef.current = null;
          // ★ 库机位权威（2026-09-25 定稿）：有机位就**永不**二次取景/尺度校验——
          //   室内机位（距焦点几米）被比值校验误杀推到墙外 = 「萎缩一坨」的元凶。
          //   机位不对的模型在展厅里重新拍摄即可（数据修复，非代码魔法）。
          //   ★ 密集盒取景是泼溅期的正确机位（floater 已剔除）——退场校验保留。
          if (!cameraOverrideRef.current && lastBox && !lastBox.isEmpty() && (!earlyFitBox || !boxesSimilar(earlyFitBox, lastBox))) {
            void fitCameraToBox(lastBox, '自动取景（完整盒）');
          }
          return;
        }
        applyFlip(sk.points);
        sceneRef.current?.add(sk.points);
        skeletonRef.current = sk;
        skeletonUsed = true;
        log(`⚡ 骨架先行：总 ${(sk.totalCount / 10000).toFixed(1)} 万点${outlineFirst ? '（轮廓模式：全模型剪影先呈现）' : '，边下边充实上屏'}`);
        // 轮询：解析达 30%（或 ≥3 万点）早取景——点序空间偏斜的文件越晚取越准
        const iv = window.setInterval(() => {
          if (skeletonRef.current !== sk) { window.clearInterval(iv); return; }
          if (sk.parsedCount === 0) return;
          // ★ 盒变换到世界系（骨架已应用 modelTransform，取景/机位校验必须用世界盒——与 Base3DViewer 同源）
          sk.points.updateMatrixWorld(true);
          lastBox = sk.getDenseBBox().clone().applyMatrix4(sk.points.matrixWorld);   // ★ 密集盒：离群 floaters 不参与取景/机位校验
          // ★ 计数交接守卫（2026-09-26）：泼溅接管后（splatRef 已就位）骨架轮询必须停写
          //   计数——骨架 parsedCount（如 89.7万）会周期性覆盖渐现水位（onWatermark 直供），
          //   HUD 表现为「89.7万 → 157万 → 掉回 89.7万」反复倒车（浏览器采样实锤）。
          if (!splatRef.current) setSplatCount(sk.parsedCount);
          if (cameraOverrideRef.current) {
            // ★ 库机位权威：不做任何尺度校验/重拟合（2026-09-25 定稿，见骨架退场注释）
            return;
          }
          const need = sk.totalCount > 0 ? Math.max(30000, Math.floor(sk.totalCount * 0.3)) : 30000;
          if (!earlyFitBox && sk.parsedCount >= need && !lastBox.isEmpty()) {
            earlyFitBox = lastBox.clone();
            void fitCameraToBox(earlyFitBox, '骨架自动取景');
          } else if (earlyFitBox && !denseFitRefined && !lastBox.isEmpty()) {
            // ★★ 剪影密集盒精化（2026-09-27 floater 取景修复，r8 定稿）：
            //   时机 = 剪影上屏后的【首个轮询拍点】——SOG 轮廓先行模式下剪影前
            //   parsedCount 恒为 0，首个非零拍点 = 剪影刚上屏（时机天然精确，
            //   不需要平台/水位启发式——r5 的假平台（缓存落盘窗口）、r6 的 60% 水位
            //   都被实测证伪）。剪影密集盒剔除 floater：
            //   · 诚实文件（means 盒≈真域）：boxesSimilar → 零飞行，无扰动；
            //   · 谎报文件（西红柿 meta 盒 24 单位 vs 真域 ~480，起点取景=云内机位，
            //     近处尘点被衰减成白亮大点、均亮 208/薄膜带状）：一次性飞到剪影
            //     密集盒机位，薄膜全程在正确机位呈现全模型微尘。
            //   退场「完整盒」取景保留作最终校正（填充稀释 floater 后盒子更紧）。
            denseFitRefined = true;
            if (!boxesSimilar(earlyFitBox, lastBox)) {
              earlyFitBox = lastBox.clone();
              void fitCameraToBox(earlyFitBox, '剪影密集盒取景（剔除 floater）');
            }
          }
          // ★ 本模型生效点径读数落日志（每个模型的自适应值一眼可见，不必猜参数）
          if (!dotLoggedRef.current) {
            const world = (sk.points.material as THREE.PointsMaterial).size;
            const d = lastBox.getSize(new THREE.Vector3()).length();
            log(`📏 点径自适应：密集盒对角线 ${d.toFixed(3)} → 世界点径 ${world.toExponential(2)}（系数 1/${Math.round(1 / dot.sizeCoef)}，增益 ×${dot.gain.toFixed(2)}）`);
            dotLoggedRef.current = true;
          }
        }, 250);
      };

      // ★ 起点取景（2026-09-26「大像素窗口」定案）：meta.json 自带 means.mins/maxs，
      //   加载起点（骨架还没解出 30% 时）就能拿到包围盒把相机放对——消灭此前
      //   「默认近机位 + 泼溅渐进」糊满屏大圆盘的头 7~10s。库机位权威规则不破：
      //   有 cameraOverride（库模型带机位）时不抢。取景失败静默跳过，不阻塞加载。
      if (!cameraOverrideRef.current && /meta\.json(?:$|\?)/i.test(targetUrl)) {
        try {
          const r = await fetch(targetUrl, { signal });
          if (r.ok && seq === loadSeqRef.current) {
            const meta = await r.json();
            const mins = meta?.means?.mins;
            const maxs = meta?.means?.maxs;
            if (Array.isArray(mins) && Array.isArray(maxs) && mins.length === 3 && maxs.length === 3) {
              const box = new THREE.Box3(new THREE.Vector3(...mins), new THREE.Vector3(...maxs));
              if (!box.isEmpty()) {
                await fitCameraToBox(box, '起点取景（meta 包围盒）');
                earlyFitBox = box;   // ★ 占住早取景位：骨架 30% 轮询不再「从零」取景（防坐标二次跳变）
                // ★ means 盒含 floater，密集盒精化可在 30% 轮询时一次性接管（见 denseFitRefined）
              }
            }
          }
        } catch { /* 起点取景失败不阻塞加载；后续骨架早取景兜底 */ }
      }

      // ★ 闭环路由（2026-09-24 修复 SOG 黑屏）：loadGaussianProgressive 只认 PLY/.splat/.spz
      //   （定长字节布局可边下边解）；其余格式（.sog 包/meta.json 流式/rad/ksplat/glb）必须走
      //   ModelLoader——否则 ZIP/JSON 会被当裸高斯字节塞给 SplatMesh → Spark worker 报错黑屏。
      const isGaussianFile = /\.(ply|splat|spz)(?:$|\?)/i.test(targetUrl);
      let loaded: unknown;
      if (isGaussianFile) {
        const r = await loadGaussianProgressive(targetUrl, {
          onProgress: (p) => {
            if (seq !== loadSeqRef.current) return;
            setProgress(p);
          },
          onSkeleton: handleSkeleton,
          // ★ 剪影上屏/采样不可用等关键阶段直通页面日志（可当版本指纹：看到「⚡ 轮廓剪影」=新代码）
          onStage: (msg) => {
            if (seq !== loadSeqRef.current) return;
            log(`⏳ ${msg}`);
          },
          outlineFirst,   // ★ 渐进模式：先轮廓骨架 / 直接渐进写实
          fileType: /\.splat$/i.test(targetUrl) ? (SplatFileType.SPLAT as never) : undefined,
          // ★★ 视口提供者（2026-09-27「真达标」）：把当前相机 + 画布尺寸交给加载器，
          //   供「彩色填充 ≥80% 覆盖率」的**真实屏幕投影实测**门控（不再靠面积估算）。
          getViewport: () => {
            const cam = cameraRef.current;
            const w = rendererRef.current?.domElement?.width ?? 0;
            const h = rendererRef.current?.domElement?.height ?? 0;
            return cam && w > 0 && h > 0 ? { camera: cam, width: w, height: h } : null;
          },
          signal,
        });
        skeletonUsed = r.skeletonUsed || skeletonUsed;
        loaded = r.model;
      } else {
        loaded = (await ModelLoader.load(targetUrl, (p) => {
          if (seq !== loadSeqRef.current) return;
          setProgress(p.progress);
        }, undefined, {
          onSkeleton: handleSkeleton,
          outlineFirst,   // ★ 渐进模式对 SOG/meta.json 同样生效（抽样剪影先行/纯顺序加密）
          // ★★ 视口提供者（2026-09-27 统一标准）：SOG/meta.json 也要做真实覆盖率门控，
          //   否则「四个格式同一套判据」在这条路径上缺失（此前只有 PLY 接了）。
          getViewport: () => {
            const cam = cameraRef.current;
            const w = rendererRef.current?.domElement?.width ?? 0;
            const h = rendererRef.current?.domElement?.height ?? 0;
            const r = cam && w > 0 && h > 0 ? { camera: cam, width: w, height: h } : null;
            // ★ 诊断探针（2026-09-27）：闭环定标是否拿到视口，直接决定密度上限能否定标
            (window as unknown as Record<string, unknown>).__wbVpProbe = {
              hasCam: !!cam, hasRenderer: !!rendererRef.current, w, h, ok: !!r,
              at: Math.round(performance.now()),
            };
            return r;
          },
          // ★ SOGS 自解码阶段直通页面日志（ZIP 解包/解码/打包全程可见）
          onStage: (msg) => {
            if (seq !== loadSeqRef.current) return;
            log(`⏳ ${msg}`);
          },
          // ★★ ZIP 包内 meta 起点取景（2026-09-27「假立体小盒子」修复）：与上方
          //   meta.json 起点取景（718 行）同语义——ZIP 的 meta 在包内，解包即回调；
          //   早取景盒占位后骨架 30% 轮询不再二次取景（防坐标跳变）。库机位权威不破。
          onMeansBBox: (mins, maxs) => {
            if (seq !== loadSeqRef.current || cameraOverrideRef.current || earlyFitBox) return;
            const box = new THREE.Box3(new THREE.Vector3(...mins), new THREE.Vector3(...maxs));
            if (!box.isEmpty()) {
              earlyFitBox = box;
              void fitCameraToBox(box, '起点取景（SOG 包内 meta）');
            }
          },
          // ★ 渐现水位直连 HUD 计数（2026-09-26）：packed.getNumSplats() 会被 Spark
          //   排序器回写污染（实测 89.7万→139万→倒退 89.7万 乱跳），轮询只作兜底
          onWatermark: (n) => {
            if (seq !== loadSeqRef.current) return;
            if (n > 1) setSplatCount(n);
          },
          signal,
        })).model;
      }
      // ★ 迟到结果兜底（abort 已覆盖绝大多数；万一竞态漏网）——不 dispose 就是数百 MB 显存泄漏
      if (seq !== loadSeqRef.current) {
        (loaded as unknown as { dispose?: () => void })?.dispose?.();
        return;
      }

      const splat = loaded as unknown as SplatMesh;
      applyFlip(splat);                    // 翻转态延续到泼溅网格
      splatRef.current = splat;
      sceneRef.current?.add(splat);

      const packed = splat.packedSplats as unknown as { getNumSplats?: () => number } | undefined;
      const packedCount = packed?.getNumSplats?.() ?? 0;
      // ★ 渐现期计数跟随（2026-09-25）：真高斯渐现是「渐进改 packed.numSplats（1→全量）」的
      //   零上传渲染门控，加载完成那一瞬 numSplats 刚被设为 1 —— 若只在此时读一次，
      //   UI 计数会定格 0.0万，填充再热闹计数也不动（用户观感 = 卡住/断续）。
      //   250ms 轮询直读 getNumSplats()，与骨架轮询同节奏；切模型时随 splatRef 换届自停。
      if (packed?.getNumSplats) {
        // ★ 单调锁存（2026-09-26）：getNumSplats() 会被 Spark 排序器回写污染（实测
        //   89.7万→139.1万→倒退 89.7万），渐现期计数只升不降；渐现主水位由
        //   onWatermark 回调直供，此处轮询仅作无回调路径（PLY/SPZ 等）的兜底。
        let lastN = packedCount;
        const iv = window.setInterval(() => {
          if (splatRef.current !== splat) { window.clearInterval(iv); return; }
          const n = packed.getNumSplats?.() ?? 0;
          if (n > lastN) { lastN = n; setSplatCount(n); }
        }, 250);
      }
      if (packedCount > 1) setSplatCount(packedCount);
      setLoading(false);
      setProgress(100);
      log(`✅ 泼溅接管（全程 ${((performance.now() - t0) / 1000).toFixed(2)}s，骨架无缝衔接）${skeletonUsed ? '' : '（未走骨架：原生解码路径）'}`);
      if (packedCount === 0 && skeletonRef.current) {
        log('⚠️ 泼溅解码 0 点：已保留骨架点云显示（Spark 解码异常兜底）');
      }
      // ★ 网格格式（GLB/STL/OBJ）无骨架取景盒 → 用模型本体包围盒补一次自动取景
      //   （gaussian 族走骨架 lastBox 已取景；此处只补缺相机参数又无骨架的网格模型，避免停默认机位跑出画面）
      if (!lastBox) {
        if (!cameraOverrideRef.current) {
          const box = new THREE.Box3().setFromObject(loaded as THREE.Object3D);
          if (!box.isEmpty()) void fitCameraToBox(box, '网格模型自动取景');
          else log('（无可靠包围盒：保持默认机位，可用鼠标导航寻找模型）');
        } else {
          log('（无可靠包围盒：保持默认机位，可用鼠标导航寻找模型）');
        }
      }
    } catch (e) {
      // ★ 已切换模型：旧加载被 abort 中止属预期行为，静默处理（新一轮已接手）
      if (signal.aborted || (e instanceof Error && e.name === 'AbortError')) {
        return;
      }
      if (seq !== loadSeqRef.current) return;
      // ★ 错误可读化：Spark worker/网络层抛的未必是 Error（此前显示 "undefined" 无法定位）
      let msg: string;
      if (e instanceof Error) msg = e.message;
      else if (typeof e === 'string') msg = e;
      else {
        try { msg = JSON.stringify(e) ?? String(e); } catch { msg = String(e); }
      }
      log(`❌ 加载失败：${msg}${/404/.test(msg) ? '（文件不存在：库记录与磁盘不一致，请重新入库该模型）' : ''}`);
      console.error('[SparkLodDemo] 加载失败原始错误:', e);
      // ★ 失败路径必须清骨架：否则点云永远叠在画布上（本体永远不会来接它）
      skeletonRef.current?.disposeNow();
      skeletonRef.current = null;
      setLoading(false);
    }
  }, [applyFlip, clearAll, fitCameraToBox, log, reset, outlineFirst]);
  // ★ WebGL 崩溃自动恢复的桥接（场景 effect 通过 ref 调用最新加载器，避免依赖循环）
  loadModelRef.current = loadModel;

  /** ★ 点径读数轮询（400ms）：把「自适应算出来的值」变成可见数字，参数不再靠猜 */
  useEffect(() => {
    const iv = window.setInterval(() => {
      const sk = skeletonRef.current;
      const cam = cameraRef.current;
      const canvas = rendererRef.current?.domElement;
      if (!sk || !cam || !canvas) return;
      const box = sk.getDenseBBox();
      if (box.isEmpty()) return;
      const world = (sk.points.material as THREE.PointsMaterial).size;
      const dist = Math.max(1e-6, cam.position.distanceTo(box.getCenter(new THREE.Vector3())));
      const h = canvas.clientHeight || 600;
      // ★ 调试出口：相机位置镜像（判定「填充期上半 / 终态下半」是取景变了还是模型位移）
      ((window as unknown as { __wbCam?: Record<string, unknown> }).__wbCam ??= {});
      const wc = (window as unknown as { __wbCam: Record<string, unknown> }).__wbCam;
      wc.pos = [+cam.position.x.toFixed(2), +cam.position.y.toFixed(2), +cam.position.z.toFixed(2)];
      wc.fov = cam.fov;
      // ★ 探针出口：pointCloudSkeleton 的骨架渲染快照（window.__wbFill.viz / __wbSkSnap）
      //   要拿相机回算「已上屏点的屏幕投影栅格」，故在此镜像相机对象。
      (window as unknown as { __wbCamObj?: unknown }).__wbCamObj = cam;
      // ★ 世界点径 → 屏幕像素（sizeAttenuation 公式反解）：clamp 前的原始投影尺寸
      const px = (world / (2 * dist * Math.tan((cam.fov * Math.PI) / 360))) * h;
      setDotRead({ diag: box.getSize(new THREE.Vector3()).length(), world, px });
    }, 400);
    return () => window.clearInterval(iv);
  }, []);

  /** 首次自动加载默认预设（★ StrictMode 双执行守卫：didInitRef 只放行一次，清理函数不重置） */
  const didInitRef = useRef(false);
  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    {
      const p0 = PRESETS.find((p) => p.url === url);
      void loadModel(url, undefined, p0?.flip180 ? DEFAULT_GAUSSIAN_FLIP : null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div style={{ display: 'flex', height: '100vh', background: '#0d0f16', color: '#dfe3ee', fontFamily: 'ui-sans-serif, system-ui' }}>
      {/* 控制栏（可收缩：收起后画布占满全宽，方便整体查看渲染效果） */}
      {leftOpen ? (
      <div style={{ width: 320, flex: '0 0 320px', padding: 16, overflowY: 'auto', borderRight: '1px solid #232738' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, margin: '0 0 4px' }}>
          <h2 style={{ fontSize: 16, margin: 0 }}>Spark 2.x 渐进加载验证 Demo</h2>
          <button
            onClick={() => setLeftOpen(false)}
            title="收起控制面板（整体查看渲染效果）"
            style={{ flex: '0 0 auto', width: 22, height: 22, borderRadius: 5, border: '1px solid #2a2f42', background: '#161927', color: '#8a90a3', cursor: 'pointer', fontSize: 12, lineHeight: 1 }}
          >‹</button>
        </div>
        <p style={{ fontSize: 11, color: '#8a90a3', margin: '0 0 12px', display: 'flex', alignItems: 'center' }}>
          骨架轮廓 → 点云写实 → 无缝衔接
          <HintIcon tip="Range 采样先出全模型剪影，顺序流持续充实写实；泼溅就绪后长过渡融合（无切换模型感）。PLY/.splat/.spz/meta.json(SOG) 全格式骨架先行。" />
        </p>

        <div style={{ fontSize: 12, marginBottom: 10 }}>
          <div style={{ color: '#8a90a3', marginBottom: 4, display: 'flex', alignItems: 'center' }}>
            渐进模式
            <HintIcon tip="PLY/.splat/.spz/SOG/meta.json 全格式生效：轮廓骨架=先出全模型稀疏剪影再写实充实；逐渐写实=跳过剪影，点云按序逐渐显现" />
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              onClick={() => setOutlineFirst(true)}
              title="先出全模型稀疏剪影（PLY=Range 采样；SOG=抽样解码），剪影完整呈现后再开始写实充实"
              style={{
                flex: 1, padding: '6px 8px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
                border: outlineFirst ? '1px solid #5b7cfa' : '1px solid #2a2f42',
                background: outlineFirst ? 'rgba(91,124,250,.14)' : '#161927', color: '#dfe3ee',
              }}
            >
              轮廓骨架
            </button>
            <button
              onClick={() => setOutlineFirst(false)}
              title="跳过剪影阶段：点云一点点逐渐显现（部分点云逐渐渲染，PLY 从文件头长到尾 / SOG 按序加密）"
              style={{
                flex: 1, padding: '6px 8px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
                border: !outlineFirst ? '1px solid #5b7cfa' : '1px solid #2a2f42',
                background: !outlineFirst ? 'rgba(91,124,250,.14)' : '#161927', color: '#dfe3ee',
              }}
            >
              逐渐写实
            </button>
          </div>
        </div>

        <div style={{ fontSize: 12, marginBottom: 10 }}>
          <div style={{ color: '#8a90a3', marginBottom: 4, display: 'flex', alignItems: 'center' }}>
            加载速度
            <HintIcon tip="只压缩时间轴，画质/点径/最终写实形态完全不变。1×=原始节奏；2×、4×=步数变少、每步更粗、整体更快；0.5×=过程更细腻、用时翻倍。不适用于已在途的加载" />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 6 }}>
            {SPEED_OPTIONS.map((s) => (
              <button
                key={s}
                onClick={() => applySpeed(s)}
                title={`${s}×：${s === 1 ? '原始节奏' : `${s > 1 ? '更快' : '更慢'}（用时约 ${s > 1 ? '÷' : '×'}${1 / s}）`}`}
                style={{
                  padding: '6px 4px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
                  border: Math.abs(speed - s) < 1e-6 ? '1px solid #5b7cfa' : '1px solid #2a2f42',
                  background: Math.abs(speed - s) < 1e-6 ? 'rgba(91,124,250,.14)' : '#161927', color: '#dfe3ee',
                }}
              >{s}×</button>
            ))}
          </div>
          <div style={{ fontSize: 10, color: '#8a90a3', marginTop: 5, lineHeight: 1.5 }}>
            生效：{getProgressiveSpeed()}× · 写实步长 {fillBatchSize().toLocaleString()} 点/步
            {Math.abs(speed - getProgressiveSpeed()) > 1e-9 && '（切到该档后下次加载生效）'}
          </div>
        </div>

        <div style={{ fontSize: 12, marginBottom: 10 }}>
          <div style={{ color: '#8a90a3', marginBottom: 4, display: 'flex', alignItems: 'center' }}>
            预设素材
            <HintIcon tip="走 /models 代理 → 根 models/ 目录；按钮两列排布节省纵向空间（悬停可看完整地址与大小）" />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {PRESETS.map((p) => (
              <button
                key={p.url}
                onClick={() => {
                  setUrl(p.url);
                  // ★ camCfg 一律传 undefined（2026-09-25 代码审查修复）：预设没有库镜头参数，
                  //   若沿用 lastLoadArgsRef 会串入"上一次点的库模型"的机位——看小猫却用大场景机位。
                  //   方向校正仍按预设自身的 flip180（预设文件无库记录，套 viewer26 兜底）。
                  void loadModel(p.url, undefined, p.flip180 ? DEFAULT_GAUSSIAN_FLIP : null);
                }}
                title={`${p.url}（${p.size}）`}
                style={{
                  textAlign: 'left', padding: '6px 8px',
                  borderRadius: 6, border: url === p.url ? '1px solid #5b7cfa' : '1px solid #2a2f42',
                  background: url === p.url ? 'rgba(91,124,250,.14)' : '#161927', color: '#dfe3ee', cursor: 'pointer',
                  fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="或输入任意 /models/xxx.ply"
            style={{ width: '100%', boxSizing: 'border-box', marginTop: 4, padding: '6px 8px', borderRadius: 6, border: '1px solid #2a2f42', background: '#161927', color: '#dfe3ee', fontSize: 12 }}
          />
        </div>

        {/* ★ 骨架点径调参（2026-09-25）：同一套参数对不同模型观感天差地别——
            默认全部按「模型密集盒对角线」现算（尺度不变），滑块只做人工微调，即时生效 */}
        <div style={{ fontSize: 12, marginBottom: 12, padding: 10, background: '#161927', borderRadius: 8, border: '1px solid #2a2f42' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ color: '#dfe3ee', fontWeight: 600 }}>骨架点径（自适应 + 微调）</span>
            <HintIcon tip="这些滑块只作用于骨架剪影层（加载前段）；写实泼溅层由模型数据驱动、不随滑块变化。加载完成后骨架已退场，此时拖滑块画面不会再变——属正常而非失控" />
            <button
              onClick={() => {
                setDot({ ...DEFAULT_SKELETON_DOT_TUNING });
                setSkeletonDotTuning(DEFAULT_SKELETON_DOT_TUNING);
                try { localStorage.removeItem(DOT_TUNE_STORAGE_KEY); } catch { /* ignore */ }
                log('↺ 点径已恢复默认（全部按模型对角线自适应）');
              }}
              style={{ padding: '3px 8px', borderRadius: 5, cursor: 'pointer', fontSize: 11, border: '1px solid #2a2f42', background: '#0f1119', color: '#8a90a3' }}
            >
              恢复默认
            </button>
          </div>
          <div style={{ fontSize: 10, color: '#6b7183', lineHeight: 1.6, marginBottom: 8 }}>
            生效值：1/{Math.round(1 / effectiveDot.sizeCoef)} 对角线 · ×{effectiveDot.holdScale.toFixed(1)} · ×{effectiveDot.gain.toFixed(2)} · px[{effectiveDot.minPx}~{effectiveDot.maxPx}]
            {dotMismatch.length > 0 && (
              <span style={{ color: '#f59e0b' }}>{` ⚠ 与滑块不一致（被其他代码覆盖：${dotMismatch.join('、')}）`}</span>
            )}
          </div>
          {/*
            ★ 面板审计（2026-09-26）：「定标系数 sizeCoef」已从面板移除。
            最终点径 = 模型密集盒对角线 × sizeCoef × gain —— 它与「整体增益」在数学上
            完全等价（都是最终尺寸的纯乘数），两个滑块做同一件事会互相干扰、且调参者
            分不清该动哪个；sizeCoef 是「换模型自动换值」的自适应量，不该手调。
            ⇒ 保留为内建常量（DEFAULT_SKELETON_DOT_TUNING），面板只留「整体增益」。
          */}
          <DotSlider
            label="剪影期倍率（薄膜层）" value={dot.holdScale}
            min={DOT_SAFE_DOMAIN.holdScale[0]} max={DOT_SAFE_DOMAIN.holdScale[1]} step={0.1}
            text={`×${dot.holdScale.toFixed(1)}`}
            hint="仅作用于第一层「白色薄膜」（hold 期）：值越大薄膜越连续（像一层膜），越小颗粒越分明。1.1 = 基准图标定值（2.0 会把颗粒糊成亮面，实测 grain 从 0.22 掉到 0.11）"
            onChange={(holdScale) => applyDot({ holdScale })}
          />
          <DotSlider
            label="整体增益" value={dot.gain}
            min={DOT_SAFE_DOMAIN.gain[0]} max={DOT_SAFE_DOMAIN.gain[1]} step={0.05}
            text={`×${dot.gain.toFixed(2)}`}
            hint="在自适应结果上整体放大/缩小（微调首选，不重定标即刻生效）。低于 0.75 剪影不可见"
            onChange={(gain) => applyDot({ gain })}
          />
          <DotSlider
            label="屏幕最大像素（颗粒粗细主控）" value={dot.maxPx}
            min={DOT_SAFE_DOMAIN.maxPx[0]} max={DOT_SAFE_DOMAIN.maxPx[1]} step={0.5}
            text={`${dot.maxPx} px`}
            hint="★ 颗粒感主控：近景点径被这个值钳死。2.5 = 基准图标定（细颗粒，grain 0.22）；调到 8 以上会糊成「马赛克亮面」（grain 掉到 0.1 以下），只应在远景看不见点时上调"
            onChange={(maxPx) => applyDot({ maxPx })}
          />
          <DotSlider
            label="屏幕最小像素" value={dot.minPx}
            min={DOT_SAFE_DOMAIN.minPx[0]} max={DOT_SAFE_DOMAIN.minPx[1]} step={0.05}
            text={`${dot.minPx} px`}
            hint="拉远兜底：点小于此值时强制可见（小模型/远景防点云消失）。1.0 = 单像素可见下限，再低点云消失"
            onChange={(minPx) => applyDot({ minPx })}
          />
          <div style={{ fontSize: 10, color: '#6b7183', lineHeight: 1.6, marginTop: 4 }}>
            ⚠ 近景若被「屏幕最大像素」钳死，调「整体增益」会看不出变化——先加大最大像素，
            再用增益微调；远景则相反（先调最小像素/增益）。
          </div>
          <div style={{ fontSize: 10, color: '#6b7183', lineHeight: 1.6, marginTop: 6 }}>
            {dotRead
              ? <>本模型：密集盒对角线 <span style={{ color: '#a7adc0' }}>{dotRead.diag.toFixed(3)}</span>
                  → 世界点径 <span style={{ color: '#a7adc0' }}>{dotRead.world.toExponential(2)}</span>
                  （当前机位投影 ≈ <span style={{ color: dotRead.px > dot.maxPx ? '#f87171' : '#4ade80' }}>{dotRead.px.toFixed(1)} px</span>
                  ，钳制 {dot.minPx}~{dot.maxPx} px）</>
              : '加载模型后显示本模型的生效点径读数'}
          </div>
        </div>

        {/* ★ 进度条（用户要求）：下载/构建阶段可视化 */}
        {loading && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#8a90a3', marginBottom: 4 }}>
              <span>{progress >= 100 ? '泼溅构建中…' : '下载 / 骨架充实中…'}</span>
              <span>{progress}%</span>
            </div>
            <div style={{ height: 6, background: '#232738', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${progress}%`, background: 'linear-gradient(90deg,#5b7cfa,#8a9df0)', transition: 'width .15s linear' }} />
            </div>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, marginBottom: 12, flexWrap: 'wrap' }}>
          <button
            onClick={() => void loadModel(url, lastLoadArgsRef.current.cfg ?? undefined, lastLoadArgsRef.current.mt)}
            disabled={loading}
            style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: '#5b7cfa', color: '#fff', cursor: loading ? 'wait' : 'pointer' }}
          >
            {loading ? '加载中…' : '重新加载'}
          </button>
          <button
            onClick={flipModel}
            title="测试态翻转（仅调试）：只影响当前画布显示，不写数据库、不改模型库；加载新模型自动复位"
            style={{ padding: '6px 14px', borderRadius: 6, border: '1px solid #f59e0b', background: 'rgba(245,158,11,.12)', color: '#f59e0b', cursor: 'pointer' }}
          >
            ↻ 翻转180°(仅调试)
          </button>
          {loading && <span style={{ color: '#8a90a3' }}>{progress}%</span>}
        </div>

        {/* 读数区 */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
          <div style={{ background: '#161927', borderRadius: 8, padding: '8px 10px' }}>
            <div style={{ fontSize: 10, color: '#8a90a3' }}>FPS</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: fps >= 45 ? '#4ade80' : fps >= 25 ? '#facc15' : '#f87171' }}>{fps}</div>
          </div>
          <div style={{ background: '#161927', borderRadius: 8, padding: '8px 10px' }}>
            <div style={{ fontSize: 10, color: '#8a90a3' }}>Splats</div>
            <div style={{ fontSize: 20, fontWeight: 700 }}>{splatCount != null ? `${(splatCount / 10000).toFixed(1)}万` : '—'}</div>
          </div>
        </div>

        {/* 阶段日志 */}
        <div style={{ background: '#0f1119', borderRadius: 8, padding: 8, fontSize: 11, lineHeight: 1.7, maxHeight: 320, overflowY: 'auto', fontFamily: 'ui-monospace, monospace' }}>
          {lines.length === 0 && <span style={{ color: '#8a90a3' }}>日志将在这里出现…</span>}
          {lines.map((l, i) => (
            <div key={i}><span style={{ color: '#5b7cfa' }}>[{l.t}]</span> {l.msg}</div>
          ))}
        </div>
      </div>
      ) : (
        <button
          onClick={() => setLeftOpen(true)}
          title="展开控制面板"
          style={{ width: 24, flex: '0 0 24px', padding: 0, border: 'none', borderRight: '1px solid #232738', background: '#161927', color: '#8a90a3', cursor: 'pointer', fontSize: 12, writingMode: 'vertical-rl', letterSpacing: 2 }}
        >控制面板 ›</button>
      )}

      {/* 画布 */}
      <div ref={mountRef} style={{ flex: 1, minWidth: 0, position: 'relative' }} />

      {/* ★ WebGL 不可用兜底（多次自动恢复仍失败时才出现） */}
      {fatal && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(13,15,22,.94)', color: '#f87171', fontSize: 14, lineHeight: 1.8, textAlign: 'center', padding: 24,
        }}>
          {fatal}
        </div>
      )}

      {/* ★ GPU 崩溃自动恢复中（2026-09-25）：Chrome 正在重启 GPU 进程，恢复后自动重载当前模型 */}
      {recovering && !fatal && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9998, display: 'flex', flexDirection: 'column', gap: 10,
          alignItems: 'center', justifyContent: 'center',
          background: 'rgba(13,15,22,.92)', color: '#facc15', fontSize: 14, lineHeight: 1.8, textAlign: 'center', padding: 24,
        }}>
          <div style={{ fontSize: 22 }}>⚠️ GPU 进程崩溃，正在自动恢复…</div>
          <div style={{ color: '#8a90a3', fontSize: 12 }}>
            集成显卡显存有限，连续加载超大泼溅模型所致；恢复后将自动重新加载当前模型（最多约 15 秒）。<br />
            恢复完建议一次只测一个模型、测完稍作间隔，避免显存峰值叠加。
          </div>
        </div>
      )}

      {/* ★ 模型库面板（可收缩：收起后画布占满全宽） */}
      {rightOpen ? (
      <div style={{ width: 252, flex: '0 0 252px', padding: 12, overflowY: 'auto', borderLeft: '1px solid #232738' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 8 }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>
            模型库 <span style={{ color: '#8a90a3', fontSize: 11, fontWeight: 400 }}>（点击加载测试）</span>
          </div>
          <button
            onClick={() => setRightOpen(false)}
            title="收起模型库面板（整体查看渲染效果）"
            style={{ flex: '0 0 auto', width: 22, height: 22, borderRadius: 5, border: '1px solid #2a2f42', background: '#161927', color: '#8a90a3', cursor: 'pointer', fontSize: 12, lineHeight: 1 }}
          >›</button>
        </div>
        {libModels.length === 0 && (
          <div style={{ fontSize: 11, color: '#8a90a3' }}>库为空或接口不可达（可左侧手输 URL）</div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {libModels.map((m) => {
            const fmt = (m.format || '').toLowerCase();
            const active = url === m.model_url;
            return (
              <button
                key={m.id}
                onClick={() => {
                  // ★ stream_url（已解包 meta.json 流式目录）优先——原生流式 + SOG 骨架都比 .sog 整包强
                  const target = m.stream_url || m.model_url;
                  setUrl(target);
                  const cfg = parseCameraConfig(m.camera_params ?? null);
                  // ★ 镜头参数可见性（2026-09-25 质量审计）：命中/缺失都进日志，避免"点库模型没用镜头"时无据可查
                  if (cfg) {
                    const p = cfg.position.map((n) => n.toFixed(1)).join(',');
                    log(`🎯 命中模型库镜头参数（position≈${p}），采用保存机位`);
                  } else {
                    log('ℹ️ 该模型无保存镜头参数（camera_params 为空），回退自动取景');
                  }
                  // ★ 方向校正与 viewer26 同源（2026-09-25 实证）：有库配置按配置应用；
                  //   无配置的高斯族走 viewer26 同款兜底 Z 轴 180°——机位空间才能对准
                  const mt = parseModelTransform(m.metadata_json ?? null)
                    ?? (isGaussianFormat(m.format) ? DEFAULT_GAUSSIAN_FLIP : null);
                  if (mt) {
                    log(`🧭 应用模型方向校正 rotation=(${mt.rotation.map((n) => n.toFixed(2)).join(',')})，scale=${mt.scale}${mt === DEFAULT_GAUSSIAN_FLIP ? '（viewer26 无配置兜底）' : ''}`);
                  }
                  void loadModel(target, cfg ?? undefined, mt);
                }}
                style={{
                  textAlign: 'left', padding: 0, overflow: 'hidden', borderRadius: 8,
                  border: active ? '1px solid #5b7cfa' : '1px solid #2a2f42',
                  background: '#161927', color: '#dfe3ee', cursor: 'pointer', position: 'relative',
                }}
              >
                <div style={{ height: 64, background: '#0f1119', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                  {m.thumbnail_url ? (
                    <img src={m.thumbnail_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    <span style={{ fontSize: 20, fontWeight: 700, color: FORMAT_COLORS[fmt] ?? '#8a90a3' }}>
                      {(fmt || '?').toUpperCase()}
                    </span>
                  )}
                </div>
                <div style={{ padding: '6px 8px' }}>
                  <div style={{ fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={m.name}>
                    {m.name}
                  </div>
                  <div style={{ display: 'flex', gap: 4, marginTop: 3, alignItems: 'center' }}>
                    <span style={{ fontSize: 9, padding: '1px 5px', borderRadius: 3, background: 'rgba(91,124,250,.16)', color: FORMAT_COLORS[fmt] ?? '#8a90a3' }}>
                      {fmt || '?'}
                    </span>
                    <span style={{ fontSize: 9, color: '#8a90a3' }}>
                      {m.file_size > 0 ? `${(m.file_size / 1048576).toFixed(m.file_size >= 1048576 ? 0 : 1)}M` : ''}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
      ) : (
        <button
          onClick={() => setRightOpen(true)}
          title="展开模型库面板"
          style={{ width: 24, flex: '0 0 24px', padding: 0, border: 'none', borderLeft: '1px solid #232738', background: '#161927', color: '#8a90a3', cursor: 'pointer', fontSize: 12, writingMode: 'vertical-rl', letterSpacing: 2 }}
        >‹ 模型库</button>
      )}
    </div>
  );
}
