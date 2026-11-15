/**
 * 空间展厅（官网公开入口）
 * ========================
 * 列出全部**已发布**的展厅场景（后端 GET /api/v1/scenes/public，匿名可读）。
 * 点击卡片「查看」→ 整页跳转 /showroom?scene=<id>（复用 ShowroomPage 消费发布清单）。
 *
 * 布局对标官网 3D 展厅（暗色画廊卡片墙）：顶栏标题+计数，卡片 = 封面满铺 +
 * 底部名称条 + 元信息（商品数/标注数）。导航入口由后台 nav_menus（scope=website）
 * 控制——seed_space_halls_menu.py 负责幂等种子，后台「导航菜单管理」可再调整。
 */
import { useEffect, useState } from 'react';
import './SpaceHallsPage.css';
import { tf } from '@/i18n/dict';

interface PublicSceneCard {
  id: string;
  slug: string | null;
  name: string;
  coverUrl: string | null;
  productCount: number;
  hotspotCount: number;
  publishedAt: string | null;
}

export function SpaceHallsPage() {
  const [scenes, setScenes] = useState<PublicSceneCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch('/api/v1/scenes/public', { signal: ctrl.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        setScenes(Array.isArray(d?.data) ? d.data : []);
        setError(null);
      })
      .catch((e: Error) => {
        if (e.name === 'AbortError') return;
        setError(e.message || '加载失败');
      })
      .finally(() => setLoading(false));
    return () => ctrl.abort();
  }, []);

  const open = (s: PublicSceneCard) => {
    // 整页跳转：showroom 是独立全屏视图（自带发布清单加载），与官网壳解耦
    window.location.href = `/showroom?scene=${encodeURIComponent(s.id)}`;
  };

  return (
    <div className="sph">
      {/* ★ 页首提示行已移除：导航已有「空间展厅」标识，列表上方不再重复标题/计数 */}

      {error && (
        <div className="sph-status sph-status--error">
          展厅列表加载失败（{error}），请确认后端服务可用后刷新重试
        </div>
      )}
      {!error && loading && <div className="sph-status">{tf('加载中…')}</div>}
      {!error && !loading && scenes.length === 0 && (
        <div className="sph-status">
          还没有已发布的展厅
          <br />
          <span className="sph-status__hint">
            在后台「展厅场景编排」里选底模、摆商品、点「发布」，发布后会自动出现在这里
          </span>
        </div>
      )}

      <div className="sph-grid">
        {scenes.map((s) => (
          <button
            key={s.id}
            type="button"
            className="sph-card"
            onClick={() => open(s)}
            title={`进入「${s.name}」`}
          >
            {/* ★ 封面满铺整卡（对标官网模型卡）：标题/统计叠在图片底部渐变上，无独立 meta 区 */}
            {s.coverUrl ? (
              <img className="sph-card__cover" src={s.coverUrl} alt={s.name} loading="lazy" />
            ) : (
              <span className="sph-card__cover sph-card__cover--empty" aria-hidden>
                3D
              </span>
            )}
            <span className="sph-card__meta">
              <span className="sph-card__name">{s.name}</span>
              <span className="sph-card__info">
                {s.productCount} 件商品 · {s.hotspotCount} 处标注
              </span>
            </span>
            <span className="sph-card__hover">🔍 查看详情</span>
          </button>
        ))}
      </div>
    </div>
  );
}
