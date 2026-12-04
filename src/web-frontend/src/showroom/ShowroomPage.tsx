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
import { Spin, message } from 'antd';
import * as THREE from 'three';
import { Base3DViewer, type Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { useSceneInstances, useViewerHostReady } from '@/admin/modules/scene-composer/hooks/useSceneInstances';
// ★ 实例动效（2026-09-24 P1 自转）：与编辑器画布共用同一驱动，保证「编辑所见 = 发布所得」
import { useInstanceMotion } from '@/admin/modules/scene-composer/hooks/useInstanceMotion';
import { useHotspotProjection } from '@/admin/modules/scene-composer/hooks/useHotspotProjection';
import { isStreamInstance } from '@/admin/modules/scene-composer/format';
import { normalizeBadgeSize, normalizeNoteSignFont, normalizeNoteSignStyle } from './noteSignLayout';   // 展签形态/大小归一（含历史值）
import { resolveModelUrl } from '@/admin/modules/scene-composer/api';
import type { SceneInstance } from '@/admin/modules/scene-composer/types';
import { normalizeTransform, resolveOrbitDistance, sanitizePrice, sanitizeDimension, cardsOf, type CruiseConfig } from '@/admin/modules/scene-composer/types';
import type { SceneDocument } from '@/admin/modules/scene-composer/types';
import { buildCruiseSampler, effectiveCruiseSpeed, validCruiseWaypoints } from '@/utils/cruisePath';
import { anchorWorldOf, compensatePivot, applyInstanceTransform } from '@/admin/modules/scene-composer/transformMath';
import { fetchPublicManifest, sceneIdFromUrl, type ManifestCard, type ManifestNote, type ManifestPanel, type ManifestProduct, type SceneManifest } from './manifestClient';
import { ScenePanelSurfaceLayer } from './ScenePanelSurfaceLayer';
import { SceneOverlayLayer, splitPanelsByMode } from './SceneOverlayLayer';
import { ShowroomSpaceNav } from './ShowroomSpaceNav';
import { panelNarratable, playNarration } from './narration';   // 展签「点击即朗读」
import { createGroundChevrons } from './sceneEffects/groundChevrons';
import { createVirtualFences } from './sceneEffects/virtualFence';
import { useFenceAlert } from './useFenceAlert';
import { useProximityNarration } from './useProximityNarration';   // 走近商品 → 自动弹卡 + 讲解
import { hasSpeakableText } from './audioGuide';
// S1：真 3D 贴片层（旧 DOM 投影层 ScenePanelLayer 已按审查项 #5 删除）
import { NoteSignLayer } from './NoteSignLayer';                       // 标注展签层（A+B 混合，真 3D）
import { createRoomOccluder, removeRoomOccluder } from './roomOccluder';   // 空间遮挡壳（3DGS 不写深度的补偿）
import { ProductPanel } from './ProductPanel';
import { startCanvasRecorder, createBrandOverlay, disposeBrandOverlay } from './videoExport';   // 短视频导出（引流素材）
import './showroom.css';
import { tf } from '@/i18n/dict';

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
  // ★ worldAnchor 必须走「摆放 ∘ 内容」全链（基准 + 枢轴归一）——单一真源
  //   transformMath.anchorWorldOf（2026-09-19 S1.5 提取：编辑器画布与展厅预览共用同一实现）。

  const products: ManifestProduct[] = doc.instances.map((it, i) => {
    const t = normalizeTransform(it.transform);
    const basis = it.model.modelTransform ?? null;
    const pivot = it.fit.pivot ?? null;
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
      notes: it.notes.map((n) => ({
        id: n.id,
        title: n.title,
        anchor: n.anchor,
        worldAnchor: anchorWorldOf(t, n.anchor as [number, number, number], basis, pivot),
        // ★ 内容卡字段必须同步透传：否则「编辑预览」与「发布后」显示不一致
        description: n.description ?? '',
        imageUrl: n.imageUrl ?? null,
        // ★ 展签形态/大小（2026-09-21）：漏传 → 预览里展签形态与发布后不一致。
        //   在此**归一**（形态含历史值 pin/bubble/label；大小非法/越域 → null 走档位兜底）。
        style: normalizeNoteSignStyle(n.style),
        badgeSize: normalizeBadgeSize(n.badgeSize) ?? undefined,
        font: normalizeNoteSignFont(n.font),
      })),
      hotspot: it.hotspot
        ? {
            seq: it.hotspot.seq,
            anchor: it.hotspot.anchor,
            worldAnchor: anchorWorldOf(t, it.hotspot.anchor, basis, pivot),
            offsetAlong: it.hotspot.offsetAlong ?? 0,
          }
        : null,
      // ★ 拍照海报 + 镜头坐标（预览左栏卡片使用）
      posterImage: it.posterImage ?? null,
      shotCamera: it.shotCamera
        ? { position: it.shotCamera.position, target: it.shotCamera.target, zoom: it.shotCamera.zoom }
        : null,
      // ★ 商品 ↔ 业务实体（S3.5）：预览与发布同口径透传（否则预览里下钻有值、发布后没了）
      entityId: it.info.entityId ?? null,
    } satisfies ManifestProduct;
  });

  const manifest: SceneManifest = {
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
  } satisfies SceneManifest;

  // ★ 数据面板（2026-09-18）：预览派生与后端 build_panels 同口径 ——
  //   挂实例的锚点走 worldOf 全链（摆放 ∘ 资产基准 ∘ 枢轴），场景级锚点即世界坐标；
  //   仅配置了面板才出键（旧文档零破坏）。
  const panels: ManifestPanel[] = (doc.panels ?? []).map((p) => {
    const inst = p.instanceId ? doc.instances.find((it) => it.instanceId === p.instanceId) : undefined;
    const t = inst ? normalizeTransform(inst.transform) : null;
    const anchor = p.anchor as [number, number, number];
    return {
      id: p.id,
      title: p.title ?? null,
      component: p.component,
      text: p.text ?? null,
      instanceId: p.instanceId ?? null,
      anchor,
      worldAnchor: t
        ? anchorWorldOf(t, anchor, inst?.model.modelTransform ?? null, inst?.fit.pivot ?? null)
        : ([...anchor] as [number, number, number]),
      size: p.size,
      ...(p.renderMode ? { renderMode: p.renderMode } : {}),
      // ★ 展签自动讲解（2026-11-09）：与后端 build_panels 同口径（只 true 落键）
      ...(p.autoRead ? { autoRead: true } : {}),
      // ★ 2026-11-12 点击交互：预览必须与发布同口径透传，否则「编辑里能点、预览里点不动」
      ...(p.interaction?.onClick && p.interaction.onClick !== 'none'
        ? { interaction: { ...p.interaction, onClick: p.interaction.onClick } }
        : {}),
      binding: {
        datasourceId: p.binding.datasourceId,
        fields: p.binding.fields,
        refreshMs: p.binding.refreshMs,
        // ★ 媒体地址必须透传（2026-09-19 修复）：此前预览路径重建 binding 时丢了 resource，
        //   图片面板在「编辑预览」里不显示、发布后才有 —— 典型的所见非所得。
        ...(p.binding.resource ? { resource: p.binding.resource } : {}),
        // ★ 实体下钻（S3.5）：预览与发布同口径（后端 build_panels 白名单同值）
        ...(p.binding.entityScope === 'selected' ? { entityScope: 'selected' as const } : {}),
      },
    } satisfies ManifestPanel;
  });
  if (panels.length > 0) {
    manifest.panels = panels;
    manifest.stats.panelCount = panels.length;
  }

  // ★ 轻量卡片（2026-11-07 悬浮层 M0）：预览派生与后端 build_cards **同口径** ——
  //   锚点走同一条 worldOf 链（摆放 ∘ 资产基准 ∘ 枢轴），仅配置了卡片才出键。
  //   ★ 规则：任何新的场景级字段必须**同批**加进本函数。这里每漏一次，症状都是
  //     "编辑器配了、预览里没有"（上面 binding.resource / entityScope 两处注释即历史案）。
  const cards: ManifestCard[] = cardsOf(doc.data).map((c) => {
    const inst = c.instanceId ? doc.instances.find((it) => it.instanceId === c.instanceId) : undefined;
    const t = inst ? normalizeTransform(inst.transform) : null;
    const anchor = c.anchor as [number, number, number];
    return {
      id: c.id,
      kind: c.kind,
      title: c.title ?? null,
      instanceId: c.instanceId ?? null,
      anchor,
      worldAnchor: t
        ? anchorWorldOf(t, anchor, inst?.model.modelTransform ?? null, inst?.fit.pivot ?? null)
        : ([...anchor] as [number, number, number]),
      sizePx: c.sizePx,
      priority: c.priority,
      placement: c.placement,
      occlusion: c.occlusion,
      ...(c.offsetPx ? { offsetPx: c.offsetPx } : {}),
      ...(c.offsetWorld ? { offsetWorld: c.offsetWorld } : {}),
      ...(c.distanceDisplay ? { distanceDisplay: c.distanceDisplay } : {}),
      ...(c.allowOverlap ? { allowOverlap: true } : {}),
      ...(c.ignorePlacement ? { ignorePlacement: true } : {}),
      ...(typeof c.paddingPx === 'number' ? { paddingPx: c.paddingPx } : {}),
      ...(c.unit ? { unit: c.unit } : {}),
      ...(c.text ? { text: c.text } : {}),
      ...(c.content ? { content: c.content } : {}),
      binding: c.binding,
    } satisfies ManifestCard;
  });
  if (cards.length > 0) {
    manifest.cards = cards;
    manifest.stats.cardCount = cards.length;
  }
  // 悬浮层设置与作业空间：与后端一致，**空则不出键** ⇒ 旧场景预览形态零变化
  if (doc.data?.overlay && Object.keys(doc.data.overlay).length > 0) manifest.overlay = doc.data.overlay;
  if (doc.data?.twin?.spaces && doc.data.twin.spaces.length > 0) {
    manifest.twin = { ...doc.data.twin, spaces: doc.data.twin.spaces };
  }
  if (typeof doc.panelCullM === 'number') manifest.panelCullM = doc.panelCullM;
  // 电子围栏（M5）：与后端 build_fences 同口径，空则不出键
  if (doc.data?.fences?.length) manifest.fences = doc.data.fences;

  return manifest;
}

/** 选中商品 → 相机聚焦：★ 拍过照的商品飞到「拍摄机位」（所见即海报），否则按锚点/实高推算 */
function flyToProduct(
  viewer: Base3DViewerRef | null,
  cam: THREE.Camera | null,
  p: ManifestProduct,
  /** ★ 环绕距离（cruise.orbitDistance）；>0 时飞达距离与之取齐，避免飞进来再跳一下 */
  orbitDistance?: number,
) {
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
  // 观察距离：显式环绕距离优先 → 否则按实高推（1.8 倍，下限 1.2m）→ 兜底 1.6m（单源解析）
  const dist = resolveOrbitDistance(orbitDistance, p.fit?.realHeightMm);
  // ★ 正面视角优先（2026-09-23 用户定稿「点击自动摆正正面对照镜头」）：兜底不再保持当前机位方位，
  //   改为按商品正面推导 —— 正面 = +Z 前向 ∘ 摆放旋转 ∘ 资产基准旋转（modelTransform）后的方向，
  //   相机移到正面正前方注视商品（观众点一下就正对，不用绕圈找角度）。
  const ryDeg = (p.transform.rotation?.[1] ?? 0) + (p.model?.modelTransform?.rotation?.[1] ?? 0);
  const ry = (ryDeg * Math.PI) / 180;
  const dir = new THREE.Vector3(Math.sin(ry), 0, Math.cos(ry)).multiplyScalar(dist);
  const pos = target.clone().add(dir);
  pos.y = Math.max(pos.y, target.y + dist * 0.25); // 轻微俯角
  viewer.loadCameraConfig({
    position: [pos.x, pos.y, pos.z],
    target: [target.x, target.y, target.z],
    zoom: 1,
  });
}

/**
 * ★ 2026-10-25 SuperSplat 同款「点击标注 → 镜头飞到对准该标注的可视范围」（平滑动画版）。
 *   终点即时计算：目标 = 标注锚点；相机 = 锚点 + 当前视线方向 × (当前距离 × 0.5)（≥1.2m）——
 *   保持观察方位不变、只推近一半，观众不迷失方向。rAF tween（easeOutCubic，250~800ms 按距离自适应）；
 *   滚轮/按下即接管终止（与编辑器 animateCameraTo 同款让位语义）。
 */
function flyToNoteAnchor(
  viewer: Base3DViewerRef | null,
  cam: THREE.Camera | null,
  anchor: [number, number, number],
  canvasEl: HTMLElement | null,
) {
  const oc = viewer?.getOrbitControls?.();
  if (!viewer || !cam || !oc) return;
  const startPos = cam.position.clone();
  const startTarget = oc.target.clone();
  const endTarget = new THREE.Vector3(...anchor);
  const dir = startPos.clone().sub(endTarget);
  const dist = Math.max(dir.length(), 1e-3);
  const endPos = endTarget.clone().add(dir.normalize().multiplyScalar(Math.max(1.2, dist * 0.5)));
  const travel = Math.max(startTarget.distanceTo(endTarget), startPos.distanceTo(endPos));
  if (travel < 1e-3) return;

  let cancelled = false;
  const seize = () => { cancelled = true; };
  canvasEl?.addEventListener('wheel', seize, { capture: true, once: true });
  canvasEl?.addEventListener('pointerdown', seize, { capture: true, once: true });
  const detach = () => {
    canvasEl?.removeEventListener('wheel', seize, { capture: true });
    canvasEl?.removeEventListener('pointerdown', seize, { capture: true });
  };
  const t0 = performance.now();
  const dur = Math.min(800, Math.max(250, travel * 1.2));
  const step = () => {
    if (cancelled) { detach(); return; }
    const k = Math.min(1, (performance.now() - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    oc.target.lerpVectors(startTarget, endTarget, e);
    cam.position.lerpVectors(startPos, endPos, e);
    oc.update();
    if (k < 1) requestAnimationFrame(step);
    else detach();
  };
  requestAnimationFrame(step);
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
  /** ★ 当前作业空间（M4）：缺省取 manifest.twin.defaultSpaceId，再退第一个 */
  const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null);
  /** 巡航运行时速度倍率（0.5x ~ 3x，编辑器 speed 为基准 1x） */
  const [cruiseSpeedRate, setCruiseSpeedRate] = useState(1);
  /** 巡航运行时循环覆盖（null = 跟随编辑器配置） */
  const [cruiseLoopOverride, setCruiseLoopOverride] = useState<boolean | null>(null);
  /** ★ 速度/循环镜像到 ref：巡航 step 每帧读取，使滑块调节**实时生效且不在拖动时重启巡游** */
  const cruiseSpeedRateRef = useRef(cruiseSpeedRate);
  /** ★ 朝向阻尼 ref（2026-10-01 体验优化）：维护上一帧相机注视点，每帧向目标 lerp
   *   限幅角速度，消除急转弯「甩头眩晕」；每段巡航开始置 null → 首帧精确落作者视角。 */
  const cruiseLookTargetRef = useRef<THREE.Vector3 | null>(null);
  cruiseSpeedRateRef.current = cruiseSpeedRate;
  const cruiseLoopOverrideRef = useRef(cruiseLoopOverride);
  cruiseLoopOverrideRef.current = cruiseLoopOverride;
  /** 巡航阶段：idle / playing / paused（paused 保留进度，可恢复） */
  const [cruisePhase, setCruisePhase] = useState<'idle' | 'playing' | 'paused'>('idle');
  /** 速度弹出层开关（竖向滑条挂在独立速度按钮上） */
  const [speedOpen, setSpeedOpen] = useState(false);
  // ★ 左右栏收缩：收起后中间画布占满整行（对标设计稿的圆形收折按钮）
  /**
   * ★ 2026-11-12 手机端（≤820px，项目口径 Chrome 设备模式）：
   *   窄屏默认把左右栏收起 —— 否则 176+280 > 390 会把 3D 画布挤没（实测整页只剩卡片列表）。
   *   桌面（>820）保持原样：两栏默认展开。
   */
  const isNarrow = () => typeof window !== 'undefined' && window.innerWidth <= 820;
  const [leftOpen, setLeftOpen] = useState(() => !isNarrow());
  const [rightOpen, setRightOpen] = useState(() => !isNarrow());
  /**
   * ★ 当前展开的标注 id（2026-09-21 上提为单一真源）：右栏「标注卡」与中栏「3D 展签」
   *   共用同一 id —— 否则两处各存一半：点 3D 徽章右栏不亮、点右栏胶囊 3D 不展开。
   */
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  /** ★ 全局音量（0~1）与静音（2026-09-23 用户定稿：有视频时右下角出现音量按键） */
  const [audioVol, setAudioVol] = useState(1);
  const [audioMuted, setAudioMuted] = useState(false);
  const [volOpen, setVolOpen] = useState(false);
  /** ★ 短视频导出进度（0~1；null = 未在导出）——沿巡航路线录制，带品牌水印 */
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  /** 导出取消令牌 + 提前收尾入口（再点按钮 = 提前结束并出片） */
  const exportRef = useRef<{ token: number; stop: (() => void) | null }>({ token: 0, stop: null });

  const viewerRef = useRef<Base3DViewerRef>(null);
  // ★ 2026-10-25 DEV 诊断位（与编辑器 SceneCanvas 同款约定）：全局探针 --sc-diag 取证用，生产不挂
  if (import.meta.env.DEV) (window as any).__viewer = viewerRef;
  /** ★ R3'（2026-10-17）：挂载点就绪即可挂载商品，不再等底模 onLoadComplete（同编辑器，解串行） */
  const hostReady = useViewerHostReady(viewerRef);
  const camRef = useRef<THREE.Camera | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  /**
   * 面板按渲染模式一分为二（surface → 3D 贴片 / overlay → 屏幕空间）。
   * ★ 放在渲染前算一次，而不是在 JSX 里各调一遍：两处各算一次，
   *   迟早出现"3D 层拿了全量、悬浮层也拿了全量"的双画。
   */
  const panelSplit = useMemo(
    () => (manifest ? splitPanelsByMode(manifest) : { surface: [], overlay: [] }),
    [manifest],
  );

  // ── 清单来源：预览模式优先用编排器交接的草稿（含未保存编辑），否则读公开发布清单 ──
  useEffect(() => {
    if (preview) {
      const doc = readPreviewDoc();
      if (doc) {
        setManifest(manifestFromDoc(doc));
        setLoadError(null);
        // ★ 不自动启动巡航：cruise.enabled 仅表示「功能可用」，
        //   用户必须手动点 ▶ 才开始（避免打开页面就自动飞走）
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
        // ★ 同上：不自动启动，用户手动触发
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

  /**
   * ★ 2026-11-13 用户定稿：走近商品一定范围 → 自动弹出提示卡 + 自动讲解。
   *   只在「有可朗读内容（或已合成音频）」的商品上触发；关闭语音导览/静音时不触发；
   *   播放走全局单播（与点击朗读互斥），首次手势解锁后才判定（浏览器策略）。
   */
  const proxItems = useMemo(() => {
    if (manifest?.audioGuide?.enabled === false) return [];
    return products
      .filter((pr) => !!pr.audioUrl || hasSpeakableText([pr.alias, pr.info?.tagline, pr.info?.summary]))
      .map((pr) => ({ key: pr.productKey, pos: pr.transform.position }));
  }, [manifest, products]);
  const onProximityEnter = useCallback((key: string) => {
    const pr = products.find((x) => x.productKey === key);
    if (!pr) return;
    setSelectedKey(key);
    setRightOpen(true);
    const spoke = playNarration({ text: [pr.alias, pr.info?.tagline, pr.info?.summary], audioUrl: pr.audioUrl ?? null });
    if (import.meta.env.DEV) {
      const w = window as unknown as { __srProx?: { hits: number; key: string | null; spoke: boolean } };
      w.__srProx = { hits: (w.__srProx?.hits ?? 0) + 1, key, spoke };
    }
  }, [products]);
  useProximityNarration({
    viewerRef,
    items: proxItems,
    enabled: manifest?.audioGuide?.enabled !== false && !audioMuted,
    // 场景可配触发半径（scenes.data.audioGuide.radiusM，发布时下发）；缺省 5m
    defaultRadiusM: Math.min(60, Math.max(2, Number(manifest?.audioGuide?.radiusM ?? 5) || 5)),
    onEnter: onProximityEnter,
  });

  // ★ B1：巡航顺序 —— manifest.cruise.order（instanceId 列表）存在时按其排序，
  //   已删除的商品跳过、漏网商品补在末尾；未配置 → 原序（左栏顺序）。
  const cruiseSeq = useMemo<ManifestProduct[]>(() => {
    const order = manifest?.cruise?.order;
    if (!order || order.length === 0) return products;
    const byKey = new Map(products.map((p) => [p.productKey, p]));
    const list = order.map((id) => byKey.get(id)).filter((p): p is ManifestProduct => !!p);
    const inOrder = new Set(order);
    for (const p of products) if (!inOrder.has(p.productKey)) list.push(p);
    return list;
  }, [products, manifest?.cruise?.order]);
  // ★ 分类筛选随顶栏下线，列表直接展示全部已发布商品
  // ★ 一个"空间"= 机位预设 + 可见性过滤 + 导航模式，**不是**一份新场景：
  //   底模/实例/面板/航点都是既有实体，这里只描述"进入这个空间时谁可见、怎么走"。
  const twinSpaces = manifest?.twin?.spaces ?? [];
  const activeSpace = twinSpaces.find((sp) => sp.id === activeSpaceId) ?? null;

  /**
   * ★ 地面导航箭头（M5）：**由巡航航点自动推导**，所以不需要任何新编排入口 ——
   *   作者本来就在排航点，箭头只是把同一条路径"画在地上"。
   *   只在 `cruise.mode === 'path'` 时生成（orbit 模式没有"路径"这回事）。
   */
  useEffect(() => {
    const scene = viewerRef.current?.getScene?.();
    if (!ready || !scene) return;
    const handle = createGroundChevrons((manifest?.cruise ?? null) as never);
    // ★ 计数器无条件写：0 表示"算过了、不该有"，-1/undefined 表示"根本没跑到"。
    //   两者混在一起时，探针分不清"负向用例通过"和"功能没执行"（本轮实测踩过）。
    const reg = (window as unknown as Record<string, unknown>).__sceneEffects as Record<string, unknown> | undefined;
    (window as unknown as Record<string, unknown>).__sceneEffects = { ...(reg ?? {}), chevrons: handle?.count ?? 0 };
    if (!handle) return;
    scene.add(handle.object);
    return () => {
      scene.remove(handle.object);
      handle.dispose();
      const r2 = (window as unknown as Record<string, unknown>).__sceneEffects as Record<string, unknown> | undefined;
      (window as unknown as Record<string, unknown>).__sceneEffects = { ...(r2 ?? {}), chevrons: 0 };
    };
  }, [ready, manifest?.cruise]);

  /**
   * ★ 电子围栏 3D 表现（M5）：立柱 / 绳 / 旗，全部实例化（3 个 draw call）。
   *   判定不在这里 —— 它由 useFenceAlert + overlay/fenceVolume 负责，
   *   两边共用同一份 ring 数据（画的和判的必须是一个圈）。
   */
  useEffect(() => {
    const scene = viewerRef.current?.getScene?.();
    if (!ready || !scene) return;
    const handle = createVirtualFences(manifest?.fences ?? null);
    const reg = (window as unknown as Record<string, unknown>).__sceneEffects as Record<string, unknown> | undefined;
    (window as unknown as Record<string, unknown>).__sceneEffects = { ...(reg ?? {}), fences: handle?.count ?? 0 };
    if (!handle) return;
    scene.add(handle.object);
    return () => {
      scene.remove(handle.object);
      handle.dispose();
      const r2 = (window as unknown as Record<string, unknown>).__sceneEffects as Record<string, unknown> | undefined;
      (window as unknown as Record<string, unknown>).__sceneEffects = { ...(r2 ?? {}), fences: 0 };
    };
  }, [ready, manifest?.fences]);

  // 进入围栏 → 告警（边沿触发；滞回在 FenceTracker 里，站在边界不会闪）
  const fenceAlert = useFenceAlert(viewerRef, manifest?.fences ?? null);

  // ★ 空间可见性：只显示该空间声明的实例（未声明 = 全显示，旧场景零变化）
  const spaceInstanceIds = activeSpace?.showInstances;
  const visibleProducts = spaceInstanceIds && spaceInstanceIds.length > 0
    ? products.filter((p) => spaceInstanceIds.includes(p.productKey) || spaceInstanceIds.includes((p as unknown as { instanceId?: string }).instanceId ?? ''))
    : products;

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
        transform: (() => {
          const t = normalizeTransform(p.transform);
          const pivot = p.fit?.pivot;
          // ★ 旧发布快照补偿（2026-09-16 枢轴归一）：pivotDone 未标记 = 发布时坐标未含烘焙偏移，
          //   挂载归一后需补 R·s·pivot 才能与发布时视觉一致（只读消费，本地补偿不回写）。
          //   公式单源：transformMath.compensatePivot（与编辑器存量迁移共用，勿手写第二份）。
          if (pivot && !p.fit?.pivotDone) {
            return {
              ...t,
              ...compensatePivot(
                { position: t.position, rotation: t.rotation, scale: t.scale },
                pivot,
              ),
            };
          }
          return t;
        })(),
        fit: p.fit,
        hotspot: p.hotspot ? { seq: p.hotspot.seq, anchor: p.hotspot.anchor, offsetAlong: p.hotspot.offsetAlong } : null,
        // ★ 子标注必须**原样透传**（含正文/配图）：此前只保留 id/title/anchor，
        //   与清单形状漂移（TS 也曾报错）。当前消费方读 products[].notes，
        //   但形状保真是契约要求——不要在这里再裁字段。
        notes: p.notes.map((n) => ({
          id: n.id,
          title: n.title,
          anchor: n.anchor,
          worldAnchor: n.worldAnchor,
          description: n.description ?? '',
          imageUrl: n.imageUrl ?? null,
          // ★ 展签形态/大小（2026-09-21）：历史快照可能是 null / 旧值 → 一律归一后再进实例
          style: normalizeNoteSignStyle(n.style),
          badgeSize: normalizeBadgeSize(n.badgeSize) ?? undefined,
          font: normalizeNoteSignFont(n.font),
        })),
        info: {
          category: p.info?.category ?? '未分类',
          tagline: p.info?.tagline ?? '',
          // ★ B3：清单里的 price/dimension 可能是新对象或历史旧 string，统一清洗归一
          price: sanitizePrice(p.info?.price),
          dimension: sanitizeDimension(p.info?.dimension),
          specs: p.info?.specs ?? [],
          summary: p.info?.summary ?? '',
        },
        posterImage: p.posterImage ?? null,
        // ★ 实例动效（2026-09-24）：自转等动态效果原样透传（本 memo 是字段级重建，漏一行 = 丢字段）
        motion: p.motion,
        shotCamera: p.shotCamera ? { id: `shot-${p.productKey}`, label: `${p.alias} 拍摄机位`, ...p.shotCamera } : null,
        // ★ 商品 ↔ 业务实体（S3.5）：本 memo 是字段级重建，**漏一行就等于丢字段** ——
        //   丢了它，展厅点商品时 selectedEntityId 恒 undefined，下钻静默失效（面板永远默认作用域）。
        entityId: p.entityId ?? null,
      })),
    [products],
  );

  /**
   * ★ T-12 前台失败降级：商品模型 404 / 格式不支持时必须**显式告知**，
   *   绝不静默消失（此前未传 onError，运营看到的是"模型不见了"却毫无线索）。
   *   key = productKey，value = 错误信息。
   */
  const [failedModels, setFailedModels] = useState<Record<string, string>>({});
  // getObject3D：标注展签的**遮挡盒**来源（商品挡在展签前 → 展签降到 25% 透明提示；高斯族退化则跳过）
  const { getMatrix, getObject3D } = useSceneInstances({
    viewerRef,
    hostReady,
    instances,
    onError: (instanceId, msg) => setFailedModels((m) => ({ ...m, [instanceId]: msg })),
  });
  // 切场景时清空上一轮的失败记录，避免陈旧提示张冠李戴
  useEffect(() => {
    setFailedModels({});
  }, [sceneId]);

  /**
   * ★ 实例动效（2026-09-24 P1 自转）：商品以自身为中心 360° 旋转。
   *   与编辑器同一 hook（编辑所见 = 发布所得）；页面隐藏/舞台滚出视口自动暂停；
   *   移动端（粗指针或窄屏）降到 30fps —— 3DGS 场景持续渲染代价真实，护栏不是可选优化。
   */
  /**
   * ★ 动效触发令牌（2026-09-24 用户定稿「默认关闭，点开哪个就触发播放」）：
   *   递增 = 让该商品的 click 触发动效从头播一次（再点重播）。
   *   触发点：① 观众点商品（卡片/画布/热点，均走 select）；② 巡航轮到该商品（自动导览 = 自动"点开"）。
   */
  const [playTokens, setPlayTokens] = useState<Record<string, number>>({});
  const triggerMotion = useCallback((key: string | null | undefined) => {
    if (!key) return;
    setPlayTokens((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
  }, []);

  const motionMaxFps = useMemo(() => {
    if (typeof window === 'undefined') return 60;
    const coarse = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
    return coarse || window.innerWidth < 900 ? 30 : 60;
  }, []);
  useInstanceMotion({
    viewerRef,
    ready,
    instances,
    getObject3D,
    maxFps: motionMaxFps,
    containerRef: stageRef,
    playTokens,
  });

  /** 失败清单（带可读别名），供舞台提示展示 */
  const failedList = useMemo(
    () =>
      Object.entries(failedModels).map(([key, msg]) => ({
        key,
        alias: products.find((p) => p.productKey === key)?.alias ?? key,
        msg,
      })),
    [failedModels, products],
  );
  // ★ 投影用完整世界矩阵（含资产基准校正），与编排器同源——标注不偏位
  const pins = useHotspotProjection({ viewerRef, containerRef: stageRef, instances, getMatrix });

  /** 统一选中入口（规格 §3.4 三向联动的核心状态） */
  const select = useCallback(
    (key: string | null, fly = true) => {
      setSelectedKey(key);
      triggerMotion(key);   // ★ 点中即播放该商品的点击态动效（常转实例不受影响）
      if (key && fly) {
        const p = products.find((x) => x.productKey === key);
        // ★ 飞达距离与「环绕距离」取齐：环绕时不再跳变
        if (p) flyToProduct(viewerRef.current, camRef.current, p, manifest?.cruise?.orbitDistance);
      }
    },
    [products, manifest?.cruise?.orbitDistance],
  );

  // 底模就绪 → 应用场景默认机位（编排器「记录机位」的产物）
  useEffect(() => {
    if (!ready || !manifest?.room?.defaultCamera) return;
    const c = manifest.room.defaultCamera;
    viewerRef.current?.loadCameraConfig({ position: c.position, target: c.target, zoom: c.zoom ?? 1 });
  }, [ready, manifest]);

  /**
   * ★ 无默认机位时的兜底取景（2026-09-17 语义收口：展厅里不存在"以底模为中心"）。
   *
   * target = **商品锚点均值**，绝不落到 Base3DViewer.resetCamera 的底模包围盒中心——
   * 巡航语义只有「环绕商品 / 沿航点轨迹」两种，target 停在底模中心时，用户任何拖拽
   * 都是"绕着整个房间转"，且极易把场景外的重建噪点转进画面（用户实测反馈）。
   * 相机保持当前观察方向，距离按商品锚点分布的包围球半径估算；
   * 纯底模、一件商品都没有的极简场景才退回引擎自动取景。
   */
  const fallbackCamera = useCallback(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const anchors = products
      .map((p) => p.hotspot?.worldAnchor ?? p.transform.position)
      .filter((a): a is [number, number, number] => Array.isArray(a) && a.length === 3);
    if (anchors.length === 0) {
      viewer.resetCamera();
      return;
    }
    const n = anchors.length;
    const sum = anchors.reduce((acc, v) => [acc[0] + v[0], acc[1] + v[1], acc[2] + v[2]], [0, 0, 0]);
    const center = new THREE.Vector3(sum[0] / n, sum[1] / n, sum[2] / n);
    const radius = Math.max(...anchors.map((a) => new THREE.Vector3(...a).distanceTo(center)), 0.8);
    const cam = viewer.getCamera() as THREE.PerspectiveCamera | null;
    const dist = Math.max(radius * 2.2, 2);
    const dir = cam ? cam.position.clone().sub(center) : new THREE.Vector3(0.6, 0.5, 1);
    if (dir.lengthSq() < 1e-6) dir.set(0.6, 0.5, 1);
    dir.normalize().multiplyScalar(dist);
    const pos = center.clone().add(dir);
    pos.y = Math.max(pos.y, center.y + dist * 0.25);
    viewer.loadCameraConfig({ position: [pos.x, pos.y, pos.z], target: [center.x, center.y, center.z], zoom: 1 });
  }, [products]);

  // 初始取景兜底（一次）：无默认机位 → 商品锚点均值；有默认机位由上面的 effect 负责
  const initialFramedRef = useRef(false);
  useEffect(() => {
    if (initialFramedRef.current || !ready || !manifest) return;
    initialFramedRef.current = true;
    if (!manifest.room?.defaultCamera) fallbackCamera();
  }, [ready, manifest, fallbackCamera]);

  // ── 自动巡航：飞到模型 → 360°环绕 → 下一件 / 轨道路径匀速 ──
  // 状态机：idle → playing ↔ paused（用户交互/手动暂停）→ idle（停止）
  //   playing 中用户交互→paused（保留进度可恢复）；stop→idle（重置）
  const cruiseRef = useRef({
    token: 0,        // 递增令牌，用于取消上一轮动画
    rafId: 0,
    /** 飞达商品后的「停留」定时器 id（停止时需清除，避免 stop 后仍触发环绕） */
    flyTimer: 0,
    phase: 'idle' as 'idle' | 'playing' | 'paused',
    /**
     * ★ 进度按**每帧累加**（暂停的帧不累加），不按「当前时间 − 起点时间」。
     *   否则暂停 N 秒后恢复，elapsed 会凭空多 N 秒 → 镜头瞬移（即「乱跑」）。
     *   同时天然支持变速：倍率变化只影响后续帧的增量。
     */
    pathElapsed: 0,     // 轨道段累计播放毫秒
    pathTotalMs: 0,     // 轨道段总时长 ms（进度显示用）
    orbitElapsed: 0,    // 商品环绕段累计播放毫秒（每件重置）
    /** 商品环绕序列当前索引 */
    orbitIdx: 0,
  });

  /**
   * 开始 / 恢复巡航循环（支持暂停后 resume）
   *
   * ★ 巡航序列（2026-09-16 制定 · 2026-09-17 按用户实测修订）：
   *   · **有轨道**（mode='path' 且航点 ≥2）→ 沿航点样条**走完一圈**（u: 0→1）→
   *     随后按 `cruise.orbitAfterPath` 决定：**缺省/true** 继续「商品 360° 环绕」序列
   *     （飞达 → 停留 → 环绕一圈 → 下一件）；显式 **false = 纯轨道漫游**（循环重走轨道线）。
   *   · **无轨道**（未设线路 / 航点不足）→ 直接进入商品环绕序列——这就是默认行为。
   *   · loop=true：整段序列播完后再来一遍；false：播完停住（轨道模式停在轨道终点）。
   *
   * ★ 镜头不乱跑的关键：商品环绕的中心一律取**该商品的世界锚点**（与 flyToProduct 的
   *   聚焦目标同源）——绝不能用底模包围盒中心（那会让相机绕着整个房间甩，即「乱跑」）。
   */
  const startCruiseCycle = useCallback(() => {
    const st = cruiseRef.current;
    st.token += 1;                       // 取消上一轮
    const myToken = st.token;
    cruiseLookTargetRef.current = null;  // ★ 新一段：首帧朝向精确落到起点，避免残值跳变

    const cruiseCfg = manifest?.cruise;
    // 轨道采样器：仅 path 模式且航点 ≥2 才可用；否则视为「未设轨道线路」
    const sampler =
      cruiseCfg && cruiseCfg.mode === 'path' ? buildCruiseSampler(cruiseCfg as CruiseConfig) : null;
    const hasProducts = cruiseSeq.length > 0;
    if (!sampler && !hasProducts) return;   // 无任何可播内容

    const ORBIT_MS = 11000;                                                            // 单件 360° 环绕时长
    const FLY_PAUSE_MS = Math.min(10000, Math.max(200, cruiseCfg?.intervalMs || 4000)); // 飞达后停留
    const loopNow = () => cruiseLoopOverrideRef.current ?? (cruiseCfg?.loop !== false);

    // 起始商品索引：沿用上次进度；若从未开始且当前有选中，从其对齐
    let curIdx = st.orbitIdx;
    if (curIdx === 0 && selectedKey && hasProducts) {
      const found = cruiseSeq.findIndex((p) => p.productKey === selectedKey);
      if (found >= 0) curIdx = found;
    }

    const setPlaying = () => { st.phase = 'playing'; setCruisePhase('playing'); };
    const clearFlyTimer = () => { if (st.flyTimer) { clearTimeout(st.flyTimer); st.flyTimer = 0; } };

    /** 无任何可播内容 / 轨道播完且无商品时的收尾 */
    function endSequence() {
      if (sampler && loopNow()) { startSequence(0); return; }
      setCruising(false);
      setCruisePhase('idle');
    }

    /** 商品环绕序列：飞到第 idx 件 → 停留 → 环绕；idx 越界表示一轮结束 */
    function proceedTo(idx: number) {
      if (st.token !== myToken) return;
      if (!hasProducts) { endSequence(); return; }
      if (idx >= cruiseSeq.length) {
        // 商品一轮播完：循环则整段重来（有轨道则先重走轨道），否则停在最后一件
        if (loopNow()) startSequence(0);
        else { setCruising(false); setCruisePhase('idle'); }
        return;
      }
      curIdx = ((idx % cruiseSeq.length) + cruiseSeq.length) % cruiseSeq.length;
      st.orbitIdx = curIdx;
      const p = cruiseSeq[curIdx];
      setSelectedKey(p.productKey);
      triggerMotion(p.productKey);   // ★ 自动导览轮到该商品 = 自动"点开"，同样播放
      // ★ 飞达距离与「环绕距离」取齐（配置了环绕距离时，飞达即站位、环绕不跳变）
      flyToProduct(viewerRef.current, camRef.current, p, cruiseCfg?.orbitDistance);
      setPlaying();

      clearFlyTimer();
      st.flyTimer = window.setTimeout(() => {
        st.flyTimer = 0;
        if (st.token !== myToken) return;
        beginOrbit(p);
      }, FLY_PAUSE_MS);
    }

    /** 围绕「该商品」360° 平滑环绕（支持暂停空转 + 实时变速） */
    function beginOrbit(p: ManifestProduct) {
      if (st.token !== myToken) return;
      const oc2 = viewerRef.current?.getOrbitControls?.();
      const cam2 = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (!oc2 || !cam2) { proceedTo(curIdx + 1); return; }

      // ★ 环绕中心 = 商品世界锚点（热点锚点优先，缺省实例原点），与 flyToProduct 聚焦目标同源。
      //   此前误用 `getModel()`（= 空间底模）的包围盒中心 → 相机绕着整个房间甩 = 「乱跑镜头」。
      const anchor = p.hotspot?.worldAnchor ?? p.transform.position;
      const center = new THREE.Vector3(anchor[0], anchor[1], anchor[2]);

      const rel = cam2.position.clone().sub(center);
      // ★ 环绕半径与「飞达距离」必须同源（resolveOrbitDistance 单一真源）。
      //   修复（2026-09-17 用户实测「以模型为中心环绕，绕到场景外看到重建噪点」）：
      //   此前未配置 orbitDistance 时，直接把「相机到商品的水平距离」当半径——而飞达若落在
      //   商品拍摄机位（shotCamera，常见 5~10m 远景），该距离就被放大成远景半径，
      //   整圈环绕跑到展厅外 → 满屏 3DGS 重建噪点。现自动模式一律按商品实高推算，
      //   与 flyToProduct 完全一致，半径永不失控（配置固定值时同样取齐）。
      const radius = resolveOrbitDistance(cruiseCfg?.orbitDistance, p.fit?.realHeightMm);
      const height = Math.max(radius * 0.25, 0.05);              // 轻微俯角，与 flyToProduct 同比例
      const startAngle = Math.atan2(rel.x, rel.z);
      // ★ 并入环绕圆：飞达落点不在环绕圆上时（拍摄机位 / 手动换焦点），
      //   先 600ms 平滑并入，避免环绕开场瞬间「跳一下」。
      const ringStart = new THREE.Vector3(
        center.x + Math.sin(startAngle) * radius,
        center.y + height,
        center.z + Math.cos(startAngle) * radius,
      );
      const entryFrom = cam2.position.clone();
      const entryMs = entryFrom.distanceTo(ringStart) > 0.05 ? 600 : 0;
      let entryElapsed = 0;
      let lastTs = performance.now();
      st.orbitElapsed = 0;                                       // 每件环绕从 0 计时

      const step = () => {
        if (st.token !== myToken || st.phase === 'idle') return;
        const now = performance.now();
        const dt = now - lastTs;
        lastTs = now;                                            // ★ 先更新基准 → 暂停期不计入
        if (st.phase === 'paused') { st.rafId = requestAnimationFrame(step); return; }

        const oc3 = viewerRef.current?.getOrbitControls?.();
        const cam3 = viewerRef.current?.getCamera();
        if (!oc3 || !cam3) return;

        // ① 并入环绕圆（仅当飞达落点不在圆上；固定时长，不受倍率影响）
        if (entryElapsed < entryMs) {
          entryElapsed += dt;
          const e = Math.min(entryElapsed / entryMs, 1);
          const s = e * e * (3 - 2 * e);                         // smoothstep
          cam3.position.lerpVectors(entryFrom, ringStart, s);
          oc3.target.copy(center);
          oc3.update();
          st.rafId = requestAnimationFrame(step);
          return;
        }

        // ② 环绕本体
        st.orbitElapsed += dt * cruiseSpeedRateRef.current;      // ★ 每帧累加（暂停不增长 → 恢复不跳）
        const k = Math.min(st.orbitElapsed / ORBIT_MS, 1);
        const angle = startAngle + k * Math.PI * 2;

        cam3.position.set(
          center.x + Math.sin(angle) * radius,
          center.y + height,
          center.z + Math.cos(angle) * radius,
        );
        oc3.target.copy(center);
        oc3.update();

        if (k < 1) st.rafId = requestAnimationFrame(step);
        else proceedTo(curIdx + 1);
      };

      st.rafId = requestAnimationFrame(step);
    }

    /** 轨道段：沿航点样条**走完一圈**（u: 0→1）后回调 onDone */
    function runTrack(onDone: () => void) {
      const oc = viewerRef.current?.getOrbitControls?.();
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (!oc || !cam || !sampler) { onDone(); return; }

      // ★ 自适应基础速度：用户未设 speed 时按路径长度自动算（保证 ≥10 秒全程）
      const baseSpeed = effectiveCruiseSpeed(cruiseCfg as CruiseConfig, sampler.length);
      const totalMs = (sampler.length / baseSpeed) * 1000;
      st.pathTotalMs = totalMs;
      st.pathElapsed = 0;                                  // 新序列从 0 开始（stop 会清零）
      setPlaying();
      let lastTs = performance.now();

      // ★ 到站停留（2026-10-01 用户需求「镜头这里加个停留时间，最多 90 秒」）：
      //    配了 dwellMs 的航点，镜头走到该点后**钉住停 dwellMs**，停满继续沿样条走。
      //    停留走真实时间（不乘倍速）——作者配几秒就停几秒，不受前台变速影响。
      //    未配置 dwellMs 的航点不停（行为与历史完全一致）。起点航点（u=0）配了停留
      //    = 到达即停，循环重走时同样生效。dwellIdx/elapsed 是 runTrack 局部量，
      //    每圈重建 → 闭环重走停留自然重放，无需手动复位。
      const dwellList = validCruiseWaypoints(cruiseCfg as CruiseConfig)
        .map((w, i) => ({
          u: sampler!.waypointU[i] ?? 0,
          ms: typeof w.dwellMs === 'number' && w.dwellMs > 0 ? Math.min(90_000, w.dwellMs) : 0,
        }))
        .filter((d) => d.ms > 0)
        .sort((a, b) => a.u - b.u);
      let dwellIdx = 0;
      let dwellElapsed = 0;

      const applyPose = (u: number, dtMs: number) => {
        const pose = sampler!.sampleAt(u);
        cam.position.copy(pose.position);
        // ★ 朝向阻尼（2026-10-01 体验优化）：直接 copy target 急转弯会「甩头眩晕」。
        //   ★ 2026-10-02 修复「小碎步/走走停停」：原固定 lerp(0.35) 在帧率波动时朝向追赶
        //     速度不均 → 弯道顿挫、像卡顿。改为帧率无关临界阻尼 1-exp(-dt/τ)（τ=100ms），
        //     且**不再调 oc.update()**——OrbitControls.update() 即便 enableDamping=false 仍会按
        //     内部 spherical 重算相机位置/朝向，与巡航每帧 copy(position) 打架 = 碎步真凶。
        //     现相机完全由样条采样器驱动：直接 cam.lookAt(注视点阻尼值)。
        if (!cruiseLookTargetRef.current) cruiseLookTargetRef.current = pose.target.clone();
        else {
          const k = 1 - Math.exp(-Math.min(dtMs, 100) / 100);
          cruiseLookTargetRef.current.lerp(pose.target, k);
        }
        oc.target.copy(cruiseLookTargetRef.current);
        cam.lookAt(cruiseLookTargetRef.current);
        if (Number.isFinite(pose.fov)) { cam.fov = pose.fov; cam.updateProjectionMatrix(); }
      };

      const step = () => {
        if (st.token !== myToken || st.phase === 'idle') return;
        const now = performance.now();
        const dt = now - lastTs;
        lastTs = now;                                        // ★ 先更新基准 → 暂停期不计入
        if (st.phase === 'paused') { st.rafId = requestAnimationFrame(step); return; }

        // ① 到站停留：命中停留点期间【完全不推进行走钟】= 轨道真正停下。
        //    2026-10-01 修复「停满 N 秒镜头瞬移」：此前行走钟在停留帧仍被累加、
        //    只把 u 钉住显示——停满瞬间 u 已偷偷走到 N 秒后的位置 → 跳变。
        //    现在停留只走 dwellElapsed（真实秒数、不乘倍速），pathElapsed 冻结。
        const dw = dwellList[dwellIdx];
        if (dw && st.pathElapsed / totalMs >= dw.u) {
          applyPose(dw.u, dt);
          dwellElapsed += dt;
          if (dwellElapsed >= dw.ms) { dwellIdx += 1; dwellElapsed = 0; }
          st.rafId = requestAnimationFrame(step);
          return;
        }

        st.pathElapsed += dt * cruiseSpeedRateRef.current;   // ★ 每帧累加（暂停不增长 → 恢复不跳）
        const u = st.pathElapsed / totalMs;
        if (u >= 1) {
          applyPose(1, dt);
          st.pathElapsed = 0;
          onDone();                                          // ★ 走完一圈 → 进入商品环绕
          return;
        }
        applyPose(u, dt);
        st.rafId = requestAnimationFrame(step);
      };
      st.rafId = requestAnimationFrame(step);
    }

    /**
     * 平滑入场：从当前相机缓动到轨道起点（约 0.9s），再开始沿轨迹走一圈。
     * ★ 为什么需要它：直接把相机设到 u=0 是一次硬切（镜头瞬移）——Loop 回到轨道时尤其突兀。
     *   缓动让「开始巡航 / 循环重走」都自然衔接（用户诉求：避免镜头乱跑/跳变）。
     *   缓动进度同样按帧累加（暂停不增长），故暂停/停止/交互抢占都安全。
     */
    function flyToTrackStart(onArrive: () => void) {
      const oc = viewerRef.current?.getOrbitControls?.();
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (!oc || !cam || !sampler) { onArrive(); return; }

      const start = sampler.sampleAt(0);
      const fromPos = cam.position.clone();
      const fromTgt = oc.target.clone();
      const fromFov = cam.fov;
      // 已基本处于起点 → 无需缓动，直接开走（避免每次循环白等 1 秒）
      if (fromPos.distanceTo(start.position) < 0.05 && fromTgt.distanceTo(start.target) < 0.05) {
        onArrive();
        return;
      }

      const DUR = 900;
      const smooth = (t: number) => t * t * (3 - 2 * t);   // smoothstep
      let elapsed = 0;
      let lastTs = performance.now();

      const step = () => {
        if (st.token !== myToken || st.phase === 'idle') return;
        const now = performance.now();
        const dt = now - lastTs;
        lastTs = now;                                       // ★ 先更新基准 → 暂停期不计入
        if (st.phase === 'paused') { st.rafId = requestAnimationFrame(step); return; }

        elapsed += dt;                                      // 入场缓动固定时长（不受倍率影响，更自然）
        const k = Math.min(elapsed / DUR, 1);
        const e = smooth(k);
        cam.position.lerpVectors(fromPos, start.position, e);
        oc.target.lerpVectors(fromTgt, start.target, e);
        if (Number.isFinite(start.fov)) {
          cam.fov = fromFov + (start.fov - fromFov) * e;
          cam.updateProjectionMatrix();
        }
        oc.update();

        if (k < 1) st.rafId = requestAnimationFrame(step);
        else onArrive();
      };
      st.rafId = requestAnimationFrame(step);
    }

    /** 商品环绕阶段（无轨道时的唯一阶段） */
    function startProductPhase(startIdx: number) {
      if (st.token !== myToken) return;
      if (!hasProducts) { endSequence(); return; }
      setPlaying();
      st.orbitIdx = ((startIdx % cruiseSeq.length) + cruiseSeq.length) % cruiseSeq.length;
      curIdx = st.orbitIdx;
      proceedTo(st.orbitIdx);
    }

    /**
     * 整段序列入口：
     *   有轨道 → 缓动入场 → 走轨道一圈 → **按 orbitAfterPath 决定去向**；无轨道 → 直接商品环绕。
     *
     * ★ 去向（2026-09-17）：
     *   · `orbitAfterPath !== false`（**缺省/开**）→ 进入商品 360° 环绕序列（历史行为）
     *   · 显式 `false`                          → **纯轨道漫游**：loop 则无缝重走一圈，否则收尾停住
     *   重走时相机已在轨道起点（u=0 与 u=1 重合），flyToTrackStart 会直接开走，无停顿。
     */
    function startSequence(prodIdx: number) {
      if (st.token !== myToken) return;
      if (sampler) {
        flyToTrackStart(() =>
          runTrack(() => {
            if (cruiseCfg?.orbitAfterPath !== false) { startProductPhase(prodIdx); return; }
            if (loopNow()) { startSequence(prodIdx); return; }
            setCruising(false);
            setCruisePhase('idle');
          }),
        );
      } else startProductPhase(prodIdx);
    }

    setPlaying();
    startSequence(curIdx);
  }, [cruiseSeq, selectedKey, manifest?.cruise]);   // 速度/循环经 *_Ref 实时读取，不依赖此 deps

  /** 停止巡航（完全终止，回到 idle） */
  const stopCruise = useCallback(() => {
    const st = cruiseRef.current;
    st.token += 1;
    st.phase = 'idle';
    st.pathElapsed = 0;
    st.orbitElapsed = 0;
    if (st.rafId) cancelAnimationFrame(st.rafId);
    st.rafId = 0;
    if (st.flyTimer) clearTimeout(st.flyTimer);   // ★ 清掉「飞达停留」定时器，防停后仍触发环绕
    st.flyTimer = 0;
    setCruisePhase('idle');
  }, []);

  // ── 作业空间（M4）──────────────────────────────────────────────────────
  useEffect(() => {
    if (twinSpaces.length === 0) { setActiveSpaceId(null); return; }
    setActiveSpaceId((cur) => (cur && twinSpaces.some((sp) => sp.id === cur) ? cur : (manifest?.twin?.defaultSpaceId ?? twinSpaces[0].id)));
  }, [manifest?.twin, twinSpaces.length]);   // 只在清单变更时对齐，别让点击被覆盖

  /**
   * 切换空间：先停巡航 → 换机位 → 切导航模式。
   * ★ 顺序不能反：巡航补间与 loadCameraConfig 同时跑会互相抢相机，
   *   表现为"点了一下空间，镜头抖两下回到原位"（同隐患在巡航开播处有注释）。
   */
  const applySpace = useCallback((spaceId: string) => {
    const sp = twinSpaces.find((x) => x.id === spaceId);
    if (!sp) return;
    if (cruising || cruisePhase !== 'idle') stopCruise();
    const cam = sp.camera as { position?: [number, number, number]; target?: [number, number, number]; zoom?: number } | undefined;
    if (cam?.position && cam?.target) {
      viewerRef.current?.loadCameraConfig({ position: cam.position, target: cam.target, zoom: cam.zoom ?? 1 });
    }
    // ★ 'walk' 在 Base3DViewer 里早已实现（FlyControls 支撑），只是展厅此前从不传 ——
    //   所以"自由交互空间能自己走"不需要新相机代码，只差这一次调用。
    viewerRef.current?.setCameraMode(sp.walk ? 'walk' : 'orbit');
    setActiveSpaceId(spaceId);
  }, [twinSpaces, cruising, cruisePhase, stopCruise]);

  /**
   * 暂停巡航（保留进度，可恢复）。
   * ★ 只是切 phase —— 进度按帧累加，暂停的帧不增长，恢复即无缝续播，**不会跳变**。
   */
  const pauseCruise = useCallback(() => {
    const st = cruiseRef.current;
    if (st.phase === 'playing') {
      st.phase = 'paused';
      setCruisePhase('paused');
    }
  }, []);

  /** 恢复巡航（从暂停处无缝继续；rAF step 检测到 phase 变回 playing 即续播） */
  const resumeCruise = useCallback(() => {
    const st = cruiseRef.current;
    if (st.phase === 'paused') {
      st.phase = 'playing';
      setCruisePhase('playing');
    }
  }, []);

  /** 播放/暂停切换（控制面板主按钮） */
  const toggleCruisePlay = useCallback(() => {
    if (!cruising) {
      // 首次启动
      setCruising(true);
      setCruisePhase('playing');
    } else if (cruisePhase === 'playing') {
      pauseCruise();
    } else {
      resumeCruise();
    }
  }, [cruising, cruisePhase, pauseCruise, resumeCruise]);

  // 巡航开关联动（cruising=true 时启动，false 时完全停止）
  useEffect(() => {
    if (cruising) startCruiseCycle();
    else stopCruise();
    return () => stopCruise();
  }, [cruising]);               // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * ★ 巡航播放期控制器守卫（2026-09-23，与编辑器预览巡航同款修复）：
   *   路径独占相机期间钉死 autoRotate（双保险）并**关闭阻尼**——进播放态时 update 一次结清
   *   历史 sphericalDelta/panOffset；否则刚拖过视角的惯性残量会与路径"抢方向盘"（一走一停的顿挫）。
   *   暂停/停止时恢复原值（暂停后用户要能正常带阻尼地逛）。
   */
  const cruiseOcRestoreRef = useRef<{ autoRotate: boolean; damping: boolean; enabled: boolean } | null>(null);
  useEffect(() => {
    const oc = viewerRef.current?.getOrbitControls?.();
    if (!oc) return;
    const playing = cruising && cruisePhase === 'playing';
    if (playing) {
      if (!cruiseOcRestoreRef.current) {
        cruiseOcRestoreRef.current = { autoRotate: !!oc.autoRotate, damping: !!oc.enableDamping, enabled: !!oc.enabled };
      }
      try {
        // ★ 2026-10-02 修复巡航碎步：整个巡航期彻底禁用 OrbitControls 接管相机
        //   （enabled=false 断用户输入 + 渲染循环 update 干扰；damping=false 让残留惯性清零）。
        oc.autoRotate = false;
        oc.enableDamping = false;
        oc.enabled = false;
        oc.update();   // 一次性吃残量（此后动画循环里的 update 成为恒等）
      } catch { /* ignore */ }
    } else {
      const prev = cruiseOcRestoreRef.current;
      if (prev) {
        cruiseOcRestoreRef.current = null;
        try { oc.autoRotate = prev.autoRotate; oc.enableDamping = prev.damping; oc.enabled = prev.enabled; } catch { /* ignore */ }
      }
    }
    return () => {
      // 卸载兜底：接管期间被卸载也要恢复（防止跨页残留）
      const prev = cruiseOcRestoreRef.current;
      if (prev) {
        cruiseOcRestoreRef.current = null;
        try { oc.autoRotate = prev.autoRotate; oc.enableDamping = prev.damping; oc.enabled = prev.enabled; } catch { /* ignore */ }
      }
    };
  }, [cruising, cruisePhase, ready, viewerRef]);

  // ★ 用户交互自动**暂停**巡航（非停止！用户可点播放恢复）
  useEffect(() => {
    if (!cruising || cruisePhase !== 'playing') return;
    const canvas = stageRef.current?.querySelector('canvas');
    if (!canvas) return;
    const seize = () => { if (cruising && cruisePhase === 'playing') pauseCruise(); };
    canvas.addEventListener('wheel', seize, { capture: true, once: true });
    canvas.addEventListener('pointerdown', seize, { capture: true, once: true });
    return () => {
      canvas.removeEventListener('wheel', seize, { capture: true } as EventListenerOptions);
      canvas.removeEventListener('pointerdown', seize, { capture: true } as EventListenerOptions);
    };
  }, [cruising, cruisePhase, pauseCruise]);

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
  /**
   * 当前所选商品的业务实体 ID（S3.5 下钻）：透传给真 3D 面板层——
   * 声明 entityScope='selected' 的面板据此带 `entity_id` 取数，点商品即刷新对应数据。
   * ★ 为什么走 props 不走 twinEventBus：面板层与本页**同模块**，props 是单一路径（无漏 emit 的静默失效）；
   *   事件总线保留给跨模块消费方（admin 看板区块），避免同一条链出现两套传递。
   */
  const selectedEntityId = selected?.entityId ?? null;

  /**
   * ★ 标注展开态自愈：当前 selected 不再包含该标注（切商品 / 该标注被删）→ 收起。
   *   为什么按「是否包含」判而不是按 selectedKey 变化清空：点 3D 徽章会**同时**换选中，
   *   按 key 清空会把刚展开的展签立刻收掉（两者顺序不可靠）。
   */
  useEffect(() => {
    if (activeNoteId && !selected?.notes.some((n) => n.id === activeNoteId)) setActiveNoteId(null);
  }, [selected, activeNoteId]);

  const room = manifest?.room ?? null;

  // ★ 底模摆放 wrapper（2026-09-30）：编排器已支持移动/旋转/缩放底模（doc.room.transform），
  //   前台必须同样应用——否则「所编即所见」被打破（编辑器转正了底模、展厅还是倒的）。
  //   结构与编排器/商品实例同构：wrapper = 纯摆放，模型本体（含资产级校正）在内容层。
  //   ★ 必须在遮挡壳 effect 之前声明：遮挡壳按 matrixWorld 取盒，先摆正再量盒才不错位。
  const roomWrapperRef = useRef<THREE.Group | null>(null);
  useEffect(() => {
    if (!ready || !room) return;
    const viewer = viewerRef.current;
    const scene = viewer?.getScene();
    const model = viewer?.getModel();
    if (!viewer || !scene || !model) return;
    let wrapper = roomWrapperRef.current;
    if (!wrapper || !wrapper.parent || model.parent !== wrapper) {
      const host = model.parent && model.parent !== wrapper ? model.parent : scene;
      if (wrapper?.parent) wrapper.parent.remove(wrapper);
      if (!wrapper) {
        wrapper = new THREE.Group();
        wrapper.name = 'showroom-room';
        roomWrapperRef.current = wrapper;
      }
      host.add(wrapper);
      wrapper.add(model);
    }
    applyInstanceTransform(wrapper, room.transform, null);
  }, [ready, room, viewerRef]);

  // ★ 空间遮挡壳（2026-09-21）：3DGS 点云不写深度 → 墙外看面板/展签/海报/视频会"穿帮"。
  //   按底模包围盒生成隐形深度壳：墙外视角屋内内容被墙挡住，屋内视角零影响（展厅默认开）。
  // ★ 2026-09-22 移入 hooks 区（致命修复）：原位置在「缺参/加载中/失败」提前 return **之后**——
  //   loading→loaded 转换时 hook 数量 +1 → React「Rendered more hooks」→ 整页崩溃黑屏。
  //   教训：React 组件里任何 hook 都必须在所有提前 return 之前，新增页面级 hook 时先看 return 位置。
  useEffect(() => {
    if (!ready || !room) return;
    const scene = viewerRef.current?.getScene();
    const model = viewerRef.current?.getModel?.();
    if (!scene || !model) return;
    let shell: THREE.Mesh | null = null;
    try {
      shell = createRoomOccluder(new THREE.Box3().setFromObject(model));
      if (shell) scene.add(shell);
    } catch {
      shell = null;
    }
    return () => {
      removeRoomOccluder(scene, shell);
    };
  }, [ready, room, viewerRef]);

  /** 3D 展签展开键（key 口径 = `${productKey}:${noteId}`，与 noteSignRenderer 同源） */
  const expandedNoteKey = selected && activeNoteId ? `${selected.productKey}:${activeNoteId}` : null;

  // ── ★ 2026-10-25 SuperSplat 同款标注交互（③）：导航胶囊 + 点击徽标飞镜 + 走近自动弹卡 ──
  const noteEntries = (products ?? []).flatMap((p) =>
    (p.notes ?? []).map((n) => ({
      key: `${p.productKey}:${n.id}`,
      productKey: p.productKey,
      noteId: n.id,
      title: n.title,
      alias: p.alias,
      anchor: n.worldAnchor,
    })),
  );
  const noteKeySig = noteEntries.map((e) => e.key).join('|');
  /** 当前展开的标注序号（导航胶囊用；-1 = 未展开） */
  const noteIdx = noteEntries.findIndex((e) => e.key === expandedNoteKey);
  // 循环体内读「最新值」用 ref 镜像（effect 不随展开/选中重建 rAF）
  const noteEntriesRef = useRef(noteEntries);
  noteEntriesRef.current = noteEntries;
  const expandedNoteRef = useRef(expandedNoteKey);
  expandedNoteRef.current = expandedNoteKey;
  const selectedKeyRef = useRef(selectedKey);
  selectedKeyRef.current = selectedKey;

  /** 导航胶囊 / 徽标点击共用的「飞到第 i 条标注」：选中商品 + 展开卡片 + 平滑飞镜对准 */
  const gotoNote = useCallback((i: number) => {
    const e = noteEntriesRef.current[i];
    if (!e) return;
    if (e.productKey !== selectedKeyRef.current) select(e.productKey, false);
    setActiveNoteId(e.noteId);
    // ★ 巡航中切换标注 = 用户要停下来看：先停巡航再飞——否则飞镜 tween 与巡航每帧写相机
    //   互相打架（画面抖动/飞不到位）。与编辑器 smoothGotoCameraPose「要离开先退出」同语义。
    if (cruisePhase !== 'idle') stopCruise();
    flyToNoteAnchor(
      viewerRef.current,
      camRef.current,
      e.anchor,
      stageRef.current?.querySelector('canvas') ?? null,
    );
  }, [select, viewerRef, camRef, stageRef, cruisePhase, stopCruise]);

  // 走近自动弹卡：相机进入锚点 4m 内 → 自动展开（每条 60s 冷却；已有展开时不抢；纯弹卡不动相机）
  useEffect(() => {
    if (noteKeySig === '') return;
    let raf = 0;
    let last = 0;
    const cooldown = new Map<string, number>();
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - last < 500) return; // 500ms 节流
      last = t;
      const cam = viewerRef.current?.getCamera();
      if (!cam) return;
      if (expandedNoteRef.current) return;            // 已有展开卡：用户手动优先，不抢
      for (const e of noteEntriesRef.current) {
        if (t - (cooldown.get(e.key) ?? 0) < 60000) continue; // 每条 60s 冷却
        const d = cam.position.distanceTo(new THREE.Vector3(...e.anchor));
        if (d < 4) {
          cooldown.set(e.key, t);
          if (e.productKey !== selectedKeyRef.current) select(e.productKey, false);
          setActiveNoteId(e.noteId);
          break;
        }
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [noteKeySig, select, viewerRef]);


  /** ★ 场景是否有「会出声的视频屏」（audioMode != muted）——决定右下角是否出现音量按键（2026-09-23） */
  const hasVideoAudio = useMemo(
    () => (manifest?.panels ?? []).some((p) => p.component === 'video' && (p.audioMode ?? 'near') !== 'muted'),
    [manifest?.panels],
  );

  /**
   * ★ 短视频导出可用性（2026-09-23）：有航点路线（≥2 航点）→ 沿路线录制；
   *   否则只要场内有商品 → 退化为「环绕首个商品 360°」录制——保证绝大多数场景都能出片，
   *   避免「功能存在但按钮永远不出现」的隐形门槛。
   */
  const canExportVideo = useMemo(() => {
    const c = manifest?.cruise;
    const pathOk = !!c && c.mode === 'path' && (c.waypoints?.length ?? 0) >= 2;
    return pathOk || cruiseSeq.length > 0;
  }, [manifest?.cruise, cruiseSeq.length]);

  // ★ 卸载兜底：**先走 finish 完整收尾**（停录制器/卸水印/还控制器），再清入口。
  //   旧写法只 bump token + 清 stop —— step 会早退，但 MediaRecorder/相机流/水印全悬挂（泄漏）。
  useEffect(() => () => {
    try { exportRef.current.stop?.(); } catch { /* finish 内部已 try */ }
    exportRef.current.token += 1;
    exportRef.current.stop = null;
  }, []);

  /** 巡航功能是否可用（有可巡航的内容：path 航点 ≥2 或 orbit 商品 ≥1） */
  // ★ 巡航入口门控（闭环语义）：编辑器「启用」= 前台总开关 —— 未启用时观众
  //   完全看不到巡航控制条（速度/循环等只是参数，前台可调，不承担开关职责）。
  //   path 模式需 ≥2 航点成线；orbit 模式需有商品可绕。
  const isCruiseAvailable = useMemo(() => {
    if (!manifest?.cruise?.enabled) return false;
    if (manifest?.cruise?.mode === 'path' && (manifest.cruise.waypoints?.length ?? 0) >= 2) return true;
    return cruiseSeq.length > 0;
  }, [manifest?.cruise, cruiseSeq]);

  /**
   * 执行面板配置的点击动作（发布快照 / 草稿预览共用同一份 interaction）。
   * 返回 true = 已执行作者配置的动作，调用方**不再**走默认「飞近 + 朗读」——
   * 与编辑器 runPanelAction 同语义（否则点「打开网页」会连带把镜头拽到屏幕前）。
   */
  const runPanelInteraction = useCallback(
    (p: ManifestPanel): boolean => {
      const act = p.interaction;
      if (!act) return false;
      if (act.onClick === 'openUrl' && act.url) {
        if (!/^https?:\/\//i.test(act.url)) return false;
        try { window.open(act.url, '_blank', 'noopener,noreferrer'); } catch { return false; }
        return true;
      }
      if (act.onClick === 'focusWaypoint' && act.waypointId) {
        const wp = manifest?.cruise?.waypoints?.find((w) => w.id === act.waypointId);
        const vr = viewerRef.current;
        if (!wp || !vr) return false;
        try {
          vr.loadCameraConfig({
            position: wp.position as [number, number, number],
            target: wp.target as [number, number, number],
            zoom: 1,
          });
        } catch { return false; }
        return true;
      }
      return false;
    },
    [manifest?.cruise, viewerRef],
  );

  /**
   * ★ 点面板/海报/视频 → 相机到其正前方（2026-09-23 用户定稿「点击自动摆正正面对照镜头」）：
   *   面板是物理内容（位置/朝向已定），"摆正正面"的语义 = 相机移到面板法线正前方注视它。
   *   距离按面板宽推（1.6 倍，下限 0.8m），轻微俯角——点一下就正对，不用绕圈找角度。
   */
  const focusPanel = useCallback(
    (p: ManifestPanel) => {
      const vr = viewerRef.current;
      if (!vr) return;
      if (runPanelInteraction(p)) return;
      const a = p.worldAnchor;
      const yaw = ((p.rotationY ?? 0) * Math.PI) / 180;
      const dist = Math.max((p.size?.w ?? 0.66) * 1.6, 0.8);
      try {
        vr.loadCameraConfig({
          position: [a[0] + Math.sin(yaw) * dist, a[1] + dist * 0.18, a[2] + Math.cos(yaw) * dist],
          target: [a[0], a[1], a[2]],
          zoom: 1,
        });
      } catch { /* 相机未就绪静默 */ }
      // ★ 展签「默认开启解读播放」（2026-11-09）：点展签 = 手势 → 立即朗读（标题 + 正文），
      //   不用再点喇叭。与后端合成触发口径一致（autoRead && 有可读文本）；写错场景不外放。
      if (panelNarratable(p)) playNarration({ text: [p.title, p.text], audioUrl: p.audioUrl ?? null });
    },
    [viewerRef, runPanelInteraction],
  );

  /**
   * ★ 短视频导出（2026-09-23 · 引流素材生产）：沿巡航航点路线录一遍相机运动，
   *   录 WebGL 画布流（captureStream 兜住未开 preserveDrawingBuffer 的现实），
   *   录制期间挂品牌水印（3D 贴片，天然进片）。再点一次 = 提前收尾出片。
   */
  const startVideoExport = useCallback(() => {
    // 已在导出 → 再点即提前结束（保留已录内容，方便只取喜欢的片段）
    if (exportProgress !== null) {
      exportRef.current.stop?.();
      return;
    }
    const vr = viewerRef.current;
    const canvas = stageRef.current?.querySelector('canvas') as HTMLCanvasElement | null;
    const cam = vr?.getCamera() as THREE.PerspectiveCamera | null;
    const oc = vr?.getOrbitControls?.();
    const scene = vr?.getScene();
    const cruiseCfg = manifest?.cruise;
    if (!vr || !canvas || !cam || !oc || !scene || !cruiseCfg) return;
    const sampler = cruiseCfg.mode === 'path' ? buildCruiseSampler(cruiseCfg as CruiseConfig) : null;
    const orbitTarget = sampler ? null : (cruiseSeq[0] ?? null);
    if (!sampler && !orbitTarget) {
      message.warning(tf('暂无可录内容：需要 ≥2 个巡航航点，或至少一件商品'));
      return;
    }
    const recorder = startCanvasRecorder(canvas);
    if (!recorder) {
      message.error(tf('当前浏览器不支持视频录制（需 Chrome/Edge 现代版本）'));
      return;
    }
    // 停掉在跑的巡航：避免两套相机驱动打架（本导出器独占相机）
    setCruising(false);
    cruiseLookTargetRef.current = null;   // ★ 导出独占相机：重置阻尼，首帧朝向精确
    // 水印：挂相机前 → 场景图必须含相机（引擎默认不挂，无父时补挂并在收尾移除）
    let addedCamera = false;
    if (!cam.parent) { scene.add(cam); addedCamera = true; }
    const shareSub = `${window.location.origin}/showroom?scene=${manifest?.sceneId ?? ''}`;
    const overlay = createBrandOverlay(cam, manifest?.name ?? '3D 展厅', shareSub);

    // 环绕分支参数（无航点路线时的退化录制）：绕首个巡航商品 360°
    let orbitDrive: { center: THREE.Vector3; radius: number; height: number; startAngle: number } | null = null;
    if (!sampler && orbitTarget) {
      const a = orbitTarget.hotspot?.worldAnchor ?? orbitTarget.transform.position;
      const center = new THREE.Vector3(a[0], a[1], a[2]);
      const radius = resolveOrbitDistance(cruiseCfg.orbitDistance, orbitTarget.fit?.realHeightMm);
      orbitDrive = {
        center,
        radius,
        height: Math.max(0.6, radius * 0.32),   // 微俯视，商品不糊脸
        // 从当前机位方位起转：画面开场不突兀
        startAngle: Math.atan2(cam.position.x - center.x, cam.position.z - center.z),
      };
    }

    const token = exportRef.current.token + 1;
    exportRef.current.token = token;
    const totalMs = sampler
      ? Math.max(4000, (sampler.length / effectiveCruiseSpeed(cruiseCfg as CruiseConfig, sampler.length)) * 1000)
      : 11000;   // 环绕一圈固定 11s（与巡航单件环绕时长同节拍）
    let raf = 0;

    const finish = () => {
      if (exportRef.current.token !== token) return;
      exportRef.current.token = token + 1;   // 防重入
      exportRef.current.stop = null;
      if (raf) cancelAnimationFrame(raf);
      setExportProgress(null);
      void (async () => {
        await new Promise((r) => { setTimeout(r, 650); });   // 尾帧停留（水印可见收尾）
        const blob = await recorder.stop();
        disposeBrandOverlay(overlay);
        if (addedCamera) scene.remove(cam);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${manifest?.name ?? 'showroom'}-巡游.${recorder.ext}`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        message.success(`短视频已导出（${recorder.ext.toUpperCase()}，可直接投抖音/视频号）`);
      })();
    };

    // ★ 到站停留（2026-10-01）：与播放端 runTrack 同语义（停留走真实时间、不乘倍速），
    //   成片才与预览/前台播放一致——否则导出的视频里镜头一路滑过该停的地方。
    const dwellList = sampler
      ? validCruiseWaypoints(cruiseCfg as CruiseConfig)
          .map((w, i) => ({
            u: sampler!.waypointU[i] ?? 0,
            ms: typeof w.dwellMs === 'number' && w.dwellMs > 0 ? Math.min(90_000, w.dwellMs) : 0,
          }))
          .filter((d) => d.ms > 0)
          .sort((a, b) => a.u - b.u)
      : [];
    let walkElapsed = 0;   // 行走钟（决定 u；停留期间不增长 = 相机钉住）
    let dwellIdx = 0;
    let dwellElapsed = 0;
    let lastTs = performance.now();

    const step = () => {
      if (exportRef.current.token !== token) return;
      const now = performance.now();
      const dt = now - lastTs;
      lastTs = now;
      // ★ 到站停留：命中停留点期间【不推进行走钟】（2026-10-01 修复「停满即瞬移」，
      //    与前台 runTrack 同修：行走钟被偷偷推进 = 停满后 u 跳到 N 秒后的位置）。
      const dw = sampler ? dwellList[dwellIdx] : undefined;
      const dwellNow = !!dw && walkElapsed / totalMs >= dw.u;
      if (dwellNow) {
        dwellElapsed += dt;
        if (dwellElapsed >= dw!.ms) { dwellIdx += 1; dwellElapsed = 0; }
      } else {
        walkElapsed += dt;
      }
      const u = dwellNow ? dw!.u : Math.min(walkElapsed / totalMs, 1);
      if (sampler) {
        const pose = sampler.sampleAt(u);
        cam.position.copy(pose.position);
        // ★ 朝向阻尼（与播放端一致）：导出片同样平滑、不甩头
        if (!cruiseLookTargetRef.current) cruiseLookTargetRef.current = pose.target.clone();
        else cruiseLookTargetRef.current.lerp(pose.target, 0.35);
        oc.target.copy(cruiseLookTargetRef.current);
        if (Number.isFinite(pose.fov)) {
          cam.fov = pose.fov as number;
          cam.updateProjectionMatrix();
        }
      } else if (orbitDrive) {
        const angle = orbitDrive.startAngle + u * Math.PI * 2;
        cam.position.set(
          orbitDrive.center.x + Math.sin(angle) * orbitDrive.radius,
          orbitDrive.center.y + orbitDrive.height,
          orbitDrive.center.z + Math.cos(angle) * orbitDrive.radius,
        );
        oc.target.copy(orbitDrive.center);
      }
      oc.update();
      // ★ 进度节流（2026-09-23 质量审 P1）：只在整数百分比变化时 setState——
      //   否则导出期间整页会以 60fps 重渲染（3DGS 场景本就吃 GPU，白白抢帧）。
      setExportProgress((p) => (p === null || Math.round(p * 100) !== Math.round(u * 100) ? u : p));
      if (u >= 1 && !dwellNow) { finish(); return; }
      raf = requestAnimationFrame(step);
    };
    exportRef.current.stop = finish;
    setExportProgress(0);
    raf = requestAnimationFrame(step);
  }, [exportProgress, manifest, stageRef, viewerRef, cruiseSeq]);

  /**
   * ★ 标注卡「在空间中定位」：相机飞到标注点附近（保持当前观察方向）。
   * 距离自适应：标注是**细节特写**，比商品聚焦更近；按商品实高推算，
   * 避免大小模型通吃失败（大模型糊脸 / 小模型太远）。
   */
  const locateNote = useCallback(
    (note: ManifestNote) => {
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (!cam) return;
      const target = new THREE.Vector3(...note.worldAnchor);
      const realH = selected?.fit?.realHeightMm ? selected.fit.realHeightMm / 1000 : 0;
      const dist = realH > 0 ? Math.min(Math.max(realH * 0.7, 0.6), 4) : 1.6;
      const dir = cam.position.clone().sub(target);
      if (dir.lengthSq() < 1e-6) dir.set(0.3, 0.5, 1);
      dir.normalize().multiplyScalar(dist);
      const pos = target.clone().add(dir);
      pos.y = Math.max(pos.y, target.y + dist * 0.2);
      viewerRef.current?.loadCameraConfig({ position: [pos.x, pos.y, pos.z], target: [target.x, target.y, target.z], zoom: 1 });
    },
    [selected],
  );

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
    // ★ 无机位兜底走"商品锚点均值"取景（语义同上），不落底模包围盒中心
    else fallbackCamera();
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
        <p>{tf('正在加载展厅…')}</p>
      </div>
    );
  }
  if (loadError || !manifest) {
    return (
      <div className="sr-empty">
        <h2>{tf('展厅不可用')}</h2>
        <p>{loadError || '未知错误'}</p>
      </div>
    );
  }

  return (
    <div className="sr-page">
      {/* ★ 顶栏已移除：场景标识冗余（画布即全部），巡航/全屏走画布右下角 FAB，
          分类筛选随顶栏一并下线（当前按发布内容全量展示） */}
      {/* ★ 作业空间导航（2026-11-07 M4）：这是**模式切换器**，不是被删掉的那个标识栏。
          manifest.twin 缺失时组件自身返回 null ⇒ 旧已发布场景零视觉变化。 */}
      {/* ★ 进入电子围栏（M5）：警示条 + 红色渐晕。
          渐晕是**纯 CSS**（零 WebGL）：不增加渲染负担，也明确不会出现在画布录屏里。 */}
      {fenceAlert.fence && (
        <>
          <div className="sr-fence-vignette" aria-hidden="true" />
          <div className="sr-fence-alert" role="alert">
            <span className="sr-fence-alert__icon" aria-hidden="true">!</span>
            <span>
              {fenceAlert.fence.name
                ? `您已进入「${fenceAlert.fence.name}」作业区域，请注意安全`
                : '您已进入受限作业区域，请注意安全'}
            </span>
          </div>
        </>
      )}

      {manifest?.twin && twinSpaces.length > 0 && (
        <ShowroomSpaceNav
          twin={manifest.twin}
          activeId={activeSpaceId ?? twinSpaces[0].id}
          onChange={applySpace}
        />
      )}

      <div className="sr-body">
        {/* 左栏：标注（商品）列表（可收缩） */}
        <aside className={`sr-left${leftOpen ? '' : ' is-collapsed'}`}>
          {visibleProducts.length === 0 && <p className="sr-left__empty">{tf('该分类下暂无商品')}</p>}
          {visibleProducts.map((p) => {
            // ★ 海报优先：有拍照图用拍照图，否则回退到模型缩略图
            const cardImg = p.posterImage || p.model.thumbnail || '';
            return (
            <button
              key={p.productKey}
              type="button"
              className={`sr-card${p.productKey === selectedKey ? ' is-active' : ''}`}
              onClick={() => {
                select(p.productKey); // select 内部已含「拍照机位优先」聚焦
                if (isNarrow()) { setLeftOpen(false); setRightOpen(true); }
              }}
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
        {/* ★ 2026-09-23 修复：此处**从未绑定 stageRef** —— 导致 containerRef 恒 null：
            面板点击（对焦/定位）、短视频导出等一切「容器内查询 canvas/坐标换算」静默失效。
            排查线索：功能存在但点了没反应 + 无任何提示 = 常见于 ref 未挂。 */}
        <main className="sr-stage" ref={stageRef}>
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

              {/* ★ 真 3D 世界坐标面板层（2026-09-19 S1）：CanvasTexture→PlaneGeometry 贴片，
                  可被几何遮挡 / 真透视 / 背面剔除 / 进画布截图；取数走匿名白名单代理 */}
              <ScenePanelSurfaceLayer
                panels={panelSplit.surface}
                sceneId={manifest.sceneId}
                viewerRef={viewerRef}
                containerRef={stageRef}
                selectedKey={selectedKey}
                onFocusProduct={(key) => select(key)}
                onFocusPanel={focusPanel}
                selectedEntityId={selectedEntityId}
                cullM={manifest.panelCullM}
                audioVolume={audioVol}
                audioMuted={audioMuted}
              />

              {/* ★ 屏幕空间 2D 悬浮层（2026-11-07 M3）：恒定像素、字永远清晰、可点页签/翻页。
                  与上面的 3D 贴片**互斥**：`panelSplit` 按渲染模式把面板一分为二，
                  同一块内容只会画一遍（否则一个平面、一个浮层，叠在一起最难解释）。
                  卡片（manifest.cards）只有这一条渲染路。 */}
              {(panelSplit.overlay.length > 0 || (manifest.cards?.length ?? 0) > 0) && (
                <SceneOverlayLayer
                  manifest={manifest}
                  viewerRef={viewerRef}
                  containerRef={stageRef}
                  onPanelActivate={(id) => {
                    // ★ 浮层模式的展签同样「点一下即朗读」（3D 贴片路径见 focusPanel）；
                    //   配了交互动作则优先执行动作（与贴片路径同一判据）。
                    const p = (manifest.panels ?? []).find((x) => x.id === id);
                    if (!p) return;
                    if (runPanelInteraction(p)) return;
                    if (panelNarratable(p)) playNarration({ text: [p.title, p.text], audioUrl: p.audioUrl ?? null });
                  }}
                  modeFilter={
                    // 空间的可见性过滤：声明了才过滤（未声明 = 全显示，旧场景零变化）
                    activeSpace && ((activeSpace.showCards?.length ?? 0) > 0 || (activeSpace.showPanels?.length ?? 0) > 0)
                      ? (spec) => (spec.tier === 'card'
                        ? (activeSpace.showCards?.length ?? 0) === 0 || activeSpace.showCards!.includes(spec.id)
                        : (activeSpace.showPanels?.length ?? 0) === 0 || activeSpace.showPanels!.includes(spec.id))
                      : undefined
                  }
                />
              )}

              {/* ★ 标注展签层（2026-09-21 A+B 混合）：徽章常显 → 点击展开立柱/引线真 3D 卡片。
                  与右栏「场景标注」共用 activeNoteId；点徽章 = 选中商品 + 飞到对准该标注
                  （2026-10-25 SuperSplat 同款反转；点已展开卡片收起时不飞）。 */}
              <NoteSignLayer
                products={products}
                viewerRef={viewerRef}
                containerRef={stageRef}
                selectedKey={selectedKey}
                expandedKey={expandedNoteKey}
                getObject3D={getObject3D}
                onPick={(hit) => {
                  if (hit.productKey && hit.productKey !== selectedKey) select(hit.productKey, false);
                  const noteId = hit.id.slice(hit.id.indexOf(':') + 1);
                  const willExpand = activeNoteId !== noteId;
                  setActiveNoteId((cur) => (cur === noteId ? null : noteId));
                  // ★ 2026-10-25 SuperSplat 同款（反转 2026-09-21 旧决策）：点徽章 → 镜头飞到对准该标注
                  //   （飞向=靠近而非推离；点已展开卡片收起时不飞，免得把人推走）。
                  //   ★ 巡航中点击 = 先停巡航再飞（否则飞镜 tween 与巡航每帧写相机互相打架）。
                  if (willExpand && hit.target === 'badge') {
                    const p = products.find((pp) => pp.productKey === (hit.productKey ?? ''));
                    const n = p?.notes?.find((nn) => nn.id === noteId);
                    if (n) {
                      if (cruisePhase !== 'idle') stopCruise();
                      flyToNoteAnchor(viewerRef.current, camRef.current, n.worldAnchor, stageRef.current?.querySelector('canvas') ?? null);
                    }
                  }
                }}
              />

              {/* ★ 2026-10-25 标注导航胶囊（SuperSplat 同款）：‹ ② 名称 › 上/下一条循环切换（点击飞镜+弹卡） */}
              {noteEntries.length > 0 && (
                <div className="sr-notepill">
                  <button
                    type="button"
                    className="sr-notepill__nav"
                    onClick={() => gotoNote(((noteIdx >= 0 ? noteIdx : 0) - 1 + noteEntries.length) % noteEntries.length)}
                    aria-label={tf('上一个标注')}
                  >
                    ‹
                  </button>
                  <span className="sr-notepill__title">
                    <b>{String((noteIdx >= 0 ? noteIdx : 0) + 1).padStart(2, '0')}</b>
                    {noteEntries[noteIdx >= 0 ? noteIdx : 0]?.title || noteEntries[noteIdx >= 0 ? noteIdx : 0]?.alias || '标注'}
                  </span>
                  <button
                    type="button"
                    className="sr-notepill__nav"
                    onClick={() => gotoNote((noteIdx + 1) % noteEntries.length)}
                    aria-label={tf('下一个标注')}
                  >
                    ›
                  </button>
                </div>
              )}

              {/* 底部标题浮层 */}
              {selected && (
                <div className="sr-stage__caption">
                  <span className="sr-stage__seq">{String(selected.seq).padStart(2, '0')}</span>
                  <span className="sr-stage__name">{selected.alias}</span>
                  {selected.info?.tagline && <span className="sr-stage__tagline">{selected.info.tagline}</span>}
                </div>
              )}

              {/* ★ T-12：商品加载失败显式提示 —— 缺件占位 + 明确原因，不静默消失 */}
              {failedList.length > 0 && (
                <div className="sr-stage__warn" role="alert">
                  <strong>{failedList.length} 件商品未能加载</strong>
                  <ul>
                    {failedList.map((f) => (
                      <li key={f.key}>
                        「{f.alias}」— {f.msg || '模型加载失败'}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 右下角功能钮列：重置 / 巡航 / 停止 / 速度(竖向弹出) / 全屏 */}
              <div className="sr-stage__fab">
                <button type="button" title={tf('重置视角')} onClick={resetView}>
                  ⟲
                </button>

                {/* ★ 巡航主按钮：未巡航=▶ 开始；巡航中=⏸ 暂停 / ▶ 继续。独立干净，不被速度控件挤占 */}
                {isCruiseAvailable && (
                  <>
                    <button
                      type="button"
                      title={cruising ? (cruisePhase === 'playing' ? '暂停巡航' : '继续巡航') : '开始巡航'}
                      className={cruising ? 'is-active' : ''}
                      onClick={() => {
                        if (cruising) toggleCruisePlay();
                        else {
                          setCruising(true);
                          setCruisePhase('playing');
                        }
                      }}
                    >
                      {cruising && cruisePhase === 'playing' ? '⏸' : '▶'}
                    </button>
                    {cruising && (
                      <button type="button" title={tf('停止巡航')} onClick={() => setCruising(false)}>
                        ⏹
                      </button>
                    )}
                    {/* ★ 速度：独立按钮（显示当前倍率），点击向左弹出**竖向**滑条 */}
                    <div className="sr-speed-wrap">
                      {speedOpen && (
                        <div className="sr-speed-pop">
                          <span className="sr-speed-pop__val">{cruiseSpeedRate.toFixed(1)}x</span>
                          <div className="sr-speed-pop__sliderwrap">
                            <input
                              type="range"
                              className="sr-speed-pop__slider"
                              min="0.1"
                              max="3"
                              step="0.1"
                              value={cruiseSpeedRate}
                              onChange={(e) => setCruiseSpeedRate(Number(e.target.value))}
                            />
                          </div>
                          <label className="sr-cruise-loop" title={tf('循环播放')}>
                            <input
                              type="checkbox"
                              checked={cruiseLoopOverride ?? (manifest?.cruise?.loop !== false)}
                              onChange={(e) => setCruiseLoopOverride(e.target.checked)}
                            />
                            <span>🔁</span>
                          </label>
                        </div>
                      )}
                      <button
                        type="button"
                        title={tf('巡航速度')}
                        className={speedOpen ? 'is-active' : ''}
                        onClick={() => setSpeedOpen((v) => !v)}
                      >
                        {cruiseSpeedRate.toFixed(1)}x
                      </button>
                    </div>
                  </>
                )}

                {/* ★ 短视频导出（2026-09-23 · 引流素材）：有航点路线才出现；导出中显示进度、再点提前收尾 */}
                {canExportVideo && (
                  <button
                    type="button"
                    title={exportProgress !== null ? '提前结束并导出当前片段' : '沿巡航路线录制短视频（带品牌水印，可投抖音/视频号）'}
                    className={exportProgress !== null ? 'is-active' : ''}
                    onClick={startVideoExport}
                  >
                    {exportProgress !== null ? `${Math.round(exportProgress * 100)}%` : '🎬'}
                  </button>
                )}

                {/* ★ 音量（2026-09-23 用户定稿）：场景有会出声的视频屏才出现；点开向左弹出滑条 + 静音开关 */}
                {hasVideoAudio && (
                  <div className="sr-speed-wrap">
                    {volOpen && (
                      <div className="sr-speed-pop">
                        <span className="sr-speed-pop__val">{audioMuted ? '🔇' : `${Math.round(audioVol * 100)}%`}</span>
                        <div className="sr-speed-pop__sliderwrap">
                          <input
                            type="range"
                            className="sr-speed-pop__slider"
                            min="0"
                            max="1"
                            step="0.05"
                            value={audioVol}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              setAudioVol(v);
                              if (v > 0) setAudioMuted(false);   // 拉起来即解除静音
                            }}
                          />
                        </div>
                        <label className="sr-cruise-loop" title={tf('静音')}>
                          <input
                            type="checkbox"
                            checked={audioMuted}
                            onChange={(e) => setAudioMuted(e.target.checked)}
                          />
                          <span>🔇</span>
                        </label>
                      </div>
                    )}
                    <button
                      type="button"
                      title={tf('音量（视频屏声音；走近才会出声）')}
                      className={volOpen ? 'is-active' : ''}
                      onClick={() => setVolOpen((v) => !v)}
                    >
                      {audioMuted || audioVol === 0 ? '🔇' : audioVol < 0.5 ? '🔉' : '🔊'}
                    </button>
                  </div>
                )}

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
            <div className="sr-stage__placeholder">{tf('该场景未配置空间底模')}</div>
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

        {/* 右栏：商品详情（可收缩）
            ★ audioGuideEnabled：语音导览总开关，后端**缺省不下发 = 开启**（仅显式关闭才下发 false） */}
        <ProductPanel
          product={selected}
          seqLabel={selected ? String(selected.seq).padStart(2, '0') : undefined}
          room={room ? { name: manifest.name, description: room.description, audioUrl: room.audioUrl } : null}
          audioGuideEnabled={manifest.audioGuide?.enabled !== false}
          collapsed={!rightOpen}
          onLocateNote={locateNote}
          // ★ 标注展开态上提（2026-09-21）：右栏胶囊 ⇄ 中栏 3D 展签联动
          activeNoteId={activeNoteId}
          onActiveNoteChange={setActiveNoteId}
        />
      </div>
    </div>
  );
}
