// 画廊页面组件 - 全屏 3D 卡片展示 + 左侧导航
// 使用 V3 组件 UniversalGaussianCardV3 + 后端 API 数据
import { useState, useEffect, useMemo, useCallback, useRef, createContext, useContext } from 'react';
import { createPortal } from 'react-dom';
import { UniversalGaussianCardV3 } from '../../components/3d/UniversalGaussianCardV3';
import type { Base3DViewerRef } from '../../components/3d/Base3DViewer';
import type { CameraConfig } from '../../components/3d/engines/CameraManager';
import { useTranslation } from '../../i18n';
import { 
  fetchPublicModels, 
  CATEGORY_LABELS, 
  formatFileSize,
  fetchGalleryLayouts,
  DEFAULT_LAYOUTS,
  type LayoutConfig
} from './gallery.api';
import type { GalleryModelItem } from './gallery.api';
import { toViewerProps } from '../../types/render-config';
import type { RenderConfig } from '../../types/render-config';
import './GalleryPage.css';

// 分类图标映射
const CATEGORY_ICONS: Record<string, string> = {
  character: '🧑',
  scene: '🌄',
  prop: '🛠️',
  vehicle: '🚗',
  box: '📦',
  animation: '🎬',
  nature: '🌿',
  animal: '🐾',
  architecture: '🏛️',
  food: '🍔',
  industry: '🏭',
  art: '🎨',
  other: '📂',
};


// ====== 镜头参数解析：把数据库 camera_params(JSON 字符串)安全地还原为 CameraConfig ======
const parseCameraConfig = (raw?: string | null): CameraConfig | null => {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (
      Array.isArray(obj?.position) && obj.position.length === 3 &&
      Array.isArray(obj?.target) && obj.target.length === 3 &&
      typeof obj?.zoom === 'number'
    ) {
      return obj as CameraConfig;
    }
  } catch { /* 解析失败则视为无保存镜头 */ }
  return null;
};

// ====== 3D 加载状态缓存：网格悬停加载后，弹框打开直接用缓存，不再走加载流程 ======
type StreamPhase = 'idle' | 'connecting' | 'rendering' | 'settling' | 'ready' | 'error';

interface StreamCacheEntry {
  phase: StreamPhase;
  progress: number;
}

interface StreamCacheValue {
  get: (modelId: string) => StreamCacheEntry | undefined;
  set: (modelId: string, entry: StreamCacheEntry) => void;
  hasReady: (modelId: string) => boolean;
  clear: (modelId: string) => void;
}

const StreamCacheContext = createContext<StreamCacheValue | null>(null);

function useStreamCache(): StreamCacheValue {
  const ctx = useContext(StreamCacheContext);
  // 无 provider 时返回 noop，保证 GalleryStreamCard 单独使用也能正常工作
  if (!ctx) {
    const noopCache = new Map<string, StreamCacheEntry>();
    return {
      get: (id) => noopCache.get(id),
      set: (id, e) => { noopCache.set(id, e); },
      hasReady: () => false,
      clear: (id) => { noopCache.delete(id); },
    };
  }
  return ctx;
}

const PHASE_ORDER: Record<StreamPhase, number> = {
  idle: 0, connecting: 1, rendering: 2, settling: 3, ready: 4, error: -1,
};


// ====== GalleryStreamCard: Supersplat Viewer iframe with postMessage auto-frame ======
const FRAME_DELAYS = [300, 800, 2000, 4000];

const VIEWER_BASE = '/app/supersplat-viewer26/index.html';

interface GalleryStreamCardProps {
  model: GalleryModelItem;
  autoPlay?: boolean;
  readOnly?: boolean; // ★ 弹框实例：只读缓存，不写回，避免覆盖网格已加载的状态
  onReady?: () => void; // ★ 真正 ready（镜头还原完成）后通知父组件
  onError?: (message?: string) => void; // ★ 加载失败通知父组件
}

/** 从模型 metadata_json 提取 modelTransform（数据库驱动的真实朝向）；
 *  支持 metadata_json 为对象或 JSON 字符串两种形式，缺失时返回 undefined。
 *  注意：数据库里 scale 可能是标量（如 1），而 viewer26 的 applyModelTransform
 *  用 fromArray 要求数组，这里统一归一化为 [x,y,z]，避免缩放被破坏导致模型消失。 */
function extractModelTransform(metadata: any): { position?: number[]; rotation?: number[]; scale?: number[] } | undefined {
  if (!metadata) return undefined;
  let m = metadata;
  if (typeof m === 'string') {
    try { m = JSON.parse(m); } catch { return undefined; }
  }
  const raw = m?.renderConfig?.modelTransform;
  if (!raw) return undefined;
  const result: { position?: number[]; rotation?: number[]; scale?: number[] } = {};
  if (raw.rotation) result.rotation = Array.isArray(raw.rotation) ? raw.rotation : [raw.rotation, 0, 0];
  if (raw.position) result.position = Array.isArray(raw.position) ? raw.position : [raw.position, 0, 0];
  if (raw.scale !== undefined && raw.scale !== null) {
    result.scale = Array.isArray(raw.scale) ? raw.scale : [raw.scale, raw.scale, raw.scale];
  }
  if (!result.rotation && !result.position && !result.scale) return undefined;
  return result;
}

/** 构建 viewer iframe URL：传 poster 即时占位 + camera 镜头位姿 + modelTransform 模型朝向 + budget 控制加载质量 */
function buildViewerSrc(
  streamUrl: string,
  thumbnailUrl?: string,
  cameraParams?: string,
  isModal = false,
  modelTransform?: { position?: number[]; rotation?: number[]; scale?: number[] },
) {
  const params = new URLSearchParams();
  params.set('content', streamUrl);
  params.set('noui', 'true');
  params.set('noanim', 'true');
  // ★ 强制 WebGL：viewer26 默认优先 WebGPU，但 WebGPU 的 gsplat 渲染路径在该模型上
  //    存在 Y 轴翻转（倒立）；后台预览页(StreamingTestPage)同样以 webgl=1 强制 WebGL
  //    才能正立。此处对齐后台，保证 Gallery 流式模型与后台视觉一致、正立显示。
  params.set('webgl', '1');

  // ★ 传海报图给 viewer，内部渲染背景，消除白屏等待
  if (thumbnailUrl) {
    params.set('poster', thumbnailUrl);
  }

  // ★ 传数据库保存的镜头位姿，viewer 初始化时自动还原视角
  // 注意：不要手动 encodeURIComponent，URLSearchParams.set 会自动编码一次，
  // 手动编码会导致 double-encode，viewer 端 JSON.parse 失败，镜头无法还原。
  if (cameraParams) {
    try {
      params.set('camera', cameraParams);
    } catch { /* 忽略非法 JSON */ }
  }

  // ★ 透传数据库里的模型朝向：让画廊按 models 表 metadata_json.modelTransform 正立，
  //    与 showcase 的 spark 引擎一致，而不再只依赖下方 webgl=1 的全局兜底（避免部分模型倒立）。
  if (modelTransform && (modelTransform.rotation || modelTransform.position || modelTransform.scale)) {
    params.set('modelTransform', JSON.stringify(modelTransform));
  }

  // 网格卡片低预算快速预览，弹框全质量
  if (!isModal) {
    params.set('budget', '1');
  }

  return `${VIEWER_BASE}?${params.toString()}`;
}

// ====== GalleryHoverCard: 鼠标悬停才加载3D，离开即销毁，避免多卡同时加载卡死 ======
interface GalleryHoverCardProps {
  model: GalleryModelItem;
  isZh: boolean;
  onDetail: (model: GalleryModelItem) => void;
  isPinned?: boolean;  // ★ 弹框打开时保持 viewer 存活，避免关闭弹框后重新加载
  isLoaded?: boolean;  // ★ 共享 viewer 已加载，可以揭海报
  onRegisterSlot?: (id: string, el: HTMLDivElement | null) => void; // ★ 注册共享 viewer 插槽
}

function GalleryHoverCard({ model, isZh, onDetail, isPinned = false, isLoaded = false, onRegisterSlot }: GalleryHoverCardProps) {
  const [hovering, setHovering] = useState(false);
  const unmountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streamCache = useStreamCache();
  const isStreaming = !!(model.has_streaming || model.stream_url);
  const modelKey = model.id || model.model_url || '';

  // ★ 流式模型：缓存已 ready 则保持 iframe 挂载，重新悬停直接显示，不再黑屏重载
  const wasStreamReady = isStreaming && streamCache.hasReady(modelKey);

  // ★ 非流式模型：始终挂载 3D + 海报覆盖 → isLoaded 后揭海报（避免相机闪现）
  // ★ 流式模型：hover/pinned/已就绪时挂载 3D
  const shouldShow3D = !isStreaming || isPinned || hovering || wasStreamReady;

  // 海报显示逻辑：
  // - 非流式：始终显示，isLoaded 后淡出
  // - 流式：hover 期间交给 GalleryStreamCard 内部海报；未 hover 且未 ready 显示；已 ready 未 hover 覆盖在 iframe 上
  const showPoster = isStreaming ? (!hovering && !wasStreamReady) : true;
  const isPosterOverlay = !isStreaming || wasStreamReady;
  // 弹框打开时该模型的 viewer 被移到弹框，网格插槽变空，此时显示海报占位
  const isPosterHidden = (!isStreaming && isLoaded && !isPinned) || (isStreaming && wasStreamReady && hovering);

  const handleMouseEnter = () => {
    if (unmountTimerRef.current) { clearTimeout(unmountTimerRef.current); unmountTimerRef.current = null; }
    setHovering(true);
  };

  const handleMouseLeave = () => {
    if (isPinned || !isStreaming) return; // ★ 弹框打开时/非流式模型不销毁
    unmountTimerRef.current = setTimeout(() => setHovering(false), 150);
  };

  // ★ 弹框关闭后恢复鼠标悬停逻辑
  useEffect(() => {
    if (!isPinned && !hovering && unmountTimerRef.current) {
      clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
  }, [isPinned]);

  useEffect(() => () => { if (unmountTimerRef.current) clearTimeout(unmountTimerRef.current); }, []);

  return (
    <div
      className="gallery-card-wrapper"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {/* 3D 容器：流式悬停加载，非流式始终装载（海报覆盖直到定位完成） */}
      {shouldShow3D && (
        <div className="gallery-card-3d" onClick={e => e.stopPropagation()}>
          {isStreaming ? <GalleryStreamCard model={model} autoPlay={true} /> : (
            // ★ 非流式模型使用共享 viewer 插槽，GalleryPage 通过 createPortal 把同一个实例注入这里或弹框
            <div
              ref={(el) => onRegisterSlot?.(model.id, el)}
              data-shared-viewer-slot={model.id}
              className="shared-viewer-slot"
            />
          )}
          <button
            className="gallery-card-detail-btn"
            onClick={(e) => { e.stopPropagation(); onDetail(model); }}
          >
            🔍 {isZh ? '查看详情' : 'Details'}
          </button>
        </div>
      )}
      {/* 海报层：非流式覆盖在 3D 上方直到 autoCenter 完成；流式已就绪未 hover 时覆盖在 iframe 上 */}
      {showPoster && (
        <div
          className={`gallery-card-poster${isPosterOverlay ? ' gallery-card-poster--overlay' : ''}${isPosterHidden ? ' poster-ready' : ''}`}
          onClick={() => onDetail(model)}
        >
          {model.thumbnail_url ? (
            <img src={model.thumbnail_url} alt={model.name} loading="lazy" />
          ) : (
            <div className="gallery-card-poster-fallback">
              <span className="gallery-card-poster-icon">📦</span>
              <span className="gallery-card-poster-name">{model.name}</span>
            </div>
          )}
          {!wasStreamReady && isStreaming && (
            <div className="gallery-card-poster-overlay">
              <span className="gallery-card-poster-hint">🖱️ {isZh ? '悬停加载 3D' : 'Hover to load 3D'}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function GalleryStreamCard({ model, autoPlay = false, readOnly = false, onReady, onError }: GalleryStreamCardProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const streamCache = useStreamCache();
  const modelId = model.id || model.model_url || '';

  // ★ 状态共享：从缓存获取已加载状态，弹框打开时直接 ready，不再走加载流程
  const cachedEntry = streamCache.get(modelId);
  const initialPhase: StreamPhase = cachedEntry?.phase === 'ready' ? 'ready' : 'idle';
  const initialProgress = cachedEntry?.phase === 'ready' ? 100 : 0;

  const [phase, setPhase] = useState<StreamPhase>(initialPhase);
  const [isHovered, setIsHovered] = useState(false);
  const mountTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const progressTimerRef = useRef<ReturnType<typeof setInterval>>();
  const progressStartRef = useRef<number>(0);
  const prevShouldMountRef = useRef(false);
  const settlingTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const frameDelaysRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const phaseRef = useRef(phase);
  const onReadyCalledRef = useRef(false);
  useEffect(() => { phaseRef.current = phase; }, [phase]);

  // ★ 镜头真正还原完成后通知父组件（只触发一次）
  useEffect(() => {
    if (phase === 'ready' && onReady && !onReadyCalledRef.current) {
      onReadyCalledRef.current = true;
      onReady();
    }
  }, [phase, onReady]);

  // ★ 加载进度：优先使用 viewer 上报的真实进度，无真实进度时 fallback 到模拟进度
  const [simulatedProgress, setSimulatedProgress] = useState(initialProgress);

  // ★ 网格/弹框共享：phase/progress 变化时写入缓存（弹框实例 readOnly 不写）
  useEffect(() => {
    if (!readOnly && modelId) {
      streamCache.set(modelId, { phase, progress: simulatedProgress });
    }
  }, [phase, simulatedProgress, readOnly, modelId, streamCache]);

  // 网格模式下默认不加载；一旦开始加载或已就绪，即使鼠标移出也不卸载 iframe
  const shouldMount = autoPlay || isHovered || phase !== 'idle';

  const streamUrl = model.stream_url || model.model_url;
  const posterIcon = CATEGORY_ICONS[model.category] || '🎬';
  const categoryLabel = CATEGORY_LABELS[model.category] || model.category || 'Other';
  const cameraParams = model.camera_params;

  // ★ 模拟进度 fallback：viewer 未上报真实进度时，根据已过去的时间计算非线性百分比
  // 0-2s: 0→20% | 2-8s: 20→70% | 8-14s: 70→95%
  const calcSimulatedPct = (elapsed: number): number => {
    if (elapsed <= 2) return Math.round((elapsed / 2) * 20);
    if (elapsed <= 8) return Math.round(20 + ((elapsed - 2) / 6) * 50);
    if (elapsed <= 14) return Math.round(70 + ((elapsed - 8) / 6) * 25);
    return 95;
  };

  const stopProgressTimer = useCallback(() => {
    if (progressTimerRef.current) { clearInterval(progressTimerRef.current); progressTimerRef.current = undefined; }
  }, []);

  const stopSettlingTimer = useCallback(() => {
    if (settlingTimerRef.current) { clearTimeout(settlingTimerRef.current); settlingTimerRef.current = undefined; }
  }, []);

  const clearFrameDelays = useCallback(() => {
    frameDelaysRef.current.forEach(t => clearTimeout(t));
    frameDelaysRef.current = [];
  }, []);

  const startProgressTimer = useCallback(() => {
    stopProgressTimer();
    progressStartRef.current = Date.now();
    progressTimerRef.current = setInterval(() => {
      const elapsed = (Date.now() - progressStartRef.current) / 1000;
      setSimulatedProgress(calcSimulatedPct(elapsed));
    }, 200);
  }, [stopProgressTimer]);

  // ★ 启动/停止模拟进度计时器：只在 shouldMount 首次变为 true 时启动
  // 如果从缓存恢复已是 ready，跳过进度模拟
  useEffect(() => {
    if (!shouldMount) {
      stopProgressTimer();
      stopSettlingTimer();
      clearFrameDelays();
      setSimulatedProgress(0);
      setPhase('idle');
      prevShouldMountRef.current = false;
      return;
    }
    // ★ 缓存已 ready 时不启动进度计时器
    if (!prevShouldMountRef.current && phaseRef.current !== 'ready') {
      startProgressTimer();
      prevShouldMountRef.current = true;
    } else if (!prevShouldMountRef.current) {
      prevShouldMountRef.current = true;
    }
  }, [shouldMount, startProgressTimer, stopProgressTimer, stopSettlingTimer, clearFrameDelays]);

  // iframe 开始挂载 → connecting（已 ready 则跳过）
  useEffect(() => {
    if (!shouldMount) return;
    if (phaseRef.current === 'ready' || phaseRef.current === 'error') return;
    if (phaseRef.current !== 'settling') {
      setPhase('connecting');
    }
    return () => {
      if (mountTimerRef.current) clearTimeout(mountTimerRef.current);
    };
  }, [shouldMount]);

  // 监听 viewer postMessage：phase 用 ref 追踪，避免阶段切换时重新注册/清理帧延迟
  useEffect(() => {
    if (!shouldMount) return;
    if (phaseRef.current === 'ready' || phaseRef.current === 'error') return;

    const finalize = () => {
      if (phaseRef.current === 'ready' || phaseRef.current === 'error' || phaseRef.current === 'settling') return;
      stopProgressTimer();
      setSimulatedProgress(100);
      setPhase('settling'); // 进入镜头还原等待期，海报仍然覆盖

      // ★ 还原数据库保存的镜头位姿
      if (cameraParams) {
        try { iframeRef.current?.contentWindow?.postMessage('restore-camera:' + cameraParams, '*'); } catch {}
      } else {
        // 没有保存镜头时才自动 frame
        FRAME_DELAYS.forEach((delay) => {
          frameDelaysRef.current.push(setTimeout(() => {
            try { iframeRef.current?.contentWindow?.postMessage('frame', '*'); } catch {}
          }, delay));
        });
      }

      // 兜底：即使 camera-restored 消息没来，最多 3s 后也进入 ready
      settlingTimerRef.current = setTimeout(() => {
        setPhase('ready');
      }, 3000);
    };

    const handler = (event: MessageEvent) => {
      const data = event.data;

      // 对象消息处理
      if (data && typeof data === 'object') {
        const { type, progress, error: errMsg } = data;

        if (type === 'viewer:progress' && typeof progress === 'number') {
          // 优先使用 viewer 上报的真实加载进度
          stopProgressTimer();
          setSimulatedProgress(Math.max(0, Math.min(100, Math.round(progress * 100))));
          return;
        }

        if (type === 'viewer:first-frame') {
          // 第一帧已渲染，真正加载完成，开始镜头还原
          finalize();
          return;
        }

        if (type === 'viewer:loaded') {
          // 兼容：只表示 iframe 初始化完成，不再用它 finalize
          return;
        }

        if (type === 'viewer:error' || errMsg) {
          console.warn('[GalleryStreamCard] viewer error', errMsg);
          setPhase('error');
          onError?.(typeof errMsg === 'string' ? errMsg : undefined);
          return;
        }
      }

      // 字符串消息兼容
      if (data === 'viewer:first-frame') {
        finalize();
        return;
      }
      if (data === 'camera-restored') {
        // 镜头已还原，立即露出真实画面
        if (phaseRef.current === 'settling') {
          stopSettlingTimer();
          setPhase('ready');
        }
        return;
      }
      if (data === 'viewer-loaded') {
        // 兼容：只表示 iframe 初始化完成，不再用它 finalize
        return;
      }
      if (data === 'viewer:error') {
        setPhase('error');
        onError?.();
        return;
      }
    };

    window.addEventListener('message', handler);
    mountTimerRef.current = setTimeout(() => {
      setPhase(prev => prev === 'connecting' ? 'rendering' : prev);
    }, 3000);

    return () => {
      window.removeEventListener('message', handler);
      if (mountTimerRef.current) clearTimeout(mountTimerRef.current);
    };
  }, [shouldMount, cameraParams, stopProgressTimer, stopSettlingTimer]);

  const isLoading = phase === 'connecting' || phase === 'rendering';
  const isSettling = phase === 'settling';
  const isReady = phase === 'ready';

  return (
    <div
      className={`gallery-stream-card ${isReady ? 'loaded' : ''} ${phase === 'error' ? 'error' : ''} ${autoPlay ? 'autoplay' : ''} ${isLoading ? 'loading' : ''} ${isSettling ? 'settling' : ''}`}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onClick={(e) => e.stopPropagation()}
    >
      {shouldMount && (
        <iframe
          ref={iframeRef}
          className="gallery-stream-card__iframe"
          src={buildViewerSrc(streamUrl, model.thumbnail_url, cameraParams, autoPlay, extractModelTransform(model.metadata_json))}
          title={model.name}
          loading={autoPlay ? 'eager' : 'lazy'}
          allow="xr-spatial-tracking"
          sandbox="allow-scripts allow-same-origin"
        />
      )}
      {/* 海报层：加载完成前盖在 iframe 上；镜头还原完成后再淡出露出 3D 内容 */}
      <div className={`gallery-stream-card__poster ${isReady ? 'gallery-stream-card__poster--hidden' : ''}`}>
        {model.thumbnail_url ? (
          <img
            src={model.thumbnail_url}
            alt={model.name}
            className="gallery-stream-card__poster-img"
            loading={autoPlay ? 'eager' : 'lazy'}
          />
        ) : (
          <div className="gallery-stream-card__poster-icon">{posterIcon}</div>
        )}

        {/* 加载骨架屏：shimmer 脉冲动画覆盖海报 */}
        {isLoading && (
          <div className="gallery-stream-card__shimmer" />
        )}

        <div className="gallery-stream-card__poster-info">
          <div className="gallery-stream-card__poster-name">{model.name}</div>
          <div className="gallery-stream-card__poster-meta">
            {model.format.toUpperCase()} · {categoryLabel}
            {model.file_size ? ` · ${formatFileSize(model.file_size)}` : ''}
          </div>
        </div>

        {/* 加载进度指示器：模拟 0%→100%；settling 阶段显示“镜头还原中...” */}
        {(isLoading || isSettling) && (
          <div className="gallery-stream-card__loader">
            <div className="gallery-stream-card__loader-track" />
            <div
              className="gallery-stream-card__loader-fill"
              style={{ width: `${simulatedProgress}%` }}
            />
            <span className="gallery-stream-card__loader-text">
              {isSettling ? '镜头还原中...' : `${simulatedProgress}%`}
            </span>
          </div>
        )}

        {/* 就绪标记 */}
        {isReady && (
          <div className="gallery-stream-card__ready-tick">✓</div>
        )}

        {/* 网格卡片悬停提示 */}
        {!isReady && !isLoading && !isSettling && phase === 'idle' && !autoPlay && (
          <div className="gallery-stream-card__play" onClick={(e) => { e.stopPropagation(); setIsHovered(true); }}>
            ▶
          </div>
        )}

        {/* 错误状态 */}
        {phase === 'error' && (
          <div className="gallery-stream-card__error-state">
            <span className="gallery-stream-card__error-icon">⚠️</span>
            <span className="gallery-stream-card__error-text">加载失败</span>
          </div>
        )}
      </div>
      <span className="gallery-card-gs-badge">3DGS</span>
    </div>
  );
}
export function GalleryPage() {
  const { language } = useTranslation();
  const isZh = language === 'zh-CN';

  // 布局配置状态
  const [layoutConfig, setLayoutConfig] = useState<LayoutConfig>(DEFAULT_LAYOUTS['grid-3x2']);
  const [layoutLoading, setLayoutLoading] = useState(true);

  // 状态
  const [models, setModels] = useState<GalleryModelItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [currentPage, setCurrentPage] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [detailModel, setDetailModel] = useState<GalleryModelItem | null>(null);
  const [isModalReady, setIsModalReady] = useState(false); // ★ 弹框 3D 真正渲染完成再揭海报
  const [detailError, setDetailError] = useState<string | null>(null); // ★ 弹框模型加载失败信息
  const [detailProgress, setDetailProgress] = useState(0); // ★ 弹框加载进度（0-100）
  const [instantPosterUrl, setInstantPosterUrl] = useState<string | null>(null); // ★ 弹框打开瞬间的海报（高清截图/缩略图）
  const [loadedModelIds, setLoadedModelIds] = useState<Set<string>>(new Set()); // ★ 已加载模型 ID，驱动网格海报隐藏

  // ★ 弹框零等待：共享 viewer + Portal 机制
  // 同一个模型只保留一个 UniversalGaussianCardV3 实例，通过 createPortal 在网格/弹框之间移动，
  // 避免弹框重新初始化 WebGL、重新解析模型，实现真正的“小窗放大窗”。
  const [sharedViewerIds, setSharedViewerIds] = useState<Set<string>>(new Set());
  const [sharedViewerTarget, setSharedViewerTarget] = useState<'grid' | 'modal'>('grid');
  const sharedViewerModelIdRef = useRef<string | null>(null);
  const gridSlotRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const modalSlotRef = useRef<HTMLDivElement | null>(null);
  // ★ 共享 viewer 实例 ref：保存每个 modelId 对应的 UniversalGaussianCardV3 实例，用于截图
  const sharedViewerRefs = useRef<Map<string, Base3DViewerRef>>(new Map());
  const sharedViewerLoadedRef = useRef<Set<string>>(new Set());

  // ★ 模型首帧截图缓存：重复打开弹框时先用截图当海报，避免露出 viewer 黑屏加载态
  const modelScreenshotRef = useRef<Map<string, string>>(new Map());

  // ★ 已加载模型缓存：网格/弹框共享，重复打开弹框时直接揭海报，不再等待重新加载
  const loadedModelIdsRef = useRef<Set<string>>(new Set());

  // ★ 弹框右侧模型切换轨道：ref 用于把当前激活项滚动到视口中央
  const railRef = useRef<HTMLDivElement | null>(null);
  const railItemRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());

  // 加载布局配置
  useEffect(() => {
    const loadLayoutConfig = async () => {
      try {
        const res = await fetchGalleryLayouts();
        if (res.value && res.value.layouts) {
          const currentKey = res.value.currentLayout || 'grid-3x2';
          const config = res.value.layouts[currentKey] || DEFAULT_LAYOUTS['grid-3x2'];
          setLayoutConfig(config);
        }
      } catch (err) {
        console.warn('使用默认布局配置', err);
      } finally {
        setLayoutLoading(false);
      }
    };
    loadLayoutConfig();
  }, []);

  // 根据布局配置更新 CSS 变量（响应式断点）
  useEffect(() => {
    const root = document.documentElement;
    const responsive = layoutConfig.responsive || [];
    
    // 设置默认值
    root.style.setProperty('--gallery-columns-md', '2');
    root.style.setProperty('--gallery-rows-md', '3');
    root.style.setProperty('--gallery-columns-sm', '1');
    root.style.setProperty('--gallery-rows-sm', '6');
    
    // 根据响应式配置更新
    responsive.forEach(bp => {
      if (bp.breakpoint === 1200) {
        root.style.setProperty('--gallery-columns-md', String(bp.columns));
        root.style.setProperty('--gallery-rows-md', String(bp.rows));
      } else if (bp.breakpoint === 900) {
        root.style.setProperty('--gallery-columns-sm', String(bp.columns));
        root.style.setProperty('--gallery-rows-sm', String(bp.rows));
      }
    });
  }, [layoutConfig]);

  // 从后端获取模型列表
  const loadModels = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchPublicModels({ page_size: 100 });
      setModels(res.data);
      setTotalCount(res.total || res.data.length);
    } catch (err: any) {
      setError(err.message || '加载模型失败');
      console.error('❌ Gallery: 加载模型失败', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadModels();
  }, [loadModels]);

  // 提取所有分类（从数据中动态获取）
  const categories = useMemo(() => {
    const catSet = new Set<string>();
    models.forEach(m => {
      if (m.category && m.category !== 'other') catSet.add(m.category);
    });
    return Array.from(catSet).sort();
  }, [models]);

  // 过滤
  const filteredModels = useMemo(() => {
    let items = [...models];

    if (selectedCategory !== 'all') {
      items = items.filter(m => m.category === selectedCategory);
    }

    return items;
  }, [models, selectedCategory]);

  // 分页（使用动态配置的 pageSize）
  const pageSize = layoutConfig.pageSize;
  const totalPages = Math.ceil(filteredModels.length / pageSize);
  const safePage = Math.min(currentPage, Math.max(0, totalPages - 1));
  const pageItems = useMemo(() => filteredModels.slice(
    safePage * pageSize,
    (safePage + 1) * pageSize
  ), [filteredModels, safePage, pageSize]);

  // ★ 右侧轨道的 10 个相邻模型：以当前点开的模型为中心，上 4 + 当前 + 下 5
  // 跨页可用，切换模型后自动重新居中
  const railModels = useMemo(() => {
    if (!detailModel) return pageItems;
    const total = filteredModels.length;
    if (total === 0) return pageItems;

    const idx = filteredModels.findIndex(m => m.id === detailModel.id);
    if (idx < 0) return pageItems;

    const WINDOW = 10;
    const BEFORE = 4;   // 当前之上 4 个
    const AFTER = 5;    // 当前之下 5 个
    const result: GalleryModelItem[] = [];
    for (let i = -BEFORE; i <= AFTER; i++) {
      // 用模运算实现环形（总数 < 10 时仍能填满 10 个槽位，会出现重复）
      const targetIdx = ((idx + i) % total + total) % total;
      result.push(filteredModels[targetIdx]);
    }
    // 少于 10 个时（filteredModels 不足），用首位填充保持视觉稳定
    while (result.length < WINDOW && result.length > 0) {
      result.push(result[result.length - 1]);
    }
    return result.slice(0, WINDOW);
  }, [filteredModels, detailModel?.id, pageItems]);

  // 页码范围（带省略号折叠）
  const pageNumbers = useMemo(() => {
    const pages: (number | 'ellipsis')[] = [];
    if (totalPages <= 7) {
      for (let i = 0; i < totalPages; i++) pages.push(i);
    } else {
      const cur = safePage;
      pages.push(0);
      if (cur > 2) pages.push('ellipsis');
      for (let i = Math.max(1, cur - 1); i <= Math.min(totalPages - 2, cur + 1); i++) {
        pages.push(i);
      }
      if (cur < totalPages - 3) pages.push('ellipsis');
      pages.push(totalPages - 1);
    }
    return pages;
  }, [totalPages, safePage]);

  // 切换页面
  const goToPage = useCallback((page: number) => {
    setCurrentPage(page);
  }, []);

  // 切换页面大小（已固定为6）

  // 分类切换
  const handleCategoryChange = (cat: string) => {
    setSelectedCategory(cat);
    goToPage(0);
  };

  // ★ 注册网格/弹框的共享 viewer 插槽
  const registerGridSlot = useCallback((modelId: string, el: HTMLDivElement | null) => {
    if (!modelId) return;
    gridSlotRefs.current.set(modelId, el);
  }, []);

  const registerModalSlot = useCallback((el: HTMLDivElement | null) => {
    modalSlotRef.current = el;
  }, []);

  // ★ 同步截取共享 viewer 的高清图，用于弹框打开瞬间零等待显示
  const captureSharedViewerScreenshot = useCallback((modelId: string): string | null => {
    const cached = modelScreenshotRef.current.get(modelId);
    if (cached) return cached;

    const viewerRef = sharedViewerRefs.current.get(modelId);
    if (viewerRef) {
      try {
        const dataUrl = viewerRef.screenshot();
        if (dataUrl && dataUrl.startsWith('data:image')) {
          modelScreenshotRef.current.set(modelId, dataUrl);
          return dataUrl;
        }
      } catch (e) {
        console.warn('[GalleryPage] shared viewer screenshot failed', e);
      }
    }
    return null;
  }, []);

  // ★ 首帧 auto-fit 后自动落库镜头坐标：把 auto-fit 算出的 hero 镜头存回数据库，
  //   供后续还原 / 「动态镜头」使用。仅当 DB 尚无 camera_params 时触发。
  const persistCameraParams = useCallback((id: string, cfg: CameraConfig) => {
    fetch(`/api/v1/models/${id}/camera`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ camera_params: JSON.stringify(cfg) }),
    })
      .then((r) => { if (!r.ok) throw new Error('save camera failed'); return r.json(); })
      .then((result) => {
        // 更新本地模型状态，后续渲染走 customCameraConfig 还原而非重新 auto-fit
        setModels((prev) =>
          prev.map((m) => (m.id === id ? { ...m, camera_params: result?.camera_params ?? JSON.stringify(cfg) } : m))
        );
      })
      .catch(() => { /* 失败静默：下次加载还会重试 */ });
  }, []);

  // ★ 弹框打开时恢复镜头：有保存镜头则还原 hero 视角，否则才自动居中
  const restoreOrResetCamera = useCallback((id: string) => {
    const ref = sharedViewerRefs.current.get(id);
    if (!ref) return;
    const m = models.find((mm) => mm.id === id);
    const cfg = m ? parseCameraConfig(m.camera_params) : null;
    try {
      if (cfg) ref.loadCameraConfig(cfg); // 还原已保存的 hero 镜头
      else ref.resetCamera();             // 无保存 → 自动居中
    } catch { /* ignore */ }
  }, [models]);

  const markModelLoaded = useCallback((id: string) => {
    if (!id) return;
    loadedModelIdsRef.current.add(id);
    sharedViewerLoadedRef.current.add(id);
    setLoadedModelIds(prev => {
      if (prev.has(id)) return prev;
      return new Set(prev).add(id);
    });

    // ★ 模型首帧渲染完成后缓存一张高清截图，供后续弹框打开时零等待显示
    if (!modelScreenshotRef.current.has(id)) {
      setTimeout(() => {
        captureSharedViewerScreenshot(id);
      }, 400);
    }

    // 弹框正在显示这个模型：加载完成后立即揭海报；再给 250ms 让 modal 动画结束后重新 fit 相机
    if (detailModel?.id === id && sharedViewerModelIdRef.current === id) {
      setIsModalReady(true);
      setTimeout(() => {
        try { restoreOrResetCamera(id); } catch {}
      }, 250);
    }
  }, [detailModel?.id, captureSharedViewerScreenshot]);

  // ★ 管理共享 viewer 集合：
  //  - 当前页非流式模型：网格插槽里常驻实例，切换时直接 portal 到弹框
  //  - 弹框打开时：当前模型 + 轨道相邻 10 个模型都加入预加载池（跨页可用）
  useEffect(() => {
    const next = new Set<string>();
    pageItems.forEach(m => {
      if (!(m.format === 'streaming' || !!m.stream_url || m.has_streaming === true)) {
        next.add(m.id);
      }
    });
    // ★ 弹框打开时，把轨道相邻的 10 个非流式模型也预加载
    if (detailModel?.id) {
      next.add(detailModel.id);
      railModels.forEach(m => {
        if (!(m.format === 'streaming' || !!m.stream_url || m.has_streaming === true)) {
          next.add(m.id);
        }
      });
    }
    setSharedViewerIds(prev => {
      const equal = prev.size === next.size && Array.from(prev).every(id => next.has(id));
      return equal ? prev : next;
    });
  }, [pageItems, railModels, detailModel?.id]);

  // ★ 应用弹框目标模型（统一入口：打开弹框 + 弹框内切换都走这里）
  //  - openDetail 时 isOpen=true：完整流程 + 把 shared viewer 移动到弹框
  //  - switchModalModel 时 isOpen=false：不重置 target（已经在 modal），只切内容
  const applyModalModel = useCallback((model: GalleryModelItem, options: { isOpen: boolean } = { isOpen: true }) => {
    setDetailModel(model);
    setDetailError(null);
    setDetailProgress(0);
    setIsModalReady(false);
    sharedViewerModelIdRef.current = model.id;

    // 判断模型是否已在网格里加载完成（缓存里有截图 → 直接 zero-wait）
    const isLoaded = sharedViewerLoadedRef.current.has(model.id) || loadedModelIdsRef.current.has(model.id);
    let instantPoster: string | null = null;
    if (isLoaded) {
      instantPoster = modelScreenshotRef.current.get(model.id) || captureSharedViewerScreenshot(model.id) || null;
    }
    if (!instantPoster) {
      instantPoster = model.thumbnail_url || null;
    }
    setInstantPosterUrl(instantPoster);

    if (options.isOpen) {
      // ★ 把共享 viewer 移动到弹框
      setSharedViewerTarget('modal');
      setIsModalReady(false);
      // 已加载模型：等 modal scale-in 动画（250ms）完成后，触发一次相机 fit + 揭开海报
      if (isLoaded) {
        setTimeout(() => {
          try { restoreOrResetCamera(model.id); } catch {}
          // 再给 60ms 让渲染循环画出一帧清晰画面再揭海报，避免揭开瞬间空帧
          setTimeout(() => setIsModalReady(true), 60);
        }, 280);
      }
    }
  }, [captureSharedViewerScreenshot, restoreOrResetCamera]);

  // 查看详情（打开弹框）
  const openDetail = useCallback((model: GalleryModelItem) => {
    applyModalModel(model, { isOpen: true });
  }, [applyModalModel]);

  // ★ 丝滑切换：在弹框打开状态下，从右侧轨道切换到另一个模型
  // 不关闭弹框、不重置 camera context，shared viewer 基础设施自动迁移 viewer 到弹框
  const switchModalModel = useCallback((model: GalleryModelItem) => {
    if (!detailModel || model.id === detailModel.id) return;
    applyModalModel(model, { isOpen: false });
    // ★ 已加载的非流式模型 → 弹框实例已在内存里；老实例回到网格仍可继续使用
    // ★ 250ms 后做一次相机 fit（modal 切模型时不强制 reset，让用户保留当前视角风格）
    const isLoaded = sharedViewerLoadedRef.current.has(model.id) || loadedModelIdsRef.current.has(model.id);
    if (isLoaded) {
      const isStreaming = !!(model.has_streaming || model.stream_url);
      if (!isStreaming) {
        setTimeout(() => {
          try { restoreOrResetCamera(model.id); } catch {}
        }, 280);
      }
    }
  }, [detailModel, applyModalModel, restoreOrResetCamera]);

  // ★ 向上/向下切换相邻模型（右侧轨道上下箭头 + 键盘 ↑↓）
  // 基于全量 filteredModels 循环，跨页可切换
  const switchToPrevModel = useCallback(() => {
    if (!detailModel || filteredModels.length <= 1) return;
    const idx = filteredModels.findIndex(m => m.id === detailModel.id);
    if (idx < 0) return;
    const prevIdx = (idx - 1 + filteredModels.length) % filteredModels.length;
    if (prevIdx !== idx) switchModalModel(filteredModels[prevIdx]);
  }, [detailModel, filteredModels, switchModalModel]);

  const switchToNextModel = useCallback(() => {
    if (!detailModel || filteredModels.length <= 1) return;
    const idx = filteredModels.findIndex(m => m.id === detailModel.id);
    if (idx < 0) return;
    const nextIdx = (idx + 1) % filteredModels.length;
    if (nextIdx !== idx) switchModalModel(filteredModels[nextIdx]);
  }, [detailModel, filteredModels, switchModalModel]);

  // ★ 键盘上下箭头切换（弹框打开时生效）
  useEffect(() => {
    if (!detailModel) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowUp') { e.preventDefault(); switchToPrevModel(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); switchToNextModel(); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [detailModel, switchToPrevModel, switchToNextModel]);

  // ★ 切换时把激活的轨道项滚动到视口中央（用 smooth 滚动，体验更丝滑）
  useEffect(() => {
    if (!detailModel) return;
    const el = railItemRefs.current.get(detailModel.id);
    if (el && railRef.current) {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      } catch { /* 旧浏览器忽略 */ }
    }
  }, [detailModel?.id]);

  const closeDetail = useCallback(() => {
    setDetailModel(null);
    setIsModalReady(false);
    setDetailError(null);
    setDetailProgress(0);
    setInstantPosterUrl(null);
    sharedViewerModelIdRef.current = null;
    setSharedViewerTarget('grid');
  }, []);

  // detailModel 变化时重置弹框错误/进度（就绪状态由 openDetail/closeDetail 统一管理，避免与 setTimeout 冲突导致闪烁）
  useEffect(() => {
    if (!detailModel) return;
    setDetailError(null);
    setDetailProgress(0);
  }, [detailModel?.id, detailModel?.model_url]);

  // ★ 弹框加载兜底：无论成功/失败，最多 8s 后自动揭开海报，避免永远卡在海报告示
  useEffect(() => {
    if (!detailModel) return;
    if (isModalReady || detailError) return;
    const timer = setTimeout(() => {
      console.warn('[GalleryPage] modal reveal fallback triggered');
      setIsModalReady(true);
    }, 8000);
    return () => clearTimeout(timer);
  }, [detailModel?.id, detailModel?.model_url, isModalReady, detailError]);

  // ★ detailModel 切换时同步 ref，供 markModelLoaded 判断
  useEffect(() => { sharedViewerModelIdRef.current = detailModel?.id ?? null; }, [detailModel?.id]);

  // ★ 3D 加载状态缓存：跨网格+弹框共享
  const streamCacheMapRef = useRef(new Map<string, StreamCacheEntry>());
  const streamCacheValue: StreamCacheValue = useMemo(() => ({
    get: (id) => streamCacheMapRef.current.get(id),
    set: (id, entry) => { streamCacheMapRef.current.set(id, entry); },
    hasReady: (id) => streamCacheMapRef.current.get(id)?.phase === 'ready',
    clear: (id) => { streamCacheMapRef.current.delete(id); },
  }), []);

  const detailIsStreaming = useMemo(() => {
    if (!detailModel) return false;
    return !!(detailModel.has_streaming || detailModel.stream_url);
  }, [detailModel]);
  const detailStreamUrl = useMemo(() => {
    if (!detailModel) return '';
    return detailModel.stream_url || detailModel.model_url;
  }, [detailModel]);

  return (
    <StreamCacheContext.Provider value={streamCacheValue}>
    <div className="gallery-page">
      {/* 左侧分类导航（Upload 页面风格） */}
      <aside className="gallery-sidebar">

        <nav className="gallery-nav">
          <button
            className={`gallery-nav-btn ${selectedCategory === 'all' ? 'active' : ''}`}
            onClick={() => handleCategoryChange('all')}
          >
            <span className="gallery-nav-icon">ALL</span>
            <span className="gallery-nav-label">{isZh ? '全部' : 'All'}</span>
            <span className="gallery-nav-count">{totalCount}</span>
          </button>

          {categories.map(cat => {
            const count = models.filter(m => m.category === cat).length;
            const icon = CATEGORY_ICONS[cat] || '📦';
            return (
              <button
                key={cat}
                className={`gallery-nav-btn ${selectedCategory === cat ? 'active' : ''}`}
                onClick={() => handleCategoryChange(cat)}
              >
                <span className="gallery-nav-icon">{icon}</span>
                <span className="gallery-nav-label">{CATEGORY_LABELS[cat] || cat}</span>
                <span className="gallery-nav-count">{count}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* 主内容区 */}
      <main className="gallery-main">

        {/* 加载状态 - 骨架屏 */}
        {loading && (
          <div className="gallery-skeleton-grid" style={{
            '--gallery-columns': layoutConfig.columns,
            '--gallery-columns-md': 2,
            '--gallery-columns-sm': 1,
            '--gallery-rows': 2,
            '--gallery-rows-md': 3,
            '--gallery-rows-sm': 6,
            '--gallery-gap': '12px',
            '--gallery-padding': '12px',
          } as React.CSSProperties}>
            {Array.from({ length: pageSize }).map((_, i) => (
              <div key={i} className="gallery-skeleton-card">
                <div className="gallery-skeleton-preview" />
                <div className="gallery-skeleton-info">
                  <div className="gallery-skeleton-name" style={{ width: `${60 + (i * 7) % 30}%` }} />
                  <div className="gallery-skeleton-meta" style={{ width: `${35 + (i * 11) % 25}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 错误状态 */}
        {error && !loading && (
          <div className="gallery-error">
            <p>⚠️ {isZh ? '加载失败: ' : 'Error: '}{error}</p>
            <button onClick={loadModels}>
              {isZh ? '重新加载' : 'Retry'}
            </button>
          </div>
        )}

        {/* 空状态 */}
        {!loading && !error && filteredModels.length === 0 && (
          <div className="gallery-empty">
            <p>{isZh ? '暂无匹配的模型' : 'No models found'}</p>
            <button onClick={() => setSelectedCategory('all')}>
              {isZh ? '重置筛选' : 'Reset filters'}
            </button>
          </div>
        )}

        {/* 3D 卡片网格 + 两侧悬浮翻页按钮 */}
        {!loading && !error && pageItems.length > 0 && (
          <div 
            className="gallery-grid-container"
            style={{
              '--gallery-columns': layoutConfig.columns,
              '--gallery-rows': layoutConfig.rows,
              '--gallery-gap': `${layoutConfig.gap}px`,
              '--gallery-padding': `${layoutConfig.padding}px`,
            } as React.CSSProperties}
          >
            {/* 左侧悬浮上一页 */}
            <button
              className={`gallery-nav-arrow gallery-nav-prev ${safePage > 0 ? 'visible' : ''}`}
              onClick={() => goToPage(safePage - 1)}
              disabled={safePage === 0}
              title={isZh ? '上一页' : 'Previous'}
            >
              ‹
            </button>

            <section className="gallery-grid">
              {pageItems.map(model => (
                <GalleryHoverCard
                  key={model.id}
                  model={model}
                  isZh={isZh}
                  onDetail={openDetail}
                  isPinned={detailModel?.id === model.id}
                  isLoaded={loadedModelIds.has(model.id)}
                  onRegisterSlot={registerGridSlot}
                />
              ))}</section>

            {/* 右侧悬浮下一页 */}
            <button
              className={`gallery-nav-arrow gallery-nav-next ${safePage < totalPages - 1 ? 'visible' : ''}`}
              onClick={() => goToPage(safePage + 1)}
              disabled={safePage >= totalPages - 1}
              title={isZh ? '下一页' : 'Next'}
            >
              ›
            </button>
          </div>
        )}

         {/* 底部页码 */}
        {!loading && !error && totalPages > 1 && (
          <div className="gallery-pagination">
            <button
              className="gallery-page-btn gallery-page-btn-icon"
              disabled={safePage === 0}
              onClick={() => goToPage(0)}
              title={isZh ? '首页' : 'First'}
            >
              «
            </button>

            <div className="gallery-page-numbers">
              {pageNumbers.map((p, idx) =>
                p === 'ellipsis' ? (
                  <span key={`e-${idx}`} className="gallery-page-ellipsis">…</span>
                ) : (
                  <button
                    key={p}
                    className={`gallery-page-btn ${p === safePage ? 'active' : ''}`}
                    onClick={() => goToPage(p)}
                  >
                    {p + 1}
                  </button>
                )
              )}
            </div>

            <button
              className="gallery-page-btn gallery-page-btn-icon"
              disabled={safePage >= totalPages - 1}
              onClick={() => goToPage(totalPages - 1)}
              title={isZh ? '末页' : 'Last'}
            >
              »
            </button>
          </div>
        )}
      </main>

      {/* ===== 详情弹框（V3 featured 布局） ===== */}
      {detailModel && (
        <div className="gallery-modal" onClick={closeDetail}>
          <div className="gallery-modal-content" onClick={e => e.stopPropagation()}>
            <button className="gallery-modal-close" onClick={closeDetail}>✕</button>

            <div className="gallery-modal-header">
              <h2>{detailModel.name}</h2>
              <span className="gallery-modal-tag">
                {detailModel.format.toUpperCase()} · {CATEGORY_LABELS[detailModel.category] || detailModel.category}
              </span>
            </div>

            {/* ★ 右侧模型切换轨道：点击任意缩略图即可丝滑切换当前展示模型 */}
            {railModels.length > 1 && (
              <div className="gallery-modal-rail" ref={railRef}>
                <button
                  className="gallery-modal-rail-arrow-up"
                  onClick={(e) => { e.stopPropagation(); switchToPrevModel(); }}
                  title={isZh ? '上一个 (↑)' : 'Previous (↑)'}
                >⌃</button>
                <div className="gallery-modal-rail-list">
                  {railModels.map(m => (
                    <button
                      key={m.id}
                      ref={(el) => {
                        if (el) railItemRefs.current.set(m.id, el);
                        else railItemRefs.current.delete(m.id);
                      }}
                      className={`gallery-modal-rail-item ${detailModel.id === m.id ? 'active' : ''}`}
                      onClick={(e) => { e.stopPropagation(); switchModalModel(m); }}
                      title={m.name}
                      aria-label={m.name}
                    >
                      {m.thumbnail_url ? (
                        <img src={m.thumbnail_url} alt={m.name} loading="lazy" />
                      ) : (
                        <div className="gallery-modal-rail-item-fallback">
                          <span>{CATEGORY_ICONS[m.category] || '📦'}</span>
                        </div>
                      )}
                      <div className="gallery-modal-rail-item-name">{m.name}</div>
                    </button>
                  ))}
                </div>
                <button
                  className="gallery-modal-rail-arrow-down"
                  onClick={(e) => { e.stopPropagation(); switchToNextModel(); }}
                  title={isZh ? '下一个 (↓)' : 'Next (↓)'}
                >⌄</button>
              </div>
            )}

            <div ref={registerModalSlot} className="gallery-modal-viewer">
              {detailIsStreaming ? (
                <div style={{ width: '100%', height: '100%', position: 'relative' }}>
                  {/* ★ key={detailModel.id}：切换模型时强制重新挂载流式卡片，避免内部 phase/progress 残留 */}
                  <GalleryStreamCard
                    key={`stream-${detailModel.id}`}
                    model={detailModel}
                    autoPlay
                    readOnly={true}
                    onReady={() => setIsModalReady(true)}
                    onError={(msg) => setDetailError(msg || '流式模型加载失败')}
                  />
                </div>
              ) : (
                // ★ 非流式模型的 viewer 通过 createPortal 从网格插槽移动到弹框插槽，
                // 这里只需要一个目标容器，真正的实例在页面底部统一渲染。
                null
              )}
              {/* 弹框海报覆盖层：优先使用 instantPosterUrl（打开瞬间截取的网格 viewer 高清图），再 fallback 缓存/缩略图 */}
              {/* 只要有海报，就不显示无意义的 0% 进度条；完全没有海报时才显示轻量进度 */}
              {(instantPosterUrl || detailModel.thumbnail_url || modelScreenshotRef.current.get(detailModel.id)) && !detailError && (
                <div className={`gallery-modal-poster ${isModalReady ? 'gallery-modal-poster--hidden' : ''}`}>
                  <img
                    src={instantPosterUrl || modelScreenshotRef.current.get(detailModel.id) || detailModel.thumbnail_url}
                    alt={detailModel.name}
                  />
                  {!isModalReady && !instantPosterUrl && !modelScreenshotRef.current.has(detailModel.id) && (
                    <div className="gallery-modal-loading">
                      <div className="gallery-modal-loading__bar">
                        <div
                          className="gallery-modal-loading__fill"
                          style={{ width: `${detailProgress}%` }}
                        />
                      </div>
                      <span className="gallery-modal-loading__text">
                        {isZh ? `模型加载中 ${detailProgress}%` : `Loading model ${detailProgress}%`}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="gallery-modal-footer">
              {detailError ? (
                <p className="gallery-modal-error">
                  ⚠️ {detailError}
                  <button className="gallery-modal-retry" onClick={() => {
                    setDetailError(null);
                    setIsModalReady(false);
                    // 通过切换 id 触发子组件重渲染/重新加载
                    const current = detailModel;
                    setDetailModel(null);
                    requestAnimationFrame(() => setDetailModel(current));
                  }}>
                    {isZh ? '重试' : 'Retry'}
                  </button>
                </p>
              ) : (
                <>
                  {detailModel.description && (
                    <p className="gallery-modal-desc">{detailModel.description}</p>
                  )}
                  <div className="gallery-modal-meta">
                    <span>📁 {detailModel.format.toUpperCase()}</span>
                    <span>📦 {formatFileSize(detailModel.file_size)}</span>
                    <span>🏷️ {CATEGORY_LABELS[detailModel.category] || detailModel.category}</span>
                  </div>
                  <p className="gallery-modal-hint">
                    🖱️ {isZh ? '点击拖拽旋转 · 滚轮缩放' : 'Drag to rotate · Scroll to zoom'}
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ★ 共享 viewer 池：每个非流式模型只保留一个实例，通过 createPortal 在网格/弹框之间移动 */}
      {Array.from(sharedViewerIds).map(id => {
        const model = models.find(m => m.id === id);
        if (!model) return null;
        const isModalTarget = sharedViewerTarget === 'modal' && detailModel?.id === id;
        const target = isModalTarget ? modalSlotRef.current : gridSlotRefs.current.get(id);
        if (!target) return null;
        const isCompact = !isModalTarget;
        return createPortal(
          <UniversalGaussianCardV3
            ref={(el) => {
              if (el) sharedViewerRefs.current.set(id, el);
              else sharedViewerRefs.current.delete(id);
            }}
            modelUrl={model.model_url}
            modelFormat={model.format}
            layout={isCompact ? 'compact' : 'featured'}
            autoCenter={true}
            customCameraConfig={parseCameraConfig(model.camera_params)}
            margin={isCompact ? 1.8 : 2.5}
            enableControls={true}
            autoRotate={true}
            autoRotateSpeed={isCompact ? 0.5 : 1.0}
            showParticles={true}
            particleSize={isCompact ? 0.05 : undefined}
            showPlatform={!isCompact}
            showLabels={!isCompact}
            showTitle={true}
            title={model.name}
            subtitle={`${model.format.toUpperCase()} · ${isCompact ? (CATEGORY_LABELS[model.category] || model.category) : '详情预览'}`}
            showStats={true}
            modelTransform={(model.metadata_json?.renderConfig as RenderConfig | undefined)?.modelTransform}
            onLoadComplete={() => {
              markModelLoaded(id);
              // ★ 首帧 auto-fit 后自动落库镜头坐标：DB 无 camera_params 时，
              //   等 auto-fit 过渡稳定后把 hero 镜头存回数据库，供后续还原与「动态镜头」使用。
              if (!model.camera_params) {
                setTimeout(() => {
                  try {
                    const cfg = sharedViewerRefs.current.get(id)?.saveCameraConfig();
                    if (cfg) persistCameraParams(id, cfg);
                  } catch { /* ignore */ }
                }, 600);
              }
            }}
            onProgress={(progress) => {
              if (detailModel?.id === id) {
                setDetailProgress(Math.max(0, Math.min(100, Math.round(progress))));
              }
            }}
            onError={(err) => {
              console.error('[GalleryPage] shared viewer error', err);
              if (detailModel?.id === id) {
                setDetailError(err?.message || `${model.format.toUpperCase()} 模型加载失败`);
                setIsModalReady(true);
              }
            }}
            onScreenshot={(dataUrl) => {
              const a = document.createElement('a');
              a.href = dataUrl;
              a.download = `${model.name}-${Date.now()}.png`;
              a.click();
            }}
          />,
          target,
          `shared-portal-${id}`
        );
      })}
    </div>
    </StreamCacheContext.Provider>
  );
}

export default GalleryPage;
