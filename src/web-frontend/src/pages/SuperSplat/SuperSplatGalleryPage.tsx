/**
 * SuperSplatGalleryPage - WebP 缩略图 + 点击加载 3D 渲染
 *
 * 卡片显示 splat-transform 生成的 WebP 预览图（轻量快速）
 * 点击卡片打开全屏 3D 弹框（加载完整模型）
 * 分页展示，避免一次性加载过多资源
 */
import { useState, useEffect, useMemo, useCallback } from 'react';
import { CATEGORY_LABELS, formatFileSize } from '../Gallery/gallery.api';
import type { GalleryModelItem } from '../Gallery/gallery.api';
import { PlaycanvasViewer } from '../../components/3d/PlaycanvasViewer';
import './SuperSplatGalleryPage.css';
const CATS_ALL = 'all';
const PAGE_SIZE = 8;

export function SuperSplatGalleryPage() {
  const [models, setModels] = useState<GalleryModelItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('newest');
  const [activeCat, setActiveCat] = useState(CATS_ALL);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [previewModel, setPreviewModel] = useState<GalleryModelItem | null>(null);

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

  const categories = useMemo(() => {
    const cats = new Set(models.map(m => m.category).filter(Boolean));
    return Array.from(cats).sort();
  }, [models]);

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

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const pageItems = useMemo(() => {
    const start = page * PAGE_SIZE;
    return filtered.slice(start, start + PAGE_SIZE);
  }, [filtered, page]);

  useEffect(() => { setPage(0); }, [activeCat, search, sort]);

  const closePreview = useCallback(() => { setPreviewModel(null); }, []);

  const thumbUrl = (m: GalleryModelItem) => {
    const tid = m.id?.slice(0, 8);
    if (!tid) return null;
    // 检查后端是否返回预览图标志
    if ((m as any).has_preview || (m as any).thumbnail_url) {
      return (m as any).thumbnail_url || `/static/previews/${tid}.webp`;
    }
    // 尝试默认路径，但未就绪时显示备用图标
    return `/static/previews/${tid}.webp`;
  };

  return (
    <div className="supersplat-gallery-page">
      <div style={{ position: 'fixed', bottom: 12, right: 12, background: loading ? '#f59e0b' : error ? '#ef4444' : '#22c55e', color: '#000', padding: '6px 14px', borderRadius: 8, fontSize: 13, fontWeight: 700, zIndex: 99999, boxShadow: '0 2px 8px rgba(0,0,0,0.5)' }}>
        {loading ? 'LOADING' : error ? `ERR:${error}` : `${filtered.length} models`}
      </div>

      <header className="sg-header">
        <div className="sg-logo">
          <svg viewBox="0 0 32 32" fill="none">
            <circle cx="16" cy="16" r="14" stroke="#3b82f6" strokeWidth="1.5" fill="rgba(59,130,246,0.1)" />
            <circle cx="16" cy="16" r="5" fill="#3b82f6" opacity="0.8" />
          </svg>
          <span>3D Model Gallery</span>
        </div>
        <div className="sg-header-controls">
          <input className="sg-search" type="text" placeholder="Search..." value={search} onChange={e => setSearch(e.target.value)} />
          <select className="sg-sort-select" value={sort} onChange={e => setSort(e.target.value)}>
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
            <option value="name">Name</option>
            <option value="size">Size</option>
          </select>
        </div>
        <div className="sg-categories">
          <button className={`sg-cat-btn ${activeCat === CATS_ALL ? 'active' : ''}`} onClick={() => setActiveCat(CATS_ALL)}>All</button>
          {categories.map(cat => <button key={cat} className={`sg-cat-btn ${activeCat === cat ? 'active' : ''}`} onClick={() => setActiveCat(cat)}>{CATEGORY_LABELS[cat] || cat}</button>)}
          {categories.length === 0 && !loading && <span className="sg-cat-btn empty-hint">No categories</span>}
        </div>
      </header>

      {loading && (<div className="sg-loading"><div className="sg-loading-spinner" /><span className="sg-loading-text">Loading...</span></div>)}

      {!loading && filtered.length === 0 && (
        <div className="sg-empty">
          <span className="sg-empty-icon">{error ? '!' : '?'}</span>
          <span className="sg-empty-text">{error || 'No models found'}</span>
        </div>
      )}

      {!loading && pageItems.length > 0 && (
        <div className="sg-grid-webp">
          {pageItems.map(model => (
            <div key={model.id} className="sg-card-webp" onClick={() => setPreviewModel(model)}>
                <div className="sg-card-img-wrap">
                <img
                  src={thumbUrl(model)}
                  alt={model.name}
                  loading="lazy"
                  onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; (e.currentTarget.parentElement!.querySelector('.sg-fallback') as HTMLElement).style.display = 'flex'; }}
                />
                <div className="sg-fallback" style={{ display: 'none', width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center', flexDirection:'column', background: 'rgba(30,30,60,0.6)' }}>
                  <span style={{fontSize:32,opacity:0.5}}>🧊</span>
                  <span style={{fontSize:11,opacity:0.35,marginTop:4}}>{model.format?.toUpperCase() || '3D'}</span>
                </div>
                <span className="sg-format-badge">{model.format?.toUpperCase()}</span>
              </div>
              <div className="sg-card-webp-info">
                <div className="sg-card-webp-name">{model.name || 'unnamed'}</div>
                <div className="sg-card-webp-meta">
                  <span>{CATEGORY_LABELS[model.category] || model.category}</span>
                  <span>{formatFileSize(model.file_size)}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {!loading && totalPages > 1 && (
        <div className="sg-pagination">
          <button className="sg-page-btn" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>Prev</button>
          <span className="sg-page-info">{page + 1} / {totalPages}</span>
          <button className="sg-page-btn" disabled={page >= totalPages - 1} onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}>Next</button>
        </div>
      )}

      {previewModel && (
        <div className="sg-modal-overlay" onClick={closePreview}>
          <div className="sg-modal-content" onClick={e => e.stopPropagation()}>
            <button className="sg-modal-close" onClick={closePreview}>X</button>
            <div className="sg-modal-header">
              <span className="sg-modal-name">{previewModel.name || 'unnamed'}</span>
              <div className="sg-modal-actions">
                <button className="sg-modal-open-btn" onClick={() => {
                  fetch(`/api/v1/models/${previewModel.id}/view`, { method: 'POST' }).catch(() => {});
                  window.open(`/admin/settings/streaming-test?model=${encodeURIComponent(previewModel.model_url)}&name=${encodeURIComponent(previewModel.name)}`, '_blank');
                  closePreview();
                }}>Open in Viewer</button>
              </div>
            </div>
            <div className="sg-modal-viewer">
              <PlaycanvasViewer
                key={previewModel.id}
                modelUrl={(() => {
                  let url = previewModel.stream_url || previewModel.model_url;
                  if (!previewModel.stream_url && url.includes('/output.ply')) {
                    url = url.replace('/output.ply', '/meta.json');
                  }
                  return url;
                })()}
                hideUI={false}
                showStats={true}
                forceWebGL={true}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
