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
import type { SceneDocument } from '@/admin/modules/scene-composer/types';
import { instanceMatrix } from '@/admin/modules/scene-composer/transformMath';
import { fetchPublicManifest, sceneIdFromUrl, type ManifestProduct, type SceneManifest } from './manifestClient';
import { ProductPanel } from './ProductPanel';
import './showroom.css';

/** 是否编排器预览模式（?preview=1） */
function isPreviewMode(): boolean {
  return new URLSearchParams(window.location.search).get('preview') === '1';
}

/** 读取编排器交接的当前文档（sessionStorage，含未保存编辑） */
function readPreviewDoc(): SceneDocument | null {
  try {
    const raw = sessionStorage.getItem('showroom:preview-doc');
    if (!raw) return null;
    return (JSON.parse(raw) as { doc?: SceneDocument }).doc ?? null;
  } catch {
    return null;
  }
}

/**
 * 编排文档 → 前台消费结构（预览专用）。
 * ★ 为什么前端要自己派生一份：公开清单只服务**已发布**场景，草稿读不到，
 *   预览就会与编辑脱节（用户实测："预览的效果跟编辑的没体现出来"）。
 *   字段与后端 build_manifest 对齐；worldAnchor 这里用实例矩阵现算，够相机聚焦用。
 */
function manifestFromDoc(doc: SceneDocument): SceneManifest {
  const worldOf = (t: SceneInstance['transform'], anchor: [number, number, number]) => {
    const m = instanceMatrix({ position: t.position, rotation: t.rotation, scale: t.scale }, null);
    const v = new THREE.Vector3(...anchor).applyMatrix4(m);
    return [Number(v.x.toFixed(4)), Number(v.y.toFixed(4)), Number(v.z.toFixed(4))] as [number, number, number];
  };

  const products: ManifestProduct[] = doc.instances.map((it, i) => {
    const t = normalizeTransform(it.transform);
    return {
      productKey: it.instanceId,
      seq: it.hotspot?.seq ?? i + 1,
      alias: it.alias,
      model: {
        modelId: it.model.modelId ?? null,
        name: it.model.name ?? null,
        url: it.model.url ?? null,
        format: it.model.format ?? null,
        streaming: !!it.model.streaming,
        thumbnail: it.model.thumbnail ?? null,
        // ★ 资产级朝向校正必须带上，否则预览里商品倒立（与编排器/公开清单消费同一字段）
        modelTransform: it.model.modelTransform ?? null,
      },
      transform: { position: t.position, rotation: t.rotation, scale: t.scale },
      fit: it.fit,
      info: it.info,
      notes: it.notes.map((n) => ({ id: n.id, title: n.title, anchor: n.anchor, worldAnchor: worldOf(t, n.anchor) })),
      hotspot: it.hotspot
        ? {
            seq: it.hotspot.seq,
            anchor: it.hotspot.anchor,
            worldAnchor: worldOf(t, it.hotspot.anchor),
            offsetAlong: it.hotspot.offsetAlong ?? 0,
          }
        : null,
      // ★ 拍照海报 + 镜头坐标（预览左栏卡片使用）
      posterImage: it.posterImage ?? null,
      shotCamera: it.shotCamera
        ? { position: it.shotCamera.position, target: it.shotCamera.target, zoom: it.shotCamera.zoom }
        : null,
    } satisfies ManifestProduct;
  });

  return {
    manifestVersion: 3,
    sceneId: doc.id,
    name: doc.name,
    generatedAt: new Date().toISOString(),
    coordinateSystem: { unit: 'meter', upAxis: 'Y', rotationUnit: 'degree', rotationOrder: 'XYZ' },
    room: doc.room
      ? {
          model: {
            modelId: doc.room.model.modelId ?? null,
            name: doc.room.model.name ?? null,
            url: doc.room.model.url ?? null,
            format: doc.room.model.format ?? null,
            streaming: !!doc.room.model.streaming,
            thumbnail: doc.room.model.thumbnail ?? null,
            // ★ 优先级与编排器一致：场景级覆盖（「已纠正」）> 资产级校正
            modelTransform: doc.room.overrideTransform ?? doc.room.model.modelTransform ?? null,
          },
          transform: (() => {
            const t = normalizeTransform(doc.room!.transform);
            return { position: t.position, rotation: t.rotation, scale: t.scale };
          })(),
          defaultCamera: doc.room.defaultCamera,
          description: doc.room.description || undefined,
        }
      : null,
    products,
    stats: {
      productCount: products.length,
      hotspotCount: products.filter((p) => p.hotspot).length,
      noteCount: products.reduce((s, p) => s + p.notes.length, 0),
    },
    cruise: doc.cruise,
  };
}

/** 选中商品 → 相机聚焦：★ 拍过照的商品飞到「拍摄机位」（所见即海报），否则按锚点/实高推算 */
function flyToProduct(viewer: Base3DViewerRef | null, cam: THREE.Camera | null, p: ManifestProduct) {
  if (!viewer) return;
  if (p.shotCamera) {
    viewer.loadCameraConfig({
      position: p.shotCamera.position,
      target: p.shotCamera.target,
      zoom: p.shotCamera.zoom ?? 1,
    });
    return;
  }
  if (!cam) return;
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
  // 预览模式即使没有 scene 参数也要渲染（数据来自编排器交接的草稿）
  const preview = isPreviewMode();
  const [loading, setLoading] = useState(!!sceneId || preview);
  const [ready, setReady] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [cruising, setCruising] = useState(false);
  // ★ 左右栏收缩：收起后中间画布占满整行（对标设计稿的圆形收折按钮）
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);

  const viewerRef = useRef<Base3DViewerRef>(null);
  const camRef = useRef<THREE.Camera | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  // ── 清单来源：预览模式优先用编排器交接的草稿（含未保存编辑），否则读公开发布清单 ──
  useEffect(() => {
    if (preview) {
      const doc = readPreviewDoc();
      if (doc) {
        setManifest(manifestFromDoc(doc));
        setLoadError(null);
        setCruising(!!doc.cruise?.enabled);
        setLoading(false);
        console.info('[showroom] 预览模式：使用编排器当前草稿（未发布也能预览）');
        return;
      }
      console.warn('[showroom] 预览模式但未取到草稿（sessionStorage 为空），回退公开清单');
    }
    if (!sceneId) {
      // 预览模式但草稿缺失时无处可读（scene 参数也没有）→ 停在空态
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    let cancelled = false;
    setLoading(true);
    fetchPublicManifest(sceneId, ctrl.signal)
      .then((m) => {
        if (cancelled) return;
        setManifest(m);
        setLoadError(null);
        setCruising(!!m.cruise?.enabled);
      })
      .catch((e: Error) => {
        if (cancelled) return;
        // 卸载/切场景导致的中止不算错误；超时给可操作的提示
        if (e.name === 'AbortError') return;
        setLoadError(e.name === 'TimeoutError' ? '清单加载超时，请检查网络后重试' : e.message);
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
      ctrl.abort(); // ★ 组件卸载/切场景：真正中断在途请求（不只是忽略结果）
    };
  }, [sceneId]);

  const products = manifest?.products ?? [];
  // ★ 分类筛选随顶栏下线，列表直接展示全部已发布商品
  const visibleProducts = products;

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
          modelTransform: p.model.modelTransform ?? undefined,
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
        posterImage: p.posterImage ?? null,
        shotCamera: p.shotCamera ? { id: `shot-${p.productKey}`, label: `${p.alias} 拍摄机位`, ...p.shotCamera } : null,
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

  // ── 自动巡航：飞到模型 → 360°环绕 → 下一件 → 循环（规格 §3.5 增强） ──
  // 状态机：idle → (flyTo → pause → orbiting 360°) → next → loop
  // 用户交互（滚轮/拖拽/点击）自动暂停；速度约 11s/圈（不要太快）
  const cruiseRef = useRef({
    token: 0,        // 递增令牌，用于取消上一轮动画
    rafId: 0,
    phase: 'idle' as 'idle' | 'orbiting',
  });

  /** 开始一轮巡航循环 */
  const startCruiseCycle = useCallback(() => {
    const st = cruiseRef.current;
    st.token += 1;                       // 取消上一轮
    const myToken = st.token;
    if (products.length === 0) return;

    const ORBIT_MS = 11000;              // 每圈 11 秒（不要太快）
    const FLY_PAUSE_MS = 1000;           // 飞到位后停顿 1s 再开始环绕

    let curIdx = selectedKey
      ? Math.max(0, products.findIndex((p) => p.productKey === selectedKey))
      : 0;

    /** 飞向指定模型并准备环绕 */
    const proceedTo = (idx: number) => {
      if (st.token !== myToken || products.length === 0) return;
      curIdx = idx % products.length;
      const p = products[curIdx];
      setSelectedKey(p.productKey);
      flyToProduct(viewerRef.current, camRef.current, p);
      st.phase = 'orbiting';

      // 短暂停顿后启动环绕
      setTimeout(() => {
        if (st.token !== myToken) return;
        beginOrbit(p);
      }, FLY_PAUSE_MS);
    };

    /** 围绕模型 360° 平滑环绕 */
    const beginOrbit = (p: ManifestProduct) => {
      if (st.token !== myToken) return;
      const oc = viewerRef.current?.getOrbitControls?.();
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (!oc || !cam) { proceedTo(curIdx + 1); return; }

      // ★ 环绕中心优先用模型视觉中心（Box3 世界空间中心），而非摆放原点
      //   摆放原点(transform.position)可能偏离模型几何中心很多，导致"绕着空气转"
      let center: THREE.Vector3;
      const modelObj = viewerRef.current?.getModel();
      if (modelObj) {
        const box = new THREE.Box3().setFromObject(modelObj);
        center = box.getCenter(new THREE.Vector3());
        // Box3 为空（模型尚未渲染）时回退到锚点
        if (!isFinite(center.x)) {
          const anchor = p.hotspot?.worldAnchor ?? p.transform.position;
          center = new THREE.Vector3(anchor[0], anchor[1], anchor[2]);
        }
      } else {
        const anchor = p.hotspot?.worldAnchor ?? p.transform.position;
        center = new THREE.Vector3(anchor[0], anchor[1], anchor[2]);
      }

      // 记录相机相对中心的极坐标（保持当前距离和高度）
      const rel = cam.position.clone().sub(center);
      const radius = Math.sqrt(rel.x * rel.x + rel.z * rel.z);
      const height = rel.y;
      const startAngle = Math.atan2(rel.x, rel.z);

      const t0 = performance.now();

      const step = () => {
        if (st.token !== myToken || st.phase !== 'orbiting') return;
        const oc2 = viewerRef.current?.getOrbitControls?.();
        const cam2 = viewerRef.current?.getCamera();
        if (!oc2 || !cam2) return;

        const elapsed = performance.now() - t0;
        const k = Math.min(elapsed / ORBIT_MS, 1);
        const angle = startAngle + k * Math.PI * 2;   // 0 → 2π（一圈）

        // 水平圆周运动，Y 轴高度不变
        cam2.position.set(
          center.x + Math.sin(angle) * radius,
          center.y + height,
          center.z + Math.cos(angle) * radius,
        );
        oc2.target.copy(center);
        oc2.update();

        if (k < 1) {
          st.rafId = requestAnimationFrame(step);
        } else {
          // 一圈完毕 → 下一个模型
          proceedTo(curIdx + 1);
        }
      };

      st.rafId = requestAnimationFrame(step);
    };

    proceedTo(curIdx);
  }, [products, selectedKey]);

  /** 停止巡航 */
  const stopCruise = useCallback(() => {
    const st = cruiseRef.current;
    st.token += 1;              // 让正在运行的 step/proceedTo 自行退出
    st.phase = 'idle';
    if (st.rafId) cancelAnimationFrame(st.rafId);
    st.rafId = 0;
  }, []);

  // 巡航开关联动
  useEffect(() => {
    if (cruising) startCruiseCycle();
    else stopCruise();
    return () => stopCruise();   // 卸载时清理
  }, [cruising]);               // eslint-disable-line react-hooks/exhaustive-deps

  // ★ 用户交互自动暂停巡航（滚轮/指针操作 = 用户接管）
  useEffect(() => {
    if (!cruising) return;
    const canvas = stageRef.current?.querySelector('canvas');
    if (!canvas) return;
    const seize = () => { if (cruising) setCruising(false); };
    canvas.addEventListener('wheel', seize, { capture: true, once: true });
    canvas.addEventListener('pointerdown', seize, { capture: true, once: true });
    return () => {
      canvas.removeEventListener('wheel', seize, { capture: true } as EventListenerOptions);
      canvas.removeEventListener('pointerdown', seize, { capture: true } as EventListenerOptions);
    };
  }, [cruising]);                // eslint-disable-line react-hooks/exhaustive-deps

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

  // ★ 沉浸模式（全屏）：收起左右面板让画布占满整行；退出时恢复进入前的面板状态
  const immersive = !leftOpen && !rightOpen;
  const savedPanelsRef = useRef<{ left: boolean; right: boolean } | null>(null);

  const toggleFullscreen = () => {
    if (immersive) {
      const saved = savedPanelsRef.current;
      setLeftOpen(saved?.left ?? true);
      setRightOpen(saved?.right ?? true);
      savedPanelsRef.current = null;
    } else {
      savedPanelsRef.current = { left: leftOpen, right: rightOpen };
      setLeftOpen(false);
      setRightOpen(false);
    }
  };

  const resetView = () => {
    const c = manifest?.room?.defaultCamera;
    if (c) viewerRef.current?.loadCameraConfig({ position: c.position, target: c.target, zoom: c.zoom ?? 1 });
    else viewerRef.current?.resetCamera();
  };

  // ── 缺参 / 加载中 / 失败 ──
  if (!sceneId && !preview) {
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
      {/* ★ 顶栏已移除：场景标识冗余（画布即全部），巡航/全屏走画布右下角 FAB，
          分类筛选随顶栏一并下线（当前按发布内容全量展示） */}

      <div className="sr-body">
        {/* 左栏：标注（商品）列表（可收缩） */}
        <aside className={`sr-left${leftOpen ? '' : ' is-collapsed'}`}>
          {visibleProducts.length === 0 && <p className="sr-left__empty">该分类下暂无商品</p>}
          {visibleProducts.map((p) => {
            // ★ 海报优先：有拍照图用拍照图，否则回退到模型缩略图
            const cardImg = p.posterImage || p.model.thumbnail || '';
            return (
            <button
              key={p.productKey}
              type="button"
              className={`sr-card${p.productKey === selectedKey ? ' is-active' : ''}`}
              onClick={() => select(p.productKey)} // select 内部已含「拍照机位优先」聚焦
            >
              {cardImg ? (
                <img className="sr-card__poster" src={cardImg} alt={p.alias} loading="lazy" />
              ) : (
                <span className="sr-card__poster sr-card__poster--empty" aria-hidden />
              )}
              <span className="sr-card__seq">{String(p.seq).padStart(2, '0')}</span>
              <span className="sr-card__cat">{p.info?.category || '未分类'}</span>
              <span className="sr-card__overlay">
                <span className="sr-card__name">{p.alias}</span>
                {p.info?.tagline && <span className="sr-card__tagline">{p.info.tagline}</span>}
              </span>
            </button>
            );
          })}
        </aside>

        {/* 左栏收缩钮（贴栏缘、垂直居中；收起后留在画布左缘） */}
        <button
          type="button"
          className={`sr-collapse sr-collapse--left${leftOpen ? '' : ' is-closed'}`}
          title={leftOpen ? '收起左栏' : '展开左栏'}
          onClick={() => setLeftOpen((v) => !v)}
        >
          {leftOpen ? '‹' : '›'}
        </button>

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
                modelTransform={room.model.modelTransform ?? undefined}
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
                  {cruising ? '⏸' : '▶'}
                </button>
                <button
                  type="button"
                  title={immersive ? '退出全屏' : '全屏'}
                  className={immersive ? 'is-active' : ''}
                  onClick={toggleFullscreen}
                >
                  ⛶
                </button>
              </div>
            </>
          ) : (
            <div className="sr-stage__placeholder">该场景未配置空间底模</div>
          )}
        </main>

        {/* 右栏收缩钮 */}
        <button
          type="button"
          className={`sr-collapse sr-collapse--right${rightOpen ? '' : ' is-closed'}`}
          title={rightOpen ? '收起右栏' : '展开右栏'}
          onClick={() => setRightOpen((v) => !v)}
        >
          {rightOpen ? '›' : '‹'}
        </button>

        {/* 右栏：商品详情（可收缩） */}
        <ProductPanel
          product={selected}
          seqLabel={selected ? String(selected.seq).padStart(2, '0') : undefined}
          room={room ? { name: manifest.name, description: room.description } : null}
          collapsed={!rightOpen}
        />
      </div>
    </div>
  );
}
