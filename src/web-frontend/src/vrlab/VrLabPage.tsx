/**
 * VRLab · 按需可视范围渲染实验台（独立入口，零侵入）
 * ---------------------------------------------------------------------------
 * 路由：/vr-lab（App.tsx 独立 Route，不经过 AppContent 的导航/模板系统）
 * 方案：docs/03-技术文档/3DGS按需可视范围渲染-技术方案-v1.0.md
 *
 * 为什么独立页：
 *   1. 本页要做"开/关对照"（同一资产、同一视角、同一次会话），
 *      放进任何生产页面都会污染业务状态（相机、预算、探针、localStorage）；
 *   2. 预算/节流参数需要**逐项可调**，生产页只应读取最终预设；
 *   3. 产品链路一行不改 ⇒ 即使本页有 bug 也不影响任何线上入口。
 *
 * URL 参数（全部由 deviceBudget.parseVrLabConfig 解释）：
 *   ?vr=0            基线（全部优化关闭，阴性对照）
 *   ?model=<url>     模型地址（默认 /models/butterfly-ai.spz）
 *   ?grid=N          N×N 实例格阵（压力测试实例级剔除，默认 1）
 *   ?preset=desktop|mobileHigh|mobileMid|mobileLow
 *   ?budget=1.2      目标基元数（单位：百万）
 *   ?scale=         lodSplatScale    ?renderScale=  lodRenderScale
 *   ?sortMs=33      排序节流          ?clipXY=1.2
 *   ?cone0/cone1/coneF/behindF=      注视点锥参数
 *   ?lod=0|1 ?cull=0|1 ?orbit=0|1 ?probe=0|1
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SplatFileType, SplatMesh, SparkRenderer } from '@sparkjsdev/spark';
import { SPARK_QUALITY, mergeSortMs, parseVrLabConfig, sparkVrOptions, toVrLabUrl } from './deviceBudget';
import { exposeVrProbe, installVrProbe, type VrProbe, type VrSummary } from './vrProbe';
import { createTileCuller, computeSplatBounds, type SplatBoundsSource, type TileCuller } from './tileCulling';
import ModelLibraryPanel from './ModelLibraryPanel';
import { classifyUrl, formatBytes, type VrModelItem } from './modelLibrary';
import { DEFAULT_GOV_CONFIG, GOV_LEVELS, initialGovState, stepGovernor, type GovState } from './governor';
import {
  bboxScreenStats,
  cameraFromParams,
  framingMode,
  grayStats,
  isCameraInsideBox,
  judgeFraming,
  toPoseParam,
  type FrameStats,
  type FramingMode,
} from './camera';
import {
  DEFAULT_GAUSSIAN_FLIP,
  applyModelTransform,
  encodeTransformParam,
  isIdentityTransform,
  parseTransformParam,
  type ModelTransform,
} from './transform';
import {
  formatLoad,
  formatLoadLine,
  loadBars,
  summarizeLoads,
  type LoadEvent,
  type LoadSummary,
} from './loadTiming';
import { madGray, rgbaToGray, ssimGray } from './ssim';
import { findOccluded } from './occlusion';
import { createOcclusionTester } from './occlusionGpu';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createCameraModes, type CameraMode } from './cameraModes';
import { KNOB_DOCS, applyKnobPatch, boundsStrideFor, parseKnobs, type VrKnobs } from './knobs';
import { classifyDevice, collectSignals, pickTierUrl, probeWebGPU, type DeviceProfile } from './deviceProfile';
import type { LabPageProps } from '../labs/registry';
import { tf } from '@/i18n/dict';

/** 需要"默认翻转"兜底的高斯格式（与生产 SparkEngineAdapter 规则一致） */
const FLIP_FORMATS = new Set(['spz', 'ply', 'splat', 'ksplat', 'rad', 'pcsogs', 'pcsogszip']);

/**
 * 格式 → Spark fileType。
 * ★ 必须显式传：`meta.json`（PcSogs 解包目录）与 `.sog`（ZIP）在 Spark 里是**两个不同 fileType**，
 *   只给 url 时 worker 按扩展名推断失败，直接报 `Unknown file type`（e2e 实测踩过）。
 *   与生产 `ModelLoader` 的做法一致（那边注释写的是"显式声明 PCSOGS 绕过扩展名检测盲区"）。
 */
const FILE_TYPE_BY_FORMAT: Record<string, SplatFileType> = {
  ply: SplatFileType.PLY,
  spz: SplatFileType.SPZ,
  splat: SplatFileType.SPLAT,
  ksplat: SplatFileType.KSPLAT,
  rad: SplatFileType.RAD,
  pcsogs: SplatFileType.PCSOGS,
  pcsogszip: SplatFileType.PCSOGSZIP,
};

function sparkFileTypeFor(url?: string | null): SplatFileType | undefined {
  if (!url) return undefined;
  const { format } = classifyUrl(url);
  return FILE_TYPE_BY_FORMAT[format];
}

interface VrEngine {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  spark: SparkRenderer;
  meshes: SplatMesh[];
  culler: TileCuller;
  probe: VrProbe | null;
  raf: number;
  dispose: () => void;
}

interface LiveInfo {
  /** 实际套用的朝向（HUD 显示：模型自带 / URL / 默认翻转 / 无） */
  transform: { source: 'library' | 'url' | 'default-flip' | 'none'; rotation: [number, number, number]; position: [number, number, number]; scale: number } | null;
  enableLod: boolean;
  lodSplatCount: number;
  lodRenderScale: number;
  minSortIntervalMs: number;
  pager: boolean;
  canvasSplats: number;
  meshCount: number;
}

/** 参数说明图标：hover 出中文用途说明（避免把说明塞进界面占版面） */
function Info({ tip }: { tip: string }) {
  return (
    <span
      title={tip}
      role="img"
      aria-label={tip}
      style={{
        marginLeft: 4,
        cursor: 'help',
        opacity: 0.5,
        width: 12,
        height: 12,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: '1px solid currentColor',
        borderRadius: '50%',
        fontSize: 9,
        lineHeight: 1,
        verticalAlign: 'middle',
      }}
    >
      i
    </span>
  );
}

/** URL → 可读文件名（中文路径在 URL 里是 %E5%BB%B6…，不解码就是乱码） */
function prettyName(url: string): string {
  const base = url.split('/').pop() || url;
  try {
    return decodeURIComponent(base);
  } catch {
    return base;
  }
}

/** 朝向的 HUD 文案（含实际角度，避免"套没套"靠猜） */
function transformLabel(
  cfg: { tf: string | null; flip: boolean },
  t: LiveInfo['transform'] | undefined,
): string {
  if (!t) return cfg.tf ? 'URL 指定' : cfg.flip ? '默认翻转（Z 180°）' : '无';
  const src = t.source === 'library' ? '模型自带' : t.source === 'url' ? 'URL' : t.source === 'default-flip' ? '默认翻转' : '无';
  const rot = t.rotation.map((v) => Math.round(v)).join(',');
  const s = Math.abs(t.scale - 1) > 1e-3 ? ` ×${t.scale}` : '';
  return `${src} · 旋转(${rot})°${s}`;
}

const panel: React.CSSProperties = {
  position: 'fixed',
  zIndex: 10,
  background: 'rgba(14,18,26,0.86)',
  color: '#dfe6f2',
  border: '1px solid rgba(120,160,220,0.25)',
  borderRadius: 10,
  padding: '10px 12px',
  font: '12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace',
  backdropFilter: 'blur(6px)',
  maxWidth: 330,
};

const rowStyle: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 12 };
const btnStyle: React.CSSProperties = {
  marginTop: 6,
  padding: '4px 8px',
  fontSize: 12,
  color: '#dfe6f2',
  background: 'rgba(90,140,220,0.18)',
  border: '1px solid rgba(120,160,220,0.45)',
  borderRadius: 6,
  cursor: 'pointer',
};

export default function VrLabPage({ config }: LabPageProps = {}) {
  // ★ 参数来源优先级：URL > 后台菜单 config > 设备预设（见 deviceBudget.parseVrLabConfig）
  const cfg = parseVrLabConfig(typeof window === 'undefined' ? '' : window.location.search, config);
  /** WebGPU 可用性（挂载时探测一次即可，能力细节由 gpu-lab 内的 __gpuCaps 提供） */
  const [hasWebGPU] = useState<boolean>(() => typeof navigator !== 'undefined' && !!(navigator as unknown as { gpu?: unknown }).gpu);
  /** 是否真的走 GPU(WebGPU) 路径：无 WebGPU 且允许回退时，自动降级到 WebGL2 路径 */
  const allowFallback = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '').get('fallback') !== '0';
  const useGpuPath = cfg.gpu && (hasWebGPU || !allowFallback);
  useEffect(() => { (window as unknown as Record<string, unknown>).__vrPath = useGpuPath ? 'webgpu' : 'webgl2'; }, [useGpuPath]);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const engRef = useRef<VrEngine | null>(null);
  const [summary, setSummary] = useState<VrSummary | null>(null);
  const [live, setLive] = useState<LiveInfo | null>(null);
  const [status, setStatus] = useState('初始化…');
  /** GPU 路径（?gpu=1）实时指标：从 iframe 内渲染器读，每秒刷新 */
  const [gpuHud, setGpuHud] = useState<string>('');
  /** ?hud=0 隐藏所有覆盖面板（自动化/截图用）；页面上也有按钮可随时切换 */
  const [hudOff, setHudOff] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('hud') === '0';
  });
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  // Stage 3：Governor 运行态（自动档位 / 切换次数 / 最近动作）
  const [gov, setGov] = useState<{ state: GovState; auto: boolean; levelName: string; target: number } | null>(null);
  // 模型库面板 + 当前模型的显示名（URL 里只有地址，名称只用于 HUD 回显）
  const [libOpen, setLibOpen] = useState(false);
  const [modelLabel, setModelLabel] = useState<string>('');
  // 当前模型的元信息（从模型库带过来：格式/体积/来源/是否有镜头与朝向）
  const [modelMeta, setModelMeta] = useState<VrModelItem | null>(null);
  // 取景度量（模型包围盒在屏幕上的占比/偏心），人眼无法量化"缩成一团"，用它做可回归判据
  const [framing, setFraming] = useState<(FrameStats & { inside: boolean; mode: FramingMode; ok: boolean; reasons: string[] }) | null>(null);
  // 供 frameStats() 用的世界包围盒（load 完成后写入）
  const worldBoxRef = useRef<THREE.Box3 | null>(null);
  // ★ 加载耗时打点（毫秒级、分阶段）：帧内探针看不到加载期，必须单独记
  const loadsRef = useRef<LoadEvent[]>([]);
  const [loadSum, setLoadSum] = useState<LoadSummary | null>(null);
  // 最近 5 条加载明细（渲染用 state，避免渲染期读 ref）
  const [recentLoads, setRecentLoads] = useState<LoadEvent[]>([]);
  // 同屏 A/B 的实时差异（SSIM / MAD）
  const [ab, setAb] = useState<{ ssim: number | null; mad: number | null; meanA: number; meanB: number; err: string | null } | null>(null);
  // 底部复现信息条：默认单行细条，点「详情」展开（避免挡模型）
  const [footerOpen, setFooterOpen] = useState(false);
  // ★ 运行期旋钮（流式/剔除/Governor/采样窗口）：URL > 后台 config > 默认值，可在运行时热改
  const knobInit = parseKnobs(typeof window === 'undefined' ? '' : window.location.search, config as Record<string, unknown> | undefined);
  const knobsRef = useRef<VrKnobs>(knobInit);
  const [knobs, setKnobs] = useState<VrKnobs>(knobInit);
  // 面板顶部偏移：站内导航栏是 fixed/sticky，面板固定位置会被它压住 ⇒ 用实际导航底边算
  const [panelTop, setPanelTop] = useState(12);
  // 流式加载统计（只在 ?tiles + ?stream=1 时有值）
  const [streamInfo, setStreamInfo] = useState<{ loaded: number; total: number; pending: number; mb: number; unloaded?: number } | null>(null);
  // 距离分档（?tiers=）：当前用的档位、距离、该档高斯数
  const [tierInfo, setTierInfo] = useState<{ active: number; count: number; dist: number; splats: number; bands: number[] } | null>(null);
  const tierIdxRef = useRef(-1);
  // 设备能力档（按设备下发资产档/旋钮；启动时判定一次）
  const [device, setDevice] = useState<(DeviceProfile & { webgpu?: string }) | null>(null);
  const deviceRef = useRef<(DeviceProfile & { webgpu?: string }) | null>(null);
  const [occ, setOcc] = useState<{ occluded: number; tested: number; ms: number } | null>(null);
  // 相机模式（默认 orbit；?cam= 可指定）
  const [camMode, setCamMode] = useState<CameraMode>(camCfg());
  function camCfg(): CameraMode {
    const s = typeof window === 'undefined' ? '' : window.location.search;
    const m = new URLSearchParams(s).get('cam');
    return m === 'walk' || m === 'fly' ? m : 'orbit';
  }
  // api 对象在 effect 里创建，读不到最新的 state ⇒ 同时存一份 ref
  const tierInfoRef = useRef<{ active: number; count: number; dist: number; splats: number; bands: number[] } | null>(null);
  // Governor 运行态（放 ref：每秒更新，不需要触发 React 重渲染）
  const govStateRef = useRef<GovState>(initialGovState());
  // 选模型时暂存的朝向变换（库记录里的 modelTransform；URL 复现时走 ?tf=）
  const pendingTfRef = useRef<ModelTransform | null>(null);
  // UI：默认只显示核心参数，点「参数说明」再展开全部（避免一屏几十行"过度处理"）
  const [showDetail, setShowDetail] = useState(false);

  /**
   * 换模型：只改 URL 参数（其它实验参数原样保留）→ 触发一次重载。
   * ★ 同时套用**模型自带朝向 + 镜头**：
   *   - 朝向（`metadata_json.renderConfig.modelTransform`）：不套会倒立/翻转；
   *   - 镜头（`camera_params`）：不套会"缩成一小块 / 镜头怼进点云"（见 utils/cameraParams.ts 头注释）。
   *   ★ 顺序铁律：库里的 camera_params 存于**套过朝向变换的显示空间**，所以必须先套变换再套相机。
   *   解析失败则清掉对应参数、回退自动行为（宁可自动，也不要套错）。
   */
  const pickModel = useCallback(
    (item: VrModelItem) => {
      const cam = cameraFromParams(item.cameraParams);
      pendingTfRef.current = item.modelTransform ?? null;
      try {
        const u = new URL(window.location.href);
        u.searchParams.set('model', item.url);
        // 朝向：有就写进 URL（可分享复现），没有就删掉（交给默认翻转/无）
        if (item.modelTransform && !isIdentityTransform(item.modelTransform)) {
          u.searchParams.set('tf', encodeTransformParam(item.modelTransform));
        } else {
          u.searchParams.delete('tf');
        }
        if (cam) {
          u.searchParams.set('pose', toPoseParam(cam));
          if (typeof cam.fov === 'number') u.searchParams.set('fov', String(Math.round(cam.fov * 10) / 10));
          else u.searchParams.delete('fov');
        } else {
          u.searchParams.delete('pose');
          u.searchParams.delete('fov');
        }
        window.history.replaceState({}, '', u.toString());
      } catch {
        /* 非浏览器环境忽略 */
      }
      setModelLabel(item.label);
      setModelMeta(item);
      setLibOpen(false);
      setNonce((n) => n + 1);
    },
    [],
  );

  /** 引擎初始化：只在挂载/重载时跑一次 */
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // ★ GPU 路径（?gpu=1 且本机支持 WebGPU）：只渲染 WebGPU iframe；不支持时自动回退 WebGL2
    if (useGpuPath) {
      // GPU 路径：由 iframe 里的 WebGPU 渲染器接管，本 effect 不启动 WebGL 引擎
      return;
    }

    let disposed = false;
    // 诊断：effect 被挂载了几次（StrictMode/重挂排查）
    { const w0 = window as unknown as { __vrLabMounts?: number }; w0.__vrLabMounts = (w0.__vrLabMounts ?? 0) + 1; }

    /**
     * ★ 设备能力判定（"按设备能力下发"）：
     *   - 判不出/拿不到信号 ⇒ 保守回落到 mobileMid（见 deviceProfile 的规则表）
     *   - 只覆盖"URL 没显式指定"的旋钮，避免用户/后台的显式设置被设备预设悄悄改掉
     *   - WebGPU 只做**能力探测并展示**（不改变渲染路径）：迁移决策要基于事实
     */
    const forcedTier = (() => {
      const v = new URLSearchParams(window.location.search).get('devtier');
      return v === 'desktop' || v === 'mobileHigh' || v === 'mobileMid' || v === 'mobileLow' ? v : undefined;
    })();
    const profile = classifyDevice(collectSignals(), forcedTier);
    {
      const q0 = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
      const explicit = new Set<string>();
      for (const [k, doc] of Object.entries(KNOB_DOCS)) {
        // ★ 三种写法都算"显式指定"：短键(si) / 驼峰(streamInit) / 后台键(stream_init)
        //   漏了驼峰会踩坑：`?streamInit=6` 被设备预设覆盖成 12（门禁抓到的真实回归）
        if (q0.get(doc.url) != null) explicit.add(k);
        if (q0.get(k) != null) explicit.add(k);
        for (const alias of [doc.server]) if (q0.get(alias) != null) explicit.add(k);
      }
      const patch: Record<string, number> = {};
      for (const [k, v] of Object.entries(profile.knobs)) if (!explicit.has(k) && typeof v === 'number') patch[k] = v;
      if (Object.keys(patch).length) {
        knobsRef.current = applyKnobPatch(knobsRef.current, patch as never);
        setKnobs(knobsRef.current);
      }
    }
    void probeWebGPU().then((g) => {
      deviceRef.current = {
        ...profile,
        webgpu: g.adapter ? `可用${g.vendor ? `（${g.vendor}）` : ''}` : g.api ? '有 API 无适配器' : '不可用',
      };
      setDevice(deviceRef.current);
      (window as unknown as { __vrDevice?: unknown }).__vrDevice = { ...profile, webgpu: g };
    });

    const w = window.innerWidth;
    const h = window.innerHeight;
    // ★ 同屏 A/B（?ab=1）：左右各半屏、共用一台相机；单屏模式下行为完全不变
    const AB = cfg.ab;
    const stageW = AB ? Math.floor(w / 2) : w;

    // A/B 模式必须 preserveDrawingBuffer：否则 readPixels 读到的是已被合成器清空的黑帧（两屏都全黑 ⇒ 假 SSIM=1）
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: AB });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(stageW, h);
    renderer.setClearColor(0x0b0e14, 1);
    host.appendChild(renderer.domElement);
    if (AB) {
      renderer.domElement.style.position = 'absolute';
      renderer.domElement.style.left = '0';
      renderer.domElement.style.top = '0';
      renderer.domElement.style.width = '50%';
      renderer.domElement.style.height = '100%';
    }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, stageW / h, 0.01, 1000);
    camera.position.set(0, 0, 5);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.autoRotate = cfg.autoOrbit;
    controls.autoRotateSpeed = 1.2;
    controls.minDistance = 0.05;
    controls.maxDistance = 500;

    /**
     * 相机三模式（环绕/行走/飞行）：**移植自 vendors/editor 的 camera-fly / camera-look-around / camera-orbit**。
     * 速度按模型对角线缩放；walk 定高，fly 不锁高度。切换时自动关/开 OrbitControls。
     */
    const cameraModes = createCameraModes({
      camera,
      orbit: controls,
      dom: renderer.domElement,
      getScale: () => {
        const box = worldBoxRef.current;
        if (!box) return 1;
        return box.getSize(new THREE.Vector3()).length() || 1;
      },
      getGroundY: () => (worldBoxRef.current ? worldBoxRef.current.min.y : 0),
      eyeHeight: 0.15,
    });
    if (cfg.cam !== 'orbit') cameraModes.setMode(cfg.cam as CameraMode);

    /**
     * Hi-Z 遮挡：把场景渲到 160×90 的深度缓冲 → 回读 → max-mip → 保守判定。
     * ★ 为什么保守：判据是"块的屏幕矩形内**最远的**已知深度都明显近于该块最近点"，
     *   也就是"整块完全被更近的几何盖住"；只要矩形里有一个像素是空的（天空/无几何）就不剔。
     * ★ 失败即降级：读不到深度（驱动限制/上下文丢失）就把 hizOk 置否，退回"不剔"，绝不误剔。
     */
    const occTester = createOcclusionTester(renderer, camera, { width: 160, height: 90, maxBoxes: 48 });
    let hizTestedTicks = 0;
    /**
     * 遮挡剔除（GPU）：改用 **occlusion query**（见 occlusionGpu.ts 头注释）。
     * 旧的"深度回读 + max-mip"实现保留在 hiZ.ts 里（数学部分仍有单测），
     * 但真机 GPU（ANGLE/D3D11）不支持 depth readPixels，因此运行时改走本路径。
     */
    const runHiZ = (candidates: Array<{ mesh: SplatMesh; box: THREE.Box3 }>): Set<SplatMesh> => {
      const out = new Set<SplatMesh>();
      if (!hizOk || !candidates.length) return out;
      if (!occTester.supported) {
        hizOk = false;
        return out;
      }
      const r = occTester.test(candidates.map((c) => c.box));
      for (const i of r.occluded) out.add(candidates[i].mesh);
      occStats.hizAvailable = r.available;
      occStats.hizTested = r.tested;
      occStats.hizDebug = r.debug;
      if (!r.available && hizTestedTicks > 2) hizOk = false;
      hizTestedTicks += 1;
      return out;
    };

    // 画质参数来自 deviceBudget.SPARK_QUALITY（与生产同源，禁止在此再写一份）；预算参数走 sparkVrOptions
    const spark = new SparkRenderer({
      renderer,
      maxStdDev: SPARK_QUALITY.maxStdDev,
      minAlpha: SPARK_QUALITY.minAlpha,
      blurAmount: SPARK_QUALITY.blurAmount,
      premultipliedAlpha: true,
      depthWrite: false,
      depthTest: true,
      // ── 可视范围渲染参数（基线档由 sparkVrOptions 自动收敛为"全关/中性"）──
      ...sparkVrOptions({ budget: cfg.budget, enableLod: cfg.enableLod }),
    });
    scene.add(spark);

    // ★ 全局 pad 恒为 0：外扩只由调用方按 cullPadFor() 算一次并入包围盒（防双重外扩，审查项 A）
    // ★ govCfg 在 effect 顶部声明：setParams 需要热改它，而 api 对象先于 governor 段落创建
    let govCfg = {
      ...DEFAULT_GOV_CONFIG,
      targetFrameMs: knobInit.govTargetMs,
      degradeRatio: knobInit.govDegrade,
      recoverRatio: knobInit.govRecover,
      freezeMs: knobInit.govFreezeMs,
      recoverHoldMs: knobInit.govHoldMs,
      emergencyRatio: knobInit.govEmergency,
    };
    const culler = createTileCuller({
      padRatio: knobsRef.current.cullPadRatio,
      padMin: knobsRef.current.cullPadMin,
      maxDistance: knobsRef.current.cullMaxDistance,
    });
    const meshes: SplatMesh[] = [];
    const probe = cfg.probe ? installVrProbe(spark) : null;

    // ── B 侧舞台（?ab=1 同屏对比）：右半屏、共用同一台相机 ───────────────────
    // ★ 共用相机是刻意的：两屏视角完全一致，差异只可能来自资产档位/运行时参数，
    //   这样算出的 SSIM 才有意义（否则会把"视角不同"当成"画质下降"）。
    let streamTimer = 0;
    /** setParams 热改巡检间隔时用（null = 当前不是瓦片流式模式） */
    let streamPumpRestart: ((ms: number) => void) | null = null;
    /** 首屏那一刻已加载的块数（验收"初始只加载 N 块"，不受后续补载影响） */
    let streamReadyCount = 0;
    /** 每块金字塔的档位分布（供 HUD/门禁观察 SSE 选层效果） */
    /** 换档交叉淡入队列：旧档淡出 / 新档淡入，结束后由 onDone 负责释放（作用域在 loadTiles 里） */
    type LodFade = { old: SplatMesh; next: SplatMesh; t0: number; dur: number; onDone: () => void };
    const lodFades: LodFade[] = [];
    const stepLodFades = (now: number) => {
      for (let i = lodFades.length - 1; i >= 0; i -= 1) {
        const f = lodFades[i];
        const t = Math.min(1, (now - f.t0) / Math.max(1, f.dur));
        f.old.opacity = 1 - t;
        f.next.opacity = t;
        if (t >= 1) {
          f.onDone();
          lodFades.splice(i, 1);
        }
      }
    };
    /** 场景自带默认机位（tiles 目录下的 scene.json）：室内扫描的「正确第一眼」就靠它 */
    let scenePose: { position: [number, number, number]; target: [number, number, number] } | null = null;
    let sceneFov: number | null = null;
    let residentMBProvider: (() => number) | null = null;
    let occProvider: (() => Array<{ mesh: SplatMesh; box: THREE.Box3 }>) | null = null;
    const occludedMeshes = new Set<SplatMesh>();
    const occStats: { enabled: boolean; occluded: number; tested: number; ms: number; at: number; hizAvailable: number; hizTested: number; hizDebug?: unknown; proxyBoxes?: number; proxyKind?: string; selfCheckRelErr?: number; downgrades?: number } = { enabled: knobsRef.current.occlusion > 0, occluded: 0, tested: 0, ms: 0, at: 0, hizAvailable: 0, hizTested: 0 };
    // ── GPU 遮挡剔除（occlusion query）：160×90 低分辨率深度 + 代理盒撞深度，结果异步取 ──
    let hizSlowTicks = 0;
    let hizOk = cfg.occMode === 'hiz' && occTester.supported; // 读取失败时自动降级（不阻断页面）
    let levelStatsRef: { dist: Record<string, number>; withLevels: number; switches: number } = { dist: {}, withLevels: 0, switches: 0 };
    let levelSwitchTotal = 0;
    /** 距离分档：已加载的各档 mesh（只在 cfg.tiers 非空时使用） */
    let tierMeshes: Array<{ url: string; mesh: SplatMesh; splats: number }> = [];
    /** 诊断：entries / initCount（流式排查用） */
    let streamDbg: { entries: number; init: number; madeAtReady: number; firstPaintDist?: Record<string, number> } = {
      entries: 0,
      init: 0,
      madeAtReady: 0,
    };
    let rendererB: THREE.WebGLRenderer | null = null;
    let sceneB: THREE.Scene | null = null;
    let meshB: SplatMesh | null = null;
    /**
     * 画布 → 灰度（缩到 240px 宽）。
     * ★ 用 createImageBitmap 取"画布当前画面"，而不是 gl.readPixels：
     *   实测双上下文 + Spark 自绑 FBO 时，readPixels/离屏 RT 读到的都偏黑（mean 2 vs 屏上 27），
     *   会让 SSIM 假性严重偏低。
     */
    const canvasGray = async (cv: HTMLCanvasElement): Promise<{ w: number; h: number; gray: Float32Array } | null> => {
      if (!cv.width || !cv.height) return null;
      const bmp = await createImageBitmap(cv);
      const w = Math.min(knobsRef.current.abThumbW, bmp.width);
      const h = Math.max(1, Math.round((bmp.height / bmp.width) * w));
      const c2d = document.createElement('canvas');
      c2d.width = w;
      c2d.height = h;
      const ctx = c2d.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        bmp.close?.();
        return null;
      }
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close?.();
      return rgbaToGray(ctx.getImageData(0, 0, w, h).data, w, h, 1);
    };
    const abRef: {
      ssim: number | null;
      mad: number | null;
      meanA: number;
      meanB: number;
      err: string | null;
      at: number;
      busy: boolean;
    } = {
      ssim: null,
      mad: null,
      meanA: 0,
      meanB: 0,
      err: null,
      at: 0,
      busy: false,
    };
    if (AB) {
      rendererB = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: true });
      rendererB.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      rendererB.setSize(stageW, h);
      rendererB.setClearColor(0x0b0e14, 1);
      Object.assign(rendererB.domElement.style, {
        position: 'absolute', left: '50%', top: '0', width: '50%', height: '100%',
      });
      host.appendChild(rendererB.domElement);
      sceneB = new THREE.Scene();
      const sparkB = new SparkRenderer({
        renderer: rendererB,
        maxStdDev: SPARK_QUALITY.maxStdDev,
        minAlpha: SPARK_QUALITY.minAlpha,
        blurAmount: SPARK_QUALITY.blurAmount,
        premultipliedAlpha: true,
        depthWrite: false,
        depthTest: true,
        // B 侧按 ?abVr= 决定是否套优化参数；不套就是"裸基线"，用于对照
        ...sparkVrOptions(cfg.abVr ? { budget: cfg.budget, enableLod: cfg.enableLod } : null),
      });
      sceneB.add(sparkB);
      // 释放 B 的 GL 上下文（双上下文是有限资源，切页必须收干净）
      const hostEl = host;
      void hostEl;
    }
    /** B 侧加载（跟随 A 的资产或 ?abModel= 指定档位） */
    const loadB = async () => {
      if (!rendererB || !sceneB) return;
      const url = cfg.abModel || cfg.model;
      try {
        const ft = sparkFileTypeFor(url);
        const m = new SplatMesh({ ...(url ? { url } : {}), ...(ft ? { fileType: ft } : {}), lod: false });
        await m.initialized;
        if (disposed) { m.dispose(); return; }
        // 朝向与 A 同规则（B 侧不能走 resolveTransform：那会覆盖 A 的"实际套用"记录）
        const pendingTf = pendingTfRef.current && !isIdentityTransform(pendingTfRef.current) ? pendingTfRef.current : null;
        const tfB = pendingTf
          ?? parseTransformParam(cfg.tf)
          ?? (cfg.flip && FLIP_FORMATS.has(classifyUrl(url).format) ? DEFAULT_GAUSSIAN_FLIP : null);
        if (tfB) applyModelTransform(m, tfB);
        sceneB.add(m);
        meshB = m;
      } catch (e) {
        abRef.err = e instanceof Error ? e.message : String(e);
      }
    };
    /** 最近一次实际套用的朝向（HUD/验证脚本用） */
    let appliedTransform: { transform: ModelTransform | null; source: 'library' | 'url' | 'default-flip' | 'none' } = {
      transform: null,
      source: 'none',
    };
    /**
     * 决定"该套哪个朝向"（优先级：本次点选 > URL 的 ?tf= > 高斯默认翻转 > 不套）。
     * ★ 默认翻转与生产 `SparkEngineAdapter.DEFAULT_GAUSSIAN_FLIP` 同源：Y-down 原始数据不翻就是倒立。
     */
    const resolveTransform = (url?: string | null): ModelTransform | null => {
      if (pendingTfRef.current && !isIdentityTransform(pendingTfRef.current)) {
        appliedTransform = { transform: pendingTfRef.current, source: 'library' };
        return pendingTfRef.current;
      }
      const fromUrl = parseTransformParam(cfg.tf);
      if (fromUrl) {
        appliedTransform = { transform: fromUrl, source: 'url' };
        return fromUrl;
      }
      if (cfg.flip && url && FLIP_FORMATS.has(classifyUrl(url).format)) {
        appliedTransform = { transform: DEFAULT_GAUSSIAN_FLIP, source: 'default-flip' };
        return DEFAULT_GAUSSIAN_FLIP;
      }
      appliedTransform = { transform: null, source: 'none' };
      return null;
    };

    /**
     * `__vrLab.ready` 的真实语义 = **首屏已经出画面**（finalizeLoad 走完），不是"引擎对象建好了"。
     * ★ 之前写死 true：脚本在加载完成前就去读数据，得到 0/空值（这次做流式才暴露出来）。
     */
    let loadDone = false;
    let apiRef: { ready: boolean } | null = null;

    const eng: VrEngine = {
      renderer,
      scene,
      camera,
      controls,
      spark,
      meshes,
      culler,
      probe,
      raf: 0,
      dispose: () => {
        disposed = true;
        cancelAnimationFrame(eng.raf);
        probe?.restore();
        for (const m of meshes) {
          m.dispose();
        }
        controls.dispose();
        spark.dispose();
        renderer.dispose();
        if (renderer.domElement.parentElement === host) host.removeChild(renderer.domElement);
      },
    };
    engRef.current = eng;

    /**
     * 加载收尾（单模型 / 多瓦片两条路共用）：
     *   取景（自动 or 模型自带机位）→ 取景度量 → 画质采样原语 → 暴露 `__vrLab`。
     * ★ 抽出来的原因：Stage 2 真瓦片与普通模型必须**同一套**取景/度量逻辑，
     *   否则"瓦片模式"会变成另一条没人维护的旁路（本项目历史上踩过"两套 PWA 算法"的坑）。
     */
    const finalizeLoad = (
      meshesIn: SplatMesh[],
      localBoxes: Map<SplatMesh, THREE.Box3 | null>,
      timing: string,
      tilesCount = 0,
      tilesTotal = 0,
      /** 取景用包围盒覆盖值：流式加载时只有部分块已加载，取景必须按"全量清单"的包围盒算 */
      overrideBox?: THREE.Box3 | null,
    ) => {
      const all = new THREE.Box3();
      if (overrideBox && !overrideBox.isEmpty()) {
        all.copy(overrideBox);
      } else {
        for (const m of meshesIn) {
          const lb = localBoxes.get(m);
          if (lb) all.union(lb.clone().applyMatrix4(m.matrixWorld));
        }
      }
      if (all.isEmpty()) all.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1));
      worldBoxRef.current = all.clone();
      // 首屏完成：置 ready（脚本/门禁据此判断"可以读数据了"）
      loadDone = true;
      if (apiRef) apiRef.ready = true;

      const center = new THREE.Vector3();
      const extent = new THREE.Vector3();
      all.getCenter(center);
      all.getSize(extent);
      const radius = Math.max(extent.length() * 0.5, 0.05);
      controls.target.copy(center);
      camera.position.copy(center).add(new THREE.Vector3(radius * 1.2, radius * 0.6, radius * 1.6));
      camera.near = Math.max(0.01, radius / 500);
      camera.far = radius * 50;
      // ★ 模型自带 fov（camera_params.fov，常见 75°）；缺省保持页面默认 50°
      if (cfg.fov) camera.fov = cfg.fov;
      // 机位优先级：URL/后台 pose > 场景自带 scene.json > 自动取景
      const effPose = cfg.pose ?? scenePose;
      if (effPose) {
        /**
         * ★ 室内扫描默认**关闭自动环绕**：实测 30 秒连续采样里，相机会绕到房间另一侧、
         *   对着墙外看（画面变暗 1% → 81%），用户以为"渲染坏了"。
         *   只在 URL 显式 ?orbit=1 时才转。
         */
        {
          const q2 = new URLSearchParams(window.location.search);
          if (!q2.has('orbit')) controls.autoRotate = false;
        }
        camera.position.set(effPose.position[0], effPose.position[1], effPose.position[2]);
        controls.target.set(effPose.target[0], effPose.target[1], effPose.target[2]);
        camera.lookAt(controls.target);
      }
      if (sceneFov && !cfg.fov) camera.fov = sceneFov;
      camera.updateProjectionMatrix();
      controls.update();
      {
        const s = bboxScreenStats(camera, all);
        const mode = framingMode(camera, all);
        setFraming({ ...s, inside: mode !== 'object', mode, ...judgeFraming(s, mode) });
      }

      const splats = meshesIn.reduce((n, m) => n + (m.packedSplats?.numSplats ?? 0), 0);
      setStatus(
        `就绪 · ${meshesIn.length} ${tilesCount ? '瓦片' : '实例'} · ${splats.toLocaleString()} 高斯 · ${timing}` +
          ` · lod=${cfg.enableLod ? 'on' : 'off'}${cfg.pose ? ' · 初始机位（可拖动）' : ''}`,
      );

      /**
       * 画质门禁采样（M6 浏览器侧原语）：把当前帧降采样成灰度向量。
       * ★ 必须在 render 的同一个 JS 任务内 drawImage，否则 WebGL 后台缓冲可能已被清空。
       */
      const snapshot = (sw = 64, sh = 36): { w: number; h: number; gray: number[] } => {
        renderer.render(scene, camera);
        const cnv = document.createElement('canvas');
        cnv.width = sw;
        cnv.height = sh;
        const ctx = cnv.getContext('2d');
        if (!ctx) return { w: 0, h: 0, gray: [] };
        ctx.drawImage(renderer.domElement, 0, 0, sw, sh);
        const data = ctx.getImageData(0, 0, sw, sh).data;
        const gray: number[] = new Array(sw * sh);
        for (let i = 0; i < sw * sh; i += 1) {
          const r = data[i * 4];
          const g = data[i * 4 + 1];
          const b = data[i * 4 + 2];
          gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        }
        return { w: sw, h: sh, gray };
      };

      const w2 = window as unknown as Record<string, unknown>;
      if (probe) exposeVrProbe(probe, { config: cfg });
      const homePos = camera.position.clone();
      const homeTarget = controls.target.clone();
      w2.__vrLab = {
        // ★ 真实语义：首屏出画面后由 finalizeLoad 置 true（见 loadDone）
        ready: loadDone,
        config: cfg,
        spark,
        meshes: meshesIn,
        probe,
        summary: () => probe?.summary() ?? null,
        snapshot,
        /** 瓦片模式信息（0 = 单模型）。kept 用"当前可见实例数"实时算：cull 关闭时 lastStats 是残留值（审查项 B） */
        tiles: () => ({ count: tilesCount, total: tilesTotal, kept: meshesIn.filter((m) => m.visible).length }),
        resetCamera: () => {
          camera.position.copy(homePos);
          controls.target.copy(homeTarget);
          controls.update();
          camera.updateMatrixWorld(true);
        },
        setOrbit: (on: boolean) => {
          controls.autoRotate = on;
        },
        reload: () => setNonce((n) => n + 1),
        openLibrary: () => setLibOpen(true),
        pickModel,
        cameraInfo: () => ({
          position: camera.position.toArray().map((v) => Math.round(v * 1e4) / 1e4),
          target: controls.target.toArray().map((v) => Math.round(v * 1e4) / 1e4),
          fov: camera.fov,
          fromModelPose: !!cfg.pose,
        }),
        /** 场景**世界**包围盒（测试摆机位用；manifest 的 bounds 是局部空间，套过翻转后不能直接用） */
        bounds: () => {
          const b = worldBoxRef.current;
          return b ? { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] } : null;
        },
        frameStats: () => (worldBoxRef.current ? bboxScreenStats(camera, worldBoxRef.current) : null),
        cameraInside: () => (worldBoxRef.current ? isCameraInsideBox(camera, worldBoxRef.current) : null),
        contentStats: () => grayStats(snapshot(64, 36).gray),
        framingVerdict: () => {
          if (!worldBoxRef.current) return null;
          const s = bboxScreenStats(camera, worldBoxRef.current);
          const mode = framingMode(camera, worldBoxRef.current);
          return { mode, inside: mode !== 'object', coverage: s.coverage, center: s.center, behind: s.behind, ...judgeFraming(s, mode) };
        },
        /** Stage 3：Governor 状态（自动降档的当前档位/切换次数/熔断次数） */
        governor: () => ({
          auto: cfg.auto,
          target: govCfg.targetFrameMs,
          level: govStateRef.current.level,
          levelName: GOV_LEVELS[govStateRef.current.level]?.name ?? '',
          switches: govStateRef.current.switches,
          emergencies: govStateRef.current.emergencies,
          lastAction: govStateRef.current.lastAction,
        }),
        /** 仅供验证脚本：手动喂一次帧时间样本（不依赖真实掉帧） */
        governorStep: (p90Ms: number) => {
          const { state, action } = stepGovernor(
            govStateRef.current,
            { ...DEFAULT_GOV_CONFIG, targetFrameMs: cfg.targetFrameMs },
            { p90Ms },
            performance.now(),
          );
          govStateRef.current = state;
          if (action !== 'none') {
            const lv = GOV_LEVELS[state.level];
            const sp = spark as unknown as { minSortIntervalMs?: number; lodSplatScale?: number };
            // 用户显式 sortMs 是下限（审查项 C：档位不得抹掉显式实验参数）
            if (lv) { sp.minSortIntervalMs = mergeSortMs(cfg.budget.minSortIntervalMs, lv.sortMs); if (cfg.enableLod) sp.lodSplatScale = lv.lodSplatScale; }
          }
          setGov({ state, auto: cfg.auto, levelName: GOV_LEVELS[state.level]?.name ?? '', target: cfg.targetFrameMs });
          return { level: state.level, action, switches: state.switches };
        },
        /** 实际套用的朝向（模型自带 / URL / 默认翻转 / 无）+ 具体角度 */
        transform: () => appliedTransform,
        /** ★ 加载耗时（毫秒级、分阶段）：汇总 + 全部事件明细 */
        loadStats: () => summarizeLoads(loadsRef.current),
        loadEvents: () => loadsRef.current.slice(),
        /** 流式按需加载状态（瓦片模式；单模型 equals 1）
         *  `atReady` = 首屏那一刻加载了几块（验收"初始只加载 N 块"，不受后续补载影响） */
        stream: () => {
          const loaded = meshes.length;
          return {
            enabled: cfg.stream,
            atReady: streamReadyCount,
            dbg: streamDbg,
            loaded,
            total: tilesTotal || loaded,
            pending: Math.max(0, (tilesTotal || loaded) - loaded),
            /** 常驻体积（MB）与预算：按 MB 预算时以此为准 */
            mb: residentMBProvider ? Math.round((residentMBProvider() / 1024 / 1024) * 10) / 10 : 0,
            limitMB: knobsRef.current.streamMaxResidentMB,
            limitBlocks: knobsRef.current.streamMaxResident,
          };
        },
        /** 每块金字塔的档位分布：{ '100': n, '50': n, '25': n } + 带金字塔的块数 */
        levelStats: () => levelStatsRef,
        /** 设备能力档（含 WebGPU 探测结论）：tier / 建议资产档 / 判定依据 */
        device: () => deviceRef.current,
        occlusion: () => ({ ...occStats, enabled: knobsRef.current.occlusion > 0, hiz: hizOk, mode: cfg.occMode }),
        /** 相机模式（orbit/walk/fly）*/
        cameraMode: () => ({ mode: cameraModes.mode, keys: cameraModes.keys() }),
        setCameraMode: (m: CameraMode) => { cameraModes.setMode(m); setCamMode(m); return cameraModes.mode; },
        /** HUD 方向键：触摸设备没有键盘也能走（walk/fly 生效） */
        pressCamera: (action: 'forward' | 'left' | 'back' | 'right' | 'up' | 'down', on: boolean) => {
          cameraModes.press(action, on);
          return cameraModes.keys();
        },
        /** 直接指定机位（世界坐标）：[px,py,pz, tx,ty,tz]；测试与"最佳机位"预设用 */
        setPose: (v: number[]) => {
          if (!Array.isArray(v) || v.length < 6 || v.some((x) => !Number.isFinite(x))) return false;
          camera.position.set(v[0], v[1], v[2]);
          controls.target.set(v[3], v[4], v[5]);
          camera.lookAt(controls.target);
          controls.update();
          return true;
        },
        /** 把相机沿当前视线推到距模型中心 m 米（变焦演示 / 测试用） */
        setCameraDistance: (m: number) => {
          if (!worldBoxRef.current || !(m > 0)) return false;
          const center = worldBoxRef.current.getCenter(new THREE.Vector3());
          const dir = camera.position.clone().sub(controls.target);
          if (dir.lengthSq() < 1e-9) dir.set(0.6, 0.4, 1);
          dir.normalize();
          camera.position.copy(center).add(dir.multiplyScalar(m));
          controls.target.copy(center);
          controls.update();
          applyTierByDistance();
          return true;
        },
        /** 距离分档状态（`?tiers=`）：当前档位 / 档数 / 距离 / 该档高斯数 */
        tiers: () => ({
          enabled: cfg.tiers.length > 0,
          loaded: tierMeshes.length,
          active: tierIdxRef.current,
          dist: tierInfoRef.current?.dist ?? null,
          splats: tierMeshes[tierIdxRef.current]?.splats ?? 0,
          urls: cfg.tiers,
          bands: cfg.tierBands,
        }),
        /**
         * 运行期旋钮（可视范围局部控制点）。
         * 这是"避免硬编码"的出口：UI/后台/脚本都通过它读当前值。
         */
        knobs: () => ({ ...knobsRef.current, cull: culler.getPad() }),
        /**
         * 热改旋钮：**立即生效，无需重载**。
         * 覆盖流式（并发/巡检/预取）、剔除（外扩/距离）、Governor（目标帧/滞回/熔断）、采样窗口。
         * 值会被 KNOB_DOCS 的 [min,max] 夹紧，非法键直接忽略（防后台手滑）。
         */
        setParams: (patch: Partial<VrKnobs>) => {
          const next = applyKnobPatch(knobsRef.current, patch);
          knobsRef.current = next;
          setKnobs(next);
          culler.setPad(next.cullPadRatio, next.cullPadMin);
          culler.setMaxDistance(next.cullMaxDistance);
          govCfg = {
            ...govCfg,
            targetFrameMs: next.govTargetMs,
            degradeRatio: next.govDegrade,
            recoverRatio: next.govRecover,
            freezeMs: next.govFreezeMs,
            recoverHoldMs: next.govHoldMs,
            emergencyRatio: next.govEmergency,
          };
          if (streamPumpRestart) streamPumpRestart(next.streamPumpMs);
          return next;
        },
        /** 同屏 A/B 状态（两个画布、同一相机、实时 SSIM/MAD） */
        ab: () => ({
          enabled: AB,
          aModel: cfg.model,
          bModel: cfg.abModel || cfg.model,
          aVr: cfg.vr,
          bVr: cfg.abVr,
          canvases: host.querySelectorAll('canvas').length,
          ssim: abRef.ssim,
          mad: abRef.mad,
          meanA: abRef.meanA,
          meanB: abRef.meanB,
          hasMeshB: !!meshB,
          err: abRef.err,
        }),
      };
      // 让 finalizeLoad 能把 ready 置 true（引擎对象建好 ≠ 首屏出画面）
      apiRef = w2.__vrLab as unknown as { ready: boolean };
      if (loadDone) apiRef.ready = true;
    };

    /**
     * 距离分档（地图/变焦模型的雏形）：同时加载 2–3 个清晰度档，**同一机位按距离只显示一档**。
     * 这是"近处高清、远处模糊但要快"的最小可实现版本；比"每块一个 LOD 金字塔"简单，但效果方向一致。
     */
    const loadTiers = async () => {
      setError(null);
      setStatus(`加载 ${cfg.tiers.length} 个清晰度档…`);
      const t0 = performance.now();
      const loadedTiers: Array<{ url: string; mesh: SplatMesh; splats: number }> = [];
      try {
        for (const url of cfg.tiers) {
          const ft = sparkFileTypeFor(url);
          const mesh = new SplatMesh({ url, ...(ft ? { fileType: ft } : {}), lod: false });
          await mesh.initialized;
          if (disposed) {
            mesh.dispose();
            return;
          }
          const tf = resolveTransform(url);
          if (tf) applyModelTransform(mesh, tf);
          mesh.visible = false;
          scene.add(mesh);
          loadedTiers.push({ url, mesh, splats: mesh.packedSplats?.numSplats ?? 0 });
          loadsRef.current.push({
            model: (url.split('/').pop() || url),
            at: t0,
            downloadMs: null,
            decodeMs: Math.max(0, performance.now() - t0),
            transformMs: 0,
            boundsMs: 0,
            firstFrameMs: null,
            totalMs: Math.max(0, performance.now() - t0),
            splats: mesh.packedSplats?.numSplats ?? 0,
            tiles: 0,
            kind: 'model',
          });
        }
        if (!loadedTiers.length) throw new Error('tiers 里没有可加载的档位');
        // 以最精细档做包围盒/取景（其余档同源，盒子基本一致）
        const localBoxes = new Map<SplatMesh, THREE.Box3 | null>();
        for (const t of loadedTiers) {
          localBoxes.set(t.mesh, computeSplatBounds(t.mesh.packedSplats as unknown as SplatBoundsSource)
            ?? computeSplatBounds(t.mesh as unknown as SplatBoundsSource));
        }
        tierMeshes = loadedTiers;
        const lead = loadedTiers[0].mesh;
        finalizeLoad([lead], localBoxes, `${Math.round(performance.now() - t0)}ms`);
        // 首帧后按距离选档
        applyTierByDistance();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(`分档加载失败：${msg}`);
        setStatus('分档加载失败');
      }
    };

    /**
     * 按"相机到模型中心的距离"选档并切可见性（每 250ms 随 HUD 一起跑）。
     * 滞回：阈值附近做 ±10% 迟滞，避免来回跳档（和 Governor 同一思路）。
     */
    const applyTierByDistance = () => {
      if (!tierMeshes.length || !worldBoxRef.current) return;
      const center = worldBoxRef.current.getCenter(new THREE.Vector3());
      const dist = camera.position.distanceTo(center);
      const bands = cfg.tierBands.length ? cfg.tierBands : [1.5, 4];
      const n = tierMeshes.length;
      // 分档：≤b0 → 0（最近/最清晰），≤b1 → 1，其余 → n-1
      let idx = 0;
      if (n > 1) {
        if (dist <= bands[0]) idx = 0;
        else if (n === 2) idx = 1;
        else if (dist <= (bands[1] ?? bands[0] * 2)) idx = 1;
        else idx = Math.max(1, n - 1);
      }
      // 迟滞：只在跨越 15% 才切换（当前档位由 tierIdx 记录）
      const cur = tierIdxRef.current;
      if (idx !== cur) {
        const boundary = idx > cur ? bands[Math.min(idx - 1, bands.length - 1)] : bands[Math.max(0, cur - 1)];
        const need = idx > cur ? boundary * 1.15 : boundary * 0.85;
        const pass = idx > cur ? dist > need : dist < need;
        if (!pass && cur >= 0) {
          tierIdxRef.current = cur;
          return;
        }
      }
      tierIdxRef.current = idx;
      tierMeshes.forEach((t, i) => { t.mesh.visible = i === idx; });
      const info = {
        active: idx,
        count: tierMeshes.length,
        dist: Math.round(dist * 100) / 100,
        splats: tierMeshes[idx]?.splats ?? 0,
        bands,
      };
      tierInfoRef.current = info;
      setTierInfo(info);
    };

    /** 载入真瓦片（Stage 2）：manifest 里的每块是一个独立 SplatMesh，bbox 取自生成器（世界坐标） */
    const loadTiles = async (manifestUrl: string) => {
      setError(null);
      setStatus('加载瓦片清单…');
      const t0 = performance.now();
      try {
        const resp = await fetch(manifestUrl);
        if (!resp.ok) throw new Error(`manifest HTTP ${resp.status}`);
        const mf = (await resp.json()) as {
          total?: number;
          tiles?: Array<{
            url: string;
            count?: number;
            bbox?: { min: [number, number, number]; max: [number, number, number] };
            /** 可选的每块世界偏移（场景级压力测试用；bbox 仍按局部空间） */
            offset?: [number, number, number];
            /** 每块的清晰度档（金字塔；缺省 = 只有 100%） */
            bytes?: number;
            levels?: Array<{ ratio: number; url: string; bytes?: number }>;
          }>;
        };
        const list = Array.isArray(mf.tiles) ? mf.tiles : [];
        if (!list.length) throw new Error('manifest 里没有 tiles');
        const base = new URL(manifestUrl, window.location.href);
        const localBoxes = new Map<SplatMesh, THREE.Box3 | null>();
        const made: SplatMesh[] = [];
        // ★ 瓦片与单模型共用同一套朝向：把变换套在**父 Group** 上，
        //   这样每块的 bbox（模型空间）仍可用 'local' 语义，matrixWorld 自动带上父变换。
        const root = new THREE.Group();
        // ★ 朝向判定要用**瓦片自身**的 URL，不能用 manifest 的 URL：
        //   manifest 是 .json，`classifyUrl` 判不出"高斯资产"，会漏掉默认翻转 ⇒ 整个场景倒立（实测踩过：
        //   分块路径 transform=none、单文件 default-flip，包厢画面 mean 16 vs 159）。
        const tileProbeUrl = list[0]?.url ? new URL(list[0].url, base).href : manifestUrl;
        const tf = resolveTransform(tileProbeUrl);
        if (tf) applyModelTransform(root, tf);
        scene.add(root);
        root.updateMatrixWorld(true);

        // ── 先把"清单"登记成条目（不加载）：流式加载只在这些条目里按需取 ──────────
        type TileEntry = {
          url: string;
          name: string;
          box: THREE.Box3 | null;
          worldBox: THREE.Box3 | null;
          offset?: [number, number, number];
          loaded: boolean;
          /** 已加载的 mesh（卸载时置回 null） */
          mesh?: SplatMesh | null;
          /** 每块的清晰度档（100/50/25…来自 manifest.levels；至少含 100） */
          levels: Array<{ ratio: number; url: string }>;
          /** 当前装载的档位比例（0 = 未加载） */
          loadedRatio: number;
          /** 上次换档时刻（ms）：驻留时间内不重复换档，防来回跳 */
          lastSwitchAt?: number;
          /** 该块 100% 档的高斯数（预算裁决用） */
          count?: number;
          levelBytes?: Record<number, number>;
          loadedBytes: number;
        };
        const entries: TileEntry[] = list.map((t) => {
          const url = new URL(t.url, base).href;
          const name = (t.url.split('/').pop() || 'tile').replace(/\.spz$/i, '');
          const box = t.bbox
            ? new THREE.Box3(new THREE.Vector3(...t.bbox.min), new THREE.Vector3(...t.bbox.max))
            : null;
          const offset: [number, number, number] | undefined = Array.isArray(t.offset) && t.offset.length === 3
            ? [Number(t.offset[0]) || 0, Number(t.offset[1]) || 0, Number(t.offset[2]) || 0]
            : undefined;
          const worldBox = box
            ? box.clone().translate(new THREE.Vector3(...(offset ?? [0, 0, 0]))).applyMatrix4(root.matrixWorld)
            : null;
          const levels = Array.isArray(t.levels) && t.levels.length
            ? t.levels.map((l) => ({ ratio: Number(l.ratio) || 100, url: new URL(l.url, base).href }))
            : [{ ratio: 100, url }];
          const levelBytes: Record<number, number> = {};
          for (const l of levels) {
            const b = (t.levels?.find((x) => Number(x.ratio) === l.ratio)?.bytes) ?? t.bytes ?? 0;
            if (b > 0) levelBytes[l.ratio] = b;
          }
          return { url, name, box, worldBox, offset, loaded: false, levels, loadedRatio: 0, levelBytes, loadedBytes: 0, count: Number((t as { count?: number }).count) || 0 };
        });

        // 遮挡剔除候选：只用"已加载且当前通过视锥"的块（少花 CPU）；由 HUD 间隙调用
        // ★ 候选不能只看 mesh.visible：被遮挡的块一旦 invisible 就再也不会被重新测试，
        //   会形成"一次判遮挡、永久不再出现"的粘滞错误。这里用"已加载 + 有世界盒"作候选，
        //   由射线测试本身决定谁被挡；块数很多时才用 visible 预筛以控成本。
        /**
         * 代理几何（可选）：与 tiles-manifest.json 同目录的 occluders.json。
         * 有了它，遮挡剔除走"撞真实深度"的精确路径（splat 不写深度，没有代理只能靠块盒子，室内会误剔）。
         * ★ 挂到 root 下：代理盒子在 manifest 局部空间，需跟随 root 的朝向变换（否则和瓦片对不上）。
         */
        try {
          const scResp = await fetch(new URL('scene.json', base).href);
          if (scResp.ok) {
            const sj = (await scResp.json()) as { pose?: number[]; fov?: number };
            if (Array.isArray(sj.pose) && sj.pose.length >= 6 && sj.pose.every((v) => Number.isFinite(Number(v)))) {
              const v = sj.pose.map(Number);
              scenePose = { position: [v[0], v[1], v[2]], target: [v[3], v[4], v[5]] };
            }
            if (typeof sj.fov === 'number' && sj.fov >= 10 && sj.fov <= 140) sceneFov = sj.fov;
          }
        } catch {
          /* 没有 scene.json 就走自动取景 */
        }

        // ★ 优先用 occluders.glb（由资产碰撞网格导出 ⇒ 真实墙面/家具几何，遮挡判定才可靠）
        try {
          const glbUrl = new URL('occluders.glb', base).href;
          const head = await fetch(glbUrl, { method: 'HEAD' });
          const ctype = (head.headers.get('content-type') || '').toLowerCase();
          const looksLikeGlb = ctype.includes('gltf') || ctype.includes('octet-stream') || ctype.includes('model/');
          if (head.ok && looksLikeGlb) {
            const gltf = await new GLTFLoader().loadAsync(glbUrl);
            const proxyRoot = gltf.scene;
            proxyRoot.name = '__vrlab_occluders_glb';
            root.add(proxyRoot);
            root.updateMatrixWorld(true);
            occTester.setProxy(proxyRoot);
            occStats.proxyBoxes = -1; // -1 = 用真实网格
            occStats.proxyKind = 'glb';
          }
        } catch (e) {
          // 诊断用：GLB 加载失败要说清原因（否则会静默退回盒子代理，导致误剔而无人察觉）
          console.warn('[VRLab] occluders.glb 加载失败，退回盒子代理：', e instanceof Error ? e.message : String(e));
        }

        try {
          const occResp = occStats.proxyKind === 'glb' ? ({ ok: false } as Response) : await fetch(new URL('occluders.json', base).href);
          if (occResp.ok) {
            const oj = (await occResp.json()) as { boxes?: Array<{ center: number[]; size: number[]; name?: string }> };
            if (Array.isArray(oj.boxes) && oj.boxes.length) {
              const geo = new THREE.BoxGeometry(1, 1, 1);
              const mat = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide });
              const proxyRoot = new THREE.Group();
              proxyRoot.name = '__vrlab_occluders';
              for (const b of oj.boxes) {
                if (!Array.isArray(b.center) || !Array.isArray(b.size)) continue;
                const m = new THREE.Mesh(geo, mat);
                m.position.set(Number(b.center[0]), Number(b.center[1]), Number(b.center[2]));
                m.scale.set(Number(b.size[0]), Number(b.size[1]), Number(b.size[2]));
                m.updateMatrix();
                m.matrixAutoUpdate = false;
                proxyRoot.add(m);
              }
              root.add(proxyRoot);
              proxyRoot.updateMatrixWorld(true);
              occTester.setProxy(proxyRoot);
              occStats.proxyBoxes = oj.boxes.length;
              occStats.proxyKind = 'boxes';
              // ★ 不再"有代理就自动开"：2026-11-01 实测"包围盒壳/碰撞外壳"这类代理会静默误剔
              //   （relErr 0.35~0.39）。是否可用交给下面的**运行时自检**判断。
            }
          }
        } catch {
          /* 没有代理几何就退化为"块盒子互遮挡" */
        }

        residentMBProvider = () => {
          let s = 0;
          for (const e of entries) if (e.loaded) s += e.loadedBytes;
          return s;
        };
        occProvider = () => entries
          .filter((e) => e.loaded && e.mesh && e.worldBox && (entries.length <= 200 || e.mesh.visible))
          .map((e) => ({ mesh: e.mesh as SplatMesh, box: e.worldBox as THREE.Box3 }));

        // 全量包围盒（用于取景/相机，必须包含**未加载**的块，否则一开始视角就锁在子集上）
        const fullBox = new THREE.Box3();
        for (const e of entries) if (e.worldBox) fullBox.union(e.worldBox);
        if (fullBox.isEmpty()) fullBox.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1));

        /** 取某块最接近目标比例的档位（没有完全相等的就取最近的） */
        const levelOf = (e: TileEntry, ratio: number): { ratio: number; url: string } => {
          let best = e.levels[0];
          let bestD = Infinity;
          for (const l of e.levels) {
            const d = Math.abs(l.ratio - ratio);
            if (d < bestD) { bestD = d; best = l; }
          }
          return best;
        };

        /**
         * 加载单块（幂等 + 可换档）：创建 SplatMesh → 解码 → 挂到 root → 注册剔除 + 打点。
         * ★ 传 `wantRatio` 会挑最接近的档；已装该档则直接返回（不重复加载）。
         */
        const loadEntry = async (e: TileEntry, wantRatio = 100): Promise<SplatMesh | null> => {
          const target = levelOf(e, wantRatio);
          if (e.mesh && e.loadedRatio === target.ratio) return null;
          /**
           * 换档：旧档**先不释放**，与新档做交叉淡入（lodFadeMs）——
           * 直接切会有"分辨率突然变一下"的 pop，淡入把跳变摊开。
           */
          let fadeFrom: SplatMesh | null = null;
          if (e.mesh) {
            fadeFrom = e.mesh;
            e.mesh = null;
            e.loaded = false;
            e.loadedRatio = 0;
            e.loadedBytes = 0;
          }
          const tTile = performance.now();
          const mesh = new SplatMesh({ url: target.url, fileType: SplatFileType.SPZ });
          await mesh.initialized;
          const tTileInit = performance.now();
          if (disposed) {
            mesh.dispose();
            return null;
          }
          root.add(mesh);
          if (e.offset) mesh.position.set(...e.offset);
          mesh.updateMatrixWorld(true);
          localBoxes.set(mesh, e.box);
          // 外扩改到剔除器内部按比例实时算（culler.setPad 可热改），这里只登记原始盒子
          culler.add(mesh, e.box, 'local');
          made.push(mesh);
          meshes.push(mesh);
          e.mesh = mesh;
          e.loadedRatio = target.ratio;
          e.loadedBytes = e.levelBytes?.[target.ratio] ?? 0;
          e.loaded = true;
          if (fadeFrom) {
            const fadeMs = knobsRef.current.lodFadeMs;
            const oldMesh = fadeFrom;
            const releaseOld = () => {
              root.remove(oldMesh);
              culler.remove(oldMesh);
              localBoxes.delete(oldMesh);
              const oi = meshes.indexOf(oldMesh); if (oi >= 0) meshes.splice(oi, 1);
              const oj = made.indexOf(oldMesh); if (oj >= 0) made.splice(oj, 1);
              oldMesh.dispose();
            };
            if (fadeMs > 0) {
              mesh.opacity = 0;
              lodFades.push({ old: oldMesh, next: mesh, t0: performance.now(), dur: fadeMs, onDone: () => { releaseOld(); mesh.opacity = 1; } });
            } else {
              releaseOld();
              mesh.opacity = 1;
            }
          }
          const ev: LoadEvent = {
            model: target.ratio !== 100 ? `${e.name}-d${target.ratio}` : e.name,
            at: tTile,
            downloadMs: null,
            decodeMs: Math.max(0, tTileInit - tTile),
            transformMs: 0,
            boundsMs: 0, // 瓦片 bbox 来自 manifest，无 O(N) 计算
            firstFrameMs: null,
            totalMs: Math.max(0, performance.now() - tTile),
            splats: mesh.packedSplats?.numSplats ?? 0,
            tiles: 1,
            kind: 'tiles',
          };
          loadsRef.current.push(ev);
          // ★ 流式补载的块不会走"批次首帧"回调：单独用 rAF×2 补上首帧（否则明细里全是 null）
          const tAdded = performance.now();
          requestAnimationFrame(() => requestAnimationFrame(() => {
            if (ev.firstFrameMs == null) {
              ev.firstFrameMs = Math.round((performance.now() - tAdded) * 10) / 10;
              ev.totalMs = Math.round((performance.now() - ev.at) * 10) / 10;
            }
          }));
          return mesh;
        };

        /**
         * 初始集合：
         *   - `stream=0`：全量预载（对照用）
         *   - `stream=1`：**先不载**，用"全量清单包围盒"定好机位，再由下面的 pump
         *     按"相机可见 + 屏幕占比最大"挑块 —— 这才是"镜头罩到哪就加载哪"。
         */
        const pending: TileEntry[] = cfg.stream ? [...entries] : [];
        if (!cfg.stream) for (const e of entries) await loadEntry(e);

        streamDbg = { entries: entries.length, init: cfg.stream ? knobsRef.current.streamInit : entries.length, madeAtReady: 0 };
        finalizeLoad(made, localBoxes, `${Math.round(performance.now() - t0)}ms`, made.length, entries.length, fullBox);
        setStreamInfo(
          cfg.stream ? { loaded: made.length, total: entries.length, pending: pending.length, mb: 0 } : null,
        );

        // 批次汇总事件（model = tiles:<name>），并把首帧补进所有 tile 事件
        const batchStartIdx = loadsRef.current.length - made.length;
        const tAllAdded = performance.now();
        const markFirstFrame = () => {
          const ff = performance.now() - tAllAdded;
          const now = performance.now();
          for (let i = 0; i < made.length; i += 1) {
            const e = loadsRef.current[batchStartIdx + i];
            if (e && e.firstFrameMs == null) { e.firstFrameMs = Math.round(ff * 10) / 10; e.totalMs = Math.round((now - e.at) * 10) / 10; }
          }
          setLoadSum(summarizeLoads(loadsRef.current));
        };
        requestAnimationFrame(() => requestAnimationFrame(markFirstFrame));

        /**
         * ── 相机驱动的按需加载（核心诉求：**镜头罩到哪就加载哪，远景不拉高清**）──
         * 每 `streamPumpMs` 巡检一次：
         *   ① 只考虑**与视锥相交**（含 preload 外扩）的块 —— 屏幕外的块一个字节都不下；
         *   ② 按**屏幕投影面积**从大到小排（近处/大块优先），而不是"离场景中心最近"；
         *   ③ 屏幕占比 < `streamMinArea` 的碎块**先不加载**（远处不必高清，等它变大再说）；
         *   ④ 常驻超过 `streamMaxResident` 时，把"最久未可见且当前不可见"的块**卸载**（LRU）。
         */
        if (cfg.stream) {
          let inFlight = 0;
          /** 首屏阶段标记：为 true 时选层固定走 firstPaintRatio（先粗后细） */
          let primeMode = false;
          const queued = new Set<TileEntry>();
          const frustum = new THREE.Frustum();
          const projScreen = new THREE.Matrix4();
          const _v = new THREE.Vector3();
          const lastSeen = new Map<TileEntry, number>();
          let unloaded = 0;
          /** 全局预算裁决统计（供 HUD/验证读取：window.__vrBudget） */
          let budgetStats = { total: 0, budget: 0, demoted: 0, bind: false };

          /** 块的屏幕投影面积占比（0–1；未知盒返回 1 ⇒ 优先加载，fail-open） */
          const areaOf = (e: TileEntry): number => {
            if (!e.worldBox) return 1;
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (let i = 0; i < 8; i += 1) {
              _v.set(
                i & 1 ? e.worldBox.max.x : e.worldBox.min.x,
                i & 2 ? e.worldBox.max.y : e.worldBox.min.y,
                i & 4 ? e.worldBox.max.z : e.worldBox.min.z,
              );
              _v.applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
              if (_v.z < -1 || _v.z > 1) continue;
              const sx = (_v.x + 1) / 2;
              const sy = (_v.y + 1) / 2;
              minX = Math.min(minX, sx); maxX = Math.max(maxX, sx);
              minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
            }
            if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return 0;
            const w = Math.min(1, maxX) - Math.max(0, minX);
            const h = Math.min(1, maxY) - Math.max(0, minY);
            return Math.max(0, w) * Math.max(0, h);
          };

          const visibleNow = (e: TileEntry): boolean => {
            if (!e.worldBox) return true; // fail-open
            const diag = e.worldBox.getSize(_v).length();
            const pad = Math.max(diag * (knobsRef.current.streamPreloadPad - 1), 0.001);
            return frustum.intersectsBox(e.worldBox.clone().expandByScalar(pad));
          };

          /** 卸载一块：从场景/剔除器/数组里摘掉并 dispose，条目回到 pending */
          const unloadEntry = (e: TileEntry) => {
            const m = e.mesh;
            if (!m) return;
            root.remove(m);
            culler.remove(m);
            localBoxes.delete(m);
            const i1 = meshes.indexOf(m);
            if (i1 >= 0) meshes.splice(i1, 1);
            const i2 = made.indexOf(m);
            if (i2 >= 0) made.splice(i2, 1);
            m.dispose();
            e.mesh = null;
            e.loaded = false;
            e.loadedBytes = 0;
            lastSeen.delete(e);
            if (!pending.includes(e)) pending.push(e);
            unloaded += 1;
          };

          const pump = () => {
            if (disposed) return;
            projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
            frustum.setFromProjectionMatrix(projScreen);
            const nowMs = performance.now();
            // ★ Governor 当前档位的"高斯侧杠杆"：档位上限 + 驻留预算倍率（pump 顶部统一取一次）
            const govLv = GOV_LEVELS[govStateRef.current.level];
            const residentScale = govLv?.residentScale ?? 1;
            const capRatio = govLv?.tileLevelCap ?? 100;
            // 记录"当前可见"（LRU 依据）
            for (const e of entries) if (e.loaded && visibleNow(e)) lastSeen.set(e, nowMs);

            const minArea = knobsRef.current.streamMinArea;
            /**
             * ★ 屏幕空间误差（SSE）近似：把块的**世界尺寸换算成屏幕像素高度**
             *   `px = worldSize / distance × (视口高 / (2·tan(fov/2)))`
             *   px ≥ lodAreaHi → 100%（近处高清）；≥ lodAreaLo → 50%；更小 → 最轻档。
             *   比"占屏幕面积比例"更稳：与块数、分辨率无关，也是 Cesium/地图选层的通行做法。
             */
            const fovRad = (camera.fov * Math.PI) / 180;
            const viewH = renderer.domElement.height || 800;
            const pxPerUnit = viewH / (2 * Math.tan(fovRad / 2));
            const screenPxOf = (e: TileEntry): number => {
              if (!e.worldBox) return lodAreaHi; // 未知盒：按"高清"处理（fail-open）
              const size = e.worldBox.getSize(_v).length();
              const d = Math.max(0.001, e.worldBox.getCenter(_v).distanceTo(camera.position));
              return (size / d) * pxPerUnit;
            };
            const lodAreaHi = knobsRef.current.lodAreaHi;
            const lodAreaLo = knobsRef.current.lodAreaLo;
            const targetRatioOf = (e: TileEntry): number => {
              if (e.levels.length <= 1) return e.levels[0]?.ratio ?? 100;
              // ★ 首屏阶段（primeMode）：一律用 firstPaintRatio 那一档（先粗后细）——
              //   首屏只下轻档 ⇒ 打开快；随后 pump 的换档逻辑会自动升到 SSE 目标档 ⇒ 画质回来。
              if (primeMode) return levelOf(e, knobsRef.current.firstPaintRatio).ratio;
              const px = screenPxOf(e);
              if (px >= lodAreaHi) return 100;
              if (px >= lodAreaLo) return e.levels.find((l) => l.ratio === 50)?.ratio ?? 50;
              return Math.min(...e.levels.map((l) => l.ratio));
            };

            /**
             * 换档滞回：**升级立即生效，降级要等块变得明显更小**（阈值乘 (1-h)）。
             * 直觉：远处变近应该马上高清（用户在看）；近处变远可以慢一点降（省一次解码、少一次闪）。
             */
            const applyLodHysteresis = (e: TileEntry, raw: number): number => {
              const h = knobsRef.current.lodHysteresis;
              if (h <= 0 || e.levels.length <= 1) return raw;
              if (raw >= e.loadedRatio) return raw; // 升级/不降：立即
              const px = screenPxOf(e);
              const hi = lodAreaHi * (1 - h);
              const lo = lodAreaLo * (1 - h);
              const down = px >= hi ? 100 : px >= lo ? 50 : Math.min(...e.levels.map((l) => l.ratio));
              return Math.max(raw, down);
            };

            /**
             * ★ 全局 N 预算（2026-11-28 补）：瓦片是独立 SplatMesh，Spark 的 lodSplatCount 管不到它，
             *   近景时所有驻留块都升到 100% ⇒ 参与高斯可达 4.8M（实测 1280×820 只有 14fps）。
             *   这里按"总预算"裁决：超出就从**屏幕最小**的块开始逐级降档（100→50→25→12），
             *   直到总量进入预算；升级尽量不吞掉近处细节（近处块屏幕大，最后才被降）。
             */
            const splatBudget = Math.max(
              50_000,
              Math.round((cfg.budget.lodSplatCount || 2_500_000) * (govLv?.lodSplatScale ?? 1)),
            );
            const countAt = (e: TileEntry, ratio: number) => Math.round((e.count ?? 0) * (ratio / 100));
            const arbitrateRatios = (): Map<TileEntry, number> => {
              const out = new Map<TileEntry, number>();
              const vis = entries.filter((e) => e.loaded && e.mesh && visibleNow(e));
              if (!vis.length || primeMode) { budgetStats = { total: 0, budget: splatBudget, demoted: 0, bind: false }; return out; }
              let total = 0;
              for (const e of vis) {
                const r0 = Math.min(targetRatioOf(e), capRatio);
                out.set(e, r0);
                total += countAt(e, r0);
              }
              let demoted = 0;
              const bind = total > splatBudget;
              if (bind) {
                const order = [...vis].sort((a, b) => screenPxOf(a) - screenPxOf(b));  // 屏幕最小的先降
                for (const e of order) {
                  if (total <= splatBudget) break;
                  let r = out.get(e) ?? 100;
                  const lower = e.levels.map((l) => l.ratio).filter((x) => x < r).sort((a, b) => b - a);
                  for (const lv of lower) {
                    if (total <= splatBudget) break;
                    const before = countAt(e, r);
                    const after = countAt(e, lv);
                    total = total - before + after;
                    out.set(e, lv);
                    r = lv;
                    demoted += 1;
                  }
                }
              }
              budgetStats = { total, budget: splatBudget, demoted, bind };
              return out;
            };

            const budget = Math.max(1, Math.round(knobsRef.current.streamMaxResident * residentScale));
            /**
             * 驻留预算有两种：**块数**（budget）与 **MB**（streamMaxResidentMB，>0 时优先）。
             * MB 更贴近真机约束：块大小差异很大（100% 档单块可能是 25% 档的 4 倍），
             * 只数块会"看起来没超但显存爆了"。记账用 manifest 里每块的字节数（缺字节则退回块数）。
             */
            const budgetMB = knobsRef.current.streamMaxResidentMB * residentScale;
            const budgetBytes = budgetMB > 0 ? budgetMB * 1024 * 1024 : 0;
            const residentBytes = () => {
              let s2 = 0;
              for (const c of entries) if (c.loaded) s2 += c.loadedBytes;
              return s2;
            };

            const arbitrated = arbitrateRatios();
            try { (window as unknown as { __vrBudget?: unknown }).__vrBudget = budgetStats; } catch { /* ignore */ }
            // ① 已在场景里的块：屏幕像素跨档 → 换档（"远近清晰度"逐块生效的地方）
            //    ★ 两道防抖：滞回（降级要等块明显变小）+ 驻留（同块两次换档至少隔 lodDwellMs）
            //      否则相机轻微前后移动就会让档位反复跳，每次跳都要重新下载/解码 ⇒ 卡顿与闪烁。
            for (const e of entries) {
              if (!e.loaded || !e.mesh || queued.has(e)) continue;
              if (!visibleNow(e)) continue;
              // ★ Governor 降档时压低"允许的最高档"（降高斯数才是有效杠杆，见 governor.ts 注释）
              const raw0 = arbitrated.get(e) ?? targetRatioOf(e);
              const raw = Math.min(raw0, capRatio);
              // ★ 预算裁决的降档优先于屏幕滞回：否则滞回用 px 阈值把档位顶回 100%（实测：裁决降 83 级但画面仍 4.8M）
              const want = raw < e.loadedRatio ? raw : applyLodHysteresis(e, raw);
              if (want === e.loadedRatio) continue;
              if (nowMs - (e.lastSwitchAt ?? 0) < knobsRef.current.lodDwellMs) continue;
              e.lastSwitchAt = nowMs;
              levelSwitchTotal += 1;
              queued.add(e);
              inFlight += 1;
              void loadEntry(e, want).finally(() => {
                inFlight -= 1;
                queued.delete(e);
                setStreamInfo({ loaded: made.length, total: entries.length, pending: pending.length, mb: 0, unloaded });
              });
            }

            const ready: Array<{ e: TileEntry; a: number }> = [];
            for (const e of pending) {
              if (e.loaded || queued.has(e) || !visibleNow(e)) continue;
              const a = areaOf(e);
              if (a <= 0) continue;
              if (minArea > 0 && a < minArea) continue; // 碎块先不加载（等它变大）
              ready.push({ e, a });
            }
            ready.sort((x, y) => y.a - x.a); // ★ 按屏幕占比优先，而不是距离

            // ★ 预算兜底：无论加载还是换档升级都可能推高占用 ⇒ 每轮结束统一回收一次
            if (budgetBytes > 0) {
              let g3 = 0;
              while (residentBytes() > budgetBytes && g3 < 24) {
                g3 += 1;
                // ① 先卸不可见的（最久未见）
                let victim: TileEntry | null = null;
                let oldest3 = Infinity;
                for (const c of entries) {
                  if (!c.loaded || !c.mesh || visibleNow(c)) continue;
                  const t3 = lastSeen.get(c) ?? 0;
                  if (t3 < oldest3) { oldest3 = t3; victim = c; }
                }
                if (victim) { unloadEntry(victim); continue; }
                // ② 全都可见 ⇒ 把"屏幕占比最小"的块**降一档**（优雅降级，而不是超预算或裁掉画面）
                let cand: TileEntry | null = null;
                let worstPx = Infinity;
                for (const c of entries) {
                  if (!c.loaded || !c.mesh || c.levels.length <= 1) continue;
                  const px = screenPxOf(c);
                  if (px < worstPx) { worstPx = px; cand = c; }
                }
                if (!cand) break;
                const lower = cand.levels
                  .filter((l) => l.ratio < cand!.loadedRatio)
                  .sort((a2, b2) => b2.ratio - a2.ratio)[0];
                if (!lower) break;
                const target = cand;
                queued.add(target);
                inFlight += 1;
                occStats.downgrades = (occStats.downgrades ?? 0) + 1;
                void loadEntry(target, lower.ratio).finally(() => {
                  inFlight -= 1;
                  queued.delete(target);
                });
              }
            }
            // 统计当前各档装载情况（SSE 选层效果的可观测指标）
            {
              const dist: Record<string, number> = {};
              let withLevels = 0;
              for (const e of entries) {
                if (e.levels.length > 1) withLevels += 1;
                if (e.loaded && e.loadedRatio) dist[String(e.loadedRatio)] = (dist[String(e.loadedRatio)] ?? 0) + 1;
              }
              levelStatsRef = { dist, withLevels, switches: levelSwitchTotal };
            }

            const overBudget = () =>
              (budgetBytes > 0 && residentBytes() > budgetBytes) || (budget > 0 && budgetBytes <= 0 && made.length >= budget);
            const slots = Math.max(0, knobsRef.current.streamConcurrency - inFlight);
            for (const { e } of ready.slice(0, slots)) {
              // 常驻预算：先腾位置（只卸载"当前不可见且最久未见"的块）
              if (budget > 0 || budgetBytes > 0) {
                let guard = 0;
                while (overBudget() && guard < 64) {
                  guard += 1;
                  let victim: TileEntry | null = null;
                  let oldest = Infinity;
                  for (const c of entries) {
                    if (!c.loaded || !c.mesh || visibleNow(c)) continue;
                    const t = lastSeen.get(c) ?? 0;
                    if (t < oldest) { oldest = t; victim = c; }
                  }
                  if (!victim) break;
                  unloadEntry(victim);
                }
                // ★ 硬上限：腾不出位置（可见块已占满预算）就**不再加载**，
                //   否则"常驻"会一直涨——这正是"避免整包预加载"的关键。
                if (overBudget()) {
                  setStreamInfo({
                    loaded: made.length,
                    total: entries.length,
                    pending: pending.length,
                    mb: Math.round(residentBytes() / 1024 / 1024 * 10) / 10,
                    unloaded,
                  });
                  break;
                }
              }
              queued.add(e);
              inFlight += 1;
              void loadEntry(e, targetRatioOf(e)).then((m) => {
                inFlight -= 1;
                queued.delete(e);
                if (m) {
                  lastSeen.set(e, performance.now());
                  const idx = pending.indexOf(e);
                  if (idx >= 0) pending.splice(idx, 1);
                  setStreamInfo({ loaded: made.length, total: entries.length, pending: pending.length, mb: 0, unloaded });
                }
              });
            }
          };
          const startPump = (ms: number) => {
            if (streamTimer) window.clearInterval(streamTimer);
            streamTimer = window.setInterval(pump, ms);
          };
          streamPumpRestart = startPump;

          // ── 首屏：按"相机可见 + 屏幕占比最大"先载 streamInit 块（await 完再报首屏）──
          const primeTarget = Math.max(1, knobsRef.current.streamInit);
          primeMode = true;
          let guard = 0;
          while (made.length < primeTarget && guard < 80 && !disposed) {
            const before = made.length;
            pump();
            await new Promise((r) => setTimeout(r, 60));
            guard += 1;
            if (made.length === before && guard > 30) break; // 视野内没有更多块了
          }
          // ★ 首屏完成 ⇒ 关掉 primeMode，让 pump 按 SSE 目标档自动细化（先粗后细的关键一步）
          primeMode = false;
          streamReadyCount = made.length;
          {
            const fpDist: Record<string, number> = {};
            for (const e of entries) {
              if (e.loaded && e.loadedRatio) fpDist[String(e.loadedRatio)] = (fpDist[String(e.loadedRatio)] ?? 0) + 1;
            }
            streamDbg = { entries: entries.length, init: primeTarget, madeAtReady: made.length, firstPaintDist: fpDist };
          }
          // 用"已加载"集合重算一次状态/取景统计（相机仍按全量包围盒，不会被带偏）
          finalizeLoad(made, localBoxes, `${Math.round(performance.now() - t0)}ms`, made.length, entries.length, fullBox);
          startPump(knobsRef.current.streamPumpMs);
          pump();
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(`瓦片加载失败：${msg}`);
        setStatus('瓦片加载失败');
      }
    };


    /** 加载（支持 URL 或本地文件字节） */
    const load = async (source: { url?: string; fileBytes?: ArrayBuffer; name?: string }) => {
      setError(null);
      setStatus(`加载 ${source.name ?? source.url ?? 'local'} …`);
      const t0 = performance.now();
      const grid = cfg.grid;
      const g = grid * grid;
      const loaded: SplatMesh[] = [];
      // ★ 加载打点：首次字节 / 最后字节 / 解码完成 / 追加完成（毫秒级）
      let firstByteAt: number | null = null;
      let lastByteAt: number | null = null;
      let transformTotalMs = 0;
      let tAllAdded = t0;
      try {
        for (let i = 0; i < g; i += 1) {
          // 显式 fileType（meta.json→PCSOGS / .sog→PCSOGSZIP / 其它按扩展名）；本地文件靠 Spark 字节嗅探
          // `?ft=` 可覆盖（诊断用）：ft=none 表示不传 fileType
          const fileType = cfg.fileTypeOverride
            ? (cfg.fileTypeOverride === 'none' ? undefined : (cfg.fileTypeOverride as SplatFileType))
            : (source.url ? sparkFileTypeFor(source.url) : undefined);
          const mesh = new SplatMesh({
            ...(source.url ? { url: source.url } : {}),
            ...(source.fileBytes ? { fileBytes: source.fileBytes.slice(0) } : {}),
            ...(fileType ? { fileType } : {}),
            // lod: false=不建树；true=Tiny（快、合并激进）；'quality'=Bhatt（画质更好、加载慢）
            lod: cfg.enableLod ? (cfg.lodQuality ? 'quality' : true) : false,
            onProgress: (ev: ProgressEvent) => {
              const now = performance.now();
              if (firstByteAt === null) firstByteAt = now;
              lastByteAt = now;
              if (ev.total) setStatus(`下载 ${Math.round((ev.loaded / ev.total) * 100)}% …`);
            },
          });
          await mesh.initialized;
          const tInit = performance.now();
          if (disposed) {
            mesh.dispose();
            return;
          }
          // ★ 朝向：模型自带变换 > URL ?tf= > 高斯默认翻转（不套会倒立/翻转；详见 transform.ts）
          const tTf0 = performance.now();
          const tf = resolveTransform(source.url);
          if (tf) applyModelTransform(mesh, tf);
          transformTotalMs += performance.now() - tTf0;
          loaded.push(mesh);
          scene.add(mesh);
          tAllAdded = performance.now();
          // 单实例事件（grid>1 时逐实例各一条，便于对比"同一资产的多次加载"）
          const name = (source.url ?? source.name ?? 'local').split('/').pop() || 'local';
          loadsRef.current.push({
            model: g > 1 ? `${name}#${i + 1}` : name,
            at: t0,
            downloadMs: firstByteAt !== null ? Math.max(0, (lastByteAt ?? tInit) - firstByteAt) : null,
            decodeMs: Math.max(0, tInit - (lastByteAt ?? t0)),
            transformMs: Math.round(transformTotalMs * 10) / 10,
            boundsMs: 0, // 包围盒阶段在下面统一测（O(N)，单独一段）
            firstFrameMs: null, // 统一在首帧回调里补
            totalMs: Math.max(0, tInit - t0),
            splats: mesh.packedSplats?.numSplats ?? 0,
            tiles: 0,
            kind: source.fileBytes ? 'local' : 'model',
          });
        }
        // 包围盒：**优先从 packedSplats（全量原始数据）算**，见 tileCulling.computeSplatBounds 的注释
        // （LoD 模式下 mesh.getBoundingBox() 可能返回空盒 → 误剔 → 画面静默消失）
        const localBoxes = new Map<SplatMesh, THREE.Box3 | null>();
        const boundsStartIdx = loadsRef.current.length - g;
        for (let i = 0; i < loaded.length; i += 1) {
          const m = loaded[i];
          const tB = performance.now();
          // ★ 采样步长按点数自适应，阈值/步长都来自 knobs（可在线上按设备调）
          const n = m.packedSplats?.numSplats ?? 0;
          const stride = boundsStrideFor(n, knobsRef.current);
          const b = computeSplatBounds(m.packedSplats as unknown as SplatBoundsSource, true, stride)
            ?? computeSplatBounds(m as unknown as SplatBoundsSource, true, stride);
          localBoxes.set(m, b);
          // ★ 把这段耗时写回该实例的加载事件（O(N)，大模型上很贵，必须可见）
          const e = loadsRef.current[boundsStartIdx + i];
          if (e) e.boundsMs = Math.round((performance.now() - tB) * 10) / 10;
        }
        const box = new THREE.Box3();
        let anyBox = false;
        for (const b of localBoxes.values()) {
          if (b) { box.union(b); anyBox = true; }
        }
        if (!anyBox) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1));
        const size = new THREE.Vector3();
        box.getSize(size);
        const step = Math.max(size.x, size.z, 0.001) * 1.6;
        const half = (grid - 1) / 2;
        let k = 0;
        for (let ix = 0; ix < grid; ix += 1) {
          for (let iz = 0; iz < grid; iz += 1) {
            const m = loaded[k];
            m.position.set((ix - half) * step, 0, (iz - half) * step);
            m.updateMatrixWorld(true);
            // pad = 2% 对角线：大高斯会跨出瓦片边界，不外扩就会出现"接缝缺一条"（方案 §7.4）
            const lb = localBoxes.get(m) ?? null;
            culler.add(m, lb, 'local');
            meshes.push(m);
            k += 1;
          }
        }

        finalizeLoad(meshes, localBoxes, `${Math.round(performance.now() - t0)}ms`);
        // ★ 首帧补齐：rAF 两拍后再把 firstFrame / total 补进本批事件（"上屏"才是用户真正感知的完成）
        const batchStartIdx = loadsRef.current.length - g;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const ff = performance.now() - tAllAdded;
          const now = performance.now();
          for (let i = 0; i < g; i += 1) {
            const e = loadsRef.current[batchStartIdx + i];
            if (e) {
              e.firstFrameMs = Math.round(ff * 10) / 10;
              e.totalMs = Math.round((now - e.at) * 10) / 10;
            }
          }
          setLoadSum(summarizeLoads(loadsRef.current));
        }));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(`加载失败：${msg}（可拖入本地 .spz/.ply 文件）`);
        setStatus('加载失败');
        for (const m of loaded) {
          scene.remove(m);
          m.dispose();
        }
      }
    };

    // 启动加载优先级：设备自动选档（?tier=auto）> 距离分档（?tiers=）> 真瓦片 > 单模型
    if (cfg.tiers.length && cfg.tierAuto) {
      // ★ 按设备能力只挑一档加载（不是三档全下）——"按设备下发"的落地
      const withRatio = cfg.tiers.map((u, i) => ({
        url: u,
        ratio: Number(/-d(\d+)/.exec(u)?.[1] ?? [100, 50, 25][i] ?? 100),
      }));
      const chosen = pickTierUrl(withRatio, profile.assetTier);
      setStatus(`设备档 ${profile.tier} ⇒ 加载 ${chosen?.ratio ?? 100}% 档…`);
      if (chosen) void load({ url: chosen.url });
    } else if (cfg.tiers.length) void loadTiers();
    else if (cfg.tiles) void loadTiles(cfg.tiles);
    else void load({ url: cfg.model });
    // A/B：B 侧独立加载（与 A 并行，互不阻塞；SSIM 由渲染循环每秒计算）
    if (AB) void loadB();

    // 拖拽本地文件（无后端也能测）
    const onDrop = (ev: DragEvent) => {
      ev.preventDefault();
      const f = ev.dataTransfer?.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) void load({ fileBytes: reader.result, name: f.name });
      };
      reader.readAsArrayBuffer(f);
    };
    const onDragOver = (ev: DragEvent) => ev.preventDefault();
    host.addEventListener('drop', onDrop);
    host.addEventListener('dragover', onDragOver);

    /**
     * 计算面板可用的顶部偏移。
     * ★ 站内导航栏是 fixed/sticky：面板若写死 `top:12` 会被它压住（用户实测"参数显示不全"）。
     *   这里取三者最大值：容器自身 top、视口顶部固定栏的底边、兜底下限。
     */
    const measureTop = () => {
      const hostTop = Math.round(host.getBoundingClientRect().top);
      let navBottom = 0;
      for (const el of Array.from(document.querySelectorAll('header, nav, [data-site-nav]'))) {
        const cs = getComputedStyle(el);
        if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
        const r = el.getBoundingClientRect();
        if (r.top <= 4 && r.height > 12 && r.height < 220 && r.width > window.innerWidth * 0.5) {
          navBottom = Math.max(navBottom, Math.round(r.bottom));
        }
      }
      setPanelTop(Math.max(12, hostTop + 12, navBottom + 10));
    };
    measureTop();
    // 导航栏高度可能在字体/语言切换后变化：用 ResizeObserver 兜一层
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measureTop());
    try {
      ro?.observe(document.body);
    } catch {
      /* noop */
    }

    const onResize = () => {
      const nw = AB ? Math.floor(window.innerWidth / 2) : window.innerWidth;
      const nh = window.innerHeight;
      renderer.setSize(nw, nh);
      rendererB?.setSize(nw, nh);
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      measureTop();
    };
    window.addEventListener('resize', onResize);

    // 数字键 1/2/3 切换相机模式（与 HUD 按钮同一入口，避免"只有按钮能点"）
    const onModeKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && /input|textarea/i.test(t.tagName)) return;
      const m = e.code === 'Digit1' ? 'orbit' : e.code === 'Digit2' ? 'walk' : e.code === 'Digit3' ? 'fly' : null;
      if (!m) return;
      cameraModes.setMode(m as CameraMode);
      setCamMode(m as CameraMode);
    };
    window.addEventListener('keydown', onModeKey);

    // 渲染 + 打点循环
    let last = performance.now();
    /**
     * 渲染循环 —— 与方案 §3 五级流水一一对应（可追索性标注，审查项 E）：
     *   S1 可见性（实例级 C1/C2）：本函数里、render 之前改 visible；被剔实例**不进** Spark 的生成/排序
     *   S2 预算 / S3 像素尺度选择 / S4 排序：都在下面这次 `renderer.render` 内部由 Spark 完成
     *      - S2/S3 **依赖 LoD 树**（默认关闭）⇒ 当前默认配置下 S3 实际为空，只有 C4(minAlpha)/clipXY 在生效
     *      - S4 的节流由 `minSortIntervalMs` 控制（含 Governor 合并规则）
     *   S5 混合：Spark 着色器内完成；可调项仅 maxStdDev/blur（来自 SPARK_QUALITY）
     */
    /** 闭环调度用的帧时间窗口（自动模式） */
    const frameWindow: number[] = [];
    let lastGovAt = 0;
    const loop = () => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      controls.update();
      // ── S1：实例级视锥剔除（只改 visible，绝不销毁数据）──
      const tiles = cfg.culling ? culler.cull(camera) : { kept: meshes.length, total: meshes.length, keptArea: 0 };
      if (!cfg.culling) {
        for (const m of meshes) m.visible = true;
      }
      // 遮挡剔除：把"被更近的块完全挡住"的块置灰（每帧重新应用，cull() 会重置 visible）
      if (cameraModes.mode !== 'orbit') cameraModes.update(dt / 1000);
      if (lodFades.length) stepLodFades(now);
      if (occStats.enabled && occludedMeshes.size) {
        for (const m of occludedMeshes) m.visible = false;
      }
      // ── S2/S3/S4/S5：Spark 内部按序执行（见上方注释）──
      renderer.render(scene, camera);
      // ── B 侧：同一相机再渲染一遍；每秒算一次 SSIM/MAD（两屏差异只来自资产或参数）──
      if (rendererB && sceneB) {
        rendererB.render(sceneB, camera);
        if (meshB && now - abRef.at > knobsRef.current.abSampleMs && !abRef.busy) {
          abRef.at = now;
          abRef.busy = true;
          // ★ 用 canvas 自身内容（createImageBitmap）取样，而不是 gl.readPixels：
          //   实测双上下文 + Spark 自绑 FBO 时 readPixels/RT 读到的值都不可靠（偏黑）。
          void (async () => {
            try {
              const [ga, gb] = await Promise.all([canvasGray(renderer.domElement), canvasGray(rendererB.domElement)]);
              if (!ga || !gb) return;
              const mean = (g: { gray: Float32Array }) => {
                let sum = 0;
                for (let i = 0; i < g.gray.length; i += 1) sum += g.gray[i];
                return Math.round((sum / Math.max(1, g.gray.length)) * 10) / 10;
              };
              abRef.meanA = mean(ga);
              abRef.meanB = mean(gb);
              abRef.ssim = ssimGray(ga, gb);
              abRef.mad = madGray(ga, gb);
              setAb({ ssim: abRef.ssim, mad: abRef.mad, meanA: abRef.meanA, meanB: abRef.meanB, err: abRef.err });
            } catch (e) {
              abRef.err = e instanceof Error ? e.message : String(e);
            } finally {
              abRef.busy = false;
            }
          })();
        }
      }
      eng.probe?.tick(dt, { kept: tiles.kept, total: tiles.total });
      /**
       * ★ 2026-11-28：把 Governor 接到真实帧时间（此前只有 governorStep() 供脚本手动喂样本）
       *   每 600ms 取最近 60 帧的 p90 → stepGovernor → 套用 pixelRatio/sortMs/lodSplatScale。
       *   瓦片路径的预算与档位上限在 pump 里读 govStateRef，会自动跟着档位走。
       */
      if (cfg.auto) {
        frameWindow.push(dt);
        if (frameWindow.length > 60) frameWindow.shift();
        if (now - lastGovAt > 600 && frameWindow.length >= 20) {
          lastGovAt = now;
          const sorted = [...frameWindow].sort((a, b) => a - b);
          const p90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))];
          const stepped = stepGovernor(
            govStateRef.current,
            { ...DEFAULT_GOV_CONFIG, targetFrameMs: cfg.targetFrameMs },
            { p90Ms: p90 },
            now,
          );
          // ★ 画质下限：不允许自动降到比 govMin 更差的档（默认 L2）
          const floor = Math.max(0, Math.min(3, Math.round(knobsRef.current.govMin)));
          if (stepped.state.level > floor) {
            govStateRef.current = { ...stepped.state, level: floor };
          } else {
            govStateRef.current = stepped.state;
          }
          if (stepped.action !== 'none') {
            const lv = GOV_LEVELS[stepped.state.level];
            const sp = spark as unknown as { minSortIntervalMs?: number; lodSplatScale?: number };
            if (lv) {
              sp.minSortIntervalMs = mergeSortMs(cfg.budget.minSortIntervalMs, lv.sortMs);
              if (cfg.enableLod) sp.lodSplatScale = lv.lodSplatScale;
              // 像素比：档位越低分辨率越低（仅兜底；主杠杆是高斯数）
              const baseDpr = Math.min(window.devicePixelRatio || 1, 2);
              renderer.setPixelRatio(baseDpr * lv.pixelRatioScale);
              if (rendererB) rendererB.setPixelRatio(baseDpr * lv.pixelRatioScale);
            }
            // 显示用**钳制后**的档位（实际生效的），而不是请求档位
            setGov({ state: govStateRef.current, auto: cfg.auto, levelName: GOV_LEVELS[govStateRef.current.level]?.name ?? '', target: cfg.targetFrameMs });
            try { (window as unknown as { __vrGov?: unknown }).__vrGov = { level: govStateRef.current.level, stepped: stepped.state.level, action: stepped.action, p90, floor }; } catch { /* ignore */ }
          }
        }
      }
      eng.raf = requestAnimationFrame(loop);
    };
    eng.raf = requestAnimationFrame(loop);

    // HUD 采样（4Hz，避免每帧 setState）
    const hud = window.setInterval(() => {
      if (disposed) return;
      const sparkAny = spark as unknown as SparkInternals;
      setSummary(probe ? probe.summary() : null);
      // 加载耗时（毫秒级）：随事件增长实时刷新，避免"加载期收集不到信息"
      if (loadsRef.current.length) {
        setLoadSum(summarizeLoads(loadsRef.current));
        setRecentLoads(loadsRef.current.slice(-5));
      }
      // 距离分档：按相机距离选清晰度档（带滞回；?tiers= 未使用时为空操作）
      applyTierByDistance();
      // 遮挡剔除：按频率重算（保守判定：9 条射线全被更近的块挡住才算被遮挡）
      if (knobsRef.current.occlusion > 0 && occProvider) {
        if (performance.now() - occStats.at > knobsRef.current.occlusionEveryMs) {
          occStats.at = performance.now();
          const t0o = performance.now();
          const cand = occProvider();
          occludedMeshes.clear();
          if (cand.length > 1) {
            if (cfg.occMode === 'hiz' && hizOk) {
              // ★ Hi-Z：真实深度判定"是否被完全盖住"（默认路径）
              for (const m of runHiZ(cand)) occludedMeshes.add(m);
            } else {
              // 兜底：v1 盒子射线（只在分离几何可靠）
              const idx = findOccluded(cand, camera.position, {
                margin: knobsRef.current.occlusionMargin,
                maxOccluders: knobsRef.current.occlusionMaxOccluders,
              });
              for (const i of idx) occludedMeshes.add(cand[i].mesh);
            }
          }
          occStats.enabled = true;
          occStats.tested = cand.length;
          occStats.occluded = occludedMeshes.size;
          occStats.ms = Math.round((performance.now() - t0o) * 10) / 10;
          // 说明：像素级自检在当前环境（canvas/RT 采样均拿不到像素）不可靠，已移除；
          //     遮挡是否可用以门禁测得的 relErr（≤0.02）为准，默认关闭。

          if (cfg.occMode === 'hiz') {
            if (occStats.ms > 300) {
              hizSlowTicks += 1;
              if (hizSlowTicks >= 2) hizOk = false;
            } else {
              hizSlowTicks = 0;
            }
          }
          setOcc({ occluded: occStats.occluded, tested: occStats.tested, ms: occStats.ms });
        }
      } else if (occludedMeshes.size || occStats.enabled) {
        occludedMeshes.clear();
        occStats.enabled = false;
        occStats.occluded = 0;
      }
      // 取景随相机实时变化（环绕/手拖）：覆盖率是"缩成一团"的直接读数
      if (worldBoxRef.current) {
        const s = bboxScreenStats(camera, worldBoxRef.current);
        const mode = framingMode(camera, worldBoxRef.current);
        setFraming({ ...s, inside: mode !== 'object', mode, ...judgeFraming(s, mode) });
      }
      setLive({
        transform: appliedTransform.transform
          ? {
              source: appliedTransform.source,
              rotation: appliedTransform.transform.rotation,
              position: appliedTransform.transform.position,
              scale: appliedTransform.transform.scale,
            }
          : null,
        enableLod: !!sparkAny.enableLod,
        lodSplatCount: sparkAny.lodSplatCount ?? 0,
        lodRenderScale: sparkAny.lodRenderScale ?? 0,
        minSortIntervalMs: sparkAny.minSortIntervalMs ?? 0,
        pager: !!sparkAny.pager,
        canvasSplats: sparkAny.activeSplats ?? 0,
        meshCount: meshes.length,
      });
    }, knobsRef.current.hudMs);

    // ── Stage 3：Governor（自动降档）────────────────────────────────────────
    // 只调"能立即见效且可回退"的旋钮：渲染分辨率 → 排序节流 →（开 LoD 时）预算倍率
    const basePixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    // govCfg 已在 effect 顶部声明（setParams 需要热改它）
    const applyGovLevel = (idx: number) => {
      const lv = GOV_LEVELS[idx];
      if (!lv) return;
      renderer.setPixelRatio(Math.max(0.45, basePixelRatio * lv.pixelRatioScale));
      renderer.setSize(window.innerWidth, window.innerHeight);
      const sp = spark as unknown as { minSortIntervalMs?: number; lodSplatScale?: number };
      // 用户显式 sortMs 是下限（审查项 C）
      sp.minSortIntervalMs = mergeSortMs(cfg.budget.minSortIntervalMs, lv.sortMs);
      if (cfg.enableLod) sp.lodSplatScale = lv.lodSplatScale;
    };
    const govTimer = window.setInterval(() => {
      if (disposed) return;
      // ★ 只有 ?auto=1 才真正驱动降档；auto=0 时只回显档位（否则离线/对照实验会被自动改参数）
      if (!cfg.auto) {
        setGov({ state: govStateRef.current, auto: false, levelName: GOV_LEVELS[govStateRef.current.level]?.name ?? '', target: govCfg.targetFrameMs });
        return;
      }
      const s = probe?.summary();
      const p90 = s?.frame.p90 ?? 0;
      const { state, action } = stepGovernor(govStateRef.current, govCfg, { p90Ms: p90 }, performance.now());
      govStateRef.current = state;
      if (action !== 'none') applyGovLevel(state.level);
      setGov({
        state,
        auto: cfg.auto,
        levelName: GOV_LEVELS[state.level]?.name ?? '',
        target: govCfg.targetFrameMs,
      });
    }, 1000);
    // 首帧先报一次状态（避免 HUD 显示"—"）
    setGov({ state: govStateRef.current, auto: cfg.auto, levelName: GOV_LEVELS[0].name, target: govCfg.targetFrameMs });

    return () => {
      // ★ 关键：销毁即"不再就绪"。
      //   React StrictMode 会 mount→cleanup→mount，第一实例的 ready 曾经一直是 true，
      //   于是验证脚本可能在第一实例已销毁后读数据（表现为 meshes=0 / 全 0 的假失败）。
      //   现在销毁时把 ready 置 false 并打 stale 标记，脚本只认存活实例。
      disposed = true;
      if (apiRef) {
        apiRef.ready = false;
        (apiRef as unknown as { stale?: boolean }).stale = true;
      }
      window.clearInterval(hud);
      window.clearInterval(govTimer);
      if (streamTimer) window.clearInterval(streamTimer);
      ro?.disconnect();
      window.removeEventListener('keydown', onModeKey);
      window.removeEventListener('resize', onResize);
      host.removeEventListener('drop', onDrop);
      host.removeEventListener('dragover', onDragOver);
      // A/B：先释放 B 的 GL 上下文（双上下文是有限资源）
      try {
        meshB?.dispose();
        if (rendererB) {
          rendererB.dispose();
          rendererB.forceContextLoss();
          rendererB.domElement.remove();
        }
      } catch {
        /* noop */
      }
      try {
        occTester.dispose();
      } catch {
        /* noop */
      }
      cameraModes.dispose();
      eng.dispose();
      engRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce]);

  const exportReport = useCallback(() => {
    const s = engRef.current?.probe?.summary();
    if (!s) return;
    const payload = {
      generatedAt: new Date().toISOString(),
      url: window.location.href,
      userAgent: navigator.userAgent,
      devicePixelRatio: window.devicePixelRatio,
      config: cfg,
      summary: s,
      // ★ 加载期数据（帧内探针采不到）：分阶段毫秒级 + 逐条明细
      loadSummary: summarizeLoads(loadsRef.current),
      loadEvents: loadsRef.current.slice(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `vrlab-${cfg.vr ? 'on' : 'baseline'}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, [cfg]);

  const fmt = (n: number | undefined) => (n == null ? '—' : n.toLocaleString());
  // GPU_HUD_interval：每秒从 iframe 读一次渲染器指标（同源，直接访问 contentWindow）
  useEffect(() => {
    if (!cfg.gpu) return; // 非 GPU 模式不轮询（面板本身也不渲染）
    const id = window.setInterval(() => {
      const w = document.querySelector('iframe')?.contentWindow as unknown as Record<string, unknown> | null;
      if (!w) return;
      const d = (w.__splatDemo ?? {}) as { fps?: number; sortMs?: number; splats?: number };
      const g = (w.__wgStats ?? null) as { tiles?: number; totalTiles?: number; levelDist?: Record<string, number>; bytesMB?: number } | null;
      if (d.splats == null) return;
      const dist = g?.levelDist ? JSON.stringify(g.levelDist) : '—';
      setGpuHud(
        `GPU 路径 · ${d.splats.toLocaleString()} 颗 · fps ${d.fps ?? '—'} · GPU 排序 ${d.sortMs ?? '—'}ms` +
        `\n块 ${g?.tiles ?? 0}/${g?.totalTiles ?? 0} · 档位 ${dist} · ${g?.bytesMB ?? 0}MB`,
      );
    }, 1000);
    return () => window.clearInterval(id);
  }, [cfg.gpu]);


  /**
   * GPU 路径（实验）的 iframe 地址。两种数据源：
   *   ① 分块：?tiles=… ⇒ 用同目录 webgpu-tiles.json（按需选块 + 选层）
   *   ② 单文件：?model=…webgpu-bundle.bin ⇒ 直接喂 bundle（全量，用于渲染内核 A/B）
   * 机位沿用当前 URL 的 ?pose=（或场景 scene.json 的保存机位）。
   */
  const isGpuBundle = !!cfg.model && /\.bin$/i.test(cfg.model);
  const gpuSrc = (() => {
    const q = new URLSearchParams();
    if (cfg.tiles) {
      const url = new URL(cfg.tiles, typeof window === 'undefined' ? 'http://localhost' : window.location.href);
      url.pathname = url.pathname.replace(/tiles-manifest\.json$/, 'webgpu-tiles.json');
      q.set('wgTiles', url.pathname + url.search);
    } else if (isGpuBundle) {
      q.set('bundle', cfg.model as string);
    } else {
      return 'about:blank';
    }
    if (cfg.pose) q.set('cam', [...cfg.pose.position, ...cfg.pose.target].join(','));
    if (cfg.fov) q.set('fov', String(cfg.fov));
    // GPU_PASSTHROUGH：把渲染参数透传给 iframe，便于在真实入口里做对照实验
    const passKeys = ['trunc', 'dpr', 'sh', 'ewa', 'aa', 'sigmul', 'maxr', 'gpuprof', 'devtier', 'lah', 'lal', 'filter', 'minr', 'ac', 'present', 'fuse', 'scatter', 'hyst', 'smb'];
    const cur = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
    for (const k of passKeys) {
      const v = cur.get(k);
      if (v != null) q.set(k, v);
    }
    const basePath = (import.meta.env.BASE_URL || '/').replace(/\/$/, '/');
    return `${basePath}gpu-lab?${q.toString()}`;
  })();

  return (
    <div ref={hostRef} style={{ position: 'fixed', inset: 0, background: '#0b0e14', overflow: 'hidden' }}>
      {/* GPU 路径（实验）：同一份瓦片清单 + 同一套机位，交给 WebGPU 渲染器 */}
      {useGpuPath && (cfg.tiles || isGpuBundle) && (
        <iframe
          title={tf('WebGPU 渲染路径（实验）')}
          src={gpuSrc}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none' }}
          allow="fullscreen"
        />
      )}
      {/* 左下：GPU 路径实时指标（仅 ?gpu=1 显示） */}
      {useGpuPath && !hudOff && (
        <div style={{
          position: 'absolute', left: 12, bottom: 12, zIndex: 20,
          padding: '8px 10px', background: 'rgba(10,16,26,.72)',
          border: '1px solid rgba(110,231,168,.45)', borderRadius: 8,
          color: '#dfe6f2', font: '12px/1.6 ui-monospace, monospace', whiteSpace: 'pre',
        }}>
          {gpuHud || 'GPU 路径：等待渲染器上报指标…'}
        </div>
      )}
      {/* 回退提示：请求了 ?gpu=1 但本机没有 WebGPU ⇒ 自动走 WebGL2 */}
      {cfg.gpu && !hasWebGPU && !hudOff && (
        <div style={{
          position: 'absolute', left: '50%', top: 8, transform: 'translateX(-50%)', zIndex: 40,
          padding: '6px 12px', borderRadius: 8, background: 'rgba(120,60,20,.82)',
          border: '1px solid rgba(255,170,90,.6)', color: '#ffe6c8',
          font: '12px/1.5 system-ui, sans-serif', maxWidth: '92vw',
        }}>
          本机无 WebGPU ⇒ <b>{tf('已自动回退 WebGL2 路径')}</b>（画质/性能低于 WebGPU 路径）。
          iOS 需 Safari 18+/iOS 18+；Android 需 Chrome 113+ 且开启硬件加速。加 <code>?fallback=0</code> 可关闭回退。
        </div>
      )}
      {/* 一键收起/展开所有覆盖面板（看画面时用；?hud=0 直接默认隐藏） */}
      <button
        type="button"
        onClick={() => setHudOff((v) => !v)}
        title={hudOff ? '显示参数面板' : '隐藏参数面板（只看画面）'}
        style={{
          position: 'absolute', right: 12, bottom: 12, zIndex: 30,
          padding: '6px 10px', borderRadius: 8, cursor: 'pointer',
          background: 'rgba(14,20,30,.62)', color: '#cfe0f5',
          border: '1px solid rgba(120,160,220,.35)',
          font: '12px/1 system-ui, sans-serif', backdropFilter: 'blur(4px)',
        }}
      >
        {hudOff ? '显示面板' : '隐藏面板'}
      </button>
      {/* 真机测试入口：手机扫码/输入即可用同一引擎渲染（免装包） */}
      <a
        href={`${import.meta.env.BASE_URL}mobile-test.html`}
        target="_blank"
        rel="noreferrer"
        title="真机测试：手机打开可直接调用官方 LOD 引擎渲染"
        style={{
          position: 'absolute', right: 12, bottom: 44, zIndex: 30,
          padding: '6px 10px', borderRadius: 8, cursor: 'pointer', textDecoration: 'none',
          background: 'rgba(16,42,30,.72)', color: '#8ef0b4',
          border: '1px solid rgba(80,200,140,.45)',
          font: '12px/1 system-ui, sans-serif', backdropFilter: 'blur(4px)',
        }}
      >
        🧪 真机测试
      </a>
      {/* 左上：配置与开关（?hud=0 时用 display:none 隐藏，便于截图/自动化） */}
      <div style={{ ...panel, top: panelTop, left: 12, display: hudOff ? 'none' : undefined }}>
        <div style={{ fontWeight: 700, marginBottom: 6 }}>
          VRLab · 按需可视范围渲染 {cfg.vr ? <span style={{ color: '#6ee7a8' }}>ON</span> : <span style={{ color: '#f0a05a' }}>BASELINE</span>}
        </div>

        <div style={rowStyle}>
          <span>{tf('模型')}<Info tip="当前渲染的资产地址。点「模型库」可换模型；库记录会同时带上【朝向变换】与【镜头坐标】。" /></span>
          <b title={cfg.model} style={{ maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {modelLabel || cfg.model.split('/').pop()}
          </b>
        </div>
        <div style={rowStyle}>
          <span>{tf('加载')}<Info tip="本次加载耗时（毫秒级分段）：下载 / 解码上传 / 朝向变换 / 首帧上屏。加载期帧内探针采不到，必须单独打点；详情见「参数说明」里的逐条明细。" /></span>
          <b
            title={loadSum?.last ? formatLoad(loadSum.last) : '尚未加载'}
            style={{ maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {loadSum?.last ? formatLoad(loadSum.last) : '—'}
          </b>
        </div>
        <div style={rowStyle}>
          <span>{tf('预算')}<Info tip="目标基元数上限 = lodSplatCount × lodSplatScale。★ 只有开了 LoD 树（?lod=1）才真正生效；不开时它只是上限参考，实际参与排序的是全量基元。" /></span>
          <b style={{ opacity: cfg.enableLod ? 1 : 0.55 }}>
            {fmt(cfg.budget.lodSplatCount)}
            {cfg.budget.lodSplatScale !== 1 ? ` × ${cfg.budget.lodSplatScale}` : ''}
            {cfg.enableLod ? '' : '（未开 LoD·不生效）'}
          </b>
        </div>
        <div style={rowStyle}>
          <span>{tf('剔除')}<Info tip="实例级视锥剔除（Stage 2）：视锥外的瓦片/实例直接不进管线。关掉=所有实例都参与排序与混合。" /></span>
          <b style={{ color: cfg.culling ? '#6ee7a8' : '#8fa3c0' }}>{cfg.culling ? 'on' : 'off'}</b>
        </div>
        <div style={rowStyle}>
          <span>
            遮挡剔除
            <Info tip="被更近的块完全挡住的块不渲染（保守判定：中心+8 角共 9 条射线全被更近的包围盒挡住才算遮挡）。可用 ?occ=0 关闭对照。" />
          </span>
          <b style={{ color: knobs.occlusion > 0 ? '#6ee7a8' : '#8fa3c0', fontSize: 11 }}>
            {knobs.occlusion > 0
              ? occ
                ? `on · 遮住 ${occ.occluded}/${occ.tested} · ${occ.ms}ms`
                : 'on · 计算中'
              : 'off'}
          </b>
        </div>
        {device && (
          <div style={rowStyle}>
            <span>
              设备档
              <Info
                tip={`按设备能力自动判定（核数/内存/DPR/触屏/WebGPU），决定"下发哪个资产档 + 哪套旋钮预设"。判定依据：${
                  device.reasons.join('、') || '—'
                }`}
              />
            </span>
            <b style={{ color: '#6ee7a8', fontSize: 11 }}>
              {device.tier} · 资产{device.assetTier}% · WebGPU {device.webgpu ?? '探测中'}
            </b>
          </div>
        )}
        {tierInfo && (
          <div style={rowStyle}>
            <span>
              清晰度档
              <Info tip="距离分档（?tiers=近档,中档,远档&tierBands=1.5,4）：相机离模型越远自动换更轻的档，带 15% 迟滞防抖动。这就是「地图/变焦」模型里「远近清晰度」的最小实现。" />
            </span>
            <b style={{ color: '#6ee7a8' }}>
              第{tierInfo.active + 1}/{tierInfo.count}档 · {tierInfo.dist}m · {tierInfo.splats.toLocaleString()} 高斯
            </b>
          </div>
        )}
        <div style={rowStyle}>
          <span>
            局部控制点
            <Info tip="可视范围渲染的局部控制点，全部支持运行期热改（__vrLab.setParams({...})）与后台 config 下发：si 首屏块 / sc 并发 / sp 巡检ms / spp 预取外扩 / cpr 剔除外扩比例。" />
          </span>
          <b style={{ fontSize: 11 }}>
            si{knobs.streamInit}·sc{knobs.streamConcurrency}·sp{knobs.streamPumpMs}·外扩{(knobs.cullPadRatio * 100).toFixed(0)}%
          </b>
        </div>
        <div style={rowStyle}>
          <span>
            加载策略
            <Info tip="流式按需：初始只加载离场景中心最近的 N 块（?streamInit），其余块在进入视野时才下载+解码 —— 视锥外的块既不加载也不占显存。?stream=0 回退为全量预载（对照用）。" />
          </span>
          <b style={{ color: streamInfo ? '#6ee7a8' : undefined }}>
            {streamInfo
              ? `按需 ${streamInfo.loaded}/${streamInfo.total} · 待 ${streamInfo.pending} · 上限 ${
                  knobs.streamMaxResidentMB > 0 ? `${knobs.streamMaxResidentMB}MB（当前 ${streamInfo.mb ?? 0}MB）` : knobs.streamMaxResident
                }${streamInfo.unloaded ? ` · 卸载 ${streamInfo.unloaded}` : ''}`
              : cfg.tiles
                ? '全量预载'
                : '单模型'}
          </b>
        </div>
        <div style={rowStyle}>
          <span>{tf('镜头')}<Info tip="是否套用模型库里的 camera_params。自动=按包围盒自动构图；模型自带=用作者保存的机位（fov 也一并套用）。" /></span>
          <b>{cfg.pose ? '模型自带' : '自动'} · fov {cfg.fov ?? 50}°</b>
        </div>
        <div style={rowStyle}>
          <span>{tf('朝向')}<Info tip="模型自带 modelTransform（DB 里的 renderConfig）。不套会出现倒立/翻转；无记录时用生产同款兜底：Z 轴 180°。?flip=0 可关闭兜底。" /></span>
          <b title={transformLabel(cfg, live?.transform)} style={{ maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {transformLabel(cfg, live?.transform)}
          </b>
        </div>
        {/* 操作提示：一句话说清怎么动（用户实测反馈"不知道怎么调方位"） */}
        <div style={{ fontSize: 11, color: '#8fa3c0', lineHeight: 1.5, marginBottom: 4 }}>
          拖动 = 环绕 · 滚轮 = 远近 · 数字键 1/2/3 切「环绕/行走/飞行」· 手机：拖拽转视角，行走/飞行时用面板方向键
        </div>
        <div style={rowStyle}>
          <span>
            渲染路径
            <Info tip="默认 WebGL2（Spark）。切到 GPU 后由 WebGPU 渲染器接管：GPU 排序 + EWA 协方差椭圆 + 2D 滤波抗锯齿 + 按需选块选层。需要浏览器支持 WebGPU。数据源：?tiles=… 走分块（按需选层）；?model=*.bin 走单文件 bundle（全量）。" />
          </span>
          <span style={{ display: 'flex', gap: 4 }}>
            {(['webgl', 'gpu'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  const q = new URLSearchParams(window.location.search);
                  if (m === 'gpu') q.set('gpu', '1');
                  else q.delete('gpu');
                  window.location.search = q.toString();
                }}
                style={{
                  ...btnStyle,
                  marginTop: 0,
                  padding: '1px 6px',
                  fontSize: 11,
                  borderColor: (m === 'gpu') === cfg.gpu ? 'rgba(110,231,168,0.85)' : 'rgba(120,160,220,0.35)',
                  color: (m === 'gpu') === cfg.gpu ? '#b8f5d3' : '#dfe6f2',
                }}
              >
                {m === 'webgl' ? 'WebGL2' : 'GPU（实验）'}
              </button>
            ))}
          </span>
        </div>
        <div style={rowStyle}>
          <span>
            相机模式
            <Info tip="环绕=OrbitControls；行走=定高 WASD（拖拽转视角）；飞行=WASD + Q/E 升降、Shift 加速。数字键 1/2/3 也可切换。交互语义移植自上游编辑器 camera-fly / camera-look-around。" />
          </span>
          <span style={{ display: 'flex', gap: 4 }}>
            {(['orbit', 'walk', 'fly'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  (window as unknown as { __vrLab?: { setCameraMode?: (x: CameraMode) => void } }).__vrLab?.setCameraMode?.(m);
                  setCamMode(m);
                }}
                style={{
                  ...btnStyle,
                  marginTop: 0,
                  padding: '1px 6px',
                  fontSize: 11,
                  borderColor: camMode === m ? 'rgba(110,231,168,0.85)' : 'rgba(120,160,220,0.35)',
                  color: camMode === m ? '#b8f5d3' : '#dfe6f2',
                }}
              >
                {m === 'orbit' ? '环绕' : m === 'walk' ? '行走' : '飞行'}
              </button>
            ))}
          </span>
        </div>
        {camMode !== 'orbit' && (
          <div style={{ ...rowStyle, alignItems: 'flex-start' }}>
            <span style={{ fontSize: 11, color: '#9fb3cc' }}>{tf('移动')}</span>
            <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {([
                ['forward', '▲ 前'],
                ['left', '◀ 左'],
                ['back', '▼ 后'],
                ['right', '▶ 右'],
              ] as const).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    (window as unknown as { __vrLab?: { pressCamera?: (a: 'forward' | 'left' | 'back' | 'right' | 'up' | 'down', on: boolean) => void } })
                      .__vrLab?.pressCamera?.(k, true);
                  }}
                  onPointerUp={() => {
                    (window as unknown as { __vrLab?: { pressCamera?: (a: 'forward' | 'left' | 'back' | 'right' | 'up' | 'down', on: boolean) => void } })
                      .__vrLab?.pressCamera?.(k, false);
                  }}
                  onPointerLeave={() => {
                    (window as unknown as { __vrLab?: { pressCamera?: (a: 'forward' | 'left' | 'back' | 'right' | 'up' | 'down', on: boolean) => void } })
                      .__vrLab?.pressCamera?.(k, false);
                  }}
                  style={{ ...btnStyle, marginTop: 0, padding: '2px 8px', fontSize: 11 }}
                >
                  {label}
                </button>
              ))}
              {camMode === 'fly' &&
                ([
                  ['up', '升'],
                  ['down', '降'],
                ] as const).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      (window as unknown as { __vrLab?: { pressCamera?: (a: 'forward' | 'left' | 'back' | 'right' | 'up' | 'down', on: boolean) => void } })
                        .__vrLab?.pressCamera?.(k, true);
                    }}
                    onPointerUp={() => {
                      (window as unknown as { __vrLab?: { pressCamera?: (a: 'forward' | 'left' | 'back' | 'right' | 'up' | 'down', on: boolean) => void } })
                        .__vrLab?.pressCamera?.(k, false);
                    }}
                    onPointerLeave={() => {
                      (window as unknown as { __vrLab?: { pressCamera?: (a: 'forward' | 'left' | 'back' | 'right' | 'up' | 'down', on: boolean) => void } })
                        .__vrLab?.pressCamera?.(k, false);
                    }}
                    style={{ ...btnStyle, marginTop: 0, padding: '2px 8px', fontSize: 11 }}
                  >
                    {label}
                  </button>
                ))}
            </span>
          </div>
        )}
        <div style={rowStyle}>
          <span>{tf('取景')}<Info tip="模型包围盒的屏幕投影覆盖率。过低=缩成一小团，>95%=溢出视口；『内部/贴脸』形态只要求画面有内容。" /></span>
          <b
            title={framing && framing.reasons.length ? framing.reasons.join('；') : undefined}
            style={{ color: framing && !framing.ok ? '#ff9a9a' : undefined }}
          >
            {framing
              ? `${(framing.coverage * 100).toFixed(1)}%${framing.mode === 'inside' ? '·内部' : framing.mode === 'closeup' ? '·贴脸' : ''}${framing.ok ? '' : ' · 异常'}`
              : '—'}
          </b>
        </div>
        <div style={rowStyle}>
          <span>{tf('自动降档')}<Info tip="Governor（Stage 3）：按帧时间 p90 反馈自动调渲染分辨率/排序节流。一次只动一级，300ms 冻结窗，3× 目标触发熔断。" /></span>
          <b
            style={{ color: gov?.auto ? '#b8f5d3' : undefined }}
            title={gov ? `目标 ${gov.target}ms` : undefined}
          >
            {gov ? `${gov.auto ? 'ON' : 'OFF'} · ${gov.levelName.split(' ')[0]}` : '—'}
          </b>
        </div>

        {showDetail && (
          <>
            <div style={{ ...rowStyle, opacity: 0.85 }}>
              <span>preset<Info tip="设备预算档位：desktop / mobileHigh / mobileMid / mobileLow，决定预算、节流、锥角等一整套默认值。" /></span>
              <b>{cfg.budget.profile}</b>
            </div>
            <div style={{ ...rowStyle, opacity: 0.85 }}>
              <span>renderScale<Info tip="LoD 选取的最小屏幕像素阈值（lanRenderScale）。越大越省、越糊；只在开 LoD 树时生效。" /></span>
              <b>{cfg.budget.lodRenderScale}</b>
            </div>
            <div style={{ ...rowStyle, opacity: 0.85 }}>
              <span>clipXY<Info tip="顶点阶段视锥外剔除倍率（1.4=中心超出 1.4 倍视锥才丢）。收紧到 1.15~1.25 可省边缘基元。" /></span>
              <b>{cfg.budget.clipXY}</b>
            </div>
            <div style={{ ...rowStyle, opacity: 0.85 }}>
              <span>sortMs<Info tip="深度排序节流（ms）：0=相机一动就重排；33≈每秒 30 次。越大越省，但快速旋转时混合次序可能滞后。" /></span>
              <b>{cfg.budget.minSortIntervalMs}</b>
            </div>
            <div style={{ ...rowStyle, opacity: 0.85 }}>
              <span>cone<Info tip="注视点加权锥角（度）：中心清晰、边缘降采样、背后最粗。0=关闭该级加权。" /></span>
              <b>{cfg.budget.coneFov0}°</b>
            </div>
            <div style={{ ...rowStyle, opacity: 0.85 }}>
              <span>{tf('格阵')}<Info tip="同一资产复制 N×N 实例，用于【实例级剔除】压力测试（不是真实瓦片；真瓦片用 ?tiles=）。" /></span>
              <b>{cfg.grid}×{cfg.grid}</b>
            </div>
            <div style={{ marginTop: 6, marginBottom: 2, opacity: 0.55, fontSize: 11 }}>
              运行期旋钮（可热改，无需重载）
            </div>
            {(Object.keys(KNOB_DOCS) as Array<keyof VrKnobs>).map((k) => (
              <div key={k} style={{ ...rowStyle, opacity: 0.8 }}>
                <span>
                  {KNOB_DOCS[k].url}
                  <Info tip={`${KNOB_DOCS[k].cn}（后台键 ${KNOB_DOCS[k].server}，范围 ${KNOB_DOCS[k].min}–${KNOB_DOCS[k].max}）`} />
                </span>
                <b>{String(knobs[k])}</b>
              </div>
            ))}
            <div style={{ marginTop: 6, marginBottom: 2, opacity: 0.55, fontSize: 11 }}>
              加载耗时明细（最近 5 条 · 毫秒级）
            </div>
            {recentLoads.slice().reverse().map((e, i) => (
              <div
                key={`${e.at}-${i}`}
                title={formatLoadLine(e)}
                style={{ opacity: 0.8, fontSize: 10.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
              >
                {e.model} · {formatLoad(e)}
              </div>
            ))}
            {loadSum && (
              <div style={{ ...rowStyle, opacity: 0.7 }}>
                <span>加载分位（{loadSum.count} 次）<Info tip="同一会话内多次加载的总耗时 p50/p90/最快/最慢（ms）。用于判断加载是否稳定、有无异常尖峰。" /></span>
                <b>{loadSum.total.p50}/{loadSum.total.p90} · {loadSum.total.min}–{loadSum.total.max}ms</b>
              </div>
            )}
            {recentLoads.length > 0 && (
              <div style={{ marginTop: 6 }}>
                <div style={{ opacity: 0.55, fontSize: 11, marginBottom: 3 }}>
                  加载瀑布（最近一次）
                  <Info tip="四段耗时按比例画成条：下载/解码/包围盒/首帧，另加『其余』补足与总耗时的差值。哪条最长，就是优化目标。" />
                </div>
                {loadBars(recentLoads[recentLoads.length - 1]).map((b) => (
                  <div key={b.key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, lineHeight: '14px' }}>
                    <span style={{ width: 76, opacity: 0.75 }}>{b.label}</span>
                    <div style={{ flex: 1, height: 6, background: 'rgba(120,160,220,0.14)', borderRadius: 3 }}>
                      <div
                        style={{
                          width: `${b.pct}%`,
                          height: '100%',
                          borderRadius: 3,
                          background:
                            b.key === 'dl' ? '#7ba7ff'
                              : b.key === 'dec' ? '#6ee7a8'
                                : b.key === 'bd' ? '#f0c05a'
                                  : b.key === 'ff' ? '#f59ecb'
                                    : '#8fa3c0',
                        }}
                      />
                    </div>
                    <span style={{ width: 60, textAlign: 'right', opacity: 0.8 }}>{b.unknown ? '—' : `${b.ms}ms`}</span>
                  </div>
                ))}
              </div>
            )}
            <div style={{ marginTop: 6, marginBottom: 2, opacity: 0.55, fontSize: 11 }}>{tf('模型信息（来自模型库记录）')}</div>
            <div style={{ ...rowStyle, opacity: 0.85 }}>
              <span>{tf('格式')}<Info tip="该模型能加载到这个格式（pcsogs 会被自动回退到 .sog 打包版；lod-meta 不可用）。" /></span>
              <b>{modelMeta?.format ?? classifyUrl(cfg.model).format}</b>
            </div>
            <div style={{ ...rowStyle, opacity: 0.85 }}>
              <span>{tf('体积')}<Info tip="缓存里记录的资产大小（仅提示，不代表运行时显存占用）。" /></span>
              <b>{modelMeta?.bytes ? formatBytes(modelMeta.bytes) : '—'}</b>
            </div>
            <div style={{ ...rowStyle, opacity: 0.85 }}>
              <span>{tf('来源')}<Info tip="内置兜底（仓库内资产）或官网模型库（/api/v1/models/public）。" /></span>
              <b>{modelMeta ? (modelMeta.source === 'library' ? '官网模型库' : '内置') : 'URL / 内置'}</b>
            </div>
            <div style={{ ...rowStyle, opacity: 0.85 }}>
              <span>{tf('库记录')}<Info tip="该模型在库里是否带镜头（camera_params）与朝向（modelTransform）。两者决定点选后是否自动摆正/对焦。" /></span>
              <b>
                镜头{modelMeta?.cameraParams ? '✓' : '—'} · 朝向{modelMeta?.modelTransform ? '✓' : '—'}
                {modelMeta?.hasLod ? ' · 有LoD' : ''}
              </b>
            </div>
            <div style={{ ...rowStyle, opacity: 0.7 }}>
              <span>{tf('引擎实测')}<Info tip="Spark 渲染器实际状态：LoD 是否真的开启 / 分页器是否建立（配置写了不代表引擎接管）。" /></span>
              <b>lod={live?.enableLod ? 'on' : 'off'} pager={live?.pager ? 'y' : 'n'}</b>
            </div>
          </>
        )}

        <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button style={{ ...btnStyle, borderColor: 'rgba(110,231,168,0.6)', color: '#b8f5d3' }} onClick={() => setLibOpen(true)}>
            模型库
          </button>
          <a style={{ ...btnStyle, textDecoration: 'none' }} href={toVrLabUrl({ model: cfg.model, grid: cfg.grid }, !cfg.vr)}>
            切到 {cfg.vr ? 'BASELINE' : '优化档'}
          </a>
          <button style={btnStyle} onClick={() => setNonce((n) => n + 1)}>{tf('重载')}</button>
          <button style={btnStyle} onClick={exportReport}>{tf('导出报告')}</button>
          <button style={btnStyle} onClick={() => setShowDetail((v) => !v)}>{showDetail ? '收起参数' : '参数说明'}</button>
        </div>
        <div style={{ marginTop: 8, color: error ? '#ff8f8f' : '#8fa3c0', fontSize: 11 }}>{error ?? status}</div>
      </div>

      {/* 同屏 A/B：中缝 + 顶部标签（左 A / 右 B + 实时 SSIM） */}
      {cfg.ab && (
        <div style={{ position: 'fixed', top: 0, left: '50%', width: 1, height: '100%', background: 'rgba(120,160,220,0.35)', zIndex: 9 }} />
      )}
      {cfg.ab && (
        <div
          style={{
            position: 'fixed',
            top: panelTop - 4,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '4px 10px',
            borderRadius: 8,
            background: 'rgba(12,18,28,0.8)',
            border: '1px solid rgba(120,160,220,0.28)',
            font: '11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace',
            color: '#dfe6f2',
            whiteSpace: 'nowrap',
          }}
          title={tf('左 A / 右 B 共用同一台相机：两屏差异只可能来自资产档位或运行时参数。SSIM 每秒刷新。')}
        >
          <span>A：{cfg.vr ? '优化' : '基线'} · {cfg.model.split('/').pop()}</span>
          <span style={{ opacity: 0.45 }}>|</span>
          <span>B：{cfg.abVr ? '优化' : '基线'} · {(cfg.abModel || cfg.model).split('/').pop()}</span>
          <span style={{ opacity: 0.45 }}>|</span>
          <b style={{ color: ab?.ssim == null ? '#8fa3c0' : ab.ssim >= 0.985 ? '#6ee7a8' : '#f0c05a' }}>
            SSIM {ab?.ssim ?? '…'}
            {ab?.mad != null ? ` · MAD ${ab.mad}` : ''}
          </b>
        </div>
      )}

      {/* 模型库（左侧抽屉；与 /app/supersplat 同源数据） */}
      <ModelLibraryPanel
        open={libOpen}
        onClose={() => setLibOpen(false)}
        currentUrl={cfg.model}
        onPick={pickModel}
      />

      {/* 右上：帧时间分解（默认 5 个核心指标；「参数说明」展开全部，避免过度处理） */}
      <div style={{ ...panel, top: panelTop, right: 12 }}>
        <div style={{ fontWeight: 700, marginBottom: 6 }}>
          帧时间分解 {cfg.probe ? '' : '（探针已关）'}
          <Info tip="全部读数为最近 300 帧分位。想知道「卡在哪一段」看详情：update=整帧 Spark 更新；read=GPU 回读；sort=Worker 排序。" />
        </div>
        {summary ? (
          <>
            <div style={rowStyle}>
              <span>fps<Info tip="最近 300 帧的帧率中位数（p50）。真机看 p90/p99 更有意义。" /></span>
              <b>{summary.frame.fps}</b>
            </div>
            <div style={rowStyle}>
              <span>{tf('帧时间 p50 / p90')}<Info tip="帧间隔中位与 90 分位（ms）。15s 内 60fps≈16.7ms；p90 明显高于 p50 说明有抖动。" /></span>
              <b>{summary.frame.p50} / {summary.frame.p90}</b>
            </div>
            <div style={rowStyle}>
              <span>{tf('排序次数/s')}<Info tip="每秒深度排序次数：相机在动时≈60；静止应为 0（说明「时间维减法」生效）。排序是 3DGS 移动端第一瓶颈。" /></span>
              <b>{summary.sortsPerSec}</b>
            </div>
            <div style={rowStyle}>
              <span>{tf('参与高斯')}<Info tip="本帧实际参与排序/混合的基元数（activeSplats）。预算生效时应 ≤ maxSplats×1.05。" /></span>
              <b>{fmt(summary.activeSplats.last)}</b>
            </div>
            <div style={rowStyle}>
              <span>{tf('保留实例')}<Info tip="实例级剔除后保留/总数（keptTiles/totalTiles）。多瓦片场景看这个判断剔除是否真在干活。" /></span>
              <b>{summary.keptTiles}/{summary.totalTiles}</b>
            </div>

            {showDetail && (
              <>
                <div style={{ ...rowStyle, opacity: 0.85 }}>
                  <span>{tf('帧时间 p99')}<Info tip="99 分位（ms）：反映卡顿尖峰。目标 ≤2×p50。" /></span>
                  <b>{summary.frame.p99}</b>
                </div>
                <div style={{ ...rowStyle, opacity: 0.85 }}>
                  <span>update p50/p90<Info tip="Spark 每帧 update 总耗时（LoD 遍历 + 投影 accumulate + 排序调度）。" /></span>
                  <b>{summary.update.p50}/{summary.update.p90}</b>
                </div>
                <div style={{ ...rowStyle, opacity: 0.85 }}>
                  <span>gen p50（估算）<Info tip="投影/accumulate 段估算值 = update − lod（派生值，非实测）。" /></span>
                  <b>{summary.gen.p50}</b>
                </div>
                <div style={{ ...rowStyle, opacity: 0.85 }}>
                  <span>sortAll p50/p90<Info tip="整次深度排序总耗时（含回读+Worker+回传）。" /></span>
                  <b>{summary.sortAll.p50}/{summary.sortAll.p90}</b>
                </div>
                <div style={{ ...rowStyle, opacity: 0.85 }}>
                  <span>{tf('回读 / Worker')}<Info tip="GPU 深度回读（read）与 Worker 排序（sort）各自的 p50。回读大=带宽瓶颈；Worker 大=CPU 排序瓶颈。" /></span>
                  <b>{summary.read.p50} / {summary.sort.p50}</b>
                </div>
                <div style={{ ...rowStyle, opacity: 0.85 }}>
                  <span>LoD 遍历 p50<Info tip="LoD 树遍历耗时（driveLod）。开 LoD 才有值。" /></span>
                  <b>{summary.lod.p50}</b>
                </div>
                <div style={{ ...rowStyle, opacity: 0.85 }}>
                  <span>{tf('预算上限')}<Info tip="当前 maxSplats（排序/混合的硬上限）。" /></span>
                  <b>{fmt(summary.maxSplats)}</b>
                </div>
                <div style={{ ...rowStyle, opacity: 0.85 }}>
                  <span>{tf('排序带宽')}<Info tip="估算 = 参与高斯 × 8B（回读4B+回传4B）× 排序次数/s。百万高斯@30Hz ≈ 240MB/s。" /></span>
                  <b>{summary.sortBandwidthMBps} MB/s</b>
                </div>
                <div style={{ ...rowStyle, opacity: 0.85 }}>
                  <span>{tf('分页 队列/常驻')}<Info tip="RAD 分页待取队列长度 / 常驻页数。非 0 说明分页流式在跑（需 ?paged）。" /></span>
                  <b>{summary.chunksQueued}/{summary.pagesResident}</b>
                </div>
                <div style={{ ...rowStyle, opacity: 0.6 }}>
                  <span>{tf('样本')}<Info tip="探针当前窗口的帧数与时间跨度（用于判断读数可信度）。" /></span>
                  <b>{summary.sampleCount} 帧 / {summary.durationMs}ms</b>
                </div>
              </>
            )}
          </>
        ) : (
          <div style={{ opacity: 0.7 }}>{tf('等待数据…')}</div>
        )}
      </div>


      {/*
        底部：复现信息（细条）
        ★ 2026-10-30 修正：原来 left:12 right:12 满宽 + 毛玻璃面板，压在画布下缘挡住模型。
          现在：① 高度压到一行、背景半透明；② 容器 pointer-events:none（拖拽/缩放穿透它）；
          ③ 只有「复制 query / 展开」和「返回官网」这几个可点元素单独 pointer-events:auto；
          ④ 默认单行省略号，点「详情」才展开完整 query/model；`?footer=0` 完全隐藏。
      */}
      {cfg.footer && (
        <div
          style={{
            position: 'fixed',
            left: 12,
            right: 12,
            bottom: 8,
            zIndex: 11,
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            // ★ 高度写死 20px：这条是"状态细条"，不许因为字体/内边距撑高而侵占画布
            height: 20,
            boxSizing: 'border-box',
            padding: '0 8px',
            borderRadius: 6,
            background: 'rgba(11,14,20,0.42)',
            border: '1px solid rgba(120,160,220,0.16)',
            font: '10.5px/18px ui-monospace, SFMono-Regular, Menlo, monospace',
            color: '#a8b6cc',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
          }}
        >
          <span style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {footerOpen ? (
              <>
                query: <code style={{ color: '#9fd0ff' }}>{cfg.query || '(空)'}</code>
                {' · '}model: <code style={{ color: '#9fd0ff' }}>{cfg.model}</code>
              </>
            ) : (
              <>
                {/* 文件名要解码：URL 里的中文是 %E5%BB%B6… 形式，直接显示是乱码 */}
                {prettyName(cfg.model)} · 参与高斯 <b style={{ color: '#dfe6f2' }}>{fmt(live?.canvasSplats)}</b>
                {' · '}拖入 .spz/.ply 可直测 · <code style={{ color: '#9fd0ff' }}>?vr=0</code> 基线对照
              </>
            )}
          </span>
          <button
            type="button"
            onClick={() => setFooterOpen((v) => !v)}
            style={{
              pointerEvents: 'auto',
              flex: '0 0 auto',
              background: 'transparent',
              border: '1px solid rgba(120,160,220,0.3)',
              borderRadius: 4,
              color: '#a8b6cc',
              cursor: 'pointer',
              fontSize: 10,
              lineHeight: '14px',
              padding: '0 5px',
            }}
            title={footerOpen ? '收起' : '展开完整 query / model（可复制）'}
          >
            {footerOpen ? '收起' : '详情'}
          </button>
          <a
            style={{ pointerEvents: 'auto', flex: '0 0 auto', color: '#9fd0ff', textDecoration: 'none' }}
            href="/"
          >
            ← 返回官网
          </a>
        </div>
      )}
    </div>
  );
}

/** SparkRenderer 内部字段（只读用于 HUD 回显，不参与控制） */
interface SparkInternals {
  enableLod?: boolean;
  lodSplatCount?: number;
  lodRenderScale?: number;
  minSortIntervalMs?: number;
  pager?: unknown;
  activeSplats?: number;
}































































