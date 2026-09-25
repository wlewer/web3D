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
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SplatFileType, SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { SmartCenteringEngine } from '../../components/3d/engines/SmartCenteringEngine';
import { ModelLoader } from '../../components/3d/engines/ModelLoader';
import { parseCameraConfig } from '../../utils/cameraParams';
import { animateCameraTo, boxesSimilar, loadGaussianProgressive, type SkeletonLike } from '../../components/3d/utils/pointCloudSkeleton';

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
  const splatRef = useRef<SplatMesh | null>(null);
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
      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true });
      } catch {
        try {
          renderer = new THREE.WebGLRenderer({ antialias: false });
        } catch {
          return false;
        }
      }
      renderer.setSize(mount.clientWidth || 800, mount.clientHeight || 600);
      // ★ DPR 与色彩管理对齐 Base3DViewer（2026-09-25）——「demo 与前台同内核同传参」铁律：
      //   此前 demo 曝光用 three 默认 1.0（Base3DViewer=0.7），高光占比大的航拍大场景
      //   在 demo 里整体泛白/雾感，被误判为「渐进管线改了色调」——是渲染参数没对齐，
      //   不是数据被处理。桌面 DPR 封顶也从 2 提到 2.5（4K/Retina 低密度发糊）。
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.5));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.toneMappingExposure = 0.7;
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

      const spark = new SparkRenderer({ renderer });
      sparkRef.current = spark;
      scene.add(spark);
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
        renderer.render(sc, cam);
        ct.update();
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
      };
      window.addEventListener('resize', onResize);

      cleanupScene = () => {
        window.removeEventListener('resize', onResize);
        renderer.domElement.removeEventListener('webglcontextlost', onContextLost, false);
        cancelAnimationFrame(rafRef.current);
        controls.dispose();
        spark.dispose();
        // ★ 与 Base3DViewer 对齐（forceContextLoss）：dispose() 只释放 three 资源、不归还
        //   WebGL 上下文槽位。GPU 崩溃恢复 / 反复切换模型会一次次新建上下文，
        //   不强制丢失的话很快撞上浏览器上下文上限（~16）→ 之后所有 3D 页面报 context lost。
        try { renderer.forceContextLoss(); } catch { /* 上下文已丢失时忽略 */ }
        renderer.dispose();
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
          setSplatCount(sk.parsedCount);
          if (cameraOverrideRef.current) {
            // ★ 库机位权威：不做任何尺度校验/重拟合（2026-09-25 定稿，见骨架退场注释）
            return;
          }
          const need = sk.totalCount > 0 ? Math.max(30000, Math.floor(sk.totalCount * 0.3)) : 30000;
          if (!earlyFitBox && sk.parsedCount >= need && !lastBox.isEmpty()) {
            earlyFitBox = lastBox.clone();
            void fitCameraToBox(earlyFitBox, '骨架自动取景');
          }
        }, 250);
      };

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
          // ★ SOGS 自解码阶段直通页面日志（ZIP 解包/解码/打包全程可见）
          onStage: (msg) => {
            if (seq !== loadSeqRef.current) return;
            log(`⏳ ${msg}`);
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
        const iv = window.setInterval(() => {
          if (splatRef.current !== splat) { window.clearInterval(iv); return; }
          const n = packed.getNumSplats?.() ?? 0;
          if (n > 1) setSplatCount(n);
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
      {/* 控制栏 */}
      <div style={{ width: 320, flex: '0 0 320px', padding: 16, overflowY: 'auto', borderRight: '1px solid #232738' }}>
        <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Spark 2.x 渐进加载验证 Demo</h2>
        <p style={{ fontSize: 11, color: '#8a90a3', margin: '0 0 12px' }}>
          「骨架轮廓 → 点云写实 → 无缝衔接」：Range 采样先出全模型剪影，顺序流持续充实写实；
          泼溅就绪后长过渡融合（无切换模型感）。PLY/.splat/.spz/meta.json(SOG) 全格式骨架先行。
        </p>

        <div style={{ fontSize: 12, marginBottom: 10 }}>
          <div style={{ color: '#8a90a3', marginBottom: 4 }}>渐进模式（PLY/.splat/.spz/SOG/meta.json 全格式生效）</div>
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
          <div style={{ color: '#8a90a3', marginBottom: 4 }}>预设素材（/models 代理）</div>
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
              style={{
                display: 'block', width: '100%', textAlign: 'left', marginBottom: 6, padding: '6px 10px',
                borderRadius: 6, border: url === p.url ? '1px solid #5b7cfa' : '1px solid #2a2f42',
                background: url === p.url ? 'rgba(91,124,250,.14)' : '#161927', color: '#dfe3ee', cursor: 'pointer',
              }}
            >
              {p.label} <span style={{ color: '#8a90a3', fontSize: 11 }}>({p.size})</span>
            </button>
          ))}
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="或输入任意 /models/xxx.ply"
            style={{ width: '100%', boxSizing: 'border-box', marginTop: 4, padding: '6px 8px', borderRadius: 6, border: '1px solid #2a2f42', background: '#161927', color: '#dfe3ee', fontSize: 12 }}
          />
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

      {/* ★ 模型库面板（对标标注编辑器右侧模型数据栏）：随时点选不同格式模型测渲染体验 */}
      <div style={{ width: 252, flex: '0 0 252px', padding: 12, overflowY: 'auto', borderLeft: '1px solid #232738' }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
          模型库 <span style={{ color: '#8a90a3', fontSize: 11, fontWeight: 400 }}>（点击加载测试）</span>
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
    </div>
  );
}
