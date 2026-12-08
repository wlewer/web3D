/**
 * 3D 空间编辑 · 页面壳
 * ==========================================================================
 * 定位：**空间装配台**——底模定世界坐标系，模板定内容，绑定定数据，交互定行为。
 *
 * ★ 与旧入口 `/admin/scene-composer` 的关系：
 *   - 旧页一行不动；本页复用同一套内核（Provider / SceneCanvas / transformMath），只重写壳。
 *
 * ★ 三条「不许自己再实现一遍」的钩子（都是内核已给的）：
 *   落位 → `drop-panel`（含命中面法线 / 贴地钳制 / 场景感知尺寸）
 *   聚焦 → `gotoCameraPoseRef`
 *   巡航播放 → `previewPathRef`（与前台同一条播放逻辑）
 *
 * ★ 交互（2026-11-08）：面板可配 `interaction`（openUrl / focusWaypoint）。
 *   开「交互预览」后，点画布里的面板即执行该动作 —— 空间里像浏览器一样可操作。
 *   关着的时候点面板只做选中，避免配参数时误触。
 *
 * ★ 单文件 ≤2000 行：壳已拆到 shell/* 与 hooks/*。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import * as THREE from 'three';
import { message } from 'antd';
import { useComposer, SceneComposerProvider } from '../scene-composer/store';
import { SceneCanvas } from '../scene-composer/components/SceneCanvas';
import { loadEditorPrefs, saveEditorPrefs, type EditorPrefs } from '../scene-composer/editorPrefs';
import type { CanvasTool, TransformMode } from '../scene-composer/components/toolbar/toolRegistry';
import { setPanelSubTool, setCardSubTool } from '../scene-composer/components/toolbar/toolRegistry';
import { SpatialCardInspector } from './shell/SpatialCardInspector';
import { InlineContentEditor } from './shell/InlineContentEditor';
import { cameraPoseFromModel, cardWorldAnchor, cardsOf, createCardId, createInstance, createPanelId, orbitBoundOf, panelWorldAnchor, worldToInstanceAnchor, type ModelRef } from '../scene-composer/types';
import { ringCenterRadius, clampXZToBound } from '@/utils/orbitBound';
import { fetchModels, warmAudioGuide, fetchEditorAppearance, FALLBACK_BG_PALETTE, type EditorAppearance } from '../scene-composer/api';
import { ModelPickerDrawer } from '../scene-composer/components/ModelPickerDrawer';
import { axiosInstance } from '@/admin/core/providers';
import { parseCameraConfig } from '@/utils/cameraParams';
import { buildCruiseSampler, effectiveCruiseSpeed } from '../../../utils/cruisePath';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { useHiddenRelease, CanvasSuspendedPlaceholder } from '../scene-composer/hooks/useHiddenRelease';
import { useSceneWriter } from '../scene-composer/hooks/useSceneWriter';
import { TopBar } from './shell/TopBar';
import { SceneTreePanel } from './shell/SceneTreePanel';
import { SpatialCoords } from './shell/SpatialCoords';
import { templateIndexUrl } from '../dashboard-templates/dashboardTemplates';
import { AssetLibrary, type LibItem } from './shell/AssetLibrary';
import { InspectorPanel } from './shell/InspectorPanel';
import { ToolDock } from './shell/ToolDock';
import { CruiseTimeline } from './shell/CruiseTimeline';
import { SettingsModal } from './shell/SettingsModal';
import { OrbitBoundSection } from './shell/OrbitBoundSection';
import { CruiseSettings } from './shell/CruiseSettings';
import { HealthPanel } from './shell/HealthPanel';
import { Ic, type IconName } from './shell/icons';
import '../scene-composer/styles.css';
import './styles/spatial.css';
import { tf } from '@/i18n/dict';

export function SpatialComposerPage() {
  return (
    <SceneComposerProvider>
      <SpatialShell />
    </SceneComposerProvider>
  );
}

/** 模板包类型 → 画布落点子类型（标签卡走 drop-card + 卡片类型，不经这里） */
const SUB_TOOL_OF: Record<Exclude<LibItem['kind'], 'card'>, 'image' | 'video' | 'sign' | 'bigscreen'> = {
  poster: 'image',
  video: 'video',
  sign: 'sign',
  panel: 'bigscreen',
};

const THEME_KEY = 'sp-theme';

/** 左栏弹框标题（rail 按钮 → 弹框） */
const FLYOUT_TITLE: Record<'models' | 'refs' | 'lib', string> = {
  models: '空间与模型',
  refs: '标注与面板',
  lib: '组件库',
};

function SpatialShell() {
  const { doc, loading, clearSelection, selected, selectedId, selectedIds, lockedIds, hiddenIds, toggleLocked, toggleHidden, updatePanel, updateCard, updateTransform, removeCard, removePanel, commit, sceneId, setRoom, setRoomOverrideTransform, syncModelRefs, addInstance, duplicateInstance, duplicateInstances, nudgeInstances, rotateInstances, scaleInstances, selectAll } = useComposer();

  const [tool, setTool] = useState<CanvasTool>('select');
  const [mode, setMode] = useState<TransformMode>('translate');
  const [view, setView] = useState<'3d' | '2d'>('3d');
  const [topView, setTopView] = useState(false);
  /** 俯瞰前的机位（退出时平滑还原） */
  const topViewSavedRef = useRef<{ position: [number, number, number]; target: [number, number, number] } | null>(null);
  const [waypointId, setWaypointId] = useState<string | null>(null);
  const [panelId, setPanelId] = useState<string | null>(null);
  const [cardId, setCardId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorPrefs>(() => loadEditorPrefs());
  /**
   * ★ 画布背景配色盘（2026-11-10）：色值以后台 `/settings/editor-appearance` 为准；
   *   本机只存选中的 id。后台改色 / 加色，刷新即生效，不下发任何场景数据。
   */
  const [bgPalette, setBgPalette] = useState<EditorAppearance>(FALLBACK_BG_PALETTE);
  const bgOption = useMemo(() => {
    const id = editor.viewportBgId || bgPalette.defaultId;
    return bgPalette.backgrounds.find((b) => b.id === id) || bgPalette.backgrounds[0] || FALLBACK_BG_PALETTE.backgrounds[0];
  }, [editor.viewportBgId, bgPalette]);
  const viewportBg = bgOption.color;
  const viewportTransparent = !!(bgOption as { transparent?: boolean }).transparent;
  const selectedPanel = panelId ? (doc.panels ?? []).find((p) => p.id === panelId) ?? null : null;
  const selectedCard = cardId ? (doc.data?.cards ?? []).find((c) => c.id === cardId) ?? null : null;
  /** 2D 浏览目标：当前选中/第一个网页面板（有大屏资源才算） */
  const browsePanel = useMemo(() => {
    if (view !== '2d') return null;
    const panels = doc.panels ?? [];
    const sel = panelId ? panels.find((p) => p.id === panelId) : null;
    if (sel && sel.component === 'web' && sel.binding?.resource) return sel;
    return panels.find((p) => p.component === 'web' && p.binding?.resource) ?? null;
  }, [panelId, doc.panels]);
  /** ★ 窄屏（手机/竖屏平板）：右栏默认收起、弹框默认关闭——画布优先，按需再开 */
  const narrow = typeof window !== 'undefined' && window.innerWidth <= 900;
  const [leftOpen, setLeftOpen] = useState(() => (narrow ? true : !editor.leftCollapsed));
  const [rightOpen, setRightOpen] = useState(() => (narrow ? false : !editor.rightCollapsed));
  /** 右栏真实宽度（ResizeObserver）：CSS 断点会改宽，居中变量不能再写死 336 */
  const [rightPanelW, setRightPanelW] = useState(320);
  /** 右栏偏好宽度（可拖拽；300~460） */
  const [rightWidth, setRightWidth] = useState(() => Math.max(300, Math.min(460, editor.rightWidth || 320)));
  const rightWidthRef = useRef(rightWidth);
  rightWidthRef.current = rightWidth;
  const rightResizeRef = useRef<{ x0: number; w0: number } | null>(null);
  const rightPanelRef = useRef<HTMLElement | null>(null);
  const rightBodyRef = useRef<HTMLDivElement | null>(null);
  /** ★ 2026-11-09：左栏收起后保留一条图标快捷栏（参考主流编辑器的 rail），也可彻底展开成全屏 */
  /** ★ 左栏弹框（rail + 右侧带边框弹框）：一次只开一个 */
  const [flyout, setFlyout] = useState<'models' | 'refs' | 'lib' | null>(narrow ? null : 'models');
  /** 模型库抽屉（给「模型实例 +」用；与底模选择分开） */
  const [instPickerOpen, setInstPickerOpen] = useState(false);
  /** 右栏页签：底模 / 环绕 / 巡航 / 体检（仅在"未选中任何对象"时出现） */
  const [rightTab, setRightTab] = useState<'base' | 'orbit' | 'cruise' | 'health'>('base');
  /** ★ 2026-11-27：右栏补「对象」页签（变换块置顶）——选中对象后不必再开左栏改坐标 */
  const [panelTab, setPanelTab] = useState<'object' | 'content' | 'interaction' | 'presentation'>('object');
  /** 底模世界包围盒取用器（由 SceneCanvas 注册；环绕范围面板用） */
  const roomBoundsRef = useRef<(() => { center: [number, number, number]; size: [number, number, number]; minY: number } | null) | null>(null);
  /** 卡片「一键贴墙」：由 SceneCanvas 注册（圆点吸到卡中心视线下的模型表面） */
  const snapCardRef = useRef<((id: string) => boolean) | null>(null);
  /** ★ 全面展开：收掉左右栏与时间轴，画布铺满（顶栏浮在画布上方） */
  const [immersive, setImmersive] = useState(false);
  const immersivePrevRef = useRef<{ l: boolean; r: boolean; tl: boolean } | null>(null);
  /**
   * ★ 环绕范围「描点划线」（2026-11-09 v2）：
   *   圆对长条画廊不适用（圈必有一半在墙外），所以支持在**地面**点角点自绘多边形。
   *   草稿由壳持有（SceneCanvas 只负责显示与拾取），Enter/「完成」提交，Esc/「取消」放弃。
   */
  const [orbitDrawMode, setOrbitDrawMode] = useState(false);
  const [orbitDraft, setOrbitDraft] = useState<Array<[number, number]>>([]);
  const [orbitFloorY, setOrbitFloorY] = useState(0);
  const orbitDraftRef = useRef<Array<[number, number]>>([]);
  /** ★ Esc 去重：开发态 StrictMode 下 window keydown 监听可能重复注册，双触发会把"退出全屏"再切回全屏 */
  const lastEscRef = useRef(0);
  const [pending, setPending] = useState<LibItem | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** ★ 2026-11-10 2D 浏览器模式：切到 2D 后把网页/大屏面板当"浏览器"放大操作（便于点按钮/改数据） */
  const [browseReload, setBrowseReload] = useState(0);
  /** ★ 2D 内容模式下，用户显式点「浏览」才打开大屏 iframe（默认不盖模型） */
  const [browseOpen, setBrowseOpen] = useState(false);
  /** ★ 多标签页单写者锁（2026-11-13）：同一场景同时只允许一个标签页保存 */
  const writerLock = useSceneWriter(sceneId);
  /** 底模模型库抽屉（空场景的主入口；也用于更换底模） */
  const [roomPickerOpen, setRoomPickerOpen] = useState(false);
  /**
   * ★ 2026-11-09（用户：二次进入别黑屏、尽快可编辑）：
   *   首次加载完成后把画面缩成 jpeg 存本地，作为**下次进入的垫底海报**——模型加载期间先看上次画面，
   *   不再是一块黑屏。只是本地缓存（按 sceneId+模型URL 哈希），不写场景、不上传、不影响发布。
   */
  const [poster, setPoster] = useState<string | null>(null);
  const [accent, setAccent] = useState('#3b82f6');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
  });
  const [interactMode, setInteractMode] = useState(false);
  /**
   * ★ 2026-11-13 工具栏纪律：没有可操作对象时，对应模式就是"死模式"——
   *   巡航编辑（无航点）点了只会让画布点击变成飞航点、交互预览（无动作面板）点了什么都不会发生。
   *   这类按钮**按上下文隐藏**，而不是让用户去猜为什么没反应。
   */
  const hasWaypoints = (doc.cruise.waypoints ?? []).length > 0;
  const hasPanelAction = (doc.panels ?? []).some((p) => !!p.interaction?.onClick && p.interaction.onClick !== 'none');
  useEffect(() => { if (!hasWaypoints && tool === 'track') setTool('select'); }, [hasWaypoints, tool]);
  useEffect(() => { if (!hasPanelAction && interactMode) setInteractMode(false); }, [hasPanelAction, interactMode]);
  const [wpIndex, setWpIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  /** 巡航播放进度（0~1，由画布预览回传；null=未在播）—— 时间轴播放头据此真实移动 */
  const [playU, setPlayU] = useState<number | null>(null);
  /** 编辑器预览倍速（只影响预览；成片速度取 doc.cruise.speed） */
  const [previewScale, setPreviewScale] = useState(1);
  /** 巡航时间轴是否展开（无航点时默认收起，避免占画布） */
  const [tlOpen, setTlOpen] = useState(false);

  const viewerRef = useRef<Base3DViewerRef>(null);
  /** 平面视图强制显示地面网格（不改用户偏好；SceneCanvas 的 topView 副作用会抢相机，故不用它） */
  /** ★ 2026-11-12 内存自保：后台满 60s 卸载 3D 画布并清模型缓存（与展厅编排共用同一守卫） */
  const { suspended: canvasSuspended, resume: resumeCanvas } = useHiddenRelease();
  const viewPresetRef = useRef<((p: 'top' | 'front' | 'left' | 'right') => boolean) | null>(null);
  const gotoCameraPoseRef = useRef<((pos: [number, number, number], target: [number, number, number]) => boolean) | null>(null);
  const previewPathRef = useRef<((speedScale?: number) => void) | null>(null);
  const cruiseProgressRef = useRef<((u: number | null) => void) | null>(null);
  const cruiseStopRef = useRef<(() => void) | null>(null);
  const pendingRef = useRef<LibItem | null>(null);

  // ★ 仅 DEV：把 viewer 暴露到 window，供探针读取加载/相机状态
  if (import.meta.env.DEV) {
    (window as unknown as { __spViewer?: typeof viewerRef }).__spViewer = viewerRef;
    // ★ 仅 DEV：选中的航点/播放态快照（探针核对"界面与画布是否同一真源"）
    (window as unknown as { __spDebug?: unknown }).__spDebug = {
      waypointId, wpIndex, playing, playU, panels: (doc.panels ?? []).length,
      sceneId, modelId: doc.room?.model?.modelId, camFov: doc.room?.defaultCamera?.fov, hasCamParams: !!doc.room?.model?.cameraParams,
      selectedId: selected?.instanceId ?? null, roomLocked: editor.roomAsWorldAnchor !== false, mode, tool,
      roomPos: doc.room?.transform.position ?? null, roomRot: doc.room?.transform.rotation ?? null,
      roomOverrideRot: doc.room?.overrideTransform?.rotation ?? null,
      camPose: doc.room?.defaultCamera ? { position: doc.room.defaultCamera.position, target: doc.room.defaultCamera.target } : null,
    };
  }

  useEffect(() => { saveEditorPrefs(editor); }, [editor]);

  /** 右栏占用宽 = 视口右缘到面板左缘（含 16px 外边距）：Dock 居中要的是「可视画布边界」 */
  useEffect(() => {
    if (!rightOpen) return;
    const el = rightPanelRef.current;
    if (!el) return;
    const apply = () => {
      const occupied = Math.round(window.innerWidth - el.getBoundingClientRect().left);
      if (occupied > 0) setRightPanelW((prev) => (Math.abs(prev - occupied) < 0.5 ? prev : occupied));
    };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply);
    ro?.observe(el);
    apply();
    window.addEventListener('resize', apply);
    return () => { ro?.disconnect(); window.removeEventListener('resize', apply); };
  }, [rightOpen]);

  /** 布局开合持久化（手机端不写，避免把桌面偏好覆盖成「全开」） */
  useEffect(() => {
    if (narrow) return;
    setEditor((p) => {
      const leftCollapsed = !leftOpen;
      const rightCollapsed = !rightOpen;
      return p.leftCollapsed === leftCollapsed && p.rightCollapsed === rightCollapsed
        ? p
        : { ...p, leftCollapsed, rightCollapsed };
    });
  }, [leftOpen, rightOpen, narrow]);

  /** 切换对象/页签后检查器从顶部开始（此前会停在上一个对象滚到的位置） */
  useEffect(() => {
    const body = rightBodyRef.current;
    if (!body) return;
    body.scrollTop = 0;
    const inner = body.querySelector<HTMLElement>('.sp-rpane-body');
    if (inner) inner.scrollTop = 0;
  }, [panelId, cardId, waypointId, selectedId, rightTab, panelTab]);


  // 画布背景配色盘：后台配置为准（失败静默用兜底色板，不影响编辑器启动）
  useEffect(() => {
    let alive = true;
    fetchEditorAppearance().then((v) => { if (alive) setBgPalette(v); }).catch(() => { /* 兜底已在 fetch 内部处理 */ });
    return () => { alive = false; };
  }, []);

  // ★ 2026-11-10 一次性迁移：用户明确反馈"纯黑底没统一"——历史上默认选过 ink 的浏览器
  //   清回「透明（统一）」；只跑一次，之后用户仍可自己选黑。
  useEffect(() => {
    try {
      const k = 'web3d:sp-bg-migrated:v2';
      if (localStorage.getItem(k)) return;
      localStorage.setItem(k, '1');
      setEditor((p) => (p.viewportBgId === 'ink' ? { ...p, viewportBgId: '' } : p));
    } catch { /* 隐私模式忽略 */ }
  }, []);

  const posterKey = useMemo(() => {
    if (!sceneId) return null;
    const url = doc.room?.model?.url ?? '';
    let h = 5381;
    for (let i = 0; i < url.length; i += 1) h = ((h * 33) ^ url.charCodeAt(i)) >>> 0;
    return `web3d:sp-poster:${sceneId}:${h.toString(36)}`;
  }, [sceneId, doc.room?.model?.url]);

  useEffect(() => {
    if (!posterKey) { setPoster(null); return; }
    try {
      const scoped = localStorage.getItem(posterKey);
      if (scoped) { setPoster(scoped); return; }
      // 没有本场景缓存 → 看"上次画面"是否同一模型（哈希相同才用，避免串模型）
      const lastRaw = localStorage.getItem('web3d:sp-poster:last');
      if (lastRaw) {
        const last = JSON.parse(lastRaw) as { k?: string; d?: string };
        const sameModel = !!last?.k && last.k.split(':').pop() === posterKey.split(':').pop();
        if (sameModel && last.d) { setPoster(last.d); return; }
      }
      setPoster(null);
    } catch { setPoster(null); }
  }, [posterKey]);

  const capturePoster = useCallback(() => {
    if (!posterKey) return;
    const shot = viewerRef.current?.screenshot?.();
    if (!shot) return;
    const img = new Image();
    img.onload = () => {
      try {
        const w = 960;
        const h = Math.max(1, Math.round((img.height / img.width) * w));
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        if (ctx) {
          // ★ 透明画布截出来是 RGBA，直接转 JPEG 会把"透明"压成纯黑 → 先垫同款深底
          ctx.fillStyle = viewportTransparent ? '#0d1524' : viewportBg;
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
        }
        const jpg = c.toDataURL('image/jpeg', 0.6);
        localStorage.setItem(posterKey, jpg);
        localStorage.setItem('web3d:sp-poster:last', JSON.stringify({ k: posterKey, d: jpg }));
        setPoster(jpg);
      } catch { /* 配额满/隐私模式：仅本会话有效 */ }
    };
    img.src = shot;
  }, [posterKey, viewportBg, viewportTransparent]);

  /** ★ 老场景自愈：defaultCamera 只有 pos/target（旧代码没存 fov）→ 按模型库快照补 fov 并应用 */
  const fovHealedRef = useRef<string | null>(null);
  useEffect(() => {
    const room = doc.room;
    const cam = room?.defaultCamera;
    const mid = room?.model?.modelId;
    if (!room || !cam || typeof cam.fov === 'number' || !mid) return;
    if (import.meta.env.DEV) console.info('[fovHeal] try', { mid, fov: cam.fov });
    if (fovHealedRef.current === mid) return;
    fovHealedRef.current = mid;
    (async () => {
      try {
        const resp = await axiosInstance.get(`/models/${encodeURIComponent(mid)}`);
        const raw = (resp.data?.data ?? resp.data) as { cameraParams?: string; camera_params?: string };
        const cfg = parseCameraConfig(raw?.cameraParams ?? raw?.camera_params);
        if (import.meta.env.DEV) console.info('[fovHeal] cfg', cfg);
        if (typeof cfg?.fov !== 'number') return;
        commit((d) => (d.room?.defaultCamera
          ? { ...d, room: { ...d.room, defaultCamera: { ...d.room.defaultCamera, fov: cfg.fov } } }
          : d));
        // 立即应用到当前相机（文档自愈后 SceneCanvas 的 key 也会变，二者幂等）
        const c = viewerRef.current?.getCamera() as unknown as { fov?: number; updateProjectionMatrix?: () => void } | null;
        if (c && typeof cfg.fov === 'number') {
          c.fov = cfg.fov;
          c.updateProjectionMatrix?.();
          viewerRef.current?.requestRender?.();
        }
      } catch { /* 模型详情取不到：保持默认 fov，不影响编辑 */ }
    })();
  }, [doc.room?.model?.modelId, doc.room?.defaultCamera, commit]);

  const handleRoomReady = useCallback(() => {
    // 首帧后 800ms 再抓（避开骨架半透明/渐变阶段，抓到的是可编辑画面）
    window.setTimeout(capturePoster, 800);
  }, [capturePoster]);

  /** ★ DEV 桥（2026-11-13）：选择态变更史，供探针定位"右栏串台"由谁触发（生产不挂） */
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __spSel?: unknown; __spSelLog?: Array<unknown> };
    w.__spSel = { panelId, cardId, waypointId, selectedId };
    (w.__spSelLog ||= []).push({ t: Date.now(), panelId, cardId, waypointId, selectedId });
    if (w.__spSelLog.length > 200) w.__spSelLog.shift();
  }, [panelId, cardId, waypointId, selectedId]);

  /** 选中实例/底模（store 的 selectedId 变化）→ 退出"航点属性"，避免右栏串台 */
  useEffect(() => {
    if (!selectedId) return;
    // ★ 选中实例 → 航点/面板/卡片选中全部让位（同一时刻右栏只服务一个对象）
    setWaypointId(null);
    setPanelId(null);
    setCardId(null);
  }, [selectedId]);

  /**
   * ★ 2026-11-09（用户：模型库里的模型都是调好的，编辑器导入却倒立/歪斜）：
   *   模型库是**朝向校正 / 自带机位 / URL** 的单一真源；旧场景快照缺 `modelTransform`
   *   或机位过期时，编辑器就按原始坐标画 —— 表现为"库里正的、进来倒立"。
   *   这里进场景后与资产对账一次（silent，不进撤销栈；实例与底模同一条链）。
   */
  const syncedRef = useRef<string | null>(null);
  useEffect(() => {
    if (loading || !sceneId || syncedRef.current === sceneId) return;
    syncedRef.current = sceneId;
    // ★ 语音预热：与旧编辑器同口径（发布只做缓存命中检查，不 await 合成）；
    //   不预热 ⇒ 手机端无 TTS 引擎时展签/商品讲解永远无声。
    void warmAudioGuide(sceneId);
    fetchModels({ pageSize: 500 })
      .then((assets) => {
        const fixed = syncModelRefs(assets);
        if (fixed > 0) console.info(`[spatial] 模型引用自愈：${fixed} 处已对齐模型库（自动保存将跟进）`);
        // 朝向/机位刚被补齐：让画布补一帧，避免"数据变了画面没变"
        window.setTimeout(() => viewerRef.current?.requestRender?.(), 250);
      })
      .catch((e) => console.warn('[spatial] 模型引用对账失败（不影响编辑）', e));
  }, [loading, sceneId, syncModelRefs]);

  /**
   * ★ 2026-11-09（用户：改底模坐标/航点数值"没反应"）：按需渲染下 doc→场景的同步不会自动出画。
   *   凡是"数值改了文档"的路径（底模位姿 / 实例 / 巡航航点），统一补一帧。
   *   只画一帧，不改变交互档位；视频等持续内容仍由各自的 continuousRender 负责。
   */
  useEffect(() => {
    viewerRef.current?.requestRender?.();
  }, [doc.room?.transform, doc.instances, doc.cruise?.waypoints]);
  useEffect(() => {
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* 隐私模式忽略 */ }
  }, [theme]);

  /* --------------------------- 相机：全览 / 聚焦 --------------------------- */
  /** 选定/更换空间底模：写 room（清空摆放变换），采纳模型自带机位（如有） */
  const handlePickRoom = useCallback((model: ModelRef) => {
    const cam = cameraPoseFromModel(model);
    setRoom({
      model,
      transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
      defaultCamera: cam,
      description: '',
    });
    setRoomPickerOpen(false);
    setTopView(false);
    message.success(cam
      ? `底模已设为「${model.name}」，并继承模型自带机位`
      : `底模已设为「${model.name}」（该模型未存机位，可先用「摆正镜头」取景）`);
  }, [setRoom]);

  /**
   * 倒立校正：在**模型库校正之后**再翻一次（绕"已校正模型的局部 X 轴"转 π）。
   * ★ 2026-11-09 二修：旧实现 `override={rotation:[π,0,0]}` 是**覆盖**语义 ——
   *   模型库若带任意欧拉角（如 X97.3° Y−84.3° Z173.3°），一按就把库校正整块丢掉（"一校正就歪"）。
   *   现在：世界系修正 O = R_base·Rx(π)·R_base⁻¹（轴心 = 模型库位置偏移），
   *   与 SceneCanvas 的 composeModelTransforms(override ∘ base) 严格同构；机位按同一个 O 镜像。
   */
  const flipWorldTransform = useCallback(() => {
    const base = doc.room?.model.modelTransform;
    const qb = new THREE.Quaternion().setFromEuler(new THREE.Euler(...(base?.rotation ?? [0, 0, 0])));
    const W = qb.clone()
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI))
      .multiply(qb.clone().invert());
    const pivot = new THREE.Vector3(...(base?.position ?? [0, 0, 0]));
    const e = new THREE.Euler().setFromQuaternion(W, 'XYZ');
    const p = pivot.clone().sub(pivot.clone().applyQuaternion(W));
    return {
      rotation: [e.x, e.y, e.z] as [number, number, number],
      position: [p.x, p.y, p.z] as [number, number, number],
      scale: 1,
    };
  }, [doc.room?.model.modelTransform]);

  /** 机位按世界修正 O 镜像（x → R_O·x + t_O）；O 为 π 翻转时自逆 */
  const mirrorCameraBy = useCallback((O: { rotation: [number, number, number]; position: [number, number, number] }) => {
    const cam = doc.room?.defaultCamera;
    if (!cam) return;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...O.rotation));
    const off = new THREE.Vector3(...O.position);
    const pos = new THREE.Vector3(...cam.position).applyQuaternion(q).add(off);
    const tgt = new THREE.Vector3(...cam.target).applyQuaternion(q).add(off);
    commit((d) => (d.room
      ? { ...d, room: { ...d.room, defaultCamera: { ...cam, position: [pos.x, pos.y, pos.z], target: [tgt.x, tgt.y, tgt.z] } } }
      : d));
    gotoCameraPoseRef.current?.([pos.x, pos.y, pos.z], [tgt.x, tgt.y, tgt.z]);
  }, [doc.room?.defaultCamera, commit]);

  const flipRoom = useCallback(() => {
    const cur = doc.room?.overrideTransform;
    if (cur) {
      setRoomOverrideTransform(undefined);
      mirrorCameraBy(cur as { rotation: [number, number, number]; position: [number, number, number] });
    } else {
      const O = flipWorldTransform();
      setRoomOverrideTransform(O);
      mirrorCameraBy(O);
    }
    window.setTimeout(() => viewerRef.current?.requestRender?.(), 120);
  }, [doc.room?.overrideTransform, setRoomOverrideTransform, mirrorCameraBy, flipWorldTransform]);

  /** 恢复朝向：清掉覆盖；若是翻转态，机位按同一 O 反变换回原坐标系 */
  const resetRoomOrientation = useCallback(() => {
    const cur = doc.room?.overrideTransform;
    setRoomOverrideTransform(undefined);
    if (cur) mirrorCameraBy(cur as { rotation: [number, number, number]; position: [number, number, number] });
    window.setTimeout(() => viewerRef.current?.requestRender?.(), 120);
  }, [doc.room?.overrideTransform, setRoomOverrideTransform, mirrorCameraBy]);

  /** 回到模型库保存的镜头（含 fov 自愈） */
  const resetToModelCamera = useCallback(() => {
    const pose = cameraPoseFromModel(doc.room?.model as never);
    if (!pose) { message.info(tf('该模型未保存机位')); return; }
    gotoCameraPoseRef.current?.(pose.position, pose.target);
    const cam = viewerRef.current?.getCamera() as { fov?: number; updateProjectionMatrix?: () => void } | null;
    if (cam && typeof pose.fov === 'number') {
      cam.fov = pose.fov;
      cam.updateProjectionMatrix?.();
      viewerRef.current?.requestRender?.();
    }
  }, [doc.room?.model]);

  /** ★ 2026-11-27 发布闭环：把当前镜头记成场景默认机位（展厅入口视角） */
  const recordDefaultCamera = useCallback(() => {
    const pose = (() => {
      try { return viewerRef.current?.saveCameraConfig?.() ?? null; } catch { return null; }
    })();
    if (!pose) { message.warning(tf('拿不到当前机位（底模可能还在加载）')); return; }
    const r3 = (v: number) => Number(v.toFixed(3));
    commit((d) => (d.room
      ? {
        ...d,
        room: {
          ...d.room,
          defaultCamera: {
            id: `cam-${Date.now().toString(36)}`,
            label: tf('进入机位'),
            position: [r3(pose.position[0]), r3(pose.position[1]), r3(pose.position[2])],
            target: [r3(pose.target[0]), r3(pose.target[1]), r3(pose.target[2])],
            ...(typeof pose.zoom === 'number' ? { zoom: pose.zoom } : {}),
            ...(typeof pose.fov === 'number' ? { fov: pose.fov } : {}),
          },
        },
      }
      : d));
    message.success(tf('已记录默认机位：观众进入展厅将按此视角打开'));
  }, [commit]);

  const gotoDefaultCamera = useCallback(() => {
    const pose = doc.room?.defaultCamera;
    if (!pose) { message.info(tf('尚未记录默认机位')); return; }
    gotoCameraPoseRef.current?.(pose.position, pose.target);
    const cam = viewerRef.current?.getCamera() as { fov?: number; updateProjectionMatrix?: () => void } | null;
    if (cam && typeof pose.fov === 'number') {
      cam.fov = pose.fov;
      cam.updateProjectionMatrix?.();
      viewerRef.current?.requestRender?.();
    }
    setTopView(false);
  }, [doc.room?.defaultCamera]);

  const clearDefaultCamera = useCallback(() => {
    if (!doc.room?.defaultCamera) return;
    commit((d) => (d.room ? { ...d, room: { ...d.room, defaultCamera: null } } : d));
    message.success(tf('已清除默认机位：前台将回落到引擎自动取景'));
  }, [commit, doc.room?.defaultCamera]);

  const resetCamera = useCallback(() => {
    const pose = doc.room?.model ? cameraPoseFromModel(doc.room.model) : null;
    if (!pose) return;
    gotoCameraPoseRef.current?.(pose.position, pose.target);
    setTopView(false);
  }, [doc.room?.model]);

  /**
   * 俯瞰（顶视）：记当前机位 → 正上方取景；再点还原。
   * ★ 壳自管，不走内核 topView 副作用（那套只在轨道工具里成立，壳里会被自动退出）。
   * 抽成回调是为了工具栏按钮与热键 O 共用同一份实现。
   */
  const toggleTopView = useCallback(() => {
    if (topView) {
      const saved = topViewSavedRef.current;
      topViewSavedRef.current = null;
      setTopView(false);
      if (saved) gotoCameraPoseRef.current?.(saved.position, saved.target);
      return;
    }
    const vr = viewerRef.current;
    const pose = vr?.saveCameraConfig?.();
    if (pose) topViewSavedRef.current = { position: pose.position, target: pose.target };
    // 先松开选中（Gizmo/选中跟随会逐帧把相机拉回对象，顶视会被拽回去）
    clearSelection();
    setPanelId(null);
    // ① 首选画布给出的房间包围盒（含点云分位剔飞点，高斯/网格都稳）
    let done = false;
    const rb = roomBoundsRef.current?.();
    if (rb) {
      const span = Math.max(rb.size[0], rb.size[2], 10);
      done = !!gotoCameraPoseRef.current?.([rb.center[0], rb.center[1] + span * 1.15, rb.center[2]], rb.center);
    }
    const model = vr?.getModel?.();
    if (!done && model && vr) {
      const box = new THREE.Box3().setFromObject(model);
      if (!box.isEmpty()) {
        const c = box.getCenter(new THREE.Vector3());
        const sz = box.getSize(new THREE.Vector3());
        const span = Math.max(sz.x, sz.z, 10);
        done = !!gotoCameraPoseRef.current?.([c.x, c.y + span * 1.15, c.z], [c.x, c.y, c.z]);
      }
    }
    // 高斯底模没有网格包围盒（Spark 点云）→ 走内核「快捷视角·俯视」的取景逻辑
    if (!done) done = !!viewPresetRef.current?.('top');
    if (done) setTopView(true);
  }, [topView, clearSelection, viewerRef, roomBoundsRef]);


  const focusInstance = useCallback((instanceId: string) => {
    const inst = doc.instances.find((i) => i.instanceId === instanceId);
    if (!inst) return;
    const [x, y, z] = inst.transform.position;
    let cam: [number, number, number] = [x + 2.2, y + 0.8, z + 2.2];
    let tgt: [number, number, number] = [x, y, z];
    // ★ 2026-11-22 飞行前预钳（用户实测"点汉堡包镜头乱跑"）：壳的 rAF 钳制每帧把
    //   界外的相机/注视点拽回边界，与飞向 Tween 拉扯 = 乱跑。落点先合法 ⇒ 飞行中
    //   钳制零位移，平滑飞到界内最近点看向实例方向（实例在界外时也能看到它）。
    const ob = orbitBoundOf(doc.data);
    if (ob && ob.show !== false) {
      const pc = clampXZToBound(cam[0], cam[2], ob);
      cam = [pc.x, cam[1], pc.z];
      const tc = clampXZToBound(tgt[0], tgt[2], ob);
      tgt = [tc.x, tgt[1], tc.z];
      const minY = (ob.floorY ?? -Infinity) + 0.4;
      const maxY = ob.maxY ?? Infinity;
      cam[1] = Math.max(minY, Math.min(maxY, cam[1]));
    }
    const ok = gotoCameraPoseRef.current?.(cam, tgt);
    if (!ok) setTopView(false);
  }, [doc.instances, doc.data]);

  /* --------------------------- 巡航时间轴 --------------------------- */
  const waypoints = doc.cruise?.waypoints ?? [];

  /**
   * ★ 真实巡航时长（按路径长度 ÷ 生效速度），替换旧的「1.6s/段」估算——
   *   旧时间码在大场景里显示 25s、实际走 7 分钟，作者当然以为"播放没效果"。
   */
  const cruisePlan = useMemo(() => {
    const cruise = doc.cruise;
    if (!cruise) return null;
    const sampler = buildCruiseSampler(cruise);
    if (!sampler) return null;
    const speed = effectiveCruiseSpeed(cruise, sampler.length);
    return { length: sampler.length, speed, seconds: sampler.length / speed, waypointU: sampler.waypointU };
  }, [doc.cruise]);

  /** 长路线默认给一个能看完整程的预览倍速（仍可手动改） */
  useEffect(() => {
    const sec = cruisePlan?.seconds;
    if (!sec) return;
    setPreviewScale(sec > 240 ? 8 : sec > 120 ? 4 : sec > 60 ? 2 : 1);
  }, [cruisePlan?.seconds]);

  /** 有航点就自动展开；清空后回到收起态 */
  useEffect(() => {
    setTlOpen(waypoints.length > 0);
  }, [waypoints.length]);

  /** ★ 画布点航点数字牌 → 时间轴同步高亮（否则"飞过去了但时间轴停在别的帧"） */
  useEffect(() => {
    if (!waypointId) return;
    const i = waypoints.findIndex((w) => w.id === waypointId);
    if (i >= 0) setWpIndex(i);
  }, [waypointId, waypoints]);

  const jumpToWaypoint = useCallback((index: number) => {
    const wp = waypoints[index];
    if (!wp) return;
    setWpIndex(index);
    setWaypointId(wp.id);          // 画布上的数字牌同步高亮
    // ★ 选航点 → 右栏让位给航点：面板/卡片选中必须一起清（否则右栏还停在卡片上，"点时间轴不知道在改谁"）
    setPanelId(null);
    setCardId(null);
    // ★ 2026-11-13（注入式复现）：刚进场景的 ~2s 内画布的 gotoCameraPose 还没注册，
    //   旧写法 `?.()` 直接吞掉 ⇒ 用户点航点"只选中、机位不动"且无任何提示。
    //   现在最多补试 10 次（≈1.5s），仍不行才放弃（此时画布大概率还在加载）。
    const pos = wp.position as [number, number, number];
    const tgt = wp.target as [number, number, number];
    let tries = 10;
    const tryGo = () => {
      if (gotoCameraPoseRef.current?.(pos, tgt)) return;
      if (--tries > 0) window.setTimeout(tryGo, 150);
    };
    tryGo();
  }, [waypoints]);

  const stepWaypoint = useCallback((delta: -1 | 1) => {
    const next = Math.min(waypoints.length - 1, Math.max(0, (wpIndex < 0 ? 0 : wpIndex) + delta));
    jumpToWaypoint(next);
  }, [jumpToWaypoint, waypoints.length, wpIndex]);

  /** ★ 打点：把当前机位（position+target）记成航点 —— 巡航编辑的核心动作 */
  const recordWaypoint = useCallback(() => {
    const pose = viewerRef.current?.saveCameraConfig?.();
    if (!pose) { message.warning(tf('拿不到当前机位（底模可能还在加载）')); return; }
    const wp = {
      id: `wp-${Date.now().toString(36)}`,
      position: pose.position,
      target: pose.target,
      label: `机位 ${waypoints.length + 1}`,
    };
    commit((d) => ({
      ...d,
      cruise: {
        ...(d.cruise ?? { intervalMs: 3000, loop: false }),
        enabled: true,
        mode: 'path',
        waypoints: [...(d.cruise?.waypoints ?? []), wp],
      },
    }));
    setWpIndex(waypoints.length);
    message.success(`已打点：${wp.label}`);
  }, [commit, waypoints.length]);

  /** 删除当前选中航点（进撤销栈，可 Ctrl+Z 找回） */
  const deleteWaypoint = useCallback(() => {
    const wp = waypoints[wpIndex];
    if (!wp) return;
    commit((d) => ({
      ...d,
      cruise: {
        ...(d.cruise ?? { enabled: false, intervalMs: 3000 }),
        waypoints: (d.cruise?.waypoints ?? []).filter((w) => w.id !== wp.id),
      },
    }));
    setWpIndex(-1);
    message.success(tf('已删除该航点（Ctrl+Z 可撤销）'));
  }, [commit, waypoints, wpIndex]);

  /** 时间轴上拖拽点位 = 调整巡航先后顺序（几何不变，只是访问次序） */
  const reorderWaypoint = useCallback((from: number, to: number) => {
    if (from === to) return;
    commit((d) => {
      const list = [...(d.cruise?.waypoints ?? [])];
      if (from < 0 || from >= list.length) return d;
      const [moved] = list.splice(from, 1);
      list.splice(Math.max(0, Math.min(list.length, to)), 0, moved);
      return { ...d, cruise: { ...(d.cruise ?? { enabled: false, intervalMs: 3000 }), waypoints: list } };
    });
    setWpIndex(to);
    message.success(`已把航点 ${from + 1} 移到第 ${to + 1} 位（Ctrl+Z 可撤销）`);
  }, [commit]);

  /** 机位偏了：把画布当前机位写回选中的航点（位置 + 注视点一起更新） */
  const updateWaypointPose = useCallback(() => {
    const wp = waypoints[wpIndex];
    if (!wp) { message.warning(tf('先在时间轴上选一个航点')); return; }
    const pose = viewerRef.current?.saveCameraConfig?.();
    if (!pose) { message.warning(tf('拿不到当前机位（底模可能还在加载）')); return; }
    commit((d) => ({
      ...d,
      cruise: {
        ...(d.cruise ?? { enabled: false, intervalMs: 3000 }),
        waypoints: (d.cruise?.waypoints ?? []).map((w) =>
          w.id === wp.id ? { ...w, position: pose.position, target: pose.target } : w),
      },
    }));
    message.success(`已更新航点 ${wpIndex + 1} 的机位`);
  }, [commit, waypoints, wpIndex]);

  const togglePlay = useCallback(() => {
    if (playing) {
      // 再点一次 = 停止（**不能重新调 previewPath**：那会从头再飞一遍，像"按了没反应"）
      cruiseStopRef.current?.();
      setPlaying(false);
      setPlayU(null);
      return;
    }
    if (!previewPathRef.current) { setPlaying(false); return; }
    previewPathRef.current(previewScale);   // 与前台同一条轨道播放（编辑器侧按倍速预览）
    setPlaying(true);
  }, [playing, previewScale]);

  // 画布回传播放进度 → 时间轴播放头 + 播完自动熄灭「播放中」
  useEffect(() => {
    cruiseProgressRef.current = (u) => {
      setPlayU(u);
      if (u === null) setPlaying(false);
    };
  }, []);

  /* --------------------------- 面板交互 --------------------------- */
  /**
   * 执行面板配置的点击动作。返回是否真的执行了（供外部判断要不要吞掉这次点击）。
   * 只在「交互预览」开启时从画布点击触发；关闭时点击仅选中（配参数不误触）。
   */
  const runPanelAction = useCallback((id: string) => {
    const p = doc.panels.find((x) => x.id === id);
    const act = p?.interaction;
    if (!p || !act?.onClick || act.onClick === 'none') return false;
    if (act.onClick === 'openUrl' && act.url) {
      window.open(act.url, '_blank', 'noopener');
      return true;
    }
    if (act.onClick === 'focusWaypoint' && act.waypointId) {
      const i = waypoints.findIndex((w) => w.id === act.waypointId);
      if (i >= 0) { jumpToWaypoint(i); return true; }
    }
    return false;
  }, [doc.panels, jumpToWaypoint, waypoints]);

  /* --------------------------- 模板落位 --------------------------- */
  const handlePickTemplate = useCallback((item: LibItem) => {
    setPending(item);
    pendingRef.current = item;
    if (item.kind === 'card') {
      // 标签卡：屏幕空间浮层卡（走内核 drop-card），预设标题/参数行在落位回调里写入
      setCardSubTool(item.cardKind ?? 'entity');
      setTool('drop-card');
    } else {
      setPanelSubTool(SUB_TOOL_OF[item.kind]);
      setTool('drop-panel');
    }
  }, []);

  /**
   * 全面展开 / 还原。
   * ★ 2026-11-09 修：**不能在 state updater 里做副作用**（StrictMode 下 updater 会被调用两次，
   *   实测出现"按 Esc 面板没恢复/恢复一半"的抖动）。改为读当前 state 后显式 set。
   */
  /**
   * ★ 环绕范围兜底（2026-11-09 v2）：壳自己持一条 rAF，把「相机位置 / 注视点 / 高度」
   *   每帧夹回边界。为什么不全交给 viewer：编辑器是**按需渲染**，内部主循环空闲会停；
   *   而壳的这条与渲染无关、只看数值，任何相机写入方（轨道/环绕/补间/外部 set）都绕不过。
   *   只在存在边界时运行；无移动时零成本（仅数学判断，不触发 React）。
   */
  const orbitClampHitsRef = useRef(0);
  useEffect(() => {
    const ob = orbitBoundOf(doc.data);
    if (!ob) return;
    let raf = 0;
    const tick = () => {
      const v = viewerRef.current;
      const cam = v?.getCamera?.() as unknown as THREE.PerspectiveCamera | null;
      const ctl = v?.getOrbitControls?.();
      if (cam && ctl) {
        const target = ctl.target as THREE.Vector3;
        const p = cam.position;
        let moved = false;
        const clampXZ = (x: number, z: number) => {
          const c = clampXZToBound(x, z, ob);
          if (c.moved) moved = true;
          return c;
        };
        const t = clampXZ(target.x, target.z);
        if (t.moved) target.set(t.x, target.y, t.z);
        const pc = clampXZ(p.x, p.z);
        if (pc.moved) p.set(pc.x, p.y, pc.z);
        const minY = (ob.floorY ?? -Infinity) + 0.4;
        const maxY = ob.maxY ?? Infinity;
        if (p.y < minY) { p.y = minY; moved = true; }
        if (p.y > maxY) { p.y = maxY; moved = true; }
        if (moved) {
          orbitClampHitsRef.current += 1;
          cam.lookAt(target);
          v?.requestRender?.();
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [doc.data?.orbitBound, viewerRef]);

  /** DEV 探针桥：只读（边界 / 模型包围盒 / 钳制次数 / 当前相机） */
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __spOrbit?: unknown }).__spOrbit = () => {
      const v = viewerRef.current;
      const cam = v?.getCamera?.();
      const ctl = v?.getOrbitControls?.();
      return {
        bound: orbitBoundOf(doc.data),
        bounds: roomBoundsRef.current?.() ?? null,
        hits: orbitClampHitsRef.current,
        // ★ 2026-11-10 描点真实性取证：草稿点 + 拾取平面高度（与画布 ray-plane 同一真源）
        draft: orbitDraftRef.current.slice(),
        drawMode: orbitDrawMode,
        floorY: orbitFloorY,
        cam: cam ? { p: [cam.position.x, cam.position.y, cam.position.z], t: ctl?.target ? [ctl.target.x, ctl.target.y, ctl.target.z] : null } : null,
      };
    };
    return () => { delete (window as unknown as { __spOrbit?: unknown }).__spOrbit; };
  }, [doc.data, viewerRef, orbitDrawMode, orbitFloorY]);

  /** UI 浮层（弹框/全屏/设置）打开时给画布一个标记：Esc 由浮层处理，画布不要顺手清选中 */
  useEffect(() => {
    document.documentElement.dataset.spOverlay = (flyout || immersive || settingsOpen) ? '1' : '';
    return () => { document.documentElement.dataset.spOverlay = ''; };
  }, [flyout, immersive, settingsOpen]);

  /** 「模型实例 +」：从模型库挑一个模型，落到当前注视点前方的地面上 */
  const handlePickInstance = useCallback((model: ModelRef) => {
    setInstPickerOpen(false);
    const v = viewerRef.current;
    const cam = v?.getCamera?.() as THREE.PerspectiveCamera | null;
    const ctl = v?.getOrbitControls?.();
    let pos: [number, number, number] = [0, 0, 0];
    if (cam && ctl) {
      const t = ctl.target as THREE.Vector3;
      const dir = new THREE.Vector3().subVectors(t, cam.position);
      dir.y = 0;
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
      dir.normalize();
      pos = [+(t.x + dir.x * 1.2).toFixed(3), 0, +(t.z + dir.z * 1.2).toFixed(3)];
    }
    addInstance(createInstance(model, model.name, { position: pos, rotation: [0, 0, 0], scale: 1 }));
    message.success(`已添加模型实例「${model.name}」，可在画布拖动摆放`);
  }, [addInstance, viewerRef]);

  /** 打开/切换左栏弹框；打开"空间/标注"时把当前选中项滚进视野（对应数据一目了然） */
  const openFlyout = useCallback((id: 'models' | 'refs' | 'lib') => {
    const next = flyout === id ? null : id;
    setFlyout(next);
    if (next) {
      window.setTimeout(() => {
        const pane = document.querySelector('.sp-flyout__pane[data-on="1"]');
        const sel = pane?.querySelector('[aria-selected="true"]');
        sel?.scrollIntoView({ block: 'nearest' });
      }, 140);
    }
  }, [flyout]);

  useEffect(() => { setPanelTab('object'); }, [panelId]);

  /** 选中画布里的面板/卡片时：若左栏弹框正开着，自动切到「标注」并滚到该行 */
  useEffect(() => {
    if (!panelId && !cardId) return;
    setFlyout((cur) => (cur === null ? cur : 'refs'));
    const t = window.setTimeout(() => {
      document.querySelector('.sp-flyout__pane[data-on="1"] [aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }, 160);
    return () => window.clearTimeout(t);
  }, [panelId, cardId]);

  /** 开启描点：以底模地面为拾取平面 */
  const startOrbitDraw = useCallback(() => {
    const b = roomBoundsRef.current?.();
    setOrbitFloorY(b ? +(b.minY + 0.02).toFixed(3) : 0);
    orbitDraftRef.current = [];
    setOrbitDraft([]);
    setOrbitDrawMode(true);
    clearSelection();
    message.info(tf('在地面点选角点（≥3 个），Enter 完成 / Esc 取消'));
  }, [clearSelection]);

  /** 撤销上一点（划线时点错一个不必整圈重来） */
  const undoOrbitPoint = useCallback(() => {
    orbitDraftRef.current = orbitDraftRef.current.slice(0, -1);
    setOrbitDraft(orbitDraftRef.current);
  }, []);

  const cancelOrbitDraw = useCallback(() => {
    setOrbitDrawMode(false);
    orbitDraftRef.current = [];
    setOrbitDraft([]);
  }, []);

  /** 画布点地面回传 → 追加草稿点（同一位置去重，避免双击产生重复点） */
  const pickOrbitPoint = useCallback((xz: [number, number]) => {
    const last = orbitDraftRef.current[orbitDraftRef.current.length - 1];
    if (last && Math.abs(last[0] - xz[0]) < 0.02 && Math.abs(last[1] - xz[1]) < 0.02) return;
    orbitDraftRef.current = [...orbitDraftRef.current, xz];
    setOrbitDraft(orbitDraftRef.current);
  }, []);

  /** 提交多边形边界（≥3 点）；保留既有高度上限 */
  const finishOrbitDraw = useCallback(() => {
    // ★ 去重相邻过近点（双击完成/手抖会多落一个点）：0.25m 内视为同一个角点
    const pts = orbitDraftRef.current.filter((q, i, arr) => {
      if (i === 0) return true;
      const prev = arr[i - 1];
      return Math.hypot(q[0] - prev[0], q[1] - prev[1]) > 0.25;
    });
    setOrbitDrawMode(false);
    setOrbitDraft([]);
    orbitDraftRef.current = [];
    if (pts.length < 3) { message.warning(tf('至少点 3 个角点才能成圈')); return; }
    const cr = ringCenterRadius(pts);
    const prev = orbitBoundOf(doc.data);
    const b = roomBoundsRef.current?.();
    const floorY = prev?.floorY ?? (b ? +(b.minY + 0.02).toFixed(3) : undefined);
    const maxY = prev?.maxY ?? (b ? +(b.minY + Math.max(1, b.size[1]) * 0.9).toFixed(3) : undefined);
    commit((d) => {
      const data = { ...((d.data ?? {}) as Record<string, unknown>) };
      data.orbitBound = {
        center: cr.center.map((v) => +v.toFixed(3)),
        radius: +cr.radius.toFixed(2),
        ring: pts,
        ...(floorY != null ? { floorY } : {}),
        ...(maxY != null ? { maxY } : {}),
        ...(prev?.show === false ? { show: false } : {}),
      };
      return { ...d, data: data as never };
    });
    message.success(`已生成多边形环绕范围（${pts.length} 个角点）`);
  }, [commit, doc.data]);

  const toggleImmersive = useCallback(() => {    if (!immersive) {
      immersivePrevRef.current = { l: leftOpen, r: rightOpen, tl: tlOpen };
      setLeftOpen(false);
      setRightOpen(false);
      setTlOpen(false);
      setImmersive(true);
    } else {
      const prev = immersivePrevRef.current;
      if (prev) { setLeftOpen(prev.l); setRightOpen(prev.r); setTlOpen(prev.tl); }
      immersivePrevRef.current = null;
      setImmersive(false);
    }
  }, [immersive, leftOpen, rightOpen, tlOpen]);

  const handleToolChange = useCallback((t: CanvasTool) => {
    setTool(t);
    if (t === 'select') setPlaying(false);
  }, []);


  /**
   * 画布选中/落位回调（SceneCanvas 在点击面板与落位成功后都会调）。
   * 三件事按序：① 记选中 ② 若是刚落位 → 盖模板包默认值 ③ 若在交互预览 → 执行面板动作
   */
  const handlePanelSelect = useCallback((id: string | null) => {
    setPanelId(id);
    if (id) { setWaypointId(null); setCardId(null); }   // 选中面板 → 右栏让位给面板（航点/卡片不再抢显示）
    if (!id) return;

    const pkg = pendingRef.current;
    if (pkg) {
      setPending(null);
      pendingRef.current = null;
      const patch: Parameters<typeof updatePanel>[1] = { title: pkg.name };
      if (pkg.size) patch.size = { ...pkg.size };
      // ★ 2026-11-10（用户：面板数据内容没了）：大屏模板落位必须是 **web 面板 + 模板 index.html**，
      //   旧实现只落了个 kpi 空壳（点模板看到的只是占位图）。屏幕浮层 = 面板内按钮可点。
      if (pkg.kind === 'panel' && pkg.tpl) {
        patch.component = 'web';
        patch.renderMode = 'overlay';
        patch.binding = { datasourceId: '', fields: [], refreshMs: 0, resource: templateIndexUrl(pkg.tpl) };
      }
      if (pkg.kind === 'video') patch.audioMode = pkg.audioMode ?? 'near';
      if (pkg.kind === 'sign') {
        // 展签：母版正文优先；没有正文才用参数行拼（"型号：YRS-2500" 换行）
        const rowsText = (pkg.rows ?? []).filter((r) => r.k).map((r) => `${r.k}：${r.v ?? ''}`).join('\n');
        const text = pkg.text || rowsText;
        if (text) patch.text = text;
        // ★ 模板「默认开启解读播放」→ 面板「自动讲解」：展厅点展签即朗读（缺省=开）
        patch.autoRead = pkg.autoNarrate !== false;
      }
      // ★ 2026-11-10 自定义版式：模板令牌随落位写进面板（展厅/编辑器同一渲染器消费）
      if (pkg.layout) patch.layout = pkg.layout;
      if (pkg.kind === 'poster' && pkg.link && /^https?:\/\//i.test(pkg.link)) {
        // 海报：模板包里登记的跳转地址 → 面板点击动作（只放行 http(s)，防 javascript:）
        patch.interaction = { onClick: 'openUrl', url: pkg.link };
      }
      // 展签数据槽位：预填 panel.binding.fields（label/path/unit 与展厅取数同一形状），
      // 落位后作者只需在右栏选数据源 —— 槽位不是摆设，是真映射
      const slots = (pkg.slots ?? []).filter((s) => s.label && s.path);
      if (pkg.assetUrl || slots.length) {
        patch.binding = {
          datasourceId: '',
          fields: slots,
          refreshMs: slots.length ? 5000 : 0,
          ...(pkg.assetUrl ? { resource: pkg.assetUrl } : {}),
        };
      }
      updatePanel(id, patch);
      return;
    }

    if (interactMode) runPanelAction(id);
  }, [interactMode, runPanelAction, updatePanel]);

  /**
   * 浮层标签卡：落位成功后内核回调选中 id（onSelectedCardIdChange），
   * 这里把组件库预设的标题 / 参数行 / 尺寸写进卡片 —— 预设只在 AssetLibrary.CARD_PACKS 维护一份。
   */
  const handleCardSelect = useCallback((id: string | null) => {
    setCardId(id);
    if (!id) return;
    setPanelId(null);
    setWaypointId(null);
    const pkg = pendingRef.current;
    if (!pkg || pkg.kind !== 'card') return;
    setPending(null);
    pendingRef.current = null;
    const rows = (pkg.rows ?? []).filter((r) => r.k);
    updateCard(id, {
      title: pkg.name,
      ...(rows.length ? { content: { rows: rows.map((r) => ({ cells: [r.k, r.v ?? ''] })) } } : {}),
      ...(pkg.text ? { text: pkg.text } : {}),
      ...(pkg.sizePx ? { sizePx: pkg.sizePx } : {}),
      // ★ 2026-11-10 版式令牌（模板库 → 浮层卡 CSS 变量）
      ...(pkg.layout ? { layout: pkg.layout } : {}),
      // ★ 默认固定（world）：挂到模型/墙面后不随镜头摇摆；需要时才选"跟随镜头"
      placement: 'world',
      priority: 60,
      // ★ offsetPx 由落位逻辑按当前视深折成世界米写入（2026-11-14），这里不再用固定像素覆盖
    });
  }, [updateCard]);

  /**
   * ★ 2026-11-13 就地编辑：双击卡片/展签 → 在点击处弹浮层改内容（编辑器专属，展厅只读）。
   *   单击仍是"选中"（为了不打断既有的选中/右栏/拖拽习惯）。
   */
  const [inlineEdit, setInlineEdit] = useState<{ kind: 'card' | 'sign'; id: string; x: number; y: number } | null>(null);

  const openCardEditor = useCallback((id: string, at: { x: number; y: number }) => {
    handleCardSelect(id);
    setInlineEdit({ kind: 'card', id, ...at });
  }, [handleCardSelect]);

  const openSignEditor = useCallback((id: string, at: { x: number; y: number }) => {
    handlePanelSelect(id);
    setInlineEdit({ kind: 'sign', id, ...at });
  }, [handlePanelSelect]);

  /** 浮层初始值：卡片按 kind 选正文或参数行（与右栏检查器同一份映射口径） */
  const inlineTarget = useMemo(() => {
    if (!inlineEdit) return null;
    if (inlineEdit.kind === 'card') {
      const c = cardsOf(doc.data).find((x) => x.id === inlineEdit.id);
      if (!c) return null;
      const rows = c.content?.rows ?? [];
      const usesRows = c.kind !== 'text' && rows.length > 0;
      return {
        kind: 'card' as const,
        title: c.title ?? '',
        body: usesRows ? rows.map((r) => r.cells.join(' | ')).join('\n') : (c.text ?? ''),
        bodyLabel: usesRows ? tf('参数行（每行：名称 | 值）') : tf('正文'),
        titleMaxLength: 32,   // 与右栏卡片检查器同口径
      };
    }
    const p = (doc.panels ?? []).find((x) => x.id === inlineEdit.id);
    if (!p) return null;
    return { kind: 'sign' as const, title: p.title ?? '', body: p.text ?? '', bodyLabel: tf('展签正文'), titleMaxLength: undefined };
  }, [inlineEdit, doc.data, doc.panels]);

  /** ★ 方向键微调选中对象（实例/卡片/面板：屏幕平面 5cm/次，Shift 20cm；PageUp/Down 调高度） */
  const nudgeSelected = useCallback((axis: 'x' | 'y' | 'z', dir: 1 | -1, big: boolean) => {
    const step = big ? 0.2 : 0.05;
    let delta = new THREE.Vector3();
    if (axis === 'y') {
      delta = new THREE.Vector3(0, dir * step, 0);
    } else {
      const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
      if (!cam) return;
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
      delta = (axis === 'x' ? right : up).multiplyScalar(dir * step);
    }
    // ★ 2026-11-27 多选：方向键一次移动整组（一次 commit，撤销一步）；锁定成员不动
    if (selectedIds.length > 0) {
      const movable = selectedIds.filter((id) => !lockedIds.includes(id));
      if (!movable.length) return;
      if (movable.length === 1) {
        const t = doc.instances.find((i) => i.instanceId === movable[0])?.transform.position;
        if (t) updateTransform(movable[0], { position: [t[0] + delta.x, t[1] + delta.y, t[2] + delta.z] });
      } else {
        nudgeInstances(movable, [delta.x, delta.y, delta.z]);
      }
      return;
    }
    // ★ 2026-11-22 商品（实例）微调：与卡片/面板同口径，选中商品后方向键即微调世界坐标
    if (selected) {
      if (lockedIds.includes(selected.instanceId)) return;
      const t = selected.transform.position;
      updateTransform(selected.instanceId, { position: [t[0] + delta.x, t[1] + delta.y, t[2] + delta.z] });
      return;
    }
    const c = cardId ? cardsOf(doc.data).find((x) => x.id === cardId) : undefined;
    const pn = !c && panelId ? (doc.panels ?? []).find((x) => x.id === panelId) : undefined;
    if (!c && !pn) return;
    const owner = c ?? pn!;
    const w = c ? cardWorldAnchor(c, doc.instances) : panelWorldAnchor(pn!, doc.instances);
    const target: [number, number, number] = [w[0] + delta.x, w[1] + delta.y, w[2] + delta.z];
    const inst = owner.instanceId ? doc.instances.find((i) => i.instanceId === owner.instanceId) : null;
    const anchor = inst ? worldToInstanceAnchor(target, inst) : target;
    if (c) updateCard(c.id, { anchor });
    else updatePanel(pn!.id, { anchor });
  }, [selected, selectedIds, lockedIds, cardId, panelId, doc.data, doc.instances, doc.panels, updateCard, updatePanel, updateTransform, nudgeInstances, viewerRef]);

  /** 卡片操作条：复制（同内容、右移一点）/ 对准（飞过去）——编辑与删除复用既有入口 */
  const duplicateCard = useCallback((id: string) => {
    const c = cardsOf(doc.data).find((x) => x.id === id);
    if (!c) return;
    const copy = {
      ...(JSON.parse(JSON.stringify(c)) as typeof c),
      id: createCardId(),
      anchor: [c.anchor[0] + 0.3, c.anchor[1], c.anchor[2] + 0.05] as [number, number, number],
    };
    commit((d) => ({ ...d, data: { ...d.data, cards: [...cardsOf(d.data), copy] } }));
    handleCardSelect(copy.id);
    message.success(tf('已复制卡片'));
  }, [doc.data, commit, handleCardSelect]);

  const focusCard = useCallback((id: string) => {
    const c = cardsOf(doc.data).find((x) => x.id === id);
    if (!c) return;
    const w = cardWorldAnchor(c, doc.instances);
    gotoCameraPoseRef.current?.([w[0] + 1.6, w[1] + 0.6, w[2] + 1.6], w);
    handleCardSelect(id);
  }, [doc.data, doc.instances, handleCardSelect]);

  const renderCardActions = useCallback((id: string) => {
    if (id !== cardId || inlineEdit) return null;
    if (!cardsOf(doc.data).some((c) => c.id === id)) return null;
    const stop = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); e.preventDefault(); fn(); };
    // ★ 2026-11-13 用户定稿：只留图标（悬浮提示），贴住内容顶部，避免按钮条"乱跑/占宽"
    return (
      <div className="ov-actions" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        <button type="button" data-act="edit" data-tip={tf('编辑内容')} aria-label={tf('编辑内容')} onClick={stop(() => openCardEditor(id, { x: window.innerWidth / 2, y: 180 }))}>
          <Ic name="edit" size={13} />
        </button>
        <button type="button" data-act="copy" data-tip={tf('复制卡片')} aria-label={tf('复制卡片')} onClick={stop(() => duplicateCard(id))}>
          <Ic name="copy" size={13} />
        </button>
        <button type="button" data-act="focus" data-tip={tf('镜头对准')} aria-label={tf('镜头对准')} onClick={stop(() => focusCard(id))}>
          <Ic name="target" size={13} />
        </button>
        <button
          type="button"
          data-act="snap"
          data-tip={tf('贴墙（圆点吸到模型表面）')}
          aria-label={tf('贴墙')}
          onClick={stop(() => {
            const ok = snapCardRef.current?.(id) ?? false;
            if (!ok) message.warning(tf('卡片中心附近没有模型表面：先把卡移到模型上再点贴墙'));
            else message.success(tf('已贴墙：圆点吸到模型表面'));
          })}
        >
          <Ic name="pin" size={13} />
        </button>
        <button type="button" data-act="delete" data-tip={tf('删除卡片（可撤销）')} aria-label={tf('删除卡片')} data-danger="1" onClick={stop(() => { removeCard(id); setCardId(null); })}>
          <Ic name="trash" size={13} />
        </button>
      </div>
    );
  }, [cardId, inlineEdit, doc.data, openCardEditor, duplicateCard, focusCard, removeCard]);

  /** 面板操作条：复制（右移 0.3）/ 对准（按朝向正面）/ 删除；编辑仅展签提供 */
  const duplicatePanel = useCallback((id: string) => {
    const pn = (doc.panels ?? []).find((x) => x.id === id);
    if (!pn) return;
    const copy = {
      ...(JSON.parse(JSON.stringify(pn)) as typeof pn),
      id: createPanelId(),
      anchor: [pn.anchor[0] + 0.3, pn.anchor[1], pn.anchor[2] + 0.05] as [number, number, number],
    };
    commit((d) => ({ ...d, panels: [...(d.panels ?? []), copy] }));
    handlePanelSelect(copy.id);
    message.success(tf('已复制面板'));
  }, [doc.panels, commit, handlePanelSelect]);

  const focusPanelAction = useCallback((id: string) => {
    const pn = (doc.panels ?? []).find((x) => x.id === id);
    if (!pn) return;
    const w = panelWorldAnchor(pn, doc.instances);
    const yaw = ((pn.rotationY ?? 0) * Math.PI) / 180;
    const d = Math.max((pn.size?.w ?? 0.66) * 1.6, 0.8);
    gotoCameraPoseRef.current?.([w[0] + Math.sin(yaw) * d, w[1] + d * 0.18, w[2] + Math.cos(yaw) * d], w);
  }, [doc.panels, doc.instances]);

  const renderPanelActions = useCallback((id: string) => {
    if (id !== panelId || inlineEdit || tool !== 'select' || pending) return null;
    const pn = (doc.panels ?? []).find((x) => x.id === id);
    if (!pn) return null;
    const stop = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); e.preventDefault(); fn(); };
    return (
      <div className="ov-actions" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        {pn.component === 'sign' && (
          <button type="button" data-act="edit" data-tip={tf('编辑展签内容')} aria-label={tf('编辑展签内容')} onClick={stop(() => openSignEditor(id, { x: window.innerWidth / 2, y: 180 }))}>
            <Ic name="edit" size={13} />
          </button>
        )}
        {pn.component === 'web' && pn.binding?.resource && (
          <button type="button" data-act="browse" data-tip={tf('放大浏览大屏')} aria-label={tf('放大浏览大屏')} onClick={stop(() => setBrowseOpen(true))}>
            <Ic name="eye" size={13} />
          </button>
        )}
        <button type="button" data-act="copy" data-tip={tf('复制面板')} aria-label={tf('复制面板')} onClick={stop(() => duplicatePanel(id))}>
          <Ic name="copy" size={13} />
        </button>
        <button type="button" data-act="focus" data-tip={tf('镜头对准')} aria-label={tf('镜头对准')} onClick={stop(() => focusPanelAction(id))}>
          <Ic name="target" size={13} />
        </button>
        <button type="button" data-act="delete" data-tip={tf('删除面板（可撤销）')} aria-label={tf('删除面板')} data-danger="1" onClick={stop(() => { removePanel(id); setPanelId(null); })}>
          <Ic name="trash" size={13} />
        </button>
      </div>
    );
  }, [panelId, inlineEdit, tool, pending, doc.panels, openSignEditor, duplicatePanel, focusPanelAction, removePanel]);

  const saveInline = useCallback((v: { title: string; body: string }) => {
    if (!inlineEdit) return;
    if (inlineEdit.kind === 'card') {
      const c = cardsOf(doc.data).find((x) => x.id === inlineEdit.id);
      if (!c) { setInlineEdit(null); return; }
      const rows = c.content?.rows ?? [];
      if (c.kind !== 'text' && rows.length > 0) {
        const parsed = v.body.split('\n').map((l) => l.trim()).filter(Boolean)
          .map((l) => ({ cells: l.split('|').map((s) => s.trim()) }));
        updateCard(c.id, { title: v.title, content: { ...(c.content ?? {}), rows: parsed } });
      } else {
        updateCard(c.id, { title: v.title, text: v.body });
      }
    } else {
      // 与右栏展签检查器同口径：写空标题不覆盖（避免"清一下字，牌就没标题了"）
      const cur = (doc.panels ?? []).find((x) => x.id === inlineEdit.id);
      updatePanel(inlineEdit.id, { title: v.title || (cur?.title ?? ''), text: v.body });
    }
    setInlineEdit(null);
    message.success(tf('内容已更新（Ctrl+Z 可撤销）'));
  }, [inlineEdit, doc.data, updateCard, updatePanel]);

  const exitDrop = useCallback(() => {
    setPending(null);
    pendingRef.current = null;
    setTool('select');
  }, []);

  /* --------------------------- 视图与快捷键 --------------------------- */
  /**
   * 3D ⇄ 2D：只换相机投影 + 摆正到正视角，**不重建场景**（模型/面板/选中态一律不动）。
   * 2D 用真正交（viewer.setProjection('ortho', {front:true})），控制器只剩平移/缩放。
   */
  /**
   * ★ 2026-11-13 用户定稿：2D = "内容 2D"（模型保持 3D 透视，不切正交、不盖全屏大屏）。
   *   3D/2D 只决定模板与卡片的渲染形态（贴片 ⇄ 屏幕浮层），相机与底模完全不动。
   */
  const switchView = useCallback((v: '3d' | '2d') => {
    setView(v);
    if (v === '3d') setBrowseOpen(false);
  }, []);


  // ★ 非 writer 页：接管提示期间拦掉所有编辑快捷键（撤销/工具键等），避免本地文档被改动
  useEffect(() => {
    if (writerLock.writer) return;
    const block = (e: KeyboardEvent) => {
      if (e.key === 'F5' || e.key === 'F12') return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', block, true);
    return () => window.removeEventListener('keydown', block, true);
  }, [writerLock.writer]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      // ★ 2026-11-13 底部工具直达键：O=俯瞰（再按还原）· K=交互预览 · T=巡航编辑开关
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'o') { e.preventDefault(); e.stopPropagation(); toggleTopView(); return; }
        if (k === 'k' && hasPanelAction) { e.preventDefault(); e.stopPropagation(); setInteractMode((v) => !v); return; }
        if (k === 't' && hasWaypoints) { e.preventDefault(); e.stopPropagation(); setTool((prev) => (prev === 'track' ? 'select' : 'track')); return; }
      }
      // ★ 2026-11-27 多选：Ctrl+A 全选商品实例（输入框内不抢）
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        e.stopPropagation();
        setPanelId(null);
        setCardId(null);
        setWaypointId(null);
        selectAll();
        return;
      }
      // ★ 多选：方向键移动 · [ ] 绕质心旋转 · - = 等比缩放（都一次 commit）
      if (!e.ctrlKey && !e.metaKey && !e.altKey && selectedIds.length > 1) {
        const movable = selectedIds.filter((id) => !lockedIds.includes(id));
        if (movable.length > 1 && (e.key === '[' || e.key === ']')) {
          e.preventDefault();
          e.stopPropagation();
          rotateInstances(movable, e.key === ']' ? 15 : -15);
          return;
        }
        if (movable.length > 1 && (e.key === '-' || e.key === '_' || e.key === '=' || e.key === '+')) {
          e.preventDefault();
          e.stopPropagation();
          scaleInstances(movable, e.key === '-' || e.key === '_' ? 1 / 1.1 : 1.1);
          return;
        }
      }
      // ★ 方向键微调选中对象（实例/卡片/面板；输入框内不触发；相机/工具不动）
      if ((cardId || panelId || selected) && !inlineEdit && !pending && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        const big = e.shiftKey;
        if (e.key === 'ArrowLeft') nudgeSelected('x', -1, big);
        else if (e.key === 'ArrowRight') nudgeSelected('x', 1, big);
        else if (e.key === 'ArrowUp') nudgeSelected('z', 1, big);
        else if (e.key === 'ArrowDown') nudgeSelected('z', -1, big);
        else if (e.key === 'PageUp') nudgeSelected('y', 1, big);
        else nudgeSelected('y', -1, big);
        return;
      }
      if (orbitDrawMode) {
        if (e.key === 'Enter') { e.stopImmediatePropagation(); finishOrbitDraw(); return; }
        if (e.key === 'Escape') { e.stopImmediatePropagation(); cancelOrbitDraw(); return; }
      }
      // ★ 2026-11-12：W/E/R/F 统一由画布内核处理（此前页面也绑一份 ⇒ 与画布的 R 别名互相覆盖，
      //   实测按 R 会停在"旋转"）。页面只保留 Esc 的"层级关闭"语义。
      if (e.key === 'Escape') {
        const now = performance.now();
        if (now - lastEscRef.current < 300) return; // 同一次按键被重复监听器处理 → 忽略
        lastEscRef.current = now;
        // ★ 若上面盖着 antd 抽屉/弹窗（模型库、设置等），Esc 归它处理，不抢
        const antdModalOpen = !!document.querySelector('.ant-drawer-open, .ant-modal-wrap');
        if (antdModalOpen) return;
        // ★ 弹框/全屏打开时 Esc 只做"关它"，并且拦住画布内核的 Esc（否则会被它顺手清掉选中）
        if (browseOpen) { e.stopImmediatePropagation(); setBrowseOpen(false); }
        else if (view === '2d') { e.stopImmediatePropagation(); switchView('3d'); }
        else if (settingsOpen) { e.stopImmediatePropagation(); setSettingsOpen(false); }
        else if (immersive) { e.stopImmediatePropagation(); toggleImmersive(); }
        else if (flyout) { e.stopImmediatePropagation(); setFlyout(null); }
        else if (pending) exitDrop();
        // ★ 2026-11-12 实测：按 P/I/H/N/C 进入落位后按 Esc，工具**退不出去**（提示写的是"Esc 退出落位"）。
        //   画布内核的 Esc 只清选中，不动工具 —— 这里补上"落位态 → 退出到选择"。
        else if (tool !== 'select') { e.stopImmediatePropagation(); setTool('select'); exitDrop(); }
        else { setPanelId(null); setCardId(null); clearSelection(); setPlaying(false); }
      }
    };
    // capture：先于画布内核的 window 冒泡监听执行（Esc 关弹框时不被它清选中）
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [clearSelection, exitDrop, pending, immersive, toggleImmersive, orbitDrawMode, finishOrbitDraw, cancelOrbitDraw, flyout, view, switchView, tool, toggleTopView, hasPanelAction, hasWaypoints, browseOpen, cardId, panelId, selected, selectedIds, lockedIds, inlineEdit, nudgeSelected, selectAll, rotateInstances, scaleInstances]);

  // 右栏对象头：身份 + 聚焦/复制（删除仍只保留底部一处，避免双入口）
  type HeaderAction = { icon: IconName; label: string; onClick: () => void };
  const selectionHeader: { icon: IconName; name: string; meta: string; actions: HeaderAction[] } | null = (() => {
    if (selected) {
      const multi = selectedIds.length > 1;
      return {
        icon: 'box',
        name: multi ? `${tf('已选')} ${selectedIds.length} ${tf('个实例')}` : (selected.alias || tf('未命名实例')),
        meta: multi ? tf('多选') : `${selected.model.format || 'model'} · ${tf('商品实例')}`,
        actions: multi
          ? [
            {
              icon: 'copy',
              label: tf('复制全部'),
              onClick: () => { duplicateInstances(selectedIds); message.success(`${tf('已复制')} ${selectedIds.length} ${tf('个实例')}`); },
            },
            { icon: 'close', label: tf('取消多选'), onClick: clearSelection },
          ]
          : [
            { icon: 'target', label: tf('聚焦'), onClick: () => focusInstance(selected.instanceId) },
            {
              icon: 'copy',
              label: tf('复制实例'),
              onClick: () => { duplicateInstance(selected.instanceId); message.success(tf('已复制实例（可 Ctrl+Z 撤销）')); },
            },
            // ★ 2026-11-28：对象头补齐锁/眼（与左栏行同一 store 状态，不是第二套实现）
            {
              icon: lockedIds.includes(selected.instanceId) ? 'lock' : 'key',
              label: lockedIds.includes(selected.instanceId) ? tf('解锁（允许移动）') : tf('锁定（防误拖，不进文档）'),
              onClick: () => toggleLocked(selected.instanceId),
            },
            {
              icon: 'eye',
              label: hiddenIds.includes(selected.instanceId) ? tf('显示该实例') : tf('隐藏该实例（仅编辑器）'),
              onClick: () => toggleHidden(selected.instanceId),
            },
          ],
      };
    }
    if (selectedPanel) {
      const icon: IconName = selectedPanel.component === 'sign' ? 'sign'
        : selectedPanel.component === 'image' ? 'image'
          : selectedPanel.component === 'video' ? 'video' : 'chart';
      return {
        icon,
        name: selectedPanel.title || tf('模板引用'),
        meta: `${selectedPanel.component} · ${tf('模板引用')}`,
        actions: [
          { icon: 'target', label: tf('聚焦'), onClick: () => focusPanelAction(selectedPanel.id) },
          { icon: 'copy', label: tf('复制'), onClick: () => duplicatePanel(selectedPanel.id) },
        ],
      };
    }
    if (selectedCard) {
      return {
        icon: 'idcard',
        name: selectedCard.title || tf('标签卡'),
        meta: `${selectedCard.kind} · ${tf('浮层卡')}`,
        actions: [
          { icon: 'target', label: tf('聚焦'), onClick: () => focusCard(selectedCard.id) },
          { icon: 'copy', label: tf('复制'), onClick: () => duplicateCard(selectedCard.id) },
        ],
      };
    }
    const wi = waypointId ? waypoints.findIndex((w) => w.id === waypointId) : -1;
    const wp = wi >= 0 ? waypoints[wi] : null;
    if (wp) {
      return {
        icon: 'pin',
        name: wp.label || `${tf('航点')} ${wi + 1}`,
        meta: `${tf('巡航航点')} ${wi + 1}`,
        actions: [{ icon: 'target', label: tf('飞过去'), onClick: () => jumpToWaypoint(wi) }],
      };
    }
    return null;
  })();

  // 悬浮胶囊按「已打开面板之间的可视画布」居中：宽度/左栏占位都取真实布局，不再写死
  const rootStyle = {
    ['--sp-accent' as string]: accent,
    // ★ 画布背景（后台配色盘 → 用户选择）：用于画布加载前/透明的底层，与 THREE 背景同色
    ['--sp-canvas-bg' as string]: viewportBg,
    // 透明档：画布 alpha=0，宿主用统一渐变承接（面板玻璃与画布同一底色，不再一块纯黑）
    ...(viewportTransparent ? { ['--sp-canvas-glass' as string]: '1' } : {}),
    // 左栏是浮层：图标栏占 76px（12+64），弹框占 408px（84+324）；手机端不参与居中
    ['--sp-lw' as string]: narrow || immersive || !leftOpen ? '0px' : flyout ? '408px' : '76px',
    // 右栏宽度以 ResizeObserver 读数为准（CSS 断点 ≤1280 会变 292）
    ['--sp-rw' as string]: narrow || !rightOpen ? '0px' : `${Math.round(rightPanelW)}px`,
    ['--sp-right-w' as string]: `${rightWidth}px`,
    // 巡航条收起时把 88px 还一部分给画布
    ['--sp-timeline' as string]: (immersive || (browseOpen && browsePanel)) ? '0px' : (tlOpen ? '88px' : '46px'),
  } as CSSProperties;

  return (
    <div className="sp-root" data-theme={theme} data-immersive={immersive ? '1' : '0'} data-flyout={flyout ? '1' : '0'} data-browse={browseOpen && browsePanel ? '1' : '0'} data-bg={viewportTransparent ? 'transparent' : 'solid'} style={rootStyle}>
      <TopBar
        onSettings={() => setSettingsOpen(true)}
        onToggleLeft={() => { setLeftOpen((v) => { if (v) setFlyout(null); return !v; }); }}
        onToggleRight={() => setRightOpen((v) => !v)}
        immersive={immersive}
        onToggleImmersive={toggleImmersive}
      />

      <div className="sp-viewport">
        {canvasSuspended ? (
          <CanvasSuspendedPlaceholder onResume={resumeCanvas} />
        ) : (
        <SceneCanvas
          tool={tool}
          onToolChange={handleToolChange}
          viewerRef={viewerRef}
          transformMode={mode}
          onTransformModeChange={setMode}
          topView={false}
          onTopViewChange={() => { /* 俯瞰由页面自管（见 ToolDock 上方注释） */ }}
          editor={editor}
          onEditorChange={(patch) => setEditor((p) => ({ ...p, ...patch }))}
          viewportBg={viewportBg}
          viewportTransparent={viewportTransparent}
          selectedWaypointId={waypointId}
          onSelectedWaypointIdChange={(id) => { setWaypointId(id); if (id) { setPanelId(null); setCardId(null); } }}
          selectedPanelId={panelId}
          onSelectedPanelIdChange={handlePanelSelect}
          onSelectedCardIdChange={handleCardSelect}
          selectedCardId={cardId}
          renderCardActions={renderCardActions}
          renderPanelActions={renderPanelActions}
          twoDMode={view === '2d'}
          onCardEdit={openCardEditor}
          onSignEdit={openSignEditor}
          posterOverride={poster ?? undefined}
          onRoomReady={handleRoomReady}
          roomBoundsRef={roomBoundsRef}
          snapCardRef={snapCardRef}
          orbitPickMode={orbitDrawMode}
          orbitFloorY={orbitFloorY}
          onOrbitFloorPick={pickOrbitPoint}
          onOrbitFinish={finishOrbitDraw}
          orbitDraft={orbitDrawMode ? orbitDraft : null}
          viewPresetRef={viewPresetRef}
          gotoCameraPoseRef={gotoCameraPoseRef}
          previewPathRef={previewPathRef}
          cruiseProgressRef={cruiseProgressRef}
          cruiseStopRef={cruiseStopRef}
        />
        )}

        {view === '2d' && !browsePanel && (
          <div className="sp-safe" aria-hidden="true">
            <div className="sp-safe__box">
              <span className="sp-safe__tag">2D 平面视图 · 1920 × 1080 安全框</span>
            </div>
            <div className="sp-2d-tip">{tf('当前场景没有可浏览的网页/大屏面板：把面板「呈现方式」设为屏幕浮层或选择大屏模板后，切 2D 即可当浏览器操作。')}</div>
          </div>
        )}

        {/* ★ 2026-11-10 2D 浏览器模式：大屏/网页面板放大为可交互 iframe（按钮/表单直接点） */}
        {browseOpen && browsePanel && (
          <div className="sp-browse" role="dialog" aria-label={tf('2D 面板浏览')}>
            <div className="sp-browse__hd">
              <span className="sp-browse__dot" />
              <span className="sp-browse__t" title={browsePanel.title || '大屏面板'}>{browsePanel.title || '大屏面板'}</span>
              <span className="sp-browse__url" title={browsePanel.binding?.resource || ''}>{browsePanel.binding?.resource || ''}</span>
              <span style={{ flex: 1 }} />
              <button className="sp-chipbtn" onClick={() => setBrowseReload((n) => n + 1)} title={tf('刷新页面')}>{tf('刷新')}</button>
              <a className="sp-chipbtn" href={browsePanel.binding?.resource} target="_blank" rel="noreferrer noopener">{tf('新窗口')}</a>
              <button className="sp-chipbtn is-primary" onClick={() => switchView('3d')} title={tf('回到 3D（Esc）')}>{tf('退出 2D')}</button>
            </div>
            <div className="sp-browse__bd">
              <iframe
                key={`${browsePanel.id}:${browseReload}`}
                className="sp-browse__frame"
                src={browsePanel.binding?.resource}
                title={browsePanel.title || '大屏浏览'}
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
              />
            </div>
          </div>
        )}

        {/* ★ 空场景：画布中央直接给「选择底模」入口（没有底模时组件库/坐标都无从下手） */}
        {!doc.room?.model && (
          <div className="sp-empty-room" role="status">
            <div className="sp-empty-room__ico"><Ic name="box" size={26} /></div>
            <b>{tf('还没有空间底模')}</b>
            <p>{tf('空间底模是整个 3D 世界的坐标基准。先从模型库选一个 3DGS / 网格模型，再摆放模板与标注。')}</p>
            <button className="sp-btn" style={{ width: 200 }} onClick={() => setRoomPickerOpen(true)}>
              从模型库选择底模
            </button>
          </div>
        )}

        {pending && (
          <div className="sp-pending" role="status">
            <span className="sp-pending__dot" />
            已选「{pending.name}」· <b>{tf('点画布落位')}</b>
            <button className="sp-mini" onClick={exitDrop} title={tf('取消落位（Esc）')} aria-label={tf('取消落位')}>
              <Ic name="close" size={12} />
            </button>
          </div>
        )}

        {interactMode && !pending && (
          <div className="sp-pending" role="status" style={{ top: 52 }}>
            <span className="sp-pending__dot" style={{ background: 'var(--sp-hot)' }} />
            交互预览：<b>{tf('点画布里的面板')}</b>会执行它配置的点击动作
            <button className="sp-mini" onClick={() => setInteractMode(false)} title={tf('退出交互预览')} aria-label={tf('退出交互预览')}>
              <Ic name="close" size={12} />
            </button>
          </div>
        )}

        {loading && (
          <div className="sp-loading">
            <div><i />{tf('正在载入场景…')}</div>
          </div>
        )}

      </div>

      {/* ★ 2026-11-09（用户：左侧每个菜单按钮都要"右侧带边框弹框"）：图标栏 + 弹框，不再是一条长面板 */}
      {!immersive && leftOpen && (
        <div className="sp-rail" aria-label={tf('快捷栏')}>
          <button className={`sp-rail__btn${flyout === 'models' ? ' is-active' : ''}`} title={`空间与模型 · ${doc.instances.length} 件`} onClick={() => openFlyout('models')}>
            <Ic name="layers" size={16} /><span className="sp-rail__lb">{tf('空间')}</span>
            {doc.instances.length > 0 && <span className="sp-rail__n">{doc.instances.length}</span>}
          </button>
          <button className={`sp-rail__btn${flyout === 'refs' ? ' is-active' : ''}`} title={`标注与面板 · ${doc.panels.length + (doc.data?.cards ?? []).length} 项`} onClick={() => openFlyout('refs')}>
            <Ic name="pin" size={16} /><span className="sp-rail__lb">{tf('标注')}</span>
            {(doc.panels.length + (doc.data?.cards ?? []).length) > 0 && (
              <span className="sp-rail__n">{doc.panels.length + (doc.data?.cards ?? []).length}</span>
            )}
          </button>
          <button className={`sp-rail__btn${flyout === 'lib' ? ' is-active' : ''}`} title={tf('组件库')} onClick={() => openFlyout('lib')}>
            <Ic name="plus" size={16} /><span className="sp-rail__lb">{tf('组件')}</span>
          </button>
          <span className="sp-rail__sp" />
          <button className="sp-rail__btn" title={tf('收起图标栏')} onClick={() => { setLeftOpen(false); setFlyout(null); }}>
            <Ic name="chevL" size={14} />
          </button>
        </div>
      )}

      {!immersive && !leftOpen && (
        <button className="sp-rail-handle" title={tf('展开图标栏')} aria-label={tf('展开图标栏')} onClick={() => setLeftOpen(true)}>
          <Ic name="chevR" size={12} />
        </button>
      )}

      {!immersive && leftOpen && (
        <div className="sp-flyout" role="dialog" aria-label={flyout ? FLYOUT_TITLE[flyout] : '场景设置'} hidden={!flyout}>
          {/* ★ 2026-11-10（用户：顶上重复标题一栏没用、浪费空间）：整行移除；
              下方分区标题已说明内容，关闭改为右上角悬浮小按钮（计数并入各分区头）。 */}
          <button className="sp-flyout__x" title={tf('关闭（Esc）')} aria-label={tf('关闭')} onClick={() => setFlyout(null)}><Ic name="close" size={12} /></button>
          {/* ★ 四个 pane 常驻挂载（只切显隐）：组件库页签、滚动位置、输入状态都不会丢，切换秒开 */}
          <div className="sp-flyout__bd">
            <div className="sp-flyout__pane" data-on={flyout === 'models' ? '1' : '0'}>
              <SceneTreePanel
                part="models"
                selectedPanelId={panelId}
                onSelectPanel={(id) => { setPanelId(id); if (!id) setWaypointId(null); if (id) setCardId(null); }}
                selectedCardId={cardId}
                onSelectCard={handleCardSelect}
                onFocusInstance={focusInstance}
                roomLocked={editor.roomAsWorldAnchor !== false}
                onToggleRoomLock={(locked) => setEditor((p) => ({ ...p, roomAsWorldAnchor: locked }))}
                onPickRoom={() => setRoomPickerOpen(true)}
                onAddInstance={() => setInstPickerOpen(true)}
              />
            </div>
            <div className="sp-flyout__pane" data-on={flyout === 'refs' ? '1' : '0'}>
              <SceneTreePanel
                part="refs"
                selectedPanelId={panelId}
                onSelectPanel={(id) => { setPanelId(id); if (!id) setWaypointId(null); if (id) setCardId(null); }}
                selectedCardId={cardId}
                onSelectCard={handleCardSelect}
                onFocusInstance={focusInstance}
                roomLocked={editor.roomAsWorldAnchor !== false}
                onToggleRoomLock={(locked) => setEditor((p) => ({ ...p, roomAsWorldAnchor: locked }))}
                onPickRoom={() => setRoomPickerOpen(true)}
                onAddInstance={() => setInstPickerOpen(true)}
              />
            </div>
            <div className="sp-flyout__pane" data-on={flyout === 'lib' ? '1' : '0'}>
              <AssetLibrary pendingKey={pending?.key ?? null} onPick={handlePickTemplate} />
            </div>
          </div>
          {/* ★ 2026-11-09（用户：坐标必须在面板底部，点开模型/底模/标签都要有）：固定底栏，不单列
              一个"坐标"页签 —— 它就是当前选中对象的坐标系，跟面板走 */}
          <div className="sp-flyout__coords">
            <SpatialCoords panelId={panelId} cardId={cardId} roomLocked={editor.roomAsWorldAnchor !== false} />
          </div>
        </div>
      )}

      <aside className="sp-panel sp-panel--r" ref={rightPanelRef} data-open={rightOpen ? '1' : '0'} aria-label={tf('属性')}>
        <div
          className="sp-panel__resizer"
          role="separator"
          aria-label={tf('拖拽调整右栏宽度')}
          title={tf('拖拽调整宽度（300~460）')}
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            rightResizeRef.current = { x0: e.clientX, w0: rightWidthRef.current };
            try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
          }}
          onPointerMove={(e) => {
            const r = rightResizeRef.current;
            if (!r) return;
            const next = Math.round(Math.max(300, Math.min(460, r.w0 + (r.x0 - e.clientX))));
            setRightWidth(next);
          }}
          onPointerUp={() => {
            if (!rightResizeRef.current) return;
            rightResizeRef.current = null;
            setEditor((p) => ({ ...p, rightWidth: rightWidthRef.current }));
          }}
          onPointerCancel={() => { rightResizeRef.current = null; }}
        />
        {/* ★ 2026-11-10：标题栏重复且占高 → 移除；收起改为悬浮按钮（不占内容空间） */}
        <button className="sp-panel__fold" title={tf('收起')} aria-label={tf('收起右栏')} onClick={() => setRightOpen(false)}>
          <Ic name="chevR" size={14} />
        </button>
        {/* ★ 2026-11-28 布局一致性：无选中（场景设置）也要有对象头 —— 否则切选中/取消选中时
            右栏顶部整体上下跳一个头高，且收起按钮悬空。这里给同一套头：谁 + 规模。 */}
        {selectionHeader ? (
          <div className="sp-panel__hd sp-panel__hd--r">
            <span className="sp-panel__ico"><Ic name={selectionHeader.icon} size={16} /></span>
            <span className="sp-panel__title" title={selectionHeader.name}>{selectionHeader.name}</span>
            <span className="sp-panel__meta" title={selectionHeader.meta}>{selectionHeader.meta}</span>
            <span style={{ flex: 1 }} />
            {selectionHeader.actions.map((a) => (
              <button
                key={a.label}
                type="button"
                className="sp-ibtn"
                style={{ width: 28, height: 28 }}
                title={a.label}
                aria-label={a.label}
                onClick={a.onClick}
              >
                <Ic name={a.icon} size={15} />
              </button>
            ))}
          </div>
        ) : (
          <div className="sp-panel__hd sp-panel__hd--r">
            <span className="sp-panel__ico"><Ic name="layers" size={16} /></span>
            <span className="sp-panel__title">{tf('场景')}</span>
            <span className="sp-panel__meta">{`${doc.instances.length} ${tf('实例')} · ${doc.panels.length + (doc.data?.cards ?? []).length} ${tf('点位')}`}</span>
            <span style={{ flex: 1 }} />
          </div>
        )}
        {/* ★ 2026-11-10 审查修复：选中**实例**时也属于"改某个对象"，不能显示「底模/环绕/概览」页签
            （旧的判定漏了"实例选中" ⇒ 选商品后右栏顶部还挂着三个场景级页签，切页签又不动内容 = 串台）
            ★ 注意用 selected（实例对象）而不是 selectedId：底模选中用的是 ROOM_SELECTION_ID 哨兵，
              它必须继续显示「底模/环绕/概览」页签，不能一起被挡掉。 */}
        <div className="sp-panel__body" ref={rightBodyRef} data-base={(!panelId && !cardId && !waypointId && !selected) ? '1' : '0'} data-panel-tab={panelId ? panelTab : undefined}>
          {/* ★ 模板引用页签：与「底模/环绕/概览」同一套 pill 规范（sticky，滚动不丢） */}
          {panelId && !cardId && (
            <div className="sp-rpane-tabs sp-rpane-tabs--panel" role="tablist" aria-label={tf('模板引用页签')}>
              {([['object', '对象'], ['content', '内容'], ['interaction', '交互'], ['presentation', '呈现']] as Array<['object' | 'content' | 'interaction' | 'presentation', string]>).map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={panelTab === id} className="sp-rpane-tab" onClick={() => setPanelTab(id)}>
                  {label}
                </button>
              ))}
              <span className="sp-rpane-ctx" title={selectedPanel?.title || ''}>{selectedPanel?.title || tf('模板引用')}</span>
            </div>
          )}
          {!panelId && !cardId && !waypointId && !selected ? (
            <div className="sp-rpane">
              {/* ★ 2026-11-09（用户：底模信息放第一页签，后面是各设定参数）：右栏页签化 */}
              <div className="sp-rpane-tabs" role="tablist" aria-label={tf('场景设置页签')}>
                {([['base', '底模'], ['orbit', '环绕'], ['cruise', '巡航'], ['health', '体检']] as Array<['base' | 'orbit' | 'cruise' | 'health', string]>).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={rightTab === id}
                    className="sp-rpane-tab"
                    onClick={() => setRightTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="sp-rpane-body">
                {rightTab === 'base' && (
                  <>
                    <InspectorPanel
                      section="base"
                      selectedPanelId={null}
                      waypointId={null}
                      onTestInteraction={(id) => runPanelAction(id)}
                      roomLocked={editor.roomAsWorldAnchor !== false}
                      onToggleRoomLock={(locked) => setEditor((p) => ({ ...p, roomAsWorldAnchor: locked }))}
                      onPickRoom={() => setRoomPickerOpen(true)}
                      onFlipRoom={flipRoom}
                      onResetRoomOrientation={resetRoomOrientation}
                      onResetToModelCamera={resetToModelCamera}
                      onRecordDefaultCamera={recordDefaultCamera}
                      onGotoDefaultCamera={gotoDefaultCamera}
                      onClearDefaultCamera={clearDefaultCamera}
                    />
                  </>
                )}
                {rightTab === 'orbit' && (
                  <OrbitBoundSection
                    viewerRef={viewerRef}
                    getRoomBounds={() => roomBoundsRef.current?.() ?? null}
                    drawMode={orbitDrawMode}
                    draftCount={orbitDraft.length}
                    onStartDraw={startOrbitDraw}
                    onCancelDraw={cancelOrbitDraw}
                    onFinishDraw={finishOrbitDraw}
                    onUndoPoint={undoOrbitPoint}
                  />
                )}
                {rightTab === 'cruise' && <CruiseSettings />}
                {rightTab === 'health' && (
                  <HealthPanel
                    onLocatePanel={(id) => { clearSelection(); setPanelId(id); setWaypointId(null); setCardId(null); }}
                    onGoBase={() => setRightTab('base')}
                  />
                )}
              </div>
            </div>
          ) : cardId && (doc.data?.cards ?? []).some((c) => c.id === cardId) ? (
            <SpatialCardInspector
              card={(doc.data?.cards ?? []).find((c) => c.id === cardId)!}
              total={(doc.data?.cards ?? []).length}
              instances={doc.instances}
              onPatch={(patch) => updateCard(cardId, patch)}
              onSnap={() => {
                const ok = snapCardRef.current?.(cardId) ?? false;
                if (!ok) message.warning(tf('卡片附近没有模型表面：先把卡移到模型上再点'));
                else message.success(tf('已贴墙：圆点吸到模型表面'));
              }}
              onDelete={() => { removeCard(cardId); setCardId(null); }}
            />
          ) : (
            <>
              {panelId && panelTab === 'object' && <SpatialCoords panelId={panelId} defaultOpen />}
              {!panelId && selected && <SpatialCoords defaultOpen locked={lockedIds.includes(selected.instanceId)} />}
              <InspectorPanel
                selectedPanelId={panelId}
                waypointId={waypointId}
                onUpdateWaypointPose={updateWaypointPose}
                onDeleteWaypoint={deleteWaypoint}
                onTestInteraction={(id) => runPanelAction(id)}
                roomLocked={editor.roomAsWorldAnchor !== false}
                onToggleRoomLock={(locked) => setEditor((p) => ({ ...p, roomAsWorldAnchor: locked }))}
                onPickRoom={() => setRoomPickerOpen(true)}
                onFlipRoom={flipRoom}
                onResetRoomOrientation={resetRoomOrientation}
                onResetToModelCamera={resetToModelCamera}
              />
            </>
          )}
        </div>
      </aside>
      <button
        className={`sp-handle sp-handle--l${rightOpen ? '' : ' is-floating'}`}
        style={rightOpen ? undefined : { right: 0 }}
        onClick={() => setRightOpen((v) => !v)}
        title={rightOpen ? '收起右栏' : '展开右栏'}
        aria-label={tf('右栏把手')}
      >
        <Ic name={rightOpen ? 'chevR' : 'chevL'} size={12} />
      </button>

      <ToolDock
        mode={mode}
        onMode={setMode}
        view={view}
        onView={switchView}
        onResetCamera={resetCamera}
        topView={topView}
        onToggleTopView={toggleTopView}
        cruiseTool={tool === 'track'}
        onToggleCruiseTool={() => setTool((t) => (t === 'track' ? 'select' : 'track'))}
        interactMode={interactMode}
        onToggleInteract={() => setInteractMode((v) => !v)}
        showCruise={hasWaypoints}
        showInteract={hasPanelAction}
      />

      <CruiseTimeline
        waypoints={waypoints}
        current={wpIndex}
        onRecord={recordWaypoint}
        onDelete={deleteWaypoint}
        playing={playing}
        collapsed={!tlOpen}
        onToggleCollapse={() => setTlOpen((v) => !v)}
        progressU={playU}
        durationSec={cruisePlan?.seconds ?? null}
        waypointU={cruisePlan?.waypointU ?? null}
        onReorder={reorderWaypoint}
        onUpdatePose={updateWaypointPose}
        previewScale={previewScale}
        onCycleScale={() => setPreviewScale((s2) => (s2 === 1 ? 2 : s2 === 2 ? 4 : s2 === 4 ? 8 : 1))}
        onJump={jumpToWaypoint}
        onStep={stepWaypoint}
        onPlayToggle={togglePlay}
      />

      <ModelPickerDrawer
        open={roomPickerOpen}
        title={tf('选择空间底模')}
        spaceOnly
        onClose={() => setRoomPickerOpen(false)}
        onPick={handlePickRoom}
      />

      {/* ★ 模型实例：从模型库挑模型（全格式，不限空间底模） */}
      <ModelPickerDrawer
        open={instPickerOpen}
        title={tf('从模型库添加模型实例')}
        onClose={() => setInstPickerOpen(false)}
        onPick={handlePickInstance}
      />

      <SettingsModal
        open={settingsOpen}
        theme={theme}
        accent={accent}
        onTheme={setTheme}
        onAccent={setAccent}
        renderQuality={editor.renderQuality}
        onRenderQuality={(q) => setEditor((p) => ({ ...p, renderQuality: q }))}
        detailQuality={editor.detailQuality}
        onDetailQuality={(q) => setEditor((p) => ({ ...p, detailQuality: q }))}
        bgPalette={bgPalette.backgrounds}
        bgId={bgOption.id}
        onBgId={(id) => setEditor((p) => ({ ...p, viewportBgId: id }))}
        editor={editor}
        onEditor={(patch) => setEditor((p) => ({ ...p, ...patch }))}
        getPointCount={() => viewerRef.current?.getStats?.()?.pointCount ?? 0}
        onClose={() => setSettingsOpen(false)}
      />

      {/* ★ 卡片/展签就地编辑浮层（双击触发；fixed 定位，不参与画布布局） */}
      {inlineEdit && inlineTarget && (
        <InlineContentEditor
          key={`${inlineEdit.kind}:${inlineEdit.id}`}
          kind={inlineEdit.kind}
          at={{ x: inlineEdit.x, y: inlineEdit.y }}
          title={inlineTarget.title}
          body={inlineTarget.body}
          bodyLabel={inlineTarget.bodyLabel}
          titleMaxLength={inlineTarget.titleMaxLength}
          onSave={saveInline}
          onClose={() => setInlineEdit(null)}
        />
      )}

      {/* ★ 多标签页单写者：非 writer 页整页接管提示（自动保存已闸门拦截，不会互相覆盖） */}
      {!writerLock.writer && (
        <div className="sp-lockout" role="dialog" aria-modal="true" aria-label={tf('场景正在另一个标签页编辑')}>
          <div className="sp-lockout__box">
            <b>{tf('该场景正在另一个标签页编辑')}</b>
            <p>{tf('为避免两个标签页互相覆盖，本页暂不保存。关闭另一页后会自动恢复；也可以在这里接管编辑。')}</p>
            <div className="sp-lockout__btns">
              <button type="button" className="sp-btn" onClick={writerLock.takeover}>{tf('在此接管编辑')}</button>
              <button type="button" className="sp-tbtn" onClick={() => window.close()}>{tf('关闭本页')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
