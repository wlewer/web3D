/**
 * ShowroomPage —— 3DGS 空间展厅 · 前台三栏消费端（E3）
 *
 * 规格：docs/02-设计文档/3DGS空间展厅-三栏联动交互设计-v2.0.md
 *   顶栏（品牌/分类 Tab/本厅信息/巡航/全屏）
 *   左栏 260px 标注列表 · 中栏 3DGS 主视口（编号热点 + 底部标题浮层）
 *   右栏 320px 商品详情（ProductPanel）
 *
 * 数据：GET /api/v1/scenes/public/{id}/manifest（匿名，仅 published）
 * 入口：/showroom?scene=<sceneId>
 *
 * 渲染复用（与编排器同一套实现，格式支持矩阵只有一份）：
 *   - 空间底模：Base3DViewer
 *   - 商品实例挂载：useSceneInstances（多格式两族共融）
 *   - 编号热点投影：useHotspotProjection（每帧 project）
 *
 * @date 2026-09-12
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Spin } from 'antd';
import * as THREE from 'three';
import { Base3DViewer, type Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { useSceneInstances } from '@/admin/modules/scene-composer/hooks/useSceneInstances';
import { useHotspotProjection } from '@/admin/modules/scene-composer/hooks/useHotspotProjection';
import { isStreamInstance } from '@/admin/modules/scene-composer/format';
import { resolveModelUrl } from '@/admin/modules/scene-composer/api';
import type { SceneInstance } from '@/admin/modules/scene-composer/types';
import { normalizeTransform } from '@/admin/modules/scene-composer/types';
import { fetchPublicManifest, sceneIdFromUrl, type ManifestProduct, type SceneManifest } from './manifestClient';
import { ProductPanel } from './ProductPanel';
import './showroom.css';

/** 选中商品 → 相机原地聚焦（规格 §3.2：不切场景，保留空间认知） */
function flyToProduct(viewer: Base3DViewerRef | null, cam: THREE.Camera | null, p: ManifestProduct) {
  if (!viewer || !cam) return;
  const anchor = p.hotspot?.worldAnchor ?? p.transform.position;
  const target = new THREE.Vector3(...anchor);
  // 观察距离：有实高按实高推（1.8 倍），否则 1.6m 兜底
  const realH = p.fit?.realHeightMm ? p.fit.realHeightMm / 1000 : 0;
  const dist = realH > 0 ? Math.max(realH * 1.8, 1.2) : 1.6;
  const dir = cam.position.clone().sub(target);
  if (dir.lengthSq() < 1e-6) dir.set(0.3, 0.5, 1);
  dir.normalize().multiplyScalar(dist);
  const pos = target.clone().add(dir);
  pos.y = Math.max(pos.y, target.y + dist * 0.25); // 轻微俯角
  viewer.loadCameraConfig({
    position: [pos.x, pos.y, pos.z],
    target: [target.x, target.y, target.z],
    zoom: 1,
  });
}

export function ShowroomPage() {
  const sceneId = sceneIdFromUrl();

  const [manifest, setManifest] = useState<SceneManifest | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!sceneId);
  const [ready, setReady] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [category, setCategory] = useState<string>('全部');
  const [cruising, setCruising] = useState(false);

  const viewerRef = useRef<Base3DViewerRef>(null);
  const camRef = useRef<THREE.Camera | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  // ── 拉取公开清单 ──
  useEffect(() => {
    if (!sceneId) return;
    let cancelled = false;
    setLoading(true);
    fetchPublicManifest(sceneId)
      .then((m) => {
        if (cancelled) return;
        setManifest(m);
        setLoadError(null);
        setCruising(!!m.cruise?.enabled);
      })
      .catch((e: Error) => !cancelled && setLoadError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [sceneId]);

  const products = manifest?.products ?? [];

  // 分类 Tab（规格 §2 顶栏）
  const categories = useMemo(() => {
    const set = new Set<string>();
    products.forEach((p) => p.info?.category && set.add(p.info.category));
    return ['全部', ...Array.from(set)];
  }, [products]);

  const visibleProducts = useMemo(
    () => (category === '全部' ? products : products.filter((p) => p.info?.category === category)),
    [products, category],
  );

  // manifest 商品 → 编排器 SceneInstance 形状（挂载/投影 hook 的输入契约）
  const instances: SceneInstance[] = useMemo(
    () =>
      products.map((p) => ({
        instanceId: p.productKey,
        alias: p.alias,
        model: {
          modelId: p.model.modelId ?? p.productKey,
          name: p.model.name ?? p.alias,
          url: resolveModelUrl(p.model.url ?? ''),
          format: p.model.format ?? 'unknown',
          streaming: !!p.model.streaming,
          thumbnail: p.model.thumbnail ?? undefined,
          // 资产级朝向校正（倒立修正等）——与编排器同构消费
          modelTransform: (p.model as any).modelTransform ?? undefined,
        },
        transform: normalizeTransform(p.transform),
        fit: p.fit,
        hotspot: p.hotspot ? { seq: p.hotspot.seq, anchor: p.hotspot.anchor, offsetAlong: p.hotspot.offsetAlong } : null,
        notes: p.notes.map((n) => ({ id: n.id, title: n.title, anchor: n.anchor })),
        info: {
          category: p.info?.category ?? '未分类',
          tagline: p.info?.tagline ?? '',
          price: p.info?.price ?? '',
          specs: p.info?.specs ?? [],
          summary: p.info?.summary ?? '',
        },
      })),
    [products],
  );

  const { getMatrix } = useSceneInstances({ viewerRef, ready, instances });
  // ★ 投影用完整世界矩阵（含资产基准校正），与编排器同源——标注不偏位
  const pins = useHotspotProjection({ viewerRef, containerRef: stageRef, instances, getMatrix });

  /** 统一选中入口（规格 §3.4 三向联动的核心状态） */
  const select = useCallback(
    (key: string | null, fly = true) => {
      setSelectedKey(key);
      if (key && fly) {
        const p = products.find((x) => x.productKey === key);
        if (p) flyToProduct(viewerRef.current, camRef.current, p);
      }
    },
    [products],
  );

  // 底模就绪 → 应用场景默认机位（编排器「记录机位」的产物）
  useEffect(() => {
    if (!ready || !manifest?.room?.defaultCamera) return;
    const c = manifest.room.defaultCamera;
    viewerRef.current?.loadCameraConfig({ position: c.position, target: c.target, zoom: c.zoom ?? 1 });
  }, [ready, manifest]);

  // 自动巡航：每 intervalMs 切下一件（规格 §3.5，展台无人值守）
  useEffect(() => {
    if (!cruising || products.length === 0) return;
    const t = setInterval(() => {
      setSelectedKey((cur) => {
        const idx = products.findIndex((p) => p.productKey === cur);
        const next = products[(idx + 1) % products.length];
        flyToProduct(viewerRef.current, camRef.current, next);
        return next.productKey;
      });
    }, Math.max(manifest?.cruise?.intervalMs ?? 4000, 2000));
    return () => clearInterval(t);
  }, [cruising, products, manifest]);

  // 键盘 ←/→ 上一件/下一件（规格 §3.5）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (products.length === 0) return;
      const idx = products.findIndex((p) => p.productKey === selectedKey);
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      const next = products[(idx + delta + products.length) % products.length];
      select(next.productKey);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [products, selectedKey, select]);

  const selected = products.find((p) => p.productKey === selectedKey) ?? null;

  const toggleFullscreen = () => {
    const el = stageRef.current?.parentElement;
    if (document.fullscreenElement) document.exitFullscreen();
    else el?.requestFullscreen?.();
  };

  const resetView = () => {
    const c = manifest?.room?.defaultCamera;
    if (c) viewerRef.current?.loadCameraConfig({ position: c.position, target: c.target, zoom: c.zoom ?? 1 });
    else viewerRef.current?.resetCamera();
  };

  // ── 缺参 / 加载中 / 失败 ──
  if (!sceneId) {
    return (
      <div className="sr-empty">
        <h2>3DGS 空间展厅</h2>
        <p>请通过 /showroom?scene=&lt;场景ID&gt; 访问指定展厅（场景需已在编排器发布）。</p>
      </div>
    );
  }
  if (loading) {
    return (
      <div className="sr-empty">
        <Spin size="large" />
        <p>正在加载展厅…</p>
      </div>
    );
  }
  if (loadError || !manifest) {
    return (
      <div className="sr-empty">
        <h2>展厅不可用</h2>
        <p>{loadError || '未知错误'}</p>
      </div>
    );
  }

  const room = manifest.room;

  return (
    <div className="sr-page">
      {/* 顶栏 */}
      <header className="sr-topbar">
        <div className="sr-topbar__brand">
          <span className="sr-topbar__logo">3D</span>
          <span className="sr-topbar__name">{manifest.name}</span>
          <span className="sr-topbar__count">
            {manifest.stats?.hotspotCount ?? 0} / {manifest.stats?.productCount ?? 0} 件商品
          </span>
        </div>
        <nav className="sr-topbar__tabs">
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              className={`sr-tab${category === c ? ' is-active' : ''}`}
              onClick={() => setCategory(c)}
            >
              {c}
            </button>
          ))}
        </nav>
        <div className="sr-topbar__actions">
          <button type="button" className={`sr-act${cruising ? ' is-active' : ''}`} onClick={() => setCruising((v) => !v)}>
            {cruising ? '停止巡航' : '自动巡航'}
          </button>
          <button type="button" className="sr-act" onClick={toggleFullscreen}>
            全屏
          </button>
        </div>
      </header>

      <div className="sr-body">
        {/* 左栏：标注（商品）列表 */}
        <aside className="sr-left">
          {visibleProducts.length === 0 && <p className="sr-left__empty">该分类下暂无商品</p>}
          {visibleProducts.map((p) => (
            <button
              key={p.productKey}
              type="button"
              className={`sr-card${p.productKey === selectedKey ? ' is-active' : ''}`}
              onClick={() => select(p.productKey)}
            >
              <span className="sr-card__seq">{String(p.seq).padStart(2, '0')}</span>
              {p.model.thumbnail && (
                <img className="sr-card__thumb" src={p.model.thumbnail} alt={p.alias} loading="lazy" />
              )}
              <span className="sr-card__text">
                <span className="sr-card__name">{p.alias}</span>
                {p.info?.tagline && <span className="sr-card__tagline">{p.info.tagline}</span>}
                <span className="sr-card__cat">{p.info?.category || '未分类'}</span>
              </span>
            </button>
          ))}
        </aside>

        {/* 中栏：3DGS 主视口 */}
        <main className="sr-stage">
          {room ? (
            <>
              <Base3DViewer
                key={room.model.url}
                ref={viewerRef}
                modelUrl={resolveModelUrl(room.model.url ?? '')}
                modelFormat={room.model.format ?? undefined}
                isStreaming={isStreamInstance({
                  modelId: room.model.modelId ?? manifest.sceneId,
                  name: room.model.name ?? manifest.name,
                  url: room.model.url ?? '',
                  format: room.model.format ?? '',
                  streaming: room.model.streaming,
                })}
                modelTransform={(room.model as any).modelTransform ?? undefined}
                showTitle={false}
                showStats={false}
                autoRotate={false}
                backgroundColor="#111425"
                enableControls
                height="100%"
                onLoadComplete={() => {
                  setReady(true);
                  camRef.current = viewerRef.current?.getCamera() ?? null;
                }}
                onError={(err) => setLoadError(err?.message || '空间底模加载失败')}
              />

              {/* 编号热点叠加层 */}
              <div className="sr-pins">
                {products.map((p) => {
                  const pos = pins[p.productKey];
                  if (!p.hotspot || !pos || !pos.visible) return null;
                  const active = p.productKey === selectedKey;
                  return (
                    <button
                      key={p.productKey}
                      type="button"
                      className={`sr-pin${active ? ' is-active' : ''}`}
                      style={{ left: pos.x, top: pos.y }}
                      onClick={() => select(p.productKey)}
                    >
                      {String(p.hotspot.seq).padStart(2, '0')}
                      <span className="sr-pin__tip">{p.alias}</span>
                    </button>
                  );
                })}
              </div>

              {/* 底部标题浮层 */}
              {selected && (
                <div className="sr-stage__caption">
                  <span className="sr-stage__seq">{String(selected.seq).padStart(2, '0')}</span>
                  <span className="sr-stage__name">{selected.alias}</span>
                  {selected.info?.tagline && <span className="sr-stage__tagline">{selected.info.tagline}</span>}
                </div>
              )}

              {/* 右下角功能钮 */}
              <div className="sr-stage__fab">
                <button type="button" title="重置视角" onClick={resetView}>
                  ⟲
                </button>
                <button
                  type="button"
                  title={cruising ? '停止巡航' : '自动巡航'}
                  className={cruising ? 'is-active' : ''}
                  onClick={() => setCruising((v) => !v)}
                >
                  ▶
                </button>
                <button type="button" title="全屏" onClick={toggleFullscreen}>
                  ⛶
                </button>
              </div>
            </>
          ) : (
            <div className="sr-stage__placeholder">该场景未配置空间底模</div>
          )}
        </main>

        {/* 右栏：商品详情 */}
        <ProductPanel
          product={selected}
          seqLabel={selected ? String(selected.seq).padStart(2, '0') : undefined}
        />
      </div>
    </div>
  );
}
