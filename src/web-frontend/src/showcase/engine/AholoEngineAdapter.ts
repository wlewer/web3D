/**
 * Aholo Viewer 引擎适配器
 * 
 * 基于群核科技 @manycore/aholo-viewer v1.5.1
 * 核心能力：10亿+ splats、chunk-LOD、渲染速度是 Spark 的 2-3 倍
 * 
 * 支持格式：.ply, .spz, .splat, .ksplat, .sog, .lcc (LoD JSON)
 */
import type { EngineAdapter, EngineInitConfig, ModelSource, EngineStatus } from '../types/showcase';

interface SplatFileTypeValue {
  id: string;
  label: string;
}

// ─── Orbit Controls (built-in — CameraControl not exported from npm) ───
interface OrbitState {
  isDragging: boolean;
  isPanning: boolean;
  lastX: number;
  lastY: number;
  spherical: { theta: number; phi: number; radius: number };
  target: [number, number, number];
  minRadius: number;
  maxRadius: number;
  rotateSpeed: number;
  panSpeed: number;
  zoomSpeed: number;
  damping: number;
}

export class AholoEngineAdapter implements EngineAdapter {
  readonly id = 'aholo';
  readonly name = 'Aholo Viewer';
  readonly version = '1.5.1';
  readonly supportedFormats = ['.ply', '.spz', '.splat', '.ksplat', '.sog', '.lcc'];

  private viewer: any = null;
  private scene: any = null;
  private camera: any = null;
  private container: HTMLDivElement | null = null;
  private orbit: OrbitState | null = null;
  private animFrameId: number | null = null;
  private disposed = false;
  private statusCallback: ((status: EngineStatus) => void) | null = null;
  private progressCallback: ((pct: number) => void) | null = null;

  async initialize(container: HTMLDivElement, config?: EngineInitConfig): Promise<void> {
    this.container = container;
    this.statusCallback?.({
      engine: this.id,
      state: 'loading',
      message: '初始化 Aholo Viewer...',
    });

    try {
      const { createViewer, Scene3D, PerspectiveCamera } = await import('@manycore/aholo-viewer');

      // 创建 Viewer
      this.viewer = createViewer(
        `web3d-aholo-${Date.now()}`,
        container,
        { antialiasing: config?.antialias ?? true, alpha: true },
      );

      // 创建场景和相机
      this.scene = new Scene3D();
      this.camera = new PerspectiveCamera(
        config?.camera?.fov ?? 55,
        container.clientWidth / (container.clientHeight || 1),
        config?.camera?.near ?? 0.01,
        config?.camera?.far ?? 2000,
      );

      // 初始相机位置
      if (config?.camera?.position) {
        this.camera.position.set(
          config.camera.position[0],
          config.camera.position[1],
          config.camera.position[2],
        );
      }

      this.viewer.setScene(this.scene);
      this.viewer.setCamera(this.camera);

      // 启动轨道控制
      this.setupOrbitControls(container);

      // 渲染循环
      this.startRenderLoop();

      this.statusCallback?.({
        engine: this.id,
        state: 'ready',
        message: 'Aholo Viewer 就绪',
      });
    } catch (error: any) {
      this.statusCallback?.({
        engine: this.id,
        state: 'error',
        message: `初始化失败: ${error.message}`,
      });
      throw error;
    }
  }

  async loadModel(source: ModelSource): Promise<void> {
    if (!this.viewer || !this.scene || this.disposed) {
      throw new Error('Aholo 引擎未初始化');
    }

    this.statusCallback?.({
      engine: this.id,
      state: 'loading',
      message: `正在加载模型: ${source.name || source.url}`,
    });
    this.progressCallback?.(0);

    try {
      const { SplatLoader, SplatUtils, Matrix4 } = await import('@manycore/aholo-viewer');

      // Step 1: 探测文件类型（取前 16 字节探测）
      const probe = await this.fetchProbe(source.url);
      const fileType = SplatLoader.detectSplatFileType(source.name || source.url, probe);

      if (!fileType) {
        // 回退：根据扩展名推断
        throw new Error(
          `无法识别的文件格式: ${source.name || source.url}。支持的格式: ${this.supportedFormats.join(', ')}`,
        );
      }

      console.log(`[Aholo] 检测到文件类型: ${fileType.label || fileType.id}`, fileType);

      // Step 2: 解析 splat 数据
      this.progressCallback?.(10);
      // parseSplatData 内部会 fetch URL
      const splatData = await SplatLoader.parseSplatData(fileType, source.url, undefined, {
        maxShDegree: 3,
        maxTextureSize: 8192,
      });

      this.progressCallback?.(60);

      // Step 3: 创建 splat 对象
      const splat = await SplatUtils.createSplat(splatData);

      this.progressCallback?.(85);

      // Step 4: 配置 splat 并添加到场景
      splat.autoFreeResourceOnGpuPacked = true;
      this.scene.add(splat);

      // 自动调整相机以适配模型
      this.fitCameraToSplat(splatData);

      this.progressCallback?.(100);

      this.statusCallback?.({
        engine: this.id,
        state: 'ready',
        message: `模型加载完成: ${source.name || source.url}`,
        stats: {
          splatCount: splatData?.splatCount ?? splatData?.pointCount ?? 0,
        },
      });
    } catch (error: any) {
      this.statusCallback?.({
        engine: this.id,
        state: 'error',
        message: `加载失败: ${error.message}`,
      });
      throw error;
    }
  }

  async loadModelFromFile(file: File): Promise<void> {
    if (!this.viewer || !this.scene || this.disposed) {
      throw new Error('Aholo 引擎未初始化');
    }

    this.statusCallback?.({
      engine: this.id,
      state: 'loading',
      message: `正在加载文件: ${file.name}`,
    });

    try {
      const { SplatLoader, SplatUtils } = await import('@manycore/aholo-viewer');

      // 探测文件类型
      const probeBytes = await file.slice(0, 16).arrayBuffer();
      const probe = new Uint8Array(probeBytes);
      const fileType = SplatLoader.detectSplatFileType(file.name, probe);

      if (!fileType) {
        throw new Error(`无法识别的文件格式: ${file.name}`);
      }

      // 直接传递 File 对象给 parseSplatData（支持 File API）
      const splatData = await SplatLoader.parseSplatData(fileType, file, undefined, {
        maxShDegree: 3,
        maxTextureSize: 8192,
      });

      this.progressCallback?.(60);

      const splat = await SplatUtils.createSplat(splatData);
      splat.autoFreeResourceOnGpuPacked = true;
      this.scene.add(splat);

      this.fitCameraToSplat(splatData);

      this.progressCallback?.(100);

      this.statusCallback?.({
        engine: this.id,
        state: 'ready',
        message: `文件加载完成: ${file.name}`,
      });
    } catch (error: any) {
      this.statusCallback?.({
        engine: this.id,
        state: 'error',
        message: `文件加载失败: ${error.message}`,
      });
      throw error;
    }
  }

  unloadModel(): void {
    if (!this.scene) return;
    // 移除所有子对象（保留根场景）
    while (this.scene.children?.length > 0) {
      this.scene.remove(this.scene.children[0]);
    }
    this.statusCallback?.({
      engine: this.id,
      state: 'ready',
      message: '模型已卸载',
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    this.removeOrbitListeners();
    this.viewer?.dispose?.();
    this.viewer = null;
    this.scene = null;
    this.camera = null;
    this.container = null;
    this.orbit = null;
  }

  onStatus(callback: (status: EngineStatus) => void): void {
    this.statusCallback = callback;
  }

  onProgress(callback: (pct: number) => void): void {
    this.progressCallback = callback;
  }

  getCanvas(): HTMLCanvasElement | null {
    return this.container?.querySelector('canvas') || null;
  }

  takeSnapshot(): string | null {
    const canvas = this.getCanvas();
    return canvas?.toDataURL('image/png') || null;
  }

  // ─── Camera Controls ───

  resetCamera(): void {
    if (!this.camera || !this.container) return;
    this.camera.position.set(0, 1.5, 5);
    if (this.orbit) {
      this.orbit.spherical = { theta: 0, phi: Math.PI / 4, radius: 5 };
      this.orbit.target = [0, 0, 0];
    }
    this.requestRender();
  }

  // ─── Private Methods ───

  private async fetchProbe(url: string): Promise<Uint8Array> {
    try {
      const res = await fetch(url, {
        headers: { Range: 'bytes=0-15' },
      });
      if (res.ok) {
        const buffer = await res.arrayBuffer();
        return new Uint8Array(buffer);
      }
    } catch {
      // Range 请求失败则取完整响应前 16 字节
    }
    const res = await fetch(url);
    const buffer = await res.arrayBuffer();
    return new Uint8Array(buffer.slice(0, 16));
  }

  private setupOrbitControls(container: HTMLElement): void {
    this.orbit = {
      isDragging: false,
      isPanning: false,
      lastX: 0,
      lastY: 0,
      spherical: { theta: 0, phi: Math.PI / 4, radius: 5 },
      target: [0, 0, 0],
      minRadius: 0.1,
      maxRadius: 100,
      rotateSpeed: 0.005,
      panSpeed: 0.01,
      zoomSpeed: 0.1,
      damping: 0.1,
    };

    const onMouseDown = (e: MouseEvent) => {
      this.orbit!.isDragging = e.button === 0 && !e.ctrlKey && !e.metaKey;
      this.orbit!.isPanning = e.button === 1 || (e.button === 0 && (e.ctrlKey || e.metaKey));
      this.orbit!.lastX = e.clientX;
      this.orbit!.lastY = e.clientY;
      container.style.cursor = this.orbit!.isPanning ? 'move' : 'grab';
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!this.orbit || (!this.orbit.isDragging && !this.orbit.isPanning)) return;

      const dx = e.clientX - this.orbit.lastX;
      const dy = e.clientY - this.orbit.lastY;
      this.orbit.lastX = e.clientX;
      this.orbit.lastY = e.clientY;

      if (this.orbit.isDragging) {
        // Orbit Rotation
        this.orbit.spherical.theta -= dx * this.orbit.rotateSpeed;
        this.orbit.spherical.phi -= dy * this.orbit.rotateSpeed;
        // Clamp phi (elevation)
        this.orbit.spherical.phi = Math.max(0.01, Math.min(Math.PI - 0.01, this.orbit.spherical.phi));
      }

      if (this.orbit.isPanning) {
        // Pan
        this.orbit.target[0] -= dx * this.orbit.panSpeed;
        this.orbit.target[1] += dy * this.orbit.panSpeed;
      }

      this.updateCameraFromOrbit();
      this.requestRender();
    };

    const onMouseUp = () => {
      if (this.orbit) {
        this.orbit.isDragging = false;
        this.orbit.isPanning = false;
      }
      container.style.cursor = 'grab';
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!this.orbit) return;
      const delta = e.deltaY > 0 ? 1.1 : 0.9;
      this.orbit.spherical.radius *= delta;
      this.orbit.spherical.radius = Math.max(
        this.orbit.minRadius,
        Math.min(this.orbit.maxRadius, this.orbit.spherical.radius),
      );
      this.updateCameraFromOrbit();
      this.requestRender();
    };

    // Touch support
    let touchStartDistance = 0;
    let touchStartSpherical = { theta: 0, phi: 0 };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        this.orbit!.isDragging = true;
        this.orbit!.lastX = e.touches[0].clientX;
        this.orbit!.lastY = e.touches[0].clientY;
      } else if (e.touches.length === 2) {
        this.orbit!.isDragging = false;
        touchStartDistance = this.getPinchDistance(e);
        touchStartSpherical = { ...this.orbit!.spherical };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!this.orbit) return;
      if (e.touches.length === 1 && this.orbit.isDragging) {
        const dx = e.touches[0].clientX - this.orbit.lastX;
        const dy = e.touches[0].clientY - this.orbit.lastY;
        this.orbit.lastX = e.touches[0].clientX;
        this.orbit.lastY = e.touches[0].clientY;
        this.orbit.spherical.theta -= dx * this.orbit.rotateSpeed;
        this.orbit.spherical.phi -= dy * this.orbit.rotateSpeed;
        this.orbit.spherical.phi = Math.max(0.01, Math.min(Math.PI - 0.01, this.orbit.spherical.phi));
        this.updateCameraFromOrbit();
        this.requestRender();
      } else if (e.touches.length === 2) {
        const dist = this.getPinchDistance(e);
        if (touchStartDistance > 0) {
          this.orbit.spherical.radius = touchStartSpherical.radius * (touchStartDistance / dist);
          this.orbit.spherical.radius = Math.max(
            this.orbit.minRadius,
            Math.min(this.orbit.maxRadius, this.orbit.spherical.radius),
          );
          this.updateCameraFromOrbit();
          this.requestRender();
        }
      }
    };

    const onTouchEnd = () => {
      if (this.orbit) this.orbit.isDragging = false;
    };

    container.addEventListener('mousedown', onMouseDown);
    container.addEventListener('mousemove', onMouseMove);
    container.addEventListener('mouseup', onMouseUp);
    container.addEventListener('mouseleave', onMouseUp);
    container.addEventListener('wheel', onWheel, { passive: false });
    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: true });
    container.addEventListener('touchend', onTouchEnd);
    container.style.cursor = 'grab';

    // Store for cleanup
    this._orbitListeners = { onMouseDown, onMouseMove, onMouseUp, onWheel, onTouchStart, onTouchMove, onTouchEnd };
  }

  private _orbitListeners: Record<string, EventListener> = {};

  private removeOrbitListeners(): void {
    if (!this.container) return;
    const c = this.container;
    const l = this._orbitListeners;
    c.removeEventListener('mousedown', l.onMouseDown);
    c.removeEventListener('mousemove', l.onMouseMove);
    c.removeEventListener('mouseup', l.onMouseUp);
    c.removeEventListener('mouseleave', l.onMouseUp);
    c.removeEventListener('wheel', l.onWheel);
    c.removeEventListener('touchstart', l.onTouchStart);
    c.removeEventListener('touchmove', l.onTouchMove);
    c.removeEventListener('touchend', l.onTouchEnd);
  }

  private updateCameraFromOrbit(): void {
    if (!this.orbit || !this.camera) return;
    const { spherical, target } = this.orbit;
    const sinPhi = Math.sin(spherical.phi);
    const x = spherical.radius * sinPhi * Math.sin(spherical.theta);
    const y = spherical.radius * Math.cos(spherical.phi);
    const z = spherical.radius * sinPhi * Math.cos(spherical.theta);
    this.camera.position.set(target[0] + x, target[1] + y, target[2] + z);
    this.camera.lookAt(target[0], target[1], target[2]);
  }

  private fitCameraToSplat(splatData: any): void {
    // 尝试从数据中提取包围盒信息
    if (!this.camera || !this.orbit) return;

    // 计算包围盒中心作为目标点
    let cx = 0, cy = 0, cz = 0;
    let maxExtent = 5;

    if (splatData?.boundingBox) {
      const bb = splatData.boundingBox;
      cx = (bb.min[0] + bb.max[0]) / 2;
      cy = (bb.min[1] + bb.max[1]) / 2;
      cz = (bb.min[2] + bb.max[2]) / 2;
      maxExtent = Math.max(
        bb.max[0] - bb.min[0],
        bb.max[1] - bb.min[1],
        bb.max[2] - bb.min[2],
      ) * 1.5;
    }

    this.orbit.target = [cx, cy, cz];
    this.orbit.spherical.radius = Math.max(0.5, maxExtent);
    this.orbit.spherical.phi = Math.PI / 4;
    this.orbit.spherical.theta = 0;
    this.updateCameraFromOrbit();
  }

  private getPinchDistance(e: TouchEvent): number {
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  private startRenderLoop(): void {
    const tick = () => {
      if (this.disposed) return;
      this.viewer?.requestRender();
      this.animFrameId = requestAnimationFrame(tick);
    };
    tick();
  }

  private requestRender(): void {
    this.viewer?.requestRender();
  }
}
