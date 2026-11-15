/**
 * NoteSignLayer —— 展厅「标注展签」层（真 3D，2026-09-21 A+B 混合）
 * ============================================================================
 * 与 `ScenePanelSurfaceLayer`（数据面板）**并列且同族**：CanvasTexture → 真 3D 网格，
 * 进相机、可被几何遮挡、可进画布截图 —— 不做 DOM 投影伪 3D。
 *
 * 数据来源：`products[].notes`（清单已含 worldAnchor / description / imageUrl / style / font）。
 * 交互：点击徽章 → 展开展签卡（同一条再点收起）；同一时刻只展开一张，避免卡片互压；
 *       命中展签**选中其所属商品但不飞相机**（飞相机会把人从展签前推走）。
 *
 * 与编辑器（useNoteSigns）共用渲染器与 syncNoteSigns —— 只有空正文引导文案不同。
 * @date 2026-09-21
 */
import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import * as THREE from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { ManifestProduct } from './manifestClient';
import { NoteSignRenderer, syncNoteSigns, type NoteSignHit, type NoteSignSig, type NoteSignSpec } from './noteSignRenderer';
import { createSceneClickGuard } from './sceneClickGuard';

/** 展厅空正文文案（编辑态口径见 useNoteSigns） */
const SHOWROOM_EMPTY_TEXT = '该标注暂未填写讲解内容';

export interface NoteSignLayerProps {
  products: ManifestProduct[];
  viewerRef: React.RefObject<Base3DViewerRef | null> | React.RefObject<Base3DViewerRef>;
  containerRef: React.RefObject<HTMLElement>;
  /** 当前选中商品：其名下标注徽章高亮 */
  selectedKey: string | null;
  /** 展开展签的 key（`${productKey}:${noteId}`）；null = 全部收起 */
  expandedKey: string | null;
  /** 点击展签（徽章/卡片）→ 宿主决定展开/收起与选中 */
  onPick?: (hit: NoteSignHit) => void;
  /** 实例对象真源：遮挡盒来源（高斯族包围盒退化时自动跳过） */
  getObject3D?: (instanceId: string) => THREE.Object3D | null;
}

/** ★ 模块级缓存（2026-10-02 修复，同 useNoteSigns 的「假缓存」）：原在函数体内新建、
 *   每次调用即丢弃。展厅商品包围盒来自已发布清单快照（静态），按 productKey 缓存即可
 *   跨帧复用，避免每帧对每个有标注商品重算昂贵 Box3.setFromObject。 */
const _dimCache = new Map<string, number | null>();

/** 清单商品 → 展签规格（key 口径：`${productKey}:${noteId}`）；
 *  ★ 2026-09-22 接入 productMaxDim：自动徽章直径推导源 = 商品世界包围盒最长边（有缓存） */
function buildSpecs(products: ManifestProduct[], getObject3D?: (id: string) => THREE.Object3D | null): NoteSignSpec[] {
  const out: NoteSignSpec[] = [];
  const dimCache = _dimCache;
  for (const p of products) {
    const ref = p.hotspot?.worldAnchor ?? p.transform.position;
    const productRef = new THREE.Vector3(ref[0], ref[1], ref[2]);
    let productMaxDim: number | null = null;
    if ((p.notes ?? []).length && getObject3D) {
      if (dimCache.has(p.productKey)) {
        productMaxDim = dimCache.get(p.productKey) ?? null;
      } else {
        const obj = getObject3D(p.productKey);
        if (obj) {
          try {
            const b = new THREE.Box3().setFromObject(obj);
            const s = b.getSize(new THREE.Vector3());
            if (Number.isFinite(s.x) && s.x > 0) {
              productMaxDim = Math.max(s.x, s.y, s.z);
            }
          } catch { /* 高斯族包围盒可能退化：回退 font 档 */ }
        }
        dimCache.set(p.productKey, productMaxDim);
      }
    }
    (p.notes ?? []).forEach((n, i) => {
      out.push({
        id: `${p.productKey}:${n.id}`,
        seq: i + 1,
        title: n.title,
        description: n.description,
        imageUrl: n.imageUrl,
        anchor: new THREE.Vector3(n.worldAnchor[0], n.worldAnchor[1], n.worldAnchor[2]),
        productRef,
        productKey: p.productKey,
        alias: p.alias,
        style: n.style,
        badgeSize: n.badgeSize,
        productMaxDim,
        font: n.font,
        emptyText: SHOWROOM_EMPTY_TEXT,
      });
    });
  }
  return out;
}

export function NoteSignLayer({
  products, viewerRef, containerRef, selectedKey, expandedKey, onPick, getObject3D,
}: NoteSignLayerProps) {
  const rendererRef = useRef<NoteSignRenderer | null>(null);
  const sigRef = useRef<Map<string, NoteSignSig>>(new Map());
  const [ready, setReady] = useState(false);
  /** 展开态镜像：点击时判定「同一条再点 = 收起」，渲染器本身也是真源（此处只做判定缓存） */
  const expandedRef = useRef<string | null>(null);
  const floorCalibratedRef = useRef(false);

  // 场景就绪后创建渲染器（Base3DViewer 的 scene 是异步就绪的）
  useEffect(() => {
    let raf = 0;
    const boot = () => {
      if (rendererRef.current) return;                       // 已创建：停止轮询
      const scene = viewerRef.current?.getScene();
      if (!scene) {                                          // 场景尚未就绪：下一帧再看
        raf = requestAnimationFrame(boot);
        return;
      }
      const renderer = new NoteSignRenderer({ scene });
      renderer.setExpanded(expandedRef.current);
      rendererRef.current = renderer;
      setReady(true);
    };
    raf = requestAnimationFrame(boot);
    return () => {
      cancelAnimationFrame(raf);
      rendererRef.current?.dispose();
      rendererRef.current = null;
      sigRef.current.clear();
    };
  }, [viewerRef]);

  // ★ 地面标定（3DGS 地板不一定在 y=0：实测茶馆≈-3m）——立柱/卡片高度按离地高度算
  useEffect(() => {
    if (!ready || floorCalibratedRef.current) return;
    const renderer = rendererRef.current;
    const model = viewerRef.current?.getModel?.();
    if (!renderer || !model) return;
    try {
      const box = new THREE.Box3().setFromObject(model);
      if (Number.isFinite(box.min.y) && box.max.y - box.min.y > 0.5) {
        renderer.setFloorY(box.min.y);
        floorCalibratedRef.current = true;
      }
    } catch { /* 高斯族包围盒可能不可用：保持 y=0，下次同步再试 */ }
  }, [ready, viewerRef, products]);

  // 展签同步（与编辑器共用 syncNoteSigns）
  useEffect(() => {
    if (!ready) return;
    const renderer = rendererRef.current;
    if (renderer) syncNoteSigns(renderer, buildSpecs(products, getObject3D), sigRef.current);
  }, [products, ready, getObject3D]);

  // 遮挡盒：商品包围盒（高斯族退化 / 巨盒不进集合）
  useEffect(() => {
    if (!ready) return;
    const renderer = rendererRef.current;
    if (!renderer) return;
    const boxes: { box: THREE.Box3; id: string }[] = [];
    for (const p of products) {
      const obj = getObject3D?.(p.productKey);
      if (!obj) continue;
      try {
        const b = new THREE.Box3().setFromObject(obj);
        const size = b.getSize(new THREE.Vector3());
        if (!Number.isFinite(size.x) || size.x <= 0) continue;
        if (Math.max(size.x, size.y, size.z) > 50) continue;
        boxes.push({ box: b, id: p.productKey });
      } catch { /* 忽略该实例 */ }
    }
    renderer.setOccluders(boxes);
  }, [products, ready, getObject3D]);

  // 每帧：yaw-billboard + 离屏剔除 + 遮挡淡化
  useEffect(() => {
    if (!ready) return;
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const cam = viewerRef.current?.getCamera();
      if (cam) rendererRef.current?.update(cam);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [ready, viewerRef]);

  // 展开态 / 选中商品 → 渲染层
  useEffect(() => {
    expandedRef.current = expandedKey;
    rendererRef.current?.setExpanded(expandedKey);
  }, [expandedKey, ready]);

  useEffect(() => {
    rendererRef.current?.setActiveProduct(selectedKey);
  }, [selectedKey, ready]);

  // 点击展签：capture 阶段先于场景自身的相机控制处理（命中后吞掉随后的 click，不拦 pointerup）
  useEffect(() => {
    if (!ready || !onPick) return;
    const el = containerRef.current;
    if (!el) return;
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const guard = createSceneClickGuard(el);
    /** 落点位置/时刻：用于区分「点击」与「拖拽（转视角）结束」——
     *  不做这个守卫，转完视角松手时手指停在展签上会被误判成点展签（镜头乱飞）。 */
    let downAt = 0;
    let downX = 0;
    let downY = 0;
    const onDown = (ev: PointerEvent) => {
      downAt = performance.now();
      downX = ev.clientX;
      downY = ev.clientY;
    };
    const onUp = (ev: PointerEvent) => {
      const moved = Math.hypot(ev.clientX - downX, ev.clientY - downY);
      if (moved > 6 || performance.now() - downAt > 800) return;   // 拖拽 / 长按 → 不是点击展签
      const cam = viewerRef.current?.getCamera();
      const r = el.getBoundingClientRect();
      if (!cam || r.width === 0) return;
      ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, cam);
      const hit = rendererRef.current?.pick(ray);
      if (!hit) return;
      // ★ 同面板层：吞掉紧随的 click（画布「点击重焦」会把镜头推离展签）；
      //   不拦 pointerup —— 拦了 OrbitControls 的手势收不了尾（实测镜头被残余旋转带偏）。
      guard.swallow();
      onPick(hit);
    };
    el.addEventListener('pointerdown', onDown, true);
    el.addEventListener('pointerup', onUp, true);
    return () => {
      el.removeEventListener('pointerdown', onDown, true);
      el.removeEventListener('pointerup', onUp, true);
      guard.dispose();
    };
  }, [ready, onPick, containerRef, viewerRef]);

  return null;   // 真 3D 路径不产出 DOM
}
