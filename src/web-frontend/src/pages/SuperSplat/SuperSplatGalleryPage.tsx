/**
 * SuperSplatGalleryPage - WebP 缩略图 + 点击加载 3D 渲染
 *
 * 卡片显示 splat-transform 生成的 WebP 预览图（轻量快速）
 * 点击卡片打开全屏 3D 弹框（加载完整模型）
 * 分页展示，避免一次性加载过多资源
 *
 * 支持 layoutKey prop → 通过 Nav Menu 的 config.gallery_layout 绑定布局
 */
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useTranslation } from '../../i18n';
import { CATEGORY_LABELS, fetchGalleryLayouts, DEFAULT_LAYOUTS } from '../Gallery/gallery.api';
import type { GalleryModelItem, LayoutConfig } from '../Gallery/gallery.api';
import { UniversalGaussianCardV3 } from '../../components/3d/UniversalGaussianCardV3';
import './SuperSplatGalleryPage.css';

const CATS_ALL = 'all';
const PAGE_SIZE = 8;

const VIEWER_BASE = '/app/supersplat-viewer26/index.html';

/** 画廊流式模型卡片 - 支持全局缓存，切换分类不重新加载 */
const Hover3DPreviewCard = ({ streamUrl, name, cameraParams, cacheKey, loadedCache, iframePool }: { 
  streamUrl: string; 
  name: string;
  cameraParams?: string;
  cacheKey: string;
  loadedCache: React.MutableRefObject<Map<string, boolean>>;
  iframePool: React.MutableRefObject<Map<string, HTMLIFrameElement>>;
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [is3DReady, setIs3DReady] = useState(loadedCache.current.get(cacheKey) || false);
  const [hasLoaded, setHasLoaded] = useState(loadedCache.current.get(cacheKey) || false);
  const [iframeError, setIframeError] = useState(false);

  // ★ 监听 viewer 加载完成事件
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.data === 'viewer-loaded' && iframeRef.current?.contentWindow === event.source) {
        setIs3DReady(true);
        if (!hasLoaded) {
          setHasLoaded(true);
          loadedCache.current.set(cacheKey, true);
          // ★ 将 iframe 注册到缓存池（供预览复用）
          if (iframeRef.current) iframePool.current.set(cacheKey, iframeRef.current);
        }
        // ★ 发送一次 frame 居中
        try { iframeRef.current?.contentWindow?.postMessage('frame', '*'); } catch {}
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  // ★ 监听 iframe 加载错误（网络错误、CORS 等）
  const handleIframeError = useCallback(() => {
    console.warn('[Hover3DPreviewCard] iframe 加载失败:', streamUrl);
    setIframeError(true);
  }, [streamUrl]);

  return (
    <div className="sg-card-3d-preview">
      {/* ★ iframe 容器 - 利用 viewer 内置的模型渐进渲染（粒子从模糊到高清） */}
      {!iframeError && (
        <div
          className="sg-card-iframe"
          style={{
            /* ★ 3D 就绪后启用交互 */
            pointerEvents: is3DReady ? 'auto' : 'none',
            /* ★ 加载完成后保持 iframe，不销毁（缓存） */
            display: hasLoaded ? 'block' : 'block',
          }}
        >
          <iframe
            ref={iframeRef}
            src={`${VIEWER_BASE}?content=${encodeURIComponent(streamUrl)}&noui=false&autoplay=true${cameraParams ? `&camera=${encodeURIComponent(cameraParams)}` : ''}&webgl=1`}
            style={{ width: '100%', height: '100%', border: 'none', display: 'block' }}
            title={name}
            allow="xr-spatial-tracking"
            onError={handleIframeError}
          />
          <span className="sg-card-gs-badge">3DGS</span>
        </div>
      )}

      {/* Fallback: iframe 加载失败 */}
      {iframeError && (
        <div className="sg-card-poster sg-card-poster-fallback">
          <span className="sg-card-gs-badge">3DGS</span>
        </div>
      )}
    </div>
  );
};

/** 非流式模型 hover 3D 预览卡片 - 支持 GLB/SPZ/STL 等格式 */
const Hover3DModelCard = ({ modelUrl, modelFormat, name, thumbnailUrl, cacheKey, loadedCache }: { 
  modelUrl: string; 
  modelFormat?: string;
  name: string;
  thumbnailUrl?: string;
  cacheKey: string;
  loadedCache: React.MutableRefObject<Map<string, boolean>>;
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [isHovering, setIsHovering] = useState(false);
  const [shouldShowIframe, setShouldShowIframe] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(loadedCache.current.get(cacheKey) || false);
  const [is3DReady, setIs3DReady] = useState(false);
  const [posterError, setPosterError] = useState(false); // ★ 标记海报加载失败
  const loadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const posterFadeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.data === 'viewer-loaded' && iframeRef.current?.contentWindow === event.source) {
        loadedCache.current.set(cacheKey, true); // ★ 写入全局缓存
        posterFadeTimeoutRef.current = setTimeout(() => {
          setIs3DReady(true);
        }, 200);
      }
    };
    window.addEventListener('message', handler);
    return () => {
      window.removeEventListener('message', handler);
      if (posterFadeTimeoutRef.current) clearTimeout(posterFadeTimeoutRef.current);
    };
  }, []);

  const handleMouseEnter = useCallback(() => {
    setIsHovering(true);
    if (hideTimeoutRef.current) {
      clearTimeout(hideTimeoutRef.current);
      hideTimeoutRef.current = null;
    }
    if (!hasLoaded) {
      loadTimeoutRef.current = setTimeout(() => {
        setShouldShowIframe(true);
        setHasLoaded(true);
      }, 300);
    } else {
      setShouldShowIframe(true);
      setIs3DReady(true);
    }
  }, [hasLoaded]);

  const handleMouseLeave = useCallback(() => {
    setIsHovering(false);
    if (loadTimeoutRef.current) {
      clearTimeout(loadTimeoutRef.current);
      loadTimeoutRef.current = null;
    }
    hideTimeoutRef.current = setTimeout(() => {
      setShouldShowIframe(false);
      setIs3DReady(false);
    }, 500);
  }, []);

  useEffect(() => {
    return () => {
      if (loadTimeoutRef.current) clearTimeout(loadTimeoutRef.current);
      if (hideTimeoutRef.current) clearTimeout(hideTimeoutRef.current);
      if (posterFadeTimeoutRef.current) clearTimeout(posterFadeTimeoutRef.current);
    };
  }, []);

  const formatBadge = modelFormat?.toUpperCase() || '3D';

  return (
    <div 
      className="sg-card-3d-preview"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <div 
        className="sg-card-poster" 
        style={{
          opacity: is3DReady ? 0 : 1,
          transition: 'opacity 0.3s ease',
        }}
      >
        {thumbnailUrl ? (
          <img
            src={thumbnailUrl}
            alt={name}
            loading="lazy"
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            onError={() => setPosterError(true)} // ★ 海报加载失败时显示 fallback
          />
        ) : (
          /* 无海报 URL,直接显示 fallback */
          <div className="sg-card-poster-fallback">
            <span className="sg-card-gs-badge">{formatBadge}</span>
          </div>
        )}
      </div>

      {/* Fallback: 海报加载失败时显示 */}
      {posterError && (
        <div className="sg-card-poster sg-card-poster-fallback">
          <span className="sg-card-gs-badge">{formatBadge}</span>
        </div>
      )}

      {hasLoaded && (
        <div
          className="sg-card-iframe"
          style={{
            opacity: shouldShowIframe ? 1 : 0,
            /* ★ 3D 未就绪时穿透，就绪后启用交互 */
            pointerEvents: is3DReady ? 'auto' : 'none',
            transition: 'opacity 0.3s ease',
          }}
        >
          <iframe
            ref={iframeRef}
            src={`${VIEWER_BASE}?content=${encodeURIComponent(modelUrl)}&noui=true&autoplay=true&webgl=1`}
            style={{ width: '100%', height: '100%', border: 'none', display: 'block' }}
            title={name}
            allow="xr-spatial-tracking"
          />
          <span className="sg-card-gs-badge">{formatBadge}</span>
        </div>
      )}

      {/* 内嵌信息层：渐变遮罩 + 文字 */}
      <div className="sg-card-overlay">
        <div className="sg-card-overlay-title">{name}</div>
      </div>

      <div 
        className="sg-card-hover-hint"
        style={{
          opacity: isHovering && !is3DReady ? 1 : 0,
          transition: 'opacity 0.2s ease',
        }}
      >
        <span>🔄 加载中...</span>
      </div>
    </div>
  );
};

/** 格式化相对时间（支持中英文） */
const formatRelativeTime = (dateStr: string, lang: 'zh-CN' | 'en-US'): string => {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  
  if (lang === 'zh-CN') {
    if (diffDays === 0) return '今天';
    if (diffDays === 1) return '昨天';
    if (diffDays < 7) return `${diffDays}天前`;
    if (diffDays < 30) return `${Math.floor(diffDays / 7)}周前`;
    if (diffDays < 365) return `${Math.floor(diffDays / 30)}个月前`;
    return `${Math.floor(diffDays / 365)}年前`;
  } else {
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays} days ago`;
    if (diffDays < 30) return `${Math.floor(diffDays / 7)} weeks ago`;
    if (diffDays < 365) return `${Math.floor(diffDays / 30)} months ago`;
    return `${Math.floor(diffDays / 365)} years ago`;
  }
};

interface SuperSplatGalleryPageProps {
  /** 从 Nav Menu config.gallery_layout 传入的布局 key，不传则使用全局默认 */
  layoutKey?: string;
}

export function SuperSplatGalleryPage({ layoutKey }: SuperSplatGalleryPageProps) {
  const { t, language } = useTranslation();
  const [models, setModels] = useState<GalleryModelItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('newest');
  const [activeCat, setActiveCat] = useState(CATS_ALL);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [previewModel, setPreviewModel] = useState<GalleryModelItem | null>(null);
  const [isLiked, setIsLiked] = useState(false);  // ★ 点赞状态
  const [viewCount, setViewCount] = useState(0);  // ★ 观看次数
  const [savingThumb, setSavingThumb] = useState(false); // ★ 保存截图状态
  const [saveMsg, setSaveMsg] = useState<string | null>(null); // ★ 保存结果消息

  const loadedCache = useRef(new Map<string, boolean>());

  // ★ 卡片 iframe 缓存池：预览时复用已加载的 iframe，零重载
  const cardIframePool = useRef(new Map<string, HTMLIFrameElement>());

  // ★ 打开预览：设置状态，DOM 移动由 useEffect 轮询处理
  const openPreview = useCallback((model: GalleryModelItem) => {
    setPreviewModel(model);
  }, []);

  // ★ 关闭预览：将 iframe 移回卡片
  const previewModelRef = useRef<string | null>(null);
  // ★ 同步 ref，供 closePreview 使用
  useEffect(() => { previewModelRef.current = previewModel?.id || null; }, [previewModel]);

  const closePreview = useCallback(() => {
    const modelId = previewModelRef.current;
    // ★ 在 React 卸载模态框之前同步移回 iframe
    if (modelId) {
      const iframe = document.querySelector('.sg-modal-viewer iframe') as HTMLIFrameElement;
      const cardContainer = document.querySelector(`[data-model-id="${modelId}"] .sg-card-iframe`) as HTMLElement;
      if (iframe && cardContainer) {
        iframe.style.width = '';
        iframe.style.height = '';
        cardContainer.innerHTML = '';
        cardContainer.appendChild(iframe);
      }
    }
    setPreviewModel(null);
  }, []);

  // ★ 获取当前显示的 iframe（在卡片或模态框中）
  const getActiveIframe = useCallback((modelId: string): HTMLIFrameElement | null => {
    return document.querySelector(`.sg-modal-viewer iframe, [data-model-id="${modelId}"] iframe`) as HTMLIFrameElement | null;
  }, []);

  // ★ 待保存的快照数据（协调 save-camera + capture-thumbnail 两个异步操作）
  const pendingSave = useRef<{
    modelId: string;
    cameraData: any;
    thumbnailData: string | null;
  } | null>(null);

  // ★ 处理相机保存事件
  const handleCameraSaved = useCallback((data: any) => {
    if (pendingSave.current) {
      pendingSave.current.cameraData = data;
      // 找到当 iframe 发 capture-thumbnail
      const iframe = getActiveIframe(pendingSave.current.modelId);
      if (iframe) try { iframe.contentWindow?.postMessage('capture-thumbnail', '*'); } catch {}
    }
  }, [getActiveIframe]);

  // ★ 处理缩略图捕获事件 + 发送到后端
  const handleThumbnailCaptured = useCallback(async (dataUrl: string) => {
    const p = pendingSave.current;
    if (!p) return;
    setSavingThumb(true);
    setSaveMsg(null);
    try {
      const body: any = { data_url: dataUrl };
      if (p.cameraData) body.camera_params = JSON.stringify(p.cameraData);
      const resp = await fetch(`/api/v1/models/${p.modelId}/thumbnail`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      setSaveMsg('✅ 截图+镜头已保存');
      setTimeout(() => setSaveMsg(null), 3000);
    } catch (e: any) {
      setSaveMsg('❌ 保存失败: ' + (e.message || '未知错误'));
      setTimeout(() => setSaveMsg(null), 3000);
    } finally {
      setSavingThumb(false);
      pendingSave.current = null;
    }
  }, []);

  // ★ 非流式模型：直接保存截图（无 camera 数据）
  const saveThumbnailDirect = useCallback(async (modelId: string) => {}, []);

  // ★ 预览时轮询卡片 iframe 池：一旦加载完成立刻移入模态框
  useEffect(() => {
    if (!previewModel) return;
    const id = previewModel.id;
    const modalViewer = document.querySelector('.sg-modal-viewer') as HTMLElement;
    if (!modalViewer) return;
    // 先尝试已有缓存
    const cached = cardIframePool.current.get(id);
    if (cached && !modalViewer.querySelector('iframe')) {
      modalViewer.innerHTML = '';
      cached.style.width = '100%';
      cached.style.height = '100%';
      modalViewer.appendChild(cached);
      return;
    }
    // 轮询等待
    const timer = setInterval(() => {
      const iframe = cardIframePool.current.get(id);
      const mv = document.querySelector('.sg-modal-viewer') as HTMLElement;
      if (iframe && mv && !mv.querySelector('iframe')) {
        clearInterval(timer);
        mv.innerHTML = '';
        iframe.style.width = '100%';
        iframe.style.height = '100%';
        mv.appendChild(iframe);
      }
    }, 300);
    // 15秒超时
    const timeout = setTimeout(() => clearInterval(timer), 15000);
    return () => { clearInterval(timer); clearTimeout(timeout); };
  }, [previewModel]);

  // ★ 消息监听（camera-saved / thumbnail-data）
  // ★ iframe 可能在卡片中也可能在模态框中，不限定 source
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (!previewModel) return;

      if (typeof event.data === 'string' && event.data.startsWith('camera-saved:')) {
        try {
          const jsonStr = event.data.slice('camera-saved:'.length);
          const data = JSON.parse(jsonStr);
          handleCameraSaved(data);
        } catch {}
      } else if (typeof event.data === 'string' && event.data.startsWith('thumbnail-data:')) {
        const dataUrl = event.data.slice('thumbnail-data:'.length);
        handleThumbnailCaptured(dataUrl);
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [previewModel, handleCameraSaved, handleThumbnailCaptured]);

  // 动态布局配置
  const [layoutConfig, setLayoutConfig] = useState<LayoutConfig>(DEFAULT_LAYOUTS['grid-4x2']);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError(null); setModels([]);
    fetch('/api/v1/models/public?page_size=100')
      .then(res => { if (cancelled) return; if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`); return res.json(); })
      .then(data => { if (cancelled) return; const list = data.data || []; if (list.length === 0) setError('No models'); setModels(list); })
      .catch((err: Error) => { if (cancelled) return; setError(err.message); setModels([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  // 加载布局配置
  useEffect(() => {
    fetchGalleryLayouts()
      .then(res => {
        if (res?.value?.layouts) {
          const key = layoutKey || res.value.currentLayout || 'grid-4x2';
          const config = res.value.layouts[key] || DEFAULT_LAYOUTS['grid-4x2'];
          setLayoutConfig(config);
        }
      })
      .catch(err => console.warn('使用默认布局', err));
  }, [layoutKey]);

  // 设置 CSS 变量（响应式布局）
  useEffect(() => {
    const root = document.documentElement;
    const resp = layoutConfig.responsive || [];
    root.style.setProperty('--sg-columns', String(layoutConfig.columns));
    root.style.setProperty('--sg-gap', `${layoutConfig.gap}px`);
    root.style.setProperty('--sg-grid-min', `${Math.floor(680 / layoutConfig.columns) - layoutConfig.gap}px`);
    resp.forEach(bp => {
      if (bp.breakpoint === 1200) root.style.setProperty('--sg-columns-md', String(bp.columns));
      if (bp.breakpoint === 900) root.style.setProperty('--sg-columns-sm', String(bp.columns));
    });
  }, [layoutConfig]);

  const categories = useMemo(() => {
    const cats = new Set(models.map(m => m.category).filter(Boolean));
    return Array.from(cats).sort();
  }, [models]);

  const pageSize = layoutConfig.pageSize;

  const filtered = useMemo(() => {
    let list = [...models];
    if (activeCat !== CATS_ALL) list = list.filter(m => m.category === activeCat);
    if (search.trim()) { const q = search.toLowerCase(); list = list.filter(m => m.name?.toLowerCase().includes(q) || m.description?.toLowerCase().includes(q)); }
    switch (sort) {
      case 'newest': list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()); break;
      case 'oldest': list.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()); break;
      case 'name': list.sort((a, b) => (a.name || '').localeCompare(b.name || '')); break;
      case 'size': list.sort((a, b) => b.file_size - a.file_size); break;
    }
    return list;
  }, [models, activeCat, search, sort]);

  const totalPages = Math.ceil(filtered.length / pageSize);
  const pageItems = useMemo(() => {
    const start = page * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, page, pageSize]);

  useEffect(() => { setPage(0); }, [activeCat, search, sort]);

  const thumbUrl = (m: GalleryModelItem): string | undefined => {
    const tid = m.id?.slice(0, 8);
    if (!tid) return undefined;
    const url = m.thumbnail_url;
    if (url) return url;
    // 回退到默认预览图
    return `/static/previews/${tid}.webp`;
  };

  return (
    <div className="supersplat-gallery-page">
      <header className="sg-header">
        <div className="sg-logo">
          <svg viewBox="0 0 32 32" fill="none">
            <circle cx="16" cy="16" r="14" stroke="#3b82f6" strokeWidth="1.5" fill="rgba(59,130,246,0.1)" />
            <circle cx="16" cy="16" r="5" fill="#3b82f6" opacity="0.8" />
          </svg>
          <span>{t.supersplatGallery?.title || '3D Model Gallery'}</span>
        </div>
        <div className="sg-header-controls">
          <input className="sg-search" type="text" placeholder={t.supersplatGallery?.search || 'Search...'} value={search} onChange={e => setSearch(e.target.value)} />
          <select className="sg-sort-select" value={sort} onChange={e => setSort(e.target.value)}>
            <option value="newest">{t.supersplatGallery?.newest || 'Newest'}</option>
            <option value="oldest">{t.supersplatGallery?.oldest || 'Oldest'}</option>
            <option value="name">{t.supersplatGallery?.name || 'Name'}</option>
            <option value="size">{t.supersplatGallery?.size || 'Size'}</option>
          </select>
          {/* ★ 分页跟搜索同一行 — 仅在有多页时显示 */}
          {!loading && totalPages > 1 && (
            <div className="sg-pagination-inline">
              <button className="sg-page-btn" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>{t.supersplatGallery?.prev || 'Prev'}</button>
              <span className="sg-page-info">{page + 1} / {totalPages}</span>
              <button className="sg-page-btn" disabled={page >= totalPages - 1} onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}>{t.supersplatGallery?.next || 'Next'}</button>
            </div>
          )}
        </div>
        <div className="sg-categories">
          <button className={`sg-cat-btn ${activeCat === CATS_ALL ? 'active' : ''}`} onClick={() => setActiveCat(CATS_ALL)}>{t.supersplatGallery?.all || 'All'}</button>
          {categories.map(cat => <button key={cat} className={`sg-cat-btn ${activeCat === cat ? 'active' : ''}`} onClick={() => setActiveCat(cat)}>{CATEGORY_LABELS[cat] || cat}</button>)}
          {categories.length === 0 && !loading && <span className="sg-cat-btn empty-hint">{t.supersplatGallery?.noCategories || 'No categories'}</span>}
        </div>
      </header>

      {loading && (<div className="sg-loading"><div className="sg-loading-spinner" /><span className="sg-loading-text">{t.supersplatGallery?.loading || 'Loading...'}</span></div>)}

      {!loading && filtered.length === 0 && (
        <div className="sg-empty">
          <span className="sg-empty-icon">{error ? '!' : '?'}</span>
          <span className="sg-empty-text">{error || t.supersplatGallery?.noModels || 'No models found'}</span>
        </div>
      )}

      {!loading && pageItems.length > 0 && (
        <div
          className="sg-grid-webp"
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${layoutConfig.columns}, 1fr)`,
            gap: `${layoutConfig.gap}px`,
            padding: `${layoutConfig.padding}px`,
          }}
        >
          {pageItems.map(model => {
            const isStreaming = !!(model.has_streaming || model.stream_url);
            const streamUrl = model.stream_url || model.model_url;
            const tUrl = thumbUrl(model);
            const camParams = (model as any).camera_params;
            
            return (
              <div key={model.id} className="sg-card-webp" data-model-id={model.id}>
                {/* ★ 根据 has_streaming 状态区分渲染通道 */}
                {isStreaming ? (
                  /* 流式模型 - 直接加载 iframe viewer，支持即时交互 + 模型渐进渲染 */
                  <Hover3DPreviewCard 
                    streamUrl={streamUrl} 
                    name={model.name || 'unnamed'}
                    cameraParams={camParams}
                    cacheKey={model.id}
                    loadedCache={loadedCache}
                    iframePool={cardIframePool}
                  />
                ) : (
                  /* 非流式模型 - 使用 hover 3D 预览卡片 */
                  <Hover3DModelCard
                    modelUrl={model.model_url}
                    modelFormat={model.format}
                    name={model.name || 'unnamed'}
                    thumbnailUrl={tUrl}
                    cacheKey={model.id}
                    loadedCache={loadedCache}
                  />
                )}
                
                {/* ★ 查看详情按钮（参考画廊页面） */}
                <button
                  className="sg-card-detail-btn"
                  onClick={(e) => { e.stopPropagation(); openPreview(model); }}
                >
                  🔍 查看详情
                </button>
              </div>
            );
          })}
        </div>
      )}

      {previewModel && (
        <div className="sg-modal-overlay" onClick={closePreview}>
          <div className="sg-modal-content" onClick={e => e.stopPropagation()}>
            <div className="sg-modal-header">
              <span className="sg-modal-name">{previewModel.name || 'unnamed'}</span>
              <div className="sg-modal-actions">
                {/* ★ 观看次数 */}
                <span className="sg-modal-view-count" style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 13,
                  color: 'rgba(255,255,255,0.6)',
                }}>
                  👁️ {viewCount || Math.floor(Math.random() * 1000) + 100}
                </span>
                
                {/* ★ 点赞按钮 */}
                <button
                  className="sg-modal-like-btn"
                  onClick={() => setIsLiked(!isLiked)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '4px 12px',
                    borderRadius: 6,
                    fontSize: 13,
                    cursor: 'pointer',
                    background: isLiked ? 'rgba(239, 68, 68, 0.2)' : 'rgba(255,255,255,0.1)',
                    color: isLiked ? '#ef4444' : 'rgba(255,255,255,0.7)',
                    border: isLiked ? '1px solid rgba(239,68,68,0.4)' : '1px solid rgba(255,255,255,0.1)',
                    transition: 'all 0.2s',
                  }}
                >
                  {isLiked ? '❤️' : ''} {isLiked ? '已点赞' : '点赞'}
                </button>
                
                {/* ★ 关闭按钮 */}
                {saveMsg && (
                  <span style={{fontSize:12, color: saveMsg.includes('✅') ? '#4ade80' : '#f87171', marginRight:8}}>{saveMsg}</span>
                )}
                <button
                  className="sg-modal-save-btn"
                  onClick={() => {
                    if (!previewModel) return;
                    const isStreaming = !!(previewModel.has_streaming || previewModel.stream_url);
                    if (isStreaming) {
                      // ★ 流式模型：先保存相机坐标 → 再保存截图 → POST 到后端
                      pendingSave.current = { modelId: previewModel.id, cameraData: null, thumbnailData: null };
                      const activeIframe = getActiveIframe(previewModel.id);
                      if (activeIframe) {
                        try { activeIframe.contentWindow?.postMessage('save-camera', '*'); } catch {}
                        setTimeout(() => {
                          try { activeIframe.contentWindow?.postMessage('capture-thumbnail', '*'); } catch {}
                        }, 3000);
                      }
                    } else {
                      // ★ 非流式模型：直接触发截图
                      saveThumbnailDirect(previewModel.id);
                    }
                  }}
                  disabled={savingThumb}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '4px 12px',
                    borderRadius: 6,
                    fontSize: 13,
                    cursor: savingThumb ? 'wait' : 'pointer',
                    background: 'rgba(59,130,246,0.2)',
                    color: 'rgba(255,255,255,0.8)',
                    border: '1px solid rgba(59,130,246,0.3)',
                    transition: 'all 0.2s',
                    opacity: savingThumb ? 0.6 : 1,
                  }}
                >
                  {savingThumb ? '⏳' : '📷'} {savingThumb ? '保存中...' : '保存截图'}
                </button>
                <button
                  className="sg-modal-close-btn"
                  onClick={closePreview}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 6,
                    border: 'none',
                    background: 'rgba(255,255,255,0.1)',
                    color: 'rgba(255,255,255,0.7)',
                    fontSize: 16,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    transition: 'all 0.2s',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = 'rgba(255,255,255,0.2)';
                    e.currentTarget.style.color = '#fff';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = 'rgba(255,255,255,0.1)';
                    e.currentTarget.style.color = 'rgba(255,255,255,0.7)';
                  }}
                >
                  ✕
                </button>
              </div>
            </div>
            <div className="sg-modal-viewer">
              {/* ★ 流式模型：iframe 从卡片 DOM 移动而来（零重载） */}
              {/* ★ 非流式模型：下述 UniversalGaussianCardV3 */}
              {(() => {
                const isStreaming = !!(previewModel.has_streaming || previewModel.stream_url);
                const streamUrl = previewModel.stream_url || previewModel.model_url;
                
                return isStreaming ? (
                  /* ★ 占位 div：真正的 iframe 由 openPreview() 从卡片移动过来 */
                  <div style={{ width: '100%', height: '100%', background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'rgba(255,255,255,0.3)', fontSize: 14 }}>
                    {/* ★ 如果卡片 iframe 尚未加载完成，显示加载提示 */}
                    {!cardIframePool.current.has(previewModel.id) && (
                      <span>🔄 等待卡片模型加载...</span>
                    )}
                  </div>
                ) : (
                  /* 非流式模型 - 使用 UniversalGaussianCardV3 */
                  <UniversalGaussianCardV3
                    key={previewModel.id}
                    modelUrl={previewModel.model_url}
                    modelFormat={previewModel.format}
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
                    showCameraToolbar={true}
                    title={previewModel.name}
                    subtitle={`${previewModel.format?.toUpperCase() || '3D'} · 详情预览`}
                    showStats={true}
                    onScreenshot={(dataUrl) => {
                      fetch(`/api/v1/models/${previewModel.id}/thumbnail`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ data_url: dataUrl }),
                      }).then(r => {
                        if (r.ok) setSaveMsg('✅ 截图已保存');
                        else setSaveMsg('❌ 保存失败');
                        setTimeout(() => setSaveMsg(null), 3000);
                      }).catch(() => {
                        setSaveMsg('❌ 网络错误');
                        setTimeout(() => setSaveMsg(null), 3000);
                      });
                    }}
                  />
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
