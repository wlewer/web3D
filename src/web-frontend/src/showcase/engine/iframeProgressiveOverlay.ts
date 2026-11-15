/**
 * IframeProgressiveOverlay —— iframe 引擎的「四层颗粒点云」渲染层
 *
 * 设计（与 Spark 四层完全同构、对 viewer26 引擎零侵入）：
 * - 独立 WebGL canvas 盖在 iframe 之上（z-index 35：压住 poster、让 stage chips 露在上面）；
 * - 复用稳定内核 loadProgressiveGaussian 全管线：L1 剪影 → L2 薄膜 → L3 写实填充 →
 *   L4 真高斯 numSplats 水位渐现——第四层真高斯就渲染在本 overlay 场景内（与粒子同台、
 *   同相机同空间），因此是「逐渐渲染」而非整块替换；
 * - 四层走完（内核骨架退场 = L4 完成）+ viewer26 首帧到达 → 交叉淡出交棒。
 *   此时 overlay 与 viewer26 都是完成态画质 → 过渡近乎无感。
 * - 高斯族全覆盖：.splat/.ply/.spz（loadGaussianProgressive）+ .sog/meta.json（loadSogsFullSplat）。
 *
 * 代价（已知）：内核与 viewer26 各下载一遍文件（分离架构固有成本），四层期间双下载并行。
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SparkRenderer } from '@sparkjsdev/spark';
import { loadProgressiveGaussian, ProgressiveFitPlanner } from '../../components/3d/utils/progressiveSplat';
import { boxesSimilar, type SkeletonLike } from '../../components/3d/utils/pointCloudSkeleton';
import type { ModelTransformParams } from '../../types/render-config';

// ★ 高斯族无库配置时的兜底朝向（Spark 同款，2026-09-25 实证定稿）：
//   原始 3DGS 数据 Y-down；viewer26 无 modelTransform 时内部 Z 轴 180° 兜底 → 必须照抄同一规则，
//   否则裸 Y-down 渲染 = 倒立。
const DEFAULT_GAUSSIAN_FLIP: ModelTransformParams = { rotation: [0, 0, Math.PI] };

/**
 * ★★ 终态归属开关（2026-09-30 方案 C 定稿）：
 * - **false（默认）**：四层走完 → 交叉淡出 → **终态交回引擎渲染**（引擎原生 gsplat 含 shN
 *   高阶球谐、原生 splat 光栅化 = 最高清）。交棒后交互由 `IframeCameraProxy` 代理层承接
 *   （透明层吃事件 → 自己算轨道相机 → restore-camera 推给引擎），不依赖引擎鼠标链路。
 * - true：overlay 自持（渲染+交互都在 overlay）——画质是「过渡级」，仅作 A/B 对照保留。
 */
const OVERLAY_SELF_OWNED = false;

export class IframeProgressiveOverlay {
  private host: HTMLDivElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private container: HTMLElement | null = null;
  private disposed = false;
  private animId = 0;
  private sk: SkeletonLike | null = null;
  private fit = new ProgressiveFitPlanner();
  private pollIv: number | undefined;
  private lastDenseBox: THREE.Box3 | null = null;
  // ★ 粒子可见信号（onStage 透传引用：轮询里首次 revealedCount>0 时统一发拍）
  private lastOnStage?: (msg: string) => void;
  // ★ 用户镜头权威（2026-09-29 同 Spark 定稿）：用户一旦拖拽/滚轮，四层闭环只渲染不再碰相机。
  private userHasControl = false;
  private safetyTimer: number | undefined;
  private revealTimer: number | undefined;
  // ★ 内置中止控制器：ShowcasePage 不传 signal，dispose 时靠它真正掐断内核下载
  private runCtrl: AbortController | null = null;
  // ★ 交棒门控（2026-09-29 三次定稿）：等「内核四层走完」——L4 真高斯渐现完成即内核
  //   骨架退场（onSkeleton(null)）。期间用户看到的是完整四层演出（真高斯逐层浮现），
  //   不是卡住；viewer26 首帧先到也只是排队。兜底 30s（内核异常/网络停滞）。
  private skeletonGoneResolve: (() => void) | null = null;
  private skeletonGone: Promise<void> = new Promise<void>((resolve) => { this.skeletonGoneResolve = resolve; });
  private skeletonEverSeen = false;
  private revealWaitTimer: number | undefined;
  private revealed = false;
  // ★ 第四层真高斯渲染载体（Spark 排序器 + 内核返回的 SplatMesh，挂进本场景）
  private sparkRenderer: SparkRenderer | null = null;
  private model: THREE.Object3D | null = null;
  // ★ 引擎矩阵同源（camera:state 的 modelWorld）：把模型空间对齐引擎
  //   （免两套空间差 —— 2026-09-29「坐标与真实镜头没吻合」根治）；
  //   相机不再跟随引擎（交互权归 overlay），视角一致性由交棒推送保证
  private engineModelMatrix: THREE.Matrix4 | null = null;

  /** 把透明 overlay 挂载到引擎容器（与 iframe 同父，盖在其上） */
  mount(container: HTMLElement): void {
    if (this.host) return;
    this.container = container;
    this.host = document.createElement('div');
    // ★ 初始透明（海报/进度照常垫底）；黑底延后到「真有粒子可见」再切（骨架 0 点先行
    //   挂场，切早了 = 海报隐藏后的黑屏段，用户实锤）。
    // ★★ 交互权归 overlay（2026-09-30 定稿）：引擎侧鼠标链路（PlayCanvas Mouse → 相机
    //   控制器）多轮排查未能从外部验证，而 overlay 自带 OrbitControls 是**确定可用**的
    //   ⇒ 预览期由 overlay 承接鼠标（所见即所控）；交棒时把 overlay 相机推给引擎
    //   （restore-camera），引擎接同一视角 → 交接零跳变，也不再依赖引擎事件链路。
    this.host.style.cssText = 'position:absolute;inset:0;z-index:35;pointer-events:auto;transition:background .3s;';

    const w = container.clientWidth || 800;
    const h = container.clientHeight || 600;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true, // ★ 透明：iframe/poster 透出，粒子悬浮其上
      preserveDrawingBuffer: true,
    });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // ★ 对齐 Spark 色调铁律：SRGB + NoToneMapping + 曝光 0.7（避免泛白/过曝）
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 0.7;
    if (this.renderer.domElement) this.renderer.domElement.style.display = 'block';
    this.host.appendChild(this.renderer.domElement);
    container.appendChild(this.host);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, w / h, 0.01, 1000);
    this.camera.position.set(0, 0, 5);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    // ★ 距离钳制先给保守值，**一旦知道尺度就按尺度重设**（见 applyCameraHint / fitToBox）：
    //   固定 0.5/50 是 Spark 小场景参数，大尺度模型（DB 相机 distance≈327）会被
    //   每帧钳到 50 → 镜头与引擎不一致 + 滚轮在钳制边界上失灵（2026-09-30 实锤）
    this.controls.minDistance = 0.5;
    this.controls.maxDistance = 50;
    this.controls.addEventListener('start', () => { this.userHasControl = true; });

    // ★ 第四层真高斯渲染需要 Spark 排序器（参数对齐 SparkEngineAdapter「三栈 A/B 铁律」）
    //   try/catch：Spark 初始化异常不拖垮 L1-L3 粒子层（viewer26 仍兜底终态）
    try {
      this.sparkRenderer = new SparkRenderer({
        renderer: this.renderer,
        maxStdDev: Math.sqrt(5),
        minAlpha: 0.008,
        blurAmount: 0.12,
        premultipliedAlpha: true,
        depthWrite: false,
        depthTest: true,
      });
      this.scene.add(this.sparkRenderer);
    } catch (e) {
      console.error('[IframeProgressiveOverlay] SparkRenderer 初始化失败（L4 降级）：', e);
      this.sparkRenderer = null;
    }

    // ★ 安全兜底：首帧迟迟不到（iframe 异常/被遮挡）也别让粒子永久占屏——12s 强制交棒
    //   （2026-09-29「鼠标全程动不了」：预览层遮屏期越短，交互越快可用）
    this.safetyTimer = window.setTimeout(() => this.revealToIframe(), 12000);

    this.loop();
  }

  /**
   * 启动四层渲染全管线（fire-and-forget；任何异常只记日志，绝不阻断 viewer26 主路径）。
   * 内核跑完整四层：L4 真高斯 SplatMesh 由本场景渲染（numSplats 水位渐现 = 逐渐渲染）。
   */
  async run(url: string, opts: {
    modelTransform?: ModelTransformParams;
    signal?: AbortSignal;
    fileType?: unknown;
    onStage?: (msg: string) => void;
    /** ★ 库机位同源（position+target[+fov]）：overlay 与 viewer26 用同一镜头，交接零跳变 */
    cameraHint?: { position?: number[]; target?: number[]; fov?: number } | null;
  }): Promise<void> {
    if (!this.scene || !this.camera || !this.controls) return;
    const mt = opts.modelTransform ?? DEFAULT_GAUSSIAN_FLIP;
    this.fit.reset();
    this.lastOnStage = opts.onStage;
    opts.onStage?.(`🎬 四层管线启动（overlay 全管线：${url.split('/').pop() ?? url}）`);
    // ★ 库机位同源（2026-09-29「粒子镜头与 L4/引擎渲染不对应」修复）：有 position+target
    //   的保存相机 → overlay 直接采用并禁用自动取景（机位权威=库机位）→ 粒子/薄膜/L4
    //   与 viewer26 首帧同视角，交叉淡出零跳变。无 hint → 退回 fit planner 自动取景。
    if (opts.cameraHint?.position && opts.cameraHint?.target) {
      const p = opts.cameraHint.position;
      const t = opts.cameraHint.target;
      this.camera.position.set(p[0], p[1], p[2]);
      this.controls.target.set(t[0], t[1], t[2]);
      // ★ FOV 同源（快照带 fov）：焦距一致，取景才逐像素对应
      if (opts.cameraHint.fov && opts.cameraHint.fov > 10 && opts.cameraHint.fov < 120) {
        this.camera.fov = opts.cameraHint.fov;
      }
      this.camera.updateProjectionMatrix();
      // ★★ 距离钳制按库机位尺度重设（2026-09-30 修「镜头不一致 + 滚轮失灵」）：
      //   否则大场景（distance 数百）会被固定 maxDistance=50 每帧钳回 → 机位分叉
      const d = Math.max(0.001, this.camera.position.distanceTo(this.controls.target));
      this.controls.minDistance = d * 0.02;
      this.controls.maxDistance = d * 20;
      // ★ 远近裁剪面按机位尺度重设（库机位路径不经 fitToBox，far=1000 对数百单位场景会切边）
      this.camera.near = Math.max(0.001, d * 0.001);
      this.camera.far = Math.max(1000, d * 50);
      this.camera.updateProjectionMatrix();
      this.controls.update();
      this.userHasControl = true;
      opts.onStage?.('🎥 镜头同源：采用库机位（与引擎渲染一致）');
    }
    // ★ 组合中止源：外部 signal（如 EngineManager 传入）+ 内部 runCtrl（dispose 触发）
    this.runCtrl = new AbortController();
    if (opts.signal) {
      if (opts.signal.aborted) this.runCtrl.abort();
      else opts.signal.addEventListener('abort', () => this.runCtrl?.abort(), { once: true });
    }
    try {
      const { model } = await loadProgressiveGaussian(url, {
        signal: this.runCtrl.signal,
        outlineFirst: true,
        fileType: opts.fileType,
        getViewport: () => this.getViewport(),
        onStage: opts.onStage,
        onMeansBBox: (mins, maxs) => {
          // ★ SOG ZIP 起点取景（解包即回调）：薄膜第一帧即正确机位，避免「边视带/小线框」
          const box = new THREE.Box3(new THREE.Vector3(...mins), new THREE.Vector3(...maxs));
          if (!box.isEmpty()) {
            this.fit.registerMeansBBox(box, '起点取景（meta 包围盒）', {
              cameraOverride: this.userHasControl,
              applyFit: (b, tag) => { if (!this.userHasControl) this.fitToBox(b, tag); },
            });
          }
        },
        onSkeleton: (s) => {
          if (s) {
            // ★ 黑底不在此切（骨架 0 点先行挂场，切早了=海报后黑屏段）；延后到轮询见真粒子
            this.skeletonEverSeen = true;
            // ★ 姿态：引擎矩阵已就位 → 直接套引擎矩阵（与 viewer26 同空间）；否则本地 mt
            if (this.engineModelMatrix) {
              s.points.matrixAutoUpdate = false;
              s.points.matrix.copy(this.engineModelMatrix);
              s.points.matrixWorld.copy(this.engineModelMatrix);
              s.points.matrixWorldNeedsUpdate = true;
            } else {
              this.applyModelTransform(s.points, mt);
            }
            if (this.scene) this.scene.add(s.points);
            this.sk = s;
            this.startPolling();
          } else {
            // ★ 骨架退场 = 内核四层走完（L4 渐现收尾）→ 放行交棒门控
            this.skeletonGoneResolve?.();
            if (this.pollIv !== undefined) { window.clearInterval(this.pollIv); this.pollIv = undefined; }
            this.sk = null;
            // ★ 退场终校取景：仅「用户未接管」且「完整盒与已生效取景盒不相似」时才飞
            if (this.lastDenseBox && !this.userHasControl
              && (!this.fit.currentFitBox || !boxesSimilar(this.fit.currentFitBox, this.lastDenseBox))) {
              this.fitToBox(this.lastDenseBox, '自动取景（完整盒）');
            }
          }
        },
      });
      // ★ 第四层载体：内核返回的真高斯 SplatMesh 挂进 overlay 场景（与粒子同台、同相机），
      //   L4 numSplats 水位渐现在本场景内完成 = 「第四层逐渐渲染」；骨架退场绑在 ramp 上。
      if (model && !this.runCtrl.signal.aborted) {
        const obj = model as THREE.Object3D;
        if (this.engineModelMatrix) {
          obj.matrixAutoUpdate = false;
          obj.matrix.copy(this.engineModelMatrix);
          obj.matrixWorld.copy(this.engineModelMatrix);
          obj.matrixWorldNeedsUpdate = true;
        } else {
          this.applyModelTransform(obj, mt);
        }
        this.scene?.add(obj);
        this.model = obj;
      }
      // ★ 无骨架路径（小文件/布局不可用，内核直接回体）：骨架退场信号立即放行门控
      if (!this.skeletonEverSeen) this.skeletonGoneResolve?.();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        // ★ 异常升级为 error + 上 chips（此前 console.warn 静默吞掉，排障失明）
        console.error('[IframeProgressiveOverlay] 预览内核异常：', e);
        opts.onStage?.(`⚠️ 预览内核异常：${msg}（粒子预览中止，viewer26 照常）`);
      }
      // ★ 内核失败也释放交棒门控（否则要干等 30s 兜底）
      this.skeletonGoneResolve?.();
      if (this.sk) { this.sk.disposeNow(); this.sk = null; }
    }
  }

  private startPolling(): void {
    if (this.pollIv !== undefined) return;
    this.pollIv = window.setInterval(() => {
      if (!this.sk || !this.scene || !this.camera) return;
      // ★ 黑底延后切换：真有粒子可见（revealedCount>0）才遮海报——消除「海报后的黑屏段」；
      //   同一拍上报「轮廓可见」→ chips 进 skeleton 档 + 进度条退场（三信号同拍 = 海报→L1 无缝）
      if (this.host && this.host.style.background !== '#000'
        && (((this.sk as unknown as { revealedCount?: number }).revealedCount ?? 0) > 0)) {
        this.host.style.background = '#000';
        this.lastOnStage?.('✨ 微尘颗粒上屏（轮廓可见）');
      }
      const pts = this.sk.points;
      pts.updateMatrixWorld(true);
      const box = this.sk.getDenseBBox().clone().applyMatrix4(pts.matrixWorld);
      this.lastDenseBox = box;
      this.fit.tick(box, {
        parsedCount: this.sk.parsedCount,
        totalCount: this.sk.totalCount,
        cameraOverride: this.userHasControl,
        applyFit: (b, tag) => { if (!this.userHasControl) this.fitToBox(b, tag); },
      });
    }, 250);
  }

  /**
   * ★ 采用引擎实时相机/模型矩阵（viewer26 `camera:state` 广播，2026-09-29）：
   * - `modelWorld` → 骨架与成体套用引擎同一矩阵（**两个空间彻底合并**，交接无坐标差）；
   * - `view`/`proj` → 相机直接采用引擎矩阵（**逐像素同视角**，免快照换算误差）。
   * 附带：鼠标事件归 iframe（引擎）→ 引擎相机变 → 本层逐帧跟随 → 预览可见地跟随交互。
   */
  adoptEngineState(state: { view?: number[]; proj?: number[]; camPos?: number[]; modelWorld?: number[] }): void {
    if (this.disposed) return;
    if (state.modelWorld && state.modelWorld.length === 16) {
      if (!this.engineModelMatrix) this.engineModelMatrix = new THREE.Matrix4();
      this.engineModelMatrix.fromArray(state.modelWorld);
      this.applyEngineModelMatrix();
    }
    // ★ 相机**不再**采用引擎矩阵（2026-09-30 定稿）：交互权已归 overlay 自身
    //   OrbitControls，若同时跟随引擎相机会与用户拖拽互相打架。视角一致性改由
    //   「交棒时把 overlay 相机推给引擎（restore-camera）」保证 —— 单向、无冲突。
    //   （state.view/proj 保留在协议里，未来若要恢复「引擎驱动」模式可再接回。）
  }

  /** ★ 当前相机（position + target）：交棒时推给引擎用（restore-camera{position,target}） */
  getCameraState(): { position: [number, number, number]; target: [number, number, number] } | null {
    if (!this.camera || !this.controls) return null;
    return {
      position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      target: [this.controls.target.x, this.controls.target.y, this.controls.target.z],
    };
  }

  /** 把引擎 modelWorld 矩阵套到骨架与成体（局部↔世界锚定与引擎一致） */
  private applyEngineModelMatrix(): void {
    const m = this.engineModelMatrix;
    if (!m) return;
    const apply = (o: THREE.Object3D): void => {
      o.matrixAutoUpdate = false;
      o.matrix.copy(m);
      o.matrixWorld.copy(m);
      o.matrixWorldNeedsUpdate = true;
    };
    if (this.sk) apply(this.sk.points);
    if (this.model) apply(this.model);
  }

  /** iframe 首帧到达：等内核四层走完再交叉淡出交棒（门控见字段注释） */
  revealToIframe(): void {
    if (this.disposed || !this.host) return;
    if (this.safetyTimer) { clearTimeout(this.safetyTimer); this.safetyTimer = undefined; }
    // ★ 门控：等内核四层走完（骨架退场 = L4 真高斯渐现完成）。期间第四层正在「逐渐渲染」，
    //   完成后 overlay 与 viewer26 均为完成态画质 → 900ms 交叉淡出近乎无感。
    //   兜底 30s：内核异常/网络停滞时不无限扣住 viewer26。
    if (this.revealWaitTimer) clearTimeout(this.revealWaitTimer);
    this.revealWaitTimer = window.setTimeout(() => this.doReveal(), 12000);
    void this.skeletonGone.then(() => this.doReveal());
  }

  /** 实际淡出交棒（门控放行后执行；幂等） */
  private doReveal(): void {
    if (this.disposed || this.revealed) return;
    this.revealed = true;
    if (this.revealWaitTimer) { clearTimeout(this.revealWaitTimer); this.revealWaitTimer = undefined; }
    // ★★ overlay 自持（2026-09-30 定稿）：不淡出、不释放 —— 四层完成后用户继续在
    //   overlay 上得到「同一机位 + 可交互」的完整模型（引擎侧鼠标链路不可用，
    //   一旦交棒用户即失去交互）。置 OVERLAY_SELF_OWNED=false 可回退旧交棒行为。
    if (OVERLAY_SELF_OWNED) {
      this.lastOnStage?.('🎮 四层完成：本层自持（渲染 + 交互），引擎仅作背景兜底');
      return;
    }
    // ★ 整层（含黑底）900ms 淡出交棒 + 骨架点 opacity 同步收
    const el = this.host;
    if (el) {
      el.style.transition = 'opacity 900ms ease';
      el.style.opacity = '0';
    }
    if (this.sk) {
      const mat = this.sk.points.material as THREE.PointsMaterial | undefined;
      const base = mat ? mat.opacity : 1;
      const t0 = performance.now();
      const step = () => {
        const k = Math.min(1, (performance.now() - t0) / 900);
        if (mat) mat.opacity = base * (1 - k);
        if (k < 1) requestAnimationFrame(step);
        else { this.sk?.disposeNow(); this.sk = null; }
      };
      requestAnimationFrame(step);
    }
    if (this.revealTimer) clearTimeout(this.revealTimer);
    this.revealTimer = window.setTimeout(() => this.dispose(), 1000);
  }

  /** 根据给定包围盒自适应调整相机视角（取景决策状态机 applyFit 入口） */
  private fitToBox(box: THREE.Box3, _tag?: string): void {
    if (!this.camera || !this.controls || box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const diag = size.length();
    if (this.camera.far < diag * 10) {
      this.camera.far = diag * 10;
      this.camera.updateProjectionMatrix();
    }
    const minDim = Math.min(size.x, size.y, size.z);
    const maxDim = Math.max(size.x, size.y, size.z);
    const isFlat = maxDim > 4 * minDim && minDim > 0.001;

    const fov = this.camera.fov * (Math.PI / 180);
    const distance = Math.max(maxDim / (2 * Math.tan(fov / 2)), 0.01) * 1.6;

    const cameraOffset = new THREE.Vector3(0, 0, distance);
    const upVector = new THREE.Vector3(0, 1, 0);

    if (isFlat) {
      // ★ 平坦场景：仰角抬到 ~38°（与 Spark/demo 一致，避免从天花板正下方看导致倒立观感）
      const elev = THREE.MathUtils.degToRad(38);
      cameraOffset.set(0, Math.tan(elev) * distance, distance).setLength(distance);
    }

    this.camera.position.copy(center).add(cameraOffset);
    this.camera.up.copy(upVector);
    this.controls.target.copy(center);
    // ★ 距离钳制随取景距离缩放（大场景不再被固定上限钳死 → 滚轮可用、机位不漂）
    this.controls.minDistance = Math.max(0.001, distance * 0.02);
    this.controls.maxDistance = Math.max(1, distance * 20);
    this.controls.update();
  }

  /** 应用模型级方向/坐标系校正 */
  private applyModelTransform(object: THREE.Object3D, transform?: ModelTransformParams): void {
    if (!transform) return;
    if (transform.rotation) {
      object.rotation.set(transform.rotation[0], transform.rotation[1], transform.rotation[2]);
    }
    if (transform.position) {
      object.position.set(transform.position[0], transform.position[1], transform.position[2]);
    }
    if (transform.scale !== undefined) {
      const s = Array.isArray(transform.scale)
        ? new THREE.Vector3(transform.scale[0], transform.scale[1], transform.scale[2])
        : new THREE.Vector3(transform.scale, transform.scale, transform.scale);
      object.scale.copy(s);
    }
    object.updateMatrixWorld(true);
  }

  /** 视口快照（薄膜闭环密度定标 / 真实覆盖率门控所需） */
  private getViewport(): { camera: THREE.Camera; width: number; height: number } | null {
    if (!this.camera || !this.renderer) return null;
    const w = this.renderer.domElement?.width ?? 0;
    const h = this.renderer.domElement?.height ?? 0;
    return this.camera && w > 0 && h > 0 ? { camera: this.camera, width: w, height: h } : null;
  }

  private loop(): void {
    const tick = () => {
      if (this.disposed) return;
      this.animId = requestAnimationFrame(tick);
      // ★ 交互权归 overlay：本地 controls 始终驱动相机（阻尼平滑）
      this.controls?.update();
      if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }
    };
    tick();
  }

  resize(w: number, h: number): void {
    if (!this.renderer || !this.camera) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // ★ 掐断内核下载（交棒/切模型/卸载后不再浪费带宽）
    this.runCtrl?.abort();
    this.runCtrl = null;
    if (this.animId) { cancelAnimationFrame(this.animId); this.animId = 0; }
    if (this.pollIv !== undefined) { window.clearInterval(this.pollIv); this.pollIv = undefined; }
    if (this.safetyTimer) { clearTimeout(this.safetyTimer); this.safetyTimer = undefined; }
    if (this.revealTimer) { clearTimeout(this.revealTimer); this.revealTimer = undefined; }
    if (this.revealWaitTimer) { clearTimeout(this.revealWaitTimer); this.revealWaitTimer = undefined; }
    if (this.sk) { this.sk.disposeNow(); this.sk = null; }
    // ★ 释放第四层真高斯载体（SplatMesh 数百 MB 级，不能等 GC）
    if (this.model) {
      this.scene?.remove(this.model);
      (this.model as unknown as { dispose?: () => void }).dispose?.();
      this.model = null;
    }
    if (this.sparkRenderer) {
      const sr = this.sparkRenderer;
      this.sparkRenderer = null;
      // ★ Spark dispose 两类可预期噪音（worker terminate 同步 throw + 异步 reject），
      //   与 SparkEngineAdapter 同款吞掉
      try { Promise.resolve(sr.dispose()).catch(() => { }); } catch { /* 同步 throw 吞掉 */ }
    }
    this.controls?.dispose();
    this.controls = null;
    if (this.renderer) {
      if (this.renderer.domElement.parentElement === this.host) {
        this.host?.removeChild(this.renderer.domElement);
      }
      this.renderer.dispose();
      this.renderer = null;
    }
    if (this.host && this.host.parentElement === this.container) {
      this.container?.removeChild(this.host);
    }
    this.host = null;
    this.scene = null;
    this.camera = null;
    this.container = null;
  }
}
