/**
 * PlaycanvasViewer - PlayCanvas 官方 3DGS 查看器组件
 *
 * 基于 supersplat-viewer v1.26.0 的 iframe 嵌入
 * 替代旧版 iframe 引用，使用最新官方构建产物
 *
 * @version 1.0.0
 */
import { useEffect, useRef, useCallback } from 'react';

const VIEWER_BASE = '/app/supersplat-viewer26/index.html';
const SETTINGS_URL = '/app/supersplat-viewer26/settings.json';

export interface PlaycanvasViewerProps {
  /** 模型文件 URL (.ply, .splat, .spz, meta.json) */
  modelUrl: string;
  /** 是否隐藏 UI（默认 false） */
  hideUI?: boolean;
  /** 是否暂停动画（默认 false） */
  pauseAnim?: boolean;
  /** 是否显示性能统计（默认 false） */
  showStats?: boolean;
  /** 强制 WebGL（默认 true，避免 WebGPU 黑屏） */
  forceWebGL?: boolean;
  /** 初始相机模式 */
  cameraMode?: 'orbit' | 'fly' | 'walk';
  /** 额外样式 */
  className?: string;
  /** viewer 就绪回调 */
  onReady?: () => void;
}

export function PlaycanvasViewer({
  modelUrl,
  hideUI = false,
  pauseAnim = false,
  showStats = false,
  forceWebGL = true,
  cameraMode,
  className = '',
  onReady,
}: PlaycanvasViewerProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const readyRef = useRef(false);

  // 构建 viewer URL
  const viewerSrc = (() => {
    const p = new URLSearchParams();
    p.set('content', modelUrl);
    p.set('settings', SETTINGS_URL);
    if (hideUI) p.set('noui', '1');
    if (pauseAnim) p.set('noanim', '1');
    if (showStats) p.set('ministats', '1');
    if (forceWebGL) p.set('webgl', '1');
    if (cameraMode) p.set('camera', cameraMode);
    return `${VIEWER_BASE}?${p.toString()}`;
  })();

  // postMessage 控制
  const postMsg = useCallback((cmd: string) => {
    try { iframeRef.current?.contentWindow?.postMessage(cmd, '*'); } catch {}
  }, []);

  // 自动居中
  useEffect(() => {
    const timeouts: ReturnType<typeof setTimeout>[] = [];
    let cancelled = false;

    const handler = (event: MessageEvent) => {
      if (cancelled) return;
      if (event.data === 'viewer-loaded' && !readyRef.current) {
        readyRef.current = true;
        [500, 1500, 3000].forEach(d => {
          timeouts.push(setTimeout(() => postMsg('frame'), d));
        });
        onReady?.();
      }
    };
    window.addEventListener('message', handler);

    return () => {
      cancelled = true;
      window.removeEventListener('message', handler);
      timeouts.forEach(t => clearTimeout(t));
    };
  }, [postMsg, onReady]);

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
}

export default PlaycanvasViewer;
