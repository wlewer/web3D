/**
 * PlaycanvasViewer - PlayCanvas 官方 3DGS 查看器组件
 *
 * 基于 supersplat-viewer v1.26.0 的 iframe 嵌入
 * 支持 WebGPU/WebGL2 双渲染、后处理、碰撞检测、XR
 *
 * @version 2.0.0
 */
import { useEffect, useRef, useCallback, forwardRef, useImperativeHandle } from 'react';

const VIEWER_BASE = '/app/supersplat-viewer26/index.html';
const DEFAULT_SETTINGS = '/app/supersplat-viewer26/settings.json';

export interface PlaycanvasViewerProps {
  /** 模型文件 URL (.ply, .splat, .spz, meta.json) */
  modelUrl: string;
  /** 自定义 settings.json URL */
  settingsUrl?: string;
  /** 是否隐藏 UI（默认 false） */
  hideUI?: boolean;
  /** 是否暂停动画（默认 false） */
  pauseAnim?: boolean;
  /** 是否显示性能统计（默认 false） */
  showStats?: boolean;
  /** 强制 WebGL（默认 true，避免 WebGPU 兼容问题） */
  forceWebGL?: boolean;
  /** 初始相机模式 */
  cameraMode?: 'orbit' | 'fly' | 'walk';
  /** 天空盒 URL（可选） */
  skyboxUrl?: string;
  /** 碰撞数据 URL（可选，用于行走模式） */
  collisionUrl?: string;
  /** 额外样式 */
  className?: string;
  /** viewer 就绪回调 */
  onReady?: () => void;
}

export interface PlaycanvasViewerRef {
  /** 发送 postMessage 到 viewer */
  postMsg: (cmd: string) => void;
  /** 重新加载 */
  reload: () => void;
}

export const PlaycanvasViewer = forwardRef<PlaycanvasViewerRef, PlaycanvasViewerProps>(({
  modelUrl,
  settingsUrl,
  hideUI = false,
  pauseAnim = false,
  showStats = false,
  forceWebGL = true,
  cameraMode,
  skyboxUrl,
  collisionUrl,
  className = '',
  onReady,
}, ref) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const srcRef = useRef('');
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  // ★ 强制居中：发送 frame 命令
  const frame = useCallback(() => {
    try { iframeRef.current?.contentWindow?.postMessage('frame', '*'); } catch {}
  }, []);

  // postMessage 控制
  const postMsg = useCallback((cmd: string) => {
    try { iframeRef.current?.contentWindow?.postMessage(cmd, '*'); } catch {}
  }, []);

  useImperativeHandle(ref, () => ({
    postMsg,
    reload: () => {
      if (iframeRef.current && srcRef.current) {
        iframeRef.current.src = srcRef.current;
      }
    },
  }), [postMsg]);

  // 构建 viewer URL
  const viewerSrc = (() => {
    const p = new URLSearchParams();
    p.set('content', modelUrl);
    p.set('settings', settingsUrl || DEFAULT_SETTINGS);
    if (hideUI) p.set('noui', '1');
    if (pauseAnim) p.set('noanim', '1');
    if (showStats) p.set('ministats', '1');
    if (forceWebGL) p.set('webgl', '1');
    if (cameraMode) p.set('camera', cameraMode);
    if (skyboxUrl) p.set('skybox', skyboxUrl);
    if (collisionUrl) p.set('collision', collisionUrl);
    const url = `${VIEWER_BASE}?${p.toString()}`;
    srcRef.current = url;
    return url;
  })();

  // ★ 自动居中（三重保证：postMessage 监听 + 强制轮询 + 长延时兜底）
  useEffect(() => {
    let cancelled = false;
    const t = timersRef;

    // 1) 监听 viewer-loaded 消息，收到后发送重置+frame
    const handler = (event: MessageEvent) => {
      if (cancelled) return;
      if (event.data === 'viewer-loaded') {
        // viewer-loaded 在 GSplat 加载完成前发出，所以需要延迟重试
        [0, 500, 1500, 4000].forEach(d => {
          t.current.push(setTimeout(() => {
            if (!cancelled) frame();
          }, d));
        });
        onReady?.();
      }
    };
    window.addEventListener('message', handler);

    // 2) ★ 强制轮询 frame（viewer-loaded 可能被跳过）
    //    CameraManager 在 GSplat 完全加载后才创建并注册事件
    //    frame 必须到达 CameraManager 创建 + 模型 bounding box 就绪后才能生效
    //    本地加载约 200-500ms，大文件或慢网络可能需要 5-10s
    const FORCE_FRAMES = [600, 1200, 2500, 4000, 6000, 10000, 15000];
    FORCE_FRAMES.forEach(delay => {
      t.current.push(setTimeout(() => {
        if (!cancelled) frame();
      }, delay));
    });

    return () => {
      cancelled = true;
      window.removeEventListener('message', handler);
      t.current.forEach(tid => clearTimeout(tid));
      t.current = [];
    };
  }, [modelUrl, frame, onReady]);  // ★ modelUrl 变化时重置整个效果

  return (
    <div className={`playcanvas-viewer ${className}`} style={{ width: '100%', height: '100%', position: 'relative', background: '#000' }}>
      <iframe
        ref={iframeRef}
        src={viewerSrc}
        style={{ width: '100%', height: '100%', border: 'none', display: 'block' }}
        allow="xr-spatial-tracking; fullscreen"
      />
    </div>
  );
});

PlaycanvasViewer.displayName = 'PlaycanvasViewer';
export default PlaycanvasViewer;
