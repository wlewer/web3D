/**
 * IframeEngineAdapter — 封装 iframe viewer 的引擎适配器
 *
 * 特点：
 * - 接收 viewerHtml 路径（如 '/app/supersplat-viewer26/index.html'）
 * - 在 mount() 时创建 iframe 并添加到 container
 * - 通过 postMessage 与 iframe 通信（mode:orbit, frame, save-camera 等）
 * - 在 loadModel() 时通过 postMessage 发送新模型 URL
 * - 支持 iframe 内 viewer 的加载状态监听
 */

import type { EngineAdapter, DeviceTier } from '../types/showcase';
import type { ModelTransformParams } from '../../types/render-config';
import { IframeProgressiveOverlay } from './iframeProgressiveOverlay';
import { SplatFileType } from '@sparkjsdev/spark';

// postMessage 消息类型
interface ViewerMessage {
  type: string;
  content?: string | object;
  value?: unknown;
  /** 额外负载（如 modelTransform） */
  payload?: Record<string, any>;
}

// iframe 加载状态回调
type LoadCallback = (loaded: boolean) => void;

export class IframeEngineAdapter implements EngineAdapter {
  private viewerHtml: string;
  private iframe: HTMLIFrameElement | null = null;
  private container: HTMLElement | null = null;
  private _fps: number = 0;
  private _isReady: boolean = false;
  private loadCallbacks: Set<LoadCallback> = new Set();
  private iframeLoadTimeout: ReturnType<typeof setTimeout> | null = null;

  // ★ 四层颗粒点云预览层（iframe 引擎零侵入，复用 Spark 同内核；仅 .ply/.splat 启用）
  private overlay: IframeProgressiveOverlay | null = null;

  // iframe Ready 状态
  private iframeReady: boolean = false;
  // 消息处理函数
  private messageHandler: ((event: MessageEvent) => void) | null = null;
  // captureFrame 相关（防止内存泄漏）
  private activeCaptureTimeout: ReturnType<typeof setTimeout> | null = null;
  private activeCaptureHandler: ((event: MessageEvent) => void) | null = null;

  // ★ auto-fit（frame）相关：模型加载完成后自动居中到视口，对齐 PC 后台预览效果
  private frameAttempts = 0;
  private frameTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private readonly FRAME_DELAYS = [500, 1500, 3000, 5000, 8000];

  get fps(): number { return this._fps; }
  get isReady(): boolean { return this._isReady; }

  constructor(viewerHtml: string) {
    this.viewerHtml = viewerHtml;
  }

  async mount(container: HTMLElement): Promise<void> {
    if (this.iframe) throw new Error('IframeEngineAdapter 已 mount');

    this.container = container;
    this.iframeReady = false;
    this._isReady = false;

    // 创建 iframe
    this.iframe = document.createElement('iframe');
    this.iframe.style.width = '100%';
    this.iframe.style.height = '100%';
    this.iframe.style.border = 'none';
    this.iframe.style.display = 'block';
    this.iframe.setAttribute('allow', 'fullscreen; xr-spatial-tracking');
    this.iframe.setAttribute('allowfullscreen', '');

    // 设置 sandbox（允许脚本和表单，但限制其他权限）
    this.iframe.setAttribute(
      'sandbox',
      'allow-scripts allow-same-origin allow-forms allow-popups allow-modals'
    );

    // 设置 referrer 策略
    this.iframe.setAttribute('referrerpolicy', 'no-referrer');

    // 监听加载状态
    this.iframe.onload = () => {
      this.iframeReady = true;
      this._isReady = true;
      this.loadCallbacks.forEach((cb) => cb(true));

      // 清除超时
      if (this.iframeLoadTimeout) {
        clearTimeout(this.iframeLoadTimeout);
        this.iframeLoadTimeout = null;
      }
    };

    this.iframe.onerror = () => {
      console.error('[IframeEngineAdapter] iframe 加载失败');
      this.loadCallbacks.forEach((cb) => cb(false));
    };

    // 添加到容器
    container.appendChild(this.iframe);

    // 设置超时
    this.iframeLoadTimeout = setTimeout(() => {
      if (!this.iframeReady) {
        console.warn('[IframeEngineAdapter] iframe 加载超时');
        this._isReady = true; // 仍标记为就绪，允许后续操作
      }
    }, 30000); // 30秒超时

    // 监听 iframe 消息
    this.setupMessageHandler();

    // 加载 viewer HTML
    this.iframe.src = this.viewerHtml;
  }

  private setupMessageHandler(): void {
    this.messageHandler = (event: MessageEvent) => {
      // 验证来源
      if (this.iframe && event.source !== this.iframe.contentWindow) {
        return;
      }

      // ★ 字符串协议（viewer26 原生）：加载完成后自动 frame 居中模型
      //   与 PC 后台 ModelPreviewModal 行为一致，解决 SPZ 在窄画布下缩在角落的问题
      if (event.data === 'viewer-loaded' || event.data === 'viewer:first-frame') {
        this.iframeReady = true;
        this._isReady = true;
        this.loadCallbacks.forEach((cb) => cb(true));
        // ★ 交棒：viewer26 首帧到达 → 交叉淡出粒子预览层，露出引擎真实渲染
        this.overlay?.revealToIframe();
        this.autoFrame();
        return;
      }

      const msg = event.data as ViewerMessage;
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'viewer:ready':
          this.iframeReady = true;
          this._isReady = true;
          break;

        case 'viewer:loading':
          // 加载中
          break;

        case 'viewer:loaded':
          this._isReady = true;
          this.loadCallbacks.forEach((cb) => cb(true));
          this.autoFrame();
          break;

        case 'viewer:first-frame':
          // ★ 交棒：viewer26 首帧到达 → 交叉淡出粒子预览层
          this.overlay?.revealToIframe();
          this.autoFrame();
          break;

        case 'viewer:error':
          console.error('[IframeEngineAdapter] Viewer 错误:', msg.content);
          break;

        case 'viewer:fps':
          this._fps = Number(msg.value) || 0;
          break;

        case 'viewer:camera':
          // 相机状态更新
          break;

        default:
          break;
      }
    };

    window.addEventListener('message', this.messageHandler);
  }

  async loadModel(url: string, options?: { modelTransform?: ModelTransformParams; signal?: AbortSignal; onStage?: (msg: string) => void }): Promise<void> {
    const signal = options?.signal;
    const modelTransform = options?.modelTransform;
    const onStage = options?.onStage;
    if (!this.iframe) {
      throw new Error('IframeEngineAdapter 未 mount');
    }

    // ★ 四层颗粒点云预览（与 Spark 同内核，对 viewer26 引擎零侵入）：
    //   仅对 .ply/.splat 高斯族启用；流式（sog/octree/meta.json）交给 viewer26 原生流式 + poster 渐变。
    //   overlay 内核会先于 iframe 首帧给出剪影，等 viewer26 首帧到达再交叉淡出交棒。
    const isGaussianPreview = /\.(ply|splat)(?:$|\?)/i.test(url);
    if (isGaussianPreview && this.container) {
      // ★ 每次加载新起一个 overlay：旧实例立即释放（切模型不残留旧粒子/WebGL 上下文），
      //   且规避「首帧交棒后 overlay 自毁、复用死实例无预览」的问题
      this.overlay?.dispose();
      this.overlay = new IframeProgressiveOverlay();
      this.overlay.mount(this.container);
      // .splat 必须显式 fileType（同 Spark 内核兜底推断规则），.ply 留空让内核自识别
      const fileType = /\.splat$/i.test(url) ? (SplatFileType.SPLAT as never) : undefined;
      void this.overlay.run(url, { modelTransform, signal, fileType, onStage });
    }

    // 监听 abort：发送取消消息到 iframe
    if (signal) {
      const sendAbort = () => {
        this.postMessage({ type: 'viewer:abort' });
        console.log('[IframeEngineAdapter] 模型加载被取消');
      };
      if (signal.aborted) {
        sendAbort();
        return;
      }
      signal.addEventListener('abort', sendAbort, { once: true });
    }

    // 通过设置 iframe src 的 content 参数加载模型（viewer26 从 URL 读取模型路径）
    // 同时保留 postMessage 作为扩展接口（如 future 的 modelTransform、取消加载等）
    const separator = this.viewerHtml.includes('?') ? '&' : '?';
    this.iframe.src = `${this.viewerHtml}${separator}content=${encodeURIComponent(url)}`;

    // 通过 postMessage 发送模型 URL 及可选变换（iframe 内部可解析）
    this.postMessage({
      type: 'viewer:load',
      content: url,
      payload: modelTransform ? { modelTransform } : undefined,
    });
  }

  /**
   * 发送消息到 iframe（使用同源 origin，非通配符）
   */
  private postMessage(msg: ViewerMessage): void {
    if (!this.iframe?.contentWindow) {
      console.warn('[IframeEngineAdapter] iframe 未就绪，无法发送消息');
      return;
    }

    try {
      // 使用同源 origin，避免 '*' 通配符安全风险
      this.iframe.contentWindow.postMessage(msg, window.location.origin);
    } catch (e) {
      console.error('[IframeEngineAdapter] postMessage 失败:', e);
    }
  }

  /**
   * 设置相机模式
   */
  setCameraMode(mode: 'orbit' | 'fly' | 'panoramic' | 'closeup'): void {
    this.postMessage({
      type: 'viewer:mode',
      content: mode,
    });
  }

  /**
   * ★ 模型加载完成后自动居中（frame 命令）
   *   递增延迟重试 5 次，确保不同大小/流式加载的模型都能精确框选到视口中心。
   *   对齐 PC 后台 ModelPreviewModal 的 sendFrame 逻辑。
   */
  private autoFrame(): void {
    this.frameAttempts = 0;
    if (this.frameTimeoutId) {
      clearTimeout(this.frameTimeoutId);
      this.frameTimeoutId = null;
    }
    const send = () => {
      this.frameAttempts++;
      try {
        this.iframe?.contentWindow?.postMessage('frame', '*');
      } catch (e) {
        console.warn('[IframeEngineAdapter] autoFrame postMessage 失败:', e);
      }
      if (this.frameAttempts < this.FRAME_DELAYS.length) {
        this.frameTimeoutId = setTimeout(send, this.FRAME_DELAYS[this.frameAttempts - 1]);
      }
    };
    send();
  }

  /**
   * 截取当前帧（带清理防护）
   */
  captureFrame(): Promise<string | null> {
    // 清理上一次未完成的 capture（如果有）
    this.cleanupCapture();

    return new Promise((resolve) => {
      this.activeCaptureHandler = (event: MessageEvent) => {
        const msg = event.data as ViewerMessage;
        if (msg?.type === 'viewer:frame') {
          this.cleanupCapture();
          resolve(msg.content as string || null);
        }
      };

      window.addEventListener('message', this.activeCaptureHandler);
      this.postMessage({ type: 'viewer:frame' });

      // 超时保护
      this.activeCaptureTimeout = setTimeout(() => {
        this.cleanupCapture();
        resolve(null);
      }, 5000);
    });
  }

  private cleanupCapture(): void {
    if (this.activeCaptureHandler) {
      window.removeEventListener('message', this.activeCaptureHandler);
      this.activeCaptureHandler = null;
    }
    if (this.activeCaptureTimeout) {
      clearTimeout(this.activeCaptureTimeout);
      this.activeCaptureTimeout = null;
    }
  }

  /**
   * 保存相机状态
   */
  saveCamera(): void {
    this.postMessage({ type: 'viewer:save-camera' });
  }

  /**
   * 加载相机状态
   */
  loadCamera(state: object): void {
    this.postMessage({
      type: 'viewer:load-camera',
      content: state,
    });
  }

  /**
   * 注册加载状态回调
   */
  onLoad(callback: LoadCallback): () => void {
    this.loadCallbacks.add(callback);
    return () => this.loadCallbacks.delete(callback);
  }

  setPerformanceTier(tier: DeviceTier): void {
    // 通知 iframe 调整性能
    this.postMessage({
      type: 'viewer:performance',
      content: tier,
    });
  }

  startLoop(): void {
    // iframe 内部自己管理渲染循环
    // 只需要定期获取 FPS
    this.startFpsPolling();
  }

  private fpsIntervalId: ReturnType<typeof setInterval> | null = null;

  private startFpsPolling(): void {
    if (this.fpsIntervalId) return;

    this.fpsIntervalId = setInterval(() => {
      if (!this.iframe || !this.iframeReady) return;

      this.postMessage({ type: 'viewer:fps' });
    }, 1000);
  }

  stopLoop(): void {
    if (this.fpsIntervalId) {
      clearInterval(this.fpsIntervalId);
      this.fpsIntervalId = null;
    }
  }

  resize(w: number, h: number): void {
    // iframe 会自动适应容器大小
    // 如果需要通知 iframe 调整，可以发送消息
    if (this.iframeReady) {
      this.postMessage({
        type: 'viewer:resize',
        content: { width: w, height: h },
      });
    }
    // ★ 预览层同步尺寸（粒子与引擎同画布，避免错位）
    this.overlay?.resize(w, h);
  }

  unmount(): void {
    this.stopLoop();
    this.cleanupCapture();

    // ★ 释放四层预览层（WebGL 上下文 + 粒子骨架）
    this.overlay?.dispose();
    this.overlay = null;

    // 清理 auto-frame 重试定时器
    if (this.frameTimeoutId) {
      clearTimeout(this.frameTimeoutId);
      this.frameTimeoutId = null;
    }

    // 移除消息监听
    if (this.messageHandler) {
      window.removeEventListener('message', this.messageHandler);
      this.messageHandler = null;
    }

    // 清除超时
    if (this.iframeLoadTimeout) {
      clearTimeout(this.iframeLoadTimeout);
      this.iframeLoadTimeout = null;
    }

    // 移除 iframe
    if (this.iframe && this.iframe.parentElement === this.container) {
      this.container?.removeChild(this.iframe);
    }
    this.iframe = null;
    this.container = null;
    this.loadCallbacks.clear();
    this._isReady = false;
    this.iframeReady = false;
  }
}
