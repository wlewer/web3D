/**
 * SparkEngineAdapter — Spark 2.0 引擎适配器
 *
 * 纯类，非 Hook
 * 实现 EngineAdapter 接口，供 React 组件通过 useEngine Hook 调用
 *
 * 内部调用：
 *   - sparkLoader 纯函数（加载模型）
 *   - postProcessing.ts（后处理）
 *   - Three.js 场景 + OrbitControls
 */

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SparkRenderer } from '@sparkjsdev/spark';
import { loadSplatModel } from './sparkLoader';
import { loadProgressiveGaussian, ProgressiveFitPlanner } from '../../components/3d/utils/progressiveSplat';
import { boxesSimilar, type SkeletonLike } from '../../components/3d/utils/pointCloudSkeleton';
import { loadTraditionalModel, detectTraditionalFormat } from '../loaders/traditionalLoader';
import { createPostPipeline, shouldEnablePostProcessing } from './postProcessing';
import type { EngineAdapter, DeviceTier } from '../types/showcase';
import type { ModelTransformParams } from '../../types/render-config';
import { armSparkTeardownGuard, readSparkTeardownStats } from './sparkTeardownGuard';
// ★ 可视范围渲染预算（P1）：默认关闭，?vr=1 才启用；见 src/vrlab/runtimeFlag.ts
import { resolveVrRuntime, sparkVrOptions, budgetForTier } from '../../vrlab/runtimeFlag';

/**
 * ⚠️ 2026-10-30 审计：此表已删除。
 *   原 `LOD_BUDGETS = { high: 6M, medium: 3M, low: 1M }` 与 deviceBudget 的预设
 *   （desktop 2.5M / mobileHigh 1.2M / …）是**两套预算真源**，违反方案 §12.1；
 *   且 `setPerformanceTier` 里调用的是 `spark.setLoDBudget()` —— Spark 2.2 **没有这个方法**，
 *   该分支自始空转（预算是死代码）。现统一走 `deviceBudget.budgetForTier()`，且仅在
 *   `?vr=1` 时生效（默认关 ⇒ 行为与改造前一致）。
 */

/** 高斯族无库配置时的兜底朝向（demo DEFAULT_GAUSSIAN_FLIP 同源，2026-09-25 实证定稿）：
 *  原始 3DGS 数据 Y-down；viewer26 无 modelTransform 时内部 Z 轴 180° 兜底，库机位
 *  保存在 viewer26 显示空间 → Spark 渐进路径必须照抄同一规则。缺省时不做任何翻转
 *  = 裸 Y-down 渲染 = 倒立（用户实测沙发树朝下挂、地板朝上）。 */
const DEFAULT_GAUSSIAN_FLIP: ModelTransformParams = { rotation: [0, 0, Math.PI] };

export class SparkEngineAdapter implements EngineAdapter {
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private spark: SparkRenderer | null = null;
  private pipeline: ReturnType<typeof createPostPipeline> | null = null;
  private container: HTMLElement | null = null;
  private animFrameId: number = 0;
  private disposed: boolean = false;
  private _fps: number = 0;
  private _isReady: boolean = false;
  private frameCount: number = 0;
  private lastFpsTime: number = 0;

  get fps(): number { return this._fps; }
  get isReady(): boolean { return this._isReady; }

  async mount(container: HTMLElement): Promise<void> {
    if (this.renderer) throw new Error('SparkEngineAdapter 已 mount');

    this.container = container;
    const w = container.clientWidth || 800;
    const h = container.clientHeight || 600;

    // 渲染器
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      // ✅ 允许截图捕获真实帧：WebGL 默认每帧合成后清空绘制缓冲，
      //    异步 toDataURL 会截到空白；开启 preserveDrawingBuffer 修复 Showcase 拍照保存空白问题
      preserveDrawingBuffer: true,
    });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

    // ★ 修复 Spark 渲染「过曝/泛白/抛光感」三重根因：
    //   1) outputColorSpace 显式声明 SRGB（避免被其它初始化路径覆盖）
    //   2) 关闭 toneMapping：splat 数据自带显示色，ACESFilmic 会二次提亮造成死白
    //   3) 降低曝光度至 0.7（默认 1.0 对 splat 来说太亮）
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 0.7;
    this.renderer.setClearColor(0x000000, 1);

    container.appendChild(this.renderer.domElement);

    // 场景
    this.scene = new THREE.Scene();
    // ★★ 2026-11-25 「生成类 gltf/glb 满屏黑」根因之二：PBR 金属（metallic=1/rough=1）无环境贴图
    //   ⇒ 只有点光源时几乎全黑（实测 厨具模型 centre luma 9.3）。给网格场景加中性环境（RoomEnvironment+PMREM）。
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer!);
      const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
      this.scene.environment = envRT.texture;
      // ★ 与 Threepipe 对齐：环境贴图只补 PBR 金属，不把整模提亮/染暖。
      (this.scene as THREE.Scene & { environmentIntensity?: number }).environmentIntensity = 0.35;
      pmrem.dispose();
      // eslint-disable-next-line no-console
      console.log('[SparkEngineAdapter] ✅ 环境贴图已应用（PBR 金属不再发黑）');
    } catch (eEnv) {
      // eslint-disable-next-line no-console
      console.warn('[SparkEngineAdapter] ⚠ 环境贴图创建失败：', eEnv);
    }

    // 相机
    this.camera = new THREE.PerspectiveCamera(50, w / h, 0.01, 1000);
    this.camera.position.set(0, 0, 5);

    // 控制器
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.5;
    this.controls.maxDistance = 50;

    // ★ Spark 渲染器参数对齐 demo 2026-09-29「三栈 A/B 实测铁律」（demo 与前台同内核同传参）：
    //   此前 maxStdDev √3 / minAlpha 0.02 / 未传 blurAmount（=Spark 默认 0.3 最糊档）
    //   → 薄膜过渡层呈大片糊状颗粒（用户实测沙发地板 bokeh 斑块）。
    //   定稿：blur 0.12（+17% 清晰度，保留 AA）/ maxStdDev √5 防颗粒 / minAlpha 0.008 防斑秃。
    //
    // ★ 可视范围渲染预算（P1 接线，2026-10-30）：**默认不启用**，只有 ?vr=1（或控制台
    //   window.__wbVr=1）才套用 deviceBudget 的预设。默认路径与改动前逐字段一致，
    //   保证"没开开关 = 零行为变化"。方案见 docs/03-技术文档/3DGS按需可视范围渲染-技术方案-v1.0.md
    const vrRuntime = resolveVrRuntime();
    this.spark = new SparkRenderer({
      renderer: this.renderer!,
      maxStdDev: Math.sqrt(5),
      minAlpha: 0.008,
      blurAmount: 0.12,
      premultipliedAlpha: true,
      depthWrite: false,
      depthTest: true,
      ...sparkVrOptions(vrRuntime),
    });
    this.scene.add(this.spark);
    // 探针/HUD/验证脚本回显（只在启用时挂，避免污染未启用时的全局命名空间）
    if (vrRuntime) {
      const w = window as unknown as Record<string, unknown>;
      w.__wbVrRuntime = { ...vrRuntime };
      // ★ 只读诊断句柄：让 A/B 脚本能核对"预算是否真的写进了 Spark"（默认关时不存在）
      w.__wbVrSpark = this.spark;
    }

    // 灯光系统
    const ambient = new THREE.AmbientLight(0xffffff, 0.42);
    this.scene.add(ambient);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.0);
    dirLight.position.set(5, 10, 7);
    this.scene.add(dirLight);

    const hemiLight = new THREE.HemisphereLight(0x87ceeb, 0x444444, 0.2);
    this.scene.add(hemiLight);

    // 后处理
    const usePP = shouldEnablePostProcessing('medium');
    this.pipeline = createPostPipeline(this.renderer, this.scene, this.camera, usePP);

    this._isReady = true;

    // 启动渲染循环
    this.startLoop();
  }

  async loadModel(url: string, options?: { modelTransform?: ModelTransformParams; signal?: AbortSignal; progressive?: boolean; onStage?: (msg: string) => void }): Promise<void> {
    if (!this.scene) throw new Error('SparkEngineAdapter 未 mount（scene=null）');

    // 清除旧模型
    this.clearScene();

    const signal = options?.signal;
    const modelTransform = options?.modelTransform;
    // ★ progressive 默认开：3DGS 走稳定插件内核（与 SparkLodDemo 同一条渐进管线）；
    //   设 false 即熔断回退原 loadSplatModel（legacy）路径，零风险对照。
    const progressive = options?.progressive ?? true;

    // 检测格式：传统格式走 Three.js 加载器，3DGS 走 Spark
    const traditional = detectTraditionalFormat(url);

    // ★ 色调修复（2026-09-29「整屏泛红」）：bloom（threshold 0.1 超低门限）是为传统网格
    //   暗场景点光源设计的；splat 全屏高亮像素全被 UnrealBloom 泛成红橙色光晕。
    //   demo（色调基准）无 bloom——高斯族一律关闭，传统网格保持 bloom 不变。
    //   composer 仍走 OutputPass+ACES，与 demo「同链路色调」铁律一致。
    // ★ 2026-11-28：传统网格也关闭 bloom。GLB 白羽在本机被 UnrealBloom(threshold 0.1)
    //   晕成一圈光，与 Threepipe 的自然色调完全不一致；showcase 统一无 bloom。
    //   splat 分支本来就是 false；这里两个分支都置 false。
    if (this.pipeline) this.pipeline.bloomPass.enabled = false;
    // ★ 与 Threepipe 的 tonemap 视觉对齐：GLB 降到 0.82；高斯仍用 1.0（原样）。
    if (this.renderer) this.renderer.toneMappingExposure = traditional ? 0.82 : 1.0;

    try {
      if (traditional) {
        const gltfGroup = await loadTraditionalModel(url, signal);
        if (signal?.aborted || !this.scene) return;
        this.scene.add(gltfGroup);
        this.applyModelTransform(gltfGroup, modelTransform);
        // ★★ 2026-11-25 「生成类 glb/gltf/stl 只占屏幕 3%」根因：这里写死了相机 (2,1.5,3)→原点，
        //   不管模型真实尺寸。改为按包围盒自适应取景（与高斯族同一套 fitToBox）。
        this.fitCameraToObject(gltfGroup);
      } else if (progressive) {
        // ★ 渐进渲染稳定内核（progressiveSplat.ts）：防 floater 俯冲取景 + 骨架先行 + 薄膜闭环。
        //   legacy loadSplatModel 作为熔断回退（见下方 else）。
        await this.loadProgressive(url, signal, modelTransform, options?.onStage);
      } else {
        // 3DGS 格式走 Spark（捕捉 onProgress 错误）——legacy 回退路径
        const result = await loadSplatModel(url, { signal });

        if (signal?.aborted || !this.scene) return;

        if (result.type === 'mesh' && result.mesh) {
          this.scene.add(result.mesh);
          // ★ 先自适应相机，再应用用户微调：避免旧数据里 rotation=[π,0,0] 这类
          //   硬编码修正与默认相机叠加导致倒立
          this.fitCameraToObject(result.mesh);
          this.applyModelTransform(result.mesh, modelTransform);
        } else if (result.type === 'paged' && result.pagedHandle) {
          // PagedSplats 运行时是 Object3D 子类，但 spark 类型未声明继承关系，需断言
          const paged = result.pagedHandle.paged as unknown as THREE.Object3D;
          this.scene.add(paged);
          this.fitCameraToObject(paged);
          this.applyModelTransform(paged, modelTransform);
        }
      }
    } catch (e) {
      console.warn(`[SparkEngineAdapter] loadModel 失败 (${url}):`, e);
      throw e;
    }
  }

  /**
   * ★ 渐进加载（稳定内核）—— 与 SparkLodDemo 共用 loadProgressiveGaussian + ProgressiveFitPlanner。
   * 取景决策（means 早取景 → 骨架 30% 取景 → 剪影密集盒精化剔除 floater）全部由状态机负责；
   * 本方法只提供 applyFit（fitToBox）与视口/骨架轮询，不重写任何算法。
   */
  private async loadProgressive(
    url: string,
    signal: AbortSignal | undefined,
    modelTransform: ModelTransformParams | undefined,
    onStage?: (msg: string) => void,
  ): Promise<void> {
    if (!this.scene || !this.camera || !this.controls) return;
    // ★ 朝向规则（demo 同款收编，2026-09-25 实证定稿）：有库配置用库配置（转正语义），
    //   无库配置对高斯族套 DEFAULT_GAUSSIAN_FLIP（Z 轴 180°，与 viewer26 无配置兜底同语义）。
    //   骨架与泼溅应用同一变换，取景盒才能在同一空间。个别模型若仍倒立，看这条日志定位。
    const mt: ModelTransformParams = modelTransform ?? DEFAULT_GAUSSIAN_FLIP;
    console.info('[SparkEngineAdapter] 姿态变换:', modelTransform ? '库配置' : '无库配置→DEFAULT_GAUSSIAN_FLIP 兜底', JSON.stringify(mt));
    const fit = new ProgressiveFitPlanner();
    let sk: SkeletonLike | null = null;
    let lastDenseBox: THREE.Box3 | null = null;
    let iv: number | undefined;
    // ★ 用户镜头权威（2026-09-29 用户实测定稿，demo 行为对齐）：用户一旦拖拽/滚轮，
    //   全部自动取景停手——四层闭环（骨架→薄膜→填充→写实接管）只渲染，不再碰相机。
    //   此前终态「退场终校取景」无条件飞行 → 用户调好的镜头在第四层被强制切回程序机位。
    let userHasControl = false;
    const markUserControl = () => { userHasControl = true; };
    this.controls.addEventListener('start', markUserControl);
    // 自动取景统一入口：用户已接管则只记录不飞行
    const autoFit = (b: THREE.Box3, tag: string) => {
      if (!userHasControl) this.fitToBox(b, tag);
    };

    const startPolling = () => {
      if (iv !== undefined) return;
      iv = window.setInterval(() => {
        if (!sk || !this.scene) return;
        const pts = sk.points;
        pts.updateMatrixWorld(true);
        const box = sk.getDenseBBox().clone().applyMatrix4(pts.matrixWorld);
        lastDenseBox = box;
        fit.tick(box, {
          parsedCount: sk.parsedCount,
          totalCount: sk.totalCount,
          cameraOverride: userHasControl,
          applyFit: autoFit,
        });
      }, 250);
    };

    try {
      const { model } = await loadProgressiveGaussian(url, {
        signal,
        outlineFirst: true,
        getViewport: () => this.getViewportInfo(),
        onStage,
        onSkeleton: (s) => {
          if (s) {
            // ★ 骨架同步姿态变换（与最终 splat 同一空间，取景盒才准确）
            this.applyModelTransform(s.points, mt);
            // ★ 骨架入场景（与 demo 同款：内核无场景引用，调用方负责 add——
            //   缺这步 = showcase 加载期无「骨架先行」画面，纯黑屏无反馈）
            if (this.scene) this.scene.add(s.points);
            sk = s;
            startPolling();
          } else {
            if (iv !== undefined) { window.clearInterval(iv); iv = undefined; }
            sk = null;
            // ★ 退场终校取景（demo 同规收编）：仅「用户未接管」且「完整盒与已生效取景盒
            //   不相似」时才飞——防止终态接管时镜头二次跳变/切回程序机位。
            if (lastDenseBox && !userHasControl
              && (!fit.currentFitBox || !boxesSimilar(fit.currentFitBox, lastDenseBox))) {
              this.fitToBox(lastDenseBox, '自动取景（完整盒）');
            }
          }
        },
        onMeansBBox: (mins, maxs) => {
          const box = new THREE.Box3(new THREE.Vector3(...mins), new THREE.Vector3(...maxs));
          if (!box.isEmpty()) {
            fit.registerMeansBBox(box, '起点取景（meta 包围盒）', {
              cameraOverride: userHasControl,
              applyFit: autoFit,
            });
          }
        },
      });

      if (signal?.aborted || !this.scene) return;
      const obj = model as THREE.Object3D;
      this.scene.add(obj);
      this.applyModelTransform(obj, mt);
      // ★ 无骨架路径（纯网格）兜底取景（用户已接管则不飞）
      if (!lastDenseBox && !userHasControl) this.fitCameraToObject(obj);
    } catch (e) {
      // ★ 失败路径必须清骨架（与 demo 同规）：否则点云永远叠在画布上（本体永远不会来接它）
      //   （sk 仅在回调中赋值，TS 控制流会把它收窄成 null——运行时此处可能非空，断言还原）
      if (sk) { (sk as SkeletonLike).disposeNow?.(); sk = null; }
      throw e;
    } finally {
      if (iv !== undefined) { window.clearInterval(iv); }
      this.controls?.removeEventListener('start', markUserControl);
    }
  }

  /**
   * 根据给定包围盒自适应调整相机视角（取景决策状态机 applyFit 入口）
   * - 扁平/盘状模型从最小维度方向观察，避免侧躺
   * - 默认从 +Z 方向观察，保持人眼习惯的 up=(0,1,0)
   */
  private fitToBox(box: THREE.Box3, _tag?: string): void {
    if (!this.camera || !this.controls || box.isEmpty()) return;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    // ★ far 自适应（demo 2026-09-24 实测收编）：超大 bbox（means 域 37 万单位）时
    //   固定 far=1000 会让模型整体落在远裁剪面外 → 画面全空假象。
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
      // ★ 平坦场景：仰角抬到 ~38°（demo fitCameraToBox 同款，2026-09-29 定稿）。
      //   此前「从 +Y 正俯视 + up=(0,0,-1)」看室内场景 = 从天花板正下方看，
      //   家具/圣诞树全部向下扎 → 用户实判「倒立」。仰角平视与 demo/iframe 观感一致。
      const elev = THREE.MathUtils.degToRad(38);
      cameraOffset.set(0, Math.tan(elev) * distance, distance).setLength(distance);
    }

    this.camera.position.copy(center).add(cameraOffset);
    this.camera.up.copy(upVector);
    this.controls.target.copy(center);
    this.controls.update();

    console.log('[SparkEngineAdapter] 自适应相机:', { center: center.toArray(), size: size.toArray(), isFlat, position: this.camera.position.toArray() });
  }

  /**
   * 根据模型包围盒自适应调整相机视角（对外便捷入口，内部委托 fitToBox）
   */
  private fitCameraToObject(object: THREE.Object3D): void {
    if (!this.camera || !this.controls) return;
    const box = new THREE.Box3().setFromObject(object);
    this.fitToBox(box);
  }

  /** 视口快照（薄膜闭环密度定标 / 真实覆盖率门控所需） */
  private getViewportInfo(): { camera: THREE.Camera; width: number; height: number } | null {
    if (!this.camera || !this.renderer) return null;
    const w = this.renderer.domElement?.width ?? 0;
    const h = this.renderer.domElement?.height ?? 0;
    return this.camera && w > 0 && h > 0 ? { camera: this.camera, width: w, height: h } : null;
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
    console.log('[SparkEngineAdapter] 应用模型变换:', transform);
  }

  setPerformanceTier(tier: DeviceTier): void {
    if (this.pipeline) {
      const enabled = tier !== 'low';
      this.pipeline.enabled = enabled;
      if (enabled) {
        const strength = tier === 'high' ? 0.3 : 0.15;
        this.pipeline.setStrength(strength);
      }
    }
    // ★ 预算：真源在 deviceBudget；**仅在 ?vr=1 时**写入 Spark（默认关 ⇒ 不碰渲染参数）
    const vr = resolveVrRuntime();
    if (!vr || !this.spark) return;
    const b = budgetForTier(tier);
    const sp = this.spark as unknown as {
      enableLod?: boolean;
      lodSplatCount?: number;
      lodSplatScale?: number;
      lodRenderScale?: number;
      minSortIntervalMs?: number;
    };
    if (sp.enableLod) {
      sp.lodSplatCount = b.lodSplatCount;
      sp.lodSplatScale = b.lodSplatScale;
      sp.lodRenderScale = b.lodRenderScale;
    }
    sp.minSortIntervalMs = b.minSortIntervalMs;
  }

  startLoop(): void {
    const loop = () => {
      if (this.disposed) return;
      this.animFrameId = requestAnimationFrame(loop);

      this.controls?.update();

      if (this.pipeline?.enabled) {
        this.pipeline.composer.render();
      } else if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }

      // FPS 统计
      this.frameCount++;
      const now = performance.now();
      if (now - this.lastFpsTime > 1000) {
        this._fps = Math.round((this.frameCount * 1000) / (now - this.lastFpsTime));
        this.frameCount = 0;
        this.lastFpsTime = now;
      }
    };
    this.lastFpsTime = performance.now();
    loop();
  }

  stopLoop(): void {
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = 0;
    }
  }

  getCameraState(): { position: [number, number, number]; target: [number, number, number] } | null {
    if (!this.camera || !this.controls) return null;
    return {
      position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      target: [this.controls.target.x, this.controls.target.y, this.controls.target.z],
    };
  }

  resize(w: number, h: number): void {
    if (!this.renderer || !this.camera) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.pipeline?.resize(w, h);
  }

  private clearScene(): void {
    if (!this.scene) return;
    // 保留灯光、相机、SparkRenderer 等基础设施，仅移除动态加载的模型
    const keep = ['AmbientLight', 'DirectionalLight', 'HemisphereLight', 'SparkRenderer', 'Scene', 'PerspectiveCamera'];
    const toRemove: THREE.Object3D[] = [];
    this.scene.traverse((child) => {
      if (!keep.includes(child.type) && child !== this.scene && child !== this.camera && child !== this.spark) {
        toRemove.push(child);
      }
    });
    toRemove.forEach((child) => {
      this.scene!.remove(child);
      // 释放 GPU 资源
      if ((child as any).dispose) (child as any).dispose();
      if (child instanceof THREE.Mesh) {
        child.geometry?.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material?.dispose();
        }
      }
    });
  }

  unmount(): void {
    this.disposed = true;
    // ★★★ 2026-10-02 P0：先开「卸载宽限期」，再 dispose。
    //    Spark 内部在途链（_SplatWorker 在途 message / readbackDepth driveSort）会在
    //    dispose 之后**异步** reject（源码 spark.module.js:8930 / :14425），
    //    只有「距本次 dispose 在宽限期内」才可能被精准吞掉并留痕；
    //    宽限期外本守卫完全不 preventDefault，真实错误照常暴露，不扩大吞异常面。
    //
    // ★ 这里**刻意不设 `setTimeout(disarm, …)` 自动解除**：
    //   `unhandledrejection` 的派发时机由浏览器决定（要等当前 task 结束），
    //   `spark.dispose()` 本身又是异步的，SwiftShader 慢机上实测可拖到数秒之后
    //   （2026-10-02 探针：短窗口 1.5s/5s + 自动解除 ⇒ 噪音原样外泄）。
    //   让 60s 宽限期自然到期，既覆盖慢机抖动，又保证「从没 dispose 过 Spark 的会话」一个都不吞。
    armSparkTeardownGuard();

    this.stopLoop();

    this.clearScene();

    this.controls?.dispose();
    this.controls = null;

    this.pipeline?.dispose();
    this.pipeline = null;

    // ★ Spark 渲染器 dispose 会终止 worker，有两类可预期噪音（2026-09-29 实测）：
    //   1) 同步 throw（Worker terminate，_SplatWorker.dispose）——Promise.resolve()
    //      包不住求值阶段 throw，必须 try/catch；
    //   2) 异步 reject（No target，dispose 前已发起的 driveSort 竞态）——Spark 内部
    //      链路不可拦截，.catch 吞掉。两者均不影响功能，是卸载竞态噪音。
    if (this.spark) {
      const spark = this.spark;
      this.spark = null;
      try {
        Promise.resolve(spark.dispose()).catch((e: unknown) => {
          console.warn('[SparkEngineAdapter] spark.dispose 警告（已吞掉）:', e);
        });
      } catch (e) {
        console.warn('[SparkEngineAdapter] spark.dispose 同步警告（已吞掉）:', e);
      }
    }

    if (this.renderer) {
      if (this.renderer.domElement.parentElement === this.container) {
        this.container?.removeChild(this.renderer.domElement);
      }
      try {
        // ★★ 2026-10-01 P0：three.js 的 `renderer.dispose()` **不释放 WebGL 上下文**，
        //   必须显式 `forceContextLoss()`（走 WEBGL_lose_context）才会归还给浏览器。
        //   否则每切换一次模型/引擎就泄漏一个上下文，累积到浏览器上限（约 16）后
        //   控制台报 `Too many active WebGL contexts. Oldest context will be lost.`
        //   ⇒ 页面上正在用的 canvas 被丢弃 ⇒ **模型不再渲染、画面无变化**。
        //   实测现场：无痕窗口（无缓存、切换频繁）必现；这正是用户反馈
        //   「无痕浏览器没渲染模型没变化」的根因（与 SparkEngineAdapter.unmount 栈一致）。
        this.renderer.forceContextLoss?.();
      } catch (e) {
        console.warn('[SparkEngineAdapter] forceContextLoss 警告（已吞掉）:', e);
      }
      this.renderer.dispose();
      this.renderer = null;
    }

    this.scene = null;
    this.camera = null;
    this.container = null;
    this._isReady = false;

    // 留痕：本轮卸载到底吞掉了几类预期噪音（静默吞异常是本项目红线，这里必须可见）
    setTimeout(() => {
      const st = readSparkTeardownStats();
      if (st.swallowed > 0) {
        console.warn(
          `[SparkEngineAdapter] 本轮卸载共吞掉 ${st.swallowed} 条 Spark 内部竞态噪音`
          + `（${st.recent.join(' / ')}，均为 dispose 期必然的 in-flight reject，非应用缺陷）`,
        );
      }
    }, 600);
  }
}
