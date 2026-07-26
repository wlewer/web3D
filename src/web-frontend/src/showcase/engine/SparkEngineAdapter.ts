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
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SparkRenderer } from '@sparkjsdev/spark';
import { loadSplatModel } from './sparkLoader';
import { loadTraditionalModel, detectTraditionalFormat } from '../loaders/traditionalLoader';
import { createPostPipeline, shouldEnablePostProcessing } from './postProcessing';
import type { EngineAdapter, DeviceTier } from '../types/showcase';
import type { ModelTransformParams } from '../../types/render-config';

const LOD_BUDGETS: Record<DeviceTier, number> = {
  high: 6_000_000,
  medium: 3_000_000,
  low: 1_000_000,
};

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
  private currentModel: THREE.Object3D | null = null;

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
    });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    container.appendChild(this.renderer.domElement);

    // 场景
    this.scene = new THREE.Scene();

    // 相机
    this.camera = new THREE.PerspectiveCamera(50, w / h, 0.01, 1000);
    this.camera.position.set(0, 0, 5);

    // 控制器
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.5;
    this.controls.maxDistance = 50;

    // Spark 渲染器
    this.spark = new SparkRenderer({ renderer: this.renderer! });
    this.scene.add(this.spark);

    // 灯光系统
    const ambient = new THREE.AmbientLight(0xffffff, 0.6);
    this.scene.add(ambient);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
    dirLight.position.set(5, 10, 7);
    this.scene.add(dirLight);

    const hemiLight = new THREE.HemisphereLight(0x87ceeb, 0x444444, 0.3);
    this.scene.add(hemiLight);

    // 后处理
    const usePP = shouldEnablePostProcessing('medium');
    this.pipeline = createPostPipeline(this.renderer, this.scene, this.camera, usePP);

    this._isReady = true;

    // 启动渲染循环
    this.startLoop();
  }

  async loadModel(url: string, options?: { modelTransform?: ModelTransformParams; signal?: AbortSignal }): Promise<void> {
    if (!this.scene) throw new Error('SparkEngineAdapter 未 mount（scene=null）');

    // 清除旧模型
    this.clearScene();
    this.currentModel = null;

    const signal = options?.signal;
    const modelTransform = options?.modelTransform;

    // 检测格式：传统格式走 Three.js 加载器，3DGS 走 Spark
    const traditional = detectTraditionalFormat(url);

    try {
      if (traditional) {
        const gltfGroup = await loadTraditionalModel(url, signal);
        if (signal?.aborted || !this.scene) return;
        this.currentModel = gltfGroup;
        this.scene.add(gltfGroup);
        this.applyModelTransform(gltfGroup, modelTransform);
        if (this.camera) this.camera.position.set(2, 1.5, 3);
        if (this.controls) this.controls.target.set(0, 0, 0);
      } else {
        // 3DGS 格式走 Spark（捕捉 onProgress 错误）
        const result = await loadSplatModel(url, { signal });

        if (signal?.aborted || !this.scene) return;

        if (result.type === 'mesh' && result.mesh) {
          this.currentModel = result.mesh;
          this.scene.add(result.mesh);
          this.applyModelTransform(result.mesh, modelTransform);
        } else if (result.type === 'paged' && result.pagedHandle) {
          this.currentModel = result.pagedHandle.paged;
          this.scene.add(result.pagedHandle.paged);
          this.applyModelTransform(result.pagedHandle.paged, modelTransform);
        }
      }
    } catch (e) {
      console.warn(`[SparkEngineAdapter] loadModel 失败 (${url}):`, e);
      throw e;
    }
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
    const budget = LOD_BUDGETS[tier];
    if (this.pipeline) {
      const enabled = tier !== 'low';
      this.pipeline.enabled = enabled;
      if (enabled) {
        const strength = tier === 'high' ? 0.3 : 0.15;
        this.pipeline.setStrength(strength);
      }
    }
    // LoD 预算通过 SparkRenderer 设置
    if (this.spark && typeof (this.spark as SparkRenderer & { setLoDBudget?: (n: number) => void }).setLoDBudget === 'function') {
      (this.spark as unknown as { setLoDBudget: (n: number) => void }).setLoDBudget(budget);
    }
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

  // ★ 从海报截图时保存的相机参数恢复镜头
  restoreCamera(jsonParams: string): void {
    if (!this.camera || !this.controls) return;
    try {
      const cp = JSON.parse(jsonParams);
      // PlayCanvas 相机格式 → Three.js OrbitControls
      if (cp.p) this.camera.position.set(cp.p[0], cp.p[1], cp.p[2]);
      if (cp.f) this.camera.fov = cp.f;
      this.camera.updateProjectionMatrix();
      this.controls.target.set(0, 0, 0);
      this.controls.update();
    } catch (e) {
      console.warn('[Spark] restoreCamera failed:', e);
    }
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
    this.stopLoop();

    this.clearScene();

    this.controls?.dispose();
    this.controls = null;

    this.pipeline?.dispose();
    this.pipeline = null;

    this.spark?.dispose();
    this.spark = null;

    if (this.renderer) {
      if (this.renderer.domElement.parentElement === this.container) {
        this.container?.removeChild(this.renderer.domElement);
      }
      this.renderer.dispose();
      this.renderer = null;
    }

    this.scene = null;
    this.camera = null;
    this.container = null;
    this._isReady = false;
  }
}
