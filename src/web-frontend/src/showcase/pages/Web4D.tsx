/**
 * 4D 展厅 —— 「列表 → 点击进渲染」两级结构（用户明确的交互）。
 *
 * 视觉与交互**逐项对齐 4D 原生 Wall.tsx**（用户要求两边一致）：
 *   列表页：筛选胶囊（全部/4DGS）+ 搜索框 → 2/3/4 列自适应网格 →
 *           卡片 = 4:3 海报 + 悬浮 5 秒动态预览（webp，5s 后退回海报）+
 *           标题与 4DGS 徽标叠在海报底部渐变上（无 ▶ 圆圈、无顶部蓝标）
 *   播放页：全屏黑底画布（唯一一个 iframe）+ **浮动**顶栏（返回箭头 + 名称胶囊 +
 *           协议遥控按钮）+ **浮动**缩略轨（右侧悬浮，不占布局）+
 *           ←/→ 方向键切换、Esc 关闭、body 滚动锁定
 *
 * 三条硬约束：
 *  1. 不依赖 3D 的 store / 路由（apiBase 可覆盖 → 4D 自己也能跑同一份页面）
 *  2. 整页只有一个 iframe（引擎 55MB + ORT 21MB，每卡一个必爆 WebGPU 上下文）
 *  3. iframe 强制 embed=1 → 引擎隐藏自己的右侧调试面板（只留画面）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import './Web4D.css';

export interface Web4DItem {
  id: string;
  title?: string;
  poster?: string;
  preview?: string | null;
  url?: string;
  points?: string;
  duration?: number;
  segments?: number;
  mode?: string;
  group?: string;
}

interface Props {
  /** 后端 API 基址（默认同源）。4D 独立跑时传 '' 即可。 */
  apiBase?: string;
  /** 页面标题（当前不渲染成大标题，仅作为 a11y/空态文案） */
  title?: string;
}

/** 强制 embed=1：引擎据此给 body 加 .embed，隐藏时间轴/资产与渲染器/6DOF 面板。 */
function withEmbed(u: string): string {
  return u + (u.includes('?') ? '&' : '?') + 'embed=1';
}

export default function Web4DPage({ apiBase = '', title }: Props) {
  const [items, setItems] = useState<Web4DItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState<Web4DItem | null>(null);

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setError('');
    fetch(`${apiBase}/api/v1/web4d/asset-catalog`, { cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((d) => { if (!dead) setItems(Array.isArray(d?.items) ? d.items : []); })
      .catch((e) => { if (!dead) setError(String(e?.message || e)); })
      .finally(() => { if (!dead) setLoading(false); });
  }, [apiBase]);

  /* ── 列表页状态（对齐原生 Wall：筛选 + 搜索 + 悬浮动态预览）── */
  const [kind, setKind] = useState<'all' | '4dgs'>('all');
  const [q, setQ] = useState('');
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [previewDone, setPreviewDone] = useState<string | null>(null);

  // 悬浮 5 秒上限：超时隐藏动画层退回海报；重新移入会重播（与原生一致）
  useEffect(() => {
    if (!hoverId) return;
    const t = window.setTimeout(() => setPreviewDone(hoverId), 5000);
    return () => window.clearTimeout(t);
  }, [hoverId]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items.filter((it) =>
      (kind === 'all' || true) && (!s || (it.title || it.id).toLowerCase().includes(s))  // 目录内全是 4DGS，胶囊计数与原生同构
    );
  }, [items, kind, q]);

  /* ── 播放页：Esc 关闭 + ←/→ 切换 + body 滚动锁定（对齐原生）── */
  useEffect(() => {
    if (!playing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setPlaying(null); return; }
      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && filtered.length > 1) {
        const i = filtered.findIndex((c) => c.id === playing.id);
        if (i < 0) return;
        const j = (i + (e.key === 'ArrowRight' ? 1 : -1) + filtered.length) % filtered.length;
        const next = filtered[j];
        if (next?.url) { setPlaying(next); setPlayingState(true); }
      }
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [playing, filtered]);

  /* ── 协议遥控（__web4d v1：play/pause/seek，与引擎 embed/bridge.ts 对接）──
   * 为什么走协议而不是 embed=1 显示原生面板：原生 side-panel 是整列调试面板
   * （资产/FPS/SH），塞进来会破坏宿主布局；协议只透出**操控**（播放/暂停/定位），
   * 按钮由宿主浮动顶栏承载 —— 这正是 4D 插件化协议的设计初衷。 */
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [playingState, setPlayingState] = useState(true);   // selfplay=1 自动开播
  const seqRef = useRef(0);

  useEffect(() => {
    if (!playing) return;
    const onMsg = (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (!d || d.__web4d !== 'viewer') return;
      const t = d.type as string;
      if (t === 'ready') setPlayingState(true);            // 引擎就绪后 selfplay 自跑
      if (t === 'ack' && (d.result as any)?.playing !== undefined) {
        setPlayingState(Boolean((d.result as any).playing));
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [playing]);

  const sendCmd = (type: 'play' | 'pause' | 'seek', extra?: Record<string, unknown>) => {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    seqRef.current += 1;
    win.postMessage({ __web4d: 'host', v: 1, type, requestId: `w4d-${seqRef.current}`, ...extra }, window.location.origin);
  };
  const togglePlay = () => sendCmd(playingState ? 'pause' : 'play');

  const count = useMemo(() => items.length, [items]);

  if (loading) {
    return <div className="w4d-page"><div className="w4d-blank"><b>加载素材清单…</b></div></div>;
  }
  if (error) {
    return (
      <div className="w4d-page">
        <div className="w4d-blank w4d-blank-error">
          <b>加载失败：{error}</b>
        </div>
      </div>
    );
  }
  if (count === 0) {
    return (
      <div className="w4d-page">
        <div className="w4d-blank">
          <b>暂无已发布的 4D 作品</b>
          <span>在「3D 后台 → 4D 作品」上传后即可在这里显示</span>
        </div>
      </div>
    );
  }

  const counts = { all: count, '4dgs': count };
  const filterBtn = (key: 'all' | '4dgs', label: string) => (
    <button
      onClick={() => setKind(key)}
      className={`w4d-filter${kind === key ? ' is-active' : ''}`}
    >
      {label} <span className="w4d-filter-count">{counts[key]}</span>
    </button>
  );

  return (
    <div className="w4d-page" aria-label={title || '4D 作品'}>
      {/* 筛选条 + 搜索（对齐原生 Wall 布局） */}
      <div className="w4d-toolbar">
        {filterBtn('all', '全部')}
        {filterBtn('4dgs', '4DGS')}
        <div className="w4d-search">
          <span className="w4d-search-icon">⌕</span>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索案例"
          />
        </div>
      </div>

      {/* 单一连续网格：2/3/4 列自适应（对齐原生 grid-cols-2 md:3 xl:4 gap-4） */}
      <div className="w4d-grid">
        {filtered.map((it) => (
          <button
            key={it.id}
            className="w4d-card"
            onClick={() => it.url && setPlaying(it)}
            onMouseEnter={() => { setHoverId(it.id); setPreviewDone(null); }}
            onMouseLeave={() => { setHoverId(null); setPreviewDone(null); }}
            onFocus={() => { setHoverId(it.id); setPreviewDone(null); }}
            onBlur={() => { setHoverId(null); setPreviewDone(null); }}
            title={`${it.group || ''} · ${it.points || ''} · 悬浮看 5 秒动态`}
          >
            <span className="w4d-card-media">
              {it.poster
                ? <img src={it.poster} alt={`${it.title || it.id} 海报`} loading="lazy" />
                : <span className="w4d-card-empty">无海报</span>}
              {/* 悬浮动态预览：命中卡才挂载 animated WebP，5 秒后自动退回海报 */}
              {hoverId === it.id && it.preview && previewDone !== it.id && (
                <>
                  <img className="w4d-card-anim" src={it.preview} alt="" aria-hidden="true" />
                  <span className="w4d-anim-badge">5s 动态</span>
                </>
              )}
              {/* 标题与徽标全叠在海报上（原生同款，不再单独占一行 div） */}
              <span className="w4d-card-overlay">
                <span className="w4d-card-title">{it.title || it.id}</span>
                <span className="w4d-chip-green">4DGS</span>
              </span>
            </span>
          </button>
        ))}
      </div>

      {playing && (
        <div className="w4d-modal" role="dialog" aria-modal="true">
          {/* 画布：全屏黑底（原生同款 fixed inset-0） */}
          <div className="w4d-modal-body">
            <iframe
              key={playing.id}
              ref={frameRef}
              src={playing.url ? withEmbed(playing.url) : ''}
              title={playing.title || playing.id}
              allow="fullscreen; gamepad; xr-spatial-tracking"
            />
          </div>
          {/* 浮动顶栏：返回 + 名称胶囊 + 协议遥控（悬浮画布之上，不占布局） */}
          <header className="w4d-overlay-bar">
            <button className="w4d-icon-btn" onClick={() => setPlaying(null)} title="返回作品网格 (Esc)">←</button>
            <span className="w4d-name-chip">
              <span className="w4d-name">{playing.title || playing.id}</span>
              <span className="w4d-chip-green">4DGS</span>
            </span>
            <span className="w4d-overlay-actions">
              <button className="w4d-icon-btn" onClick={togglePlay} title={playingState ? '暂停（协议 play/pause）' : '播放'}>
                {playingState ? '⏸' : '▶'}
              </button>
              <button className="w4d-icon-btn" onClick={() => sendCmd('seek', { t: 0 })} title="回到第一帧">⟲</button>
              <button className="w4d-icon-btn" onClick={() => window.open(playing.url, '_blank')} title="在新窗口打开">↗</button>
            </span>
          </header>
          {/* 浮动缩略轨（原生 /wall 同款：absolute 悬浮画布上，画布全宽） */}
          {filtered.length > 1 && (
            <aside className="w4d-rail">
              {filtered.map((it) => (
                <button
                  key={it.id}
                  data-id={it.id}
                  className={`w4d-thumb${it.id === playing.id ? ' is-active' : ''}`}
                  onClick={() => { if (it.url) { setPlaying(it); setPlayingState(true); } }}
                  title={it.title || it.id}
                >
                  <span className="w4d-thumb-media">
                    {it.poster
                      ? <img src={it.poster} alt="" loading="lazy" />
                      : <span className="w4d-thumb-empty">◇</span>}
                    <span className="w4d-thumb-label">{it.title || it.id}</span>
                  </span>
                </button>
              ))}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
