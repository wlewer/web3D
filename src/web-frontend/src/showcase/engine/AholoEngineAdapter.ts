/**
 * AholoEngineAdapter — Aholo Viewer 引擎适配器
 *
 * ⚠️ 实验性：Aholo API 复杂（无简单 loadSplat API），
 *    当前为基础 viewer 创建 + 降级显示。
 *    完整集成需研究 src/opensource/aholo-viewer 源码。
 *
 * 回退策略：Aholo mount 失败 → 自动退回 Spark
 */

import type { EngineAdapter, DeviceTier } from '../types/showcase';

// Aholo Viewer 最小接口类型（替代 any）
interface AholoApp {
  createViewer(id: string, container: HTMLElement, options?: Record<string, unknown>): AholoViewer;
}
interface AholoViewer {
  destroy?(): void;
}

export class AholoEngineAdapter implements EngineAdapter {
  private container: HTMLElement | null = null;
  private app: AholoApp | null = null;
  private viewer: AholoViewer | null = null;
  private disposed: boolean = false;
  private _fps: number = 0;
  private _isReady: boolean = false;
  private animFrameId: number = 0;
  private frameCount: number = 0;
  private lastFpsTime: number = 0;

  get fps(): number { return this._fps; }
  get isReady(): boolean { return this._isReady; }

  async mount(container: HTMLElement): Promise<void> {
    if (this.viewer) throw new Error('AholoEngineAdapter 已 mount');

    this.container = container;

    try {
      // 动态导入 Aholo（按需加载，不影响首屏）
      const { Application } = await import('@manycore/aholo-viewer');
      const app = Application.getInstance();
      this.app = app;

      const viewer = app.createViewer('showcase-aholo', container, {
        antialiasing: true,
        alpha: false,
      });
      this.viewer = viewer;
      this._isReady = true;

      // 渲染循环
      this.startLoop();
    } catch (e) {
      console.warn('[AholoEngineAdapter] Aholo 初始化失败，将退回 Spark:', e);
      throw e;
    }
  }

  async loadModel(url: string, signal?: AbortSignal): Promise<void> {
    // ⚠️ Aholo Viewer 未暴露简单 loadSplat(url) API
    // 需要研究 Scene3D + ResourceManager + Splat 类集成
    // 当前抛出明确错误以触发引擎回退降级
    throw new Error('[AholoEngineAdapter] loadModel 尚未实现（需集成 Aholo 源码），请使用 Spark/Threepipe 引擎');
  }

  setPerformanceTier(tier: DeviceTier): void {
    // Aholo 配置通过 EngineInitializeConfig 设置
  }

  startLoop(): void {
    const loop = () => {
      if (this.disposed) return;
      this.animFrameId = requestAnimationFrame(loop);

      // Aholo 自动渲染，不需要主动 render 调用

      // FPS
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

  resize(w: number, h: number): void {
    // Aholo Viewer 自动处理 resize
  }

  unmount(): void {
    this.disposed = true;
    this.stopLoop();

    try {
      if (this.viewer) {
        (this.viewer as any).destroy?.();
      }
    } catch { /* ignore */ }

    this.viewer = null;
    this.app = null;
    this.container = null;
    this._isReady = false;
  }
}
