// 画廊页面组件 - 全屏 3D 卡片展示 + 左侧导航
// 使用 V3 组件 UniversalGaussianCardV3 + 后端 API 数据
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { UniversalGaussianCardV3 } from '../../components/3d/UniversalGaussianCardV3';
import type { Base3DViewerRef } from '../../components/3d/Base3DViewer';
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


// ====== GalleryStreamCard: Supersplat Viewer iframe with postMessage auto-frame ======
const FRAME_DELAYS = [300, 800, 2000, 4000];

const VIEWER_BASE = '/app/supersplat-viewer26/index.html';

interface GalleryStreamCardProps {
  model: GalleryModelItem;
  autoPlay?: boolean;
}

/** 构建 viewer iframe URL：传 poster 即时占位 + camera 镜头位姿 + budget 控制加载质量 */
function buildViewerSrc(streamUrl: string, thumbnailUrl?: string, cameraParams?: string, isModal = false) {
  const params = new URLSearchParams();
  params.set('content', streamUrl);
  params.set('noui', 'true');
  params.set('noanim', 'true');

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
}

function GalleryHoverCard({ model, isZh, onDetail }: GalleryHoverCardProps) {
  const [hovering, setHovering] = useState(false);
  const unmountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isStreaming = !!(model.has_streaming || model.stream_url);

  const handleMouseEnter = () => {
    if (unmountTimerRef.current) { clearTimeout(unmountTimerRef.current); unmountTimerRef.current = null; }
    setHovering(true);
  };

  const handleMouseLeave = () => {
    // 轻微延迟卸载，避免快速划过时频繁销毁/重建
    unmountTimerRef.current = setTimeout(() => setHovering(false), 150);
  };

  useEffect(() => () => { if (unmountTimerRef.current) clearTimeout(unmountTimerRef.current); }, []);

  return (
    <div
      className="gallery-card-wrapper"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {hovering ? (
        <div className="gallery-card-3d" onClick={e => e.stopPropagation()}>
          {isStreaming ? <GalleryStreamCard model={model} autoPlay={true} /> : (
            <UniversalGaussianCardV3
              modelUrl={model.model_url}
              modelFormat={model.format}
              layout="compact"
              autoCenter={true}
              margin={1.8}
              enableControls={true}
              autoRotate={true}
              autoRotateSpeed={0.5}
              showParticles={true}
              particleSize={0.05}
              showPlatform={false}
              showLabels={false}
              showTitle={true}
              title={model.name}
              subtitle={`${model.format.toUpperCase()} · ${CATEGORY_LABELS[model.category] || model.category}`}
              showStats={true}
              modelTransform={(model.metadata_json?.renderConfig as RenderConfig | undefined)?.modelTransform}
            />
          )}
          <button
            className="gallery-card-detail-btn"
            onClick={(e) => { e.stopPropagation(); onDetail(model); }}
          >
            🔍 {isZh ? '查看详情' : 'Details'}
          </button>
        </div>
      ) : (
        <div className="gallery-card-poster" onClick={() => onDetail(model)}>
          {model.thumbnail_url ? (
            <img src={model.thumbnail_url} alt={model.name} loading="lazy" />
          ) : (
            <div className="gallery-card-poster-fallback">
              <span className="gallery-card-poster-icon">📦</span>
              <span className="gallery-card-poster-name">{model.name}</span>
            </div>
          )}
          <div className="gallery-card-poster-overlay">
            <span className="gallery-card-poster-hint">🖱️ {isZh ? '悬停加载 3D' : 'Hover to load 3D'}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function GalleryStreamCard({ model, autoPlay = false }: GalleryStreamCardProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [phase, setPhase] = useState<'idle' | 'connecting' | 'rendering' | 'settling' | 'ready' | 'error'>('idle');
  const [isHovered, setIsHovered] = useState(false);
  const mountTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const progressTimerRef = useRef<ReturnType<typeof setInterval>>();
  const progressStartRef = useRef<number>(0);
  const prevShouldMountRef = useRef(false);
  const settlingTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const frameDelaysRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const phaseRef = useRef(phase);
  useEffect(() => { phaseRef.current = phase; }, [phase]);

  // ★ 加载进度：优先使用 viewer 上报的真实进度，无真实进度时 fallback 到模拟进度
  const [simulatedProgress, setSimulatedProgress] = useState(0);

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

  // ★ 启动/停止模拟进度计时器：只在 shouldMount 首次变为 true 时启动，阶段切换不会重置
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
    if (!prevShouldMountRef.current) {
      startProgressTimer();
      prevShouldMountRef.current = true;
    }
  }, [shouldMount, startProgressTimer, stopProgressTimer, stopSettlingTimer, clearFrameDelays]);

  // iframe 开始挂载 → connecting
  useEffect(() => {
    if (!shouldMount) return;
    if (phaseRef.current !== 'ready' && phaseRef.current !== 'error' && phaseRef.current !== 'settling') {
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
          src={buildViewerSrc(streamUrl, model.thumbnail_url, cameraParams, autoPlay)}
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
  const pageItems = filteredModels.slice(
    safePage * pageSize,
    (safePage + 1) * pageSize
  );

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

  // 查看详情
  const openDetail = (model: GalleryModelItem) => {
    setDetailModel(model);
  };

  const closeDetail = () => {
    setDetailModel(null);
  };

  const detailIsStreaming = useMemo(() => {
    if (!detailModel) return false;
    return !!(detailModel.has_streaming || detailModel.stream_url);
  }, [detailModel]);
  const detailStreamUrl = useMemo(() => {
    if (!detailModel) return '';
    return detailModel.stream_url || detailModel.model_url;
  }, [detailModel]);

  return (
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
                <GalleryHoverCard key={model.id} model={model} isZh={isZh} onDetail={openDetail} />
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

            <div className="gallery-modal-viewer">
              {detailIsStreaming ? (
                <div style={{ width: '100%', height: '100%', position: 'relative' }}>
                  <GalleryStreamCard model={detailModel} autoPlay />
                </div>
              ) : (
                <UniversalGaussianCardV3
                  modelUrl={detailModel.model_url}
                  modelFormat={detailModel.format}
                  autoCenter={true}
                  margin={2.5}
                  layout="featured"
                  enableControls={true}
                  autoRotate={true}
                  autoRotateSpeed={1.0}
                  showParticles={true}
                  showPlatform={true}
                  showLabels={true}
                  showTitle={true}
                  title={detailModel.name}
                  subtitle={`${detailModel.format.toUpperCase()} · 详情预览`}
                  showStats={true}
                  modelTransform={(detailModel.metadata_json?.renderConfig as RenderConfig | undefined)?.modelTransform}
                  onScreenshot={(dataUrl) => {
                    const a = document.createElement('a');
                    a.href = dataUrl;
                    a.download = `${detailModel.name}-${Date.now()}.png`;
                    a.click();
                  }}
                />
              )}
            </div>

            <div className="gallery-modal-footer">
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
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default GalleryPage;
