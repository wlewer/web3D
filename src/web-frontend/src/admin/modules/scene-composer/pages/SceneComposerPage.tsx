/**
 * SceneComposerPage —— 3DGS 空间展厅 · 场景编排器
 *
 * 落地规格文档 D1 决策：独立编排器页（不复用单模型标注编辑器的容器），
 * 拾取/渲染内核复用 Base3DViewer + SplatMesh。
 *
 * 三栏布局（与前台展厅同构，便于"所编即所见"）：
 *   左：空间底模 + 商品实例清单  中：3D 编排画布（编号热点/落点）  右：属性编辑 + 场景体检
 *
 * ★ 全格式画布：空间底模与商品实例都支持**高斯族与网格族混用**（sog/splat/spz/ply/glb/gltf/stl/obj），
 *   挂载点按族分流（高斯→SparkRenderer，网格→Scene），详见 format.ts 与 useSceneInstances.ts。
 *
 * ★ 清单单一真源：SceneManifest v3 由**服务端**派生（app/services/scene_manifest.py），
 *   前端不再重复实现坐标链——否则前后端两份派生逻辑必然漂移（项目「同物异名」教训）。
 *   本页「查看 SceneManifest」直接拉 `GET /scenes/{id}/manifest`，所见即前台所消费。
 *
 * @date 2026-09-11
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Alert, Button, Input, Modal, Spin, Tag, Typography, message, notification } from 'antd';
import { CloudDownloadOutlined, CopyOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';
import { globalModelCache } from '@/components/3d/engines/GlobalModelCache';
import { SceneComposerProvider, useComposer } from '../store';
import { CanvasToolbar } from '../components/CanvasToolbar';
import { InstanceList } from '../components/InstanceList';
import { SceneCanvas, type CanvasTool, type TransformMode, type EditorPrefs } from '../components/SceneCanvas';
import { loadEditorPrefs, saveEditorPrefs, PANEL_W_MIN, PANEL_W_MAX } from '../editorPrefs';
import { TOOL_DEFAULTS } from '../components/toolbar/toolRegistry';
import { InspectorPanel } from '../components/InspectorPanel';
import { ModelPickerDrawer } from '../components/ModelPickerDrawer';
import { CreateCanvasModal } from '../components/CreateCanvasModal';
import { fetchModels, uploadNoteImage, warmAudioGuide } from '../api';
import { compressDataUrl, dataUrlToFile } from '../imageCompress';
import {
  cameraPoseFromModel,
  cardWorldAnchor,
  cardsOf,
  checkSceneHealth,
  createCardId,
  createInstance,
  panelNormalOfYaw,
  panelWorldAnchor,
  publishGate,
  ROOM_SELECTION_ID,
} from '../types';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { InstanceTransform, ModelRef, SceneCard, SceneCardKind } from '../types';

/** 新建卡片的默认像素尺寸与默认标题（按 kind 给一套能直接看的初值） */
const CARD_DEFAULT_SIZE: Record<SceneCardKind, { w: number; h: number }> = {
  gauge: { w: 88, h: 88 },
  kpi: { w: 300, h: 150 },
  table: { w: 460, h: 240 },
  entity: { w: 330, h: 150 },
  sop: { w: 340, h: 200 },
  reminder: { w: 300, h: 96 },
  alert: { w: 240, h: 68 },
  text: { w: 240, h: 46 },
};
const CARD_NEW_TITLE: Record<SceneCardKind, string> = {
  gauge: '温度', kpi: '实时指标', table: '点检项次', entity: '设备属性',
  sop: '维修步骤', reminder: '知识提醒', alert: '注意安全', text: tf('说明文字'),
};
import { sceneApi } from '../api';

/**
 * 新商品「相机感知落位」——**兜底路径**：仅当用户未指定落点时才走这里
 * （落在当前视野正前方的地面上、按序号轻微错开，避免所有商品叠在世界原点看不见/互相重叠）。
 * y 先置 0，待模型加载后按包围盒自动贴到**接触面**（groundY，缺省 0 = 世界地面）。
 *
 * ★ 用户指定落点时走 handlePick 的 pendingDrop 分支（见下），本函数不参与。
 */
function computePlacement(viewer: Base3DViewerRef | null, index: number): InstanceTransform {
  const fallback = (): InstanceTransform => ({
    position: [(index % 3 - 1) * 2.6, 0, 4 + Math.floor(index / 3) * 2.4],
    rotation: [0, 0, 0],
    scale: 1,
  });
  const cam = viewer?.getCamera?.();
  if (!cam) return fallback();
  const fwd = new THREE.Vector3();
  cam.getWorldDirection(fwd);
  if (Math.abs(fwd.y) < 1e-4) fwd.y = -0.35; // 保证有向下分量，能打到地面
  const t = -cam.position.y / fwd.y;
  if (!isFinite(t) || t <= 0.5) return fallback();
  const hit = cam.position.clone().add(fwd.multiplyScalar(t));
  const sx = (index % 3 - 1) * 2.4; // 横向错开，防重叠
  const sz = Math.floor(index / 3) * 2.2;
  return {
    position: [Number(hit.x.toFixed(2)) + sx, 0, Number(hit.z.toFixed(2)) + sz],
    rotation: [0, 0, 0],
    scale: 1,
  };
}

/** ★ 选项栏默认展开态已收敛到注册表单源：toolbar/toolRegistry 的 TOOL_DEFAULTS（勿在此再写一份） */

import '../styles.css';
import { tf } from '@/i18n/dict';

export function SceneComposerPage() {
  return (
    <SceneComposerProvider>
      <ComposerShell />
    </SceneComposerProvider>
  );
}

/**
 * 本会话最近一次发布得到的取数令牌（S2.6）——供「预览 / 查看前台」复用。
 * 仅存 sessionStorage：刷新标签页即失效；跨用户分发的唯一正确途径仍是发布弹窗里的分享链接。
 */
function readPublishedToken(sceneId: string): string {
  try {
    return sessionStorage.getItem(`showroom:pt:${sceneId}`) ?? '';
  } catch {
    return '';
  }
}

function ComposerShell() {
  const {
    doc, addInstance, setRoom, commit, loading, notice, setNotice, sceneId, selectSeq,
    libraryModelIds, select, clearSelection, removePanel, dirty, selectedId,
    publish, reload, saveState, saveMessage, saveNow, syncModelRefs,
    addCard, updateCard, removeCard, setOverlay,
  } = useComposer();
  const viewerRef = useRef<Base3DViewerRef>(null);
  /** ★ 干净截图（隐藏 Gizmo）：SceneCanvas 注册实现，InspectorPanel 拍照时调用 */
  const captureRef = useRef<(() => string) | null>(null);
  const [tool, setTool] = useState<CanvasTool>('select');
  const [transformMode, setTransformMode] = useState<TransformMode>('translate');
  /** ★ 俯瞰（顶视）锁定态：提升到页面层，工具栏「轨道选项栏」与画布共用单一真源 */
  const [topView, setTopView] = useState(false);
  /** ★ 轨道巡航预览：SceneCanvas 注册实现，RoomPanel「预览巡航」调用 */
  const previewPathRef = useRef<(() => void) | null>(null);
  /** ★ 视角预设（顶/前/左/右）：SceneCanvas 注册 frameContentView，工具栏「视角」按钮调用 */
  const viewPresetRef = useRef<((p: 'top' | 'front' | 'left' | 'right') => boolean) | null>(null);
  /** ★ 机位平滑跳转：SceneCanvas 注册实现，RightPanel「回到机位」/ CanvasToolbar「回到默认机位」调用 */
  const gotoCameraPoseRef = useRef<
    ((pos: [number, number, number], target: [number, number, number]) => boolean) | null
  >(null);
  /** ★ 退出飞行：SceneCanvas 注册，CanvasToolbar「重置视角」等外部相机操作调用前先交还控制权 */
  const exitFlyRef = useRef<(() => void) | null>(null);
  /** ★ 动效试播（2026-09-24）：SceneCanvas 注册，右栏「动效 → 试播」调用（click 触发预览） */
  const motionPreviewRef = useRef<((instanceId: string) => void) | null>(null);
  /**
   * ★ 2026-11-12 内存自保（治「老崩溃」的真因）：本页底模是整场高斯，实测 JS 堆 ~1.25GB。
   *   实测证据：打开 /admin/scene-composer 12s 时堆 397MB → 后续一次性涨到 ~1240MB 并常驻；
   *   标签切到后台也不会释放 ⇒ 连同设备上其它应用一起把 15.7GB 内存顶到 73%+，
   *   渲染进程被 Chrome/系统按内存压力回收时整页变成「喔唷，崩溃啦（RESULT_CODE_KILLED）」。
   *   处置：页面在后台超过 60s 就卸载 3D 画布（Base3DViewer.dispose 会释放 WebGL/贴图/高斯缓冲），
   *   留一个占位；切回前台自动重挂并重载场景（文档状态在 store/autoSave，不受影响）。
   */
  const [canvasSuspended, setCanvasSuspended] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        timer = window.setTimeout(() => {
          setCanvasSuspended(true);
          // ★ 只卸载画布不够：GlobalModelCache 会跨挂载保留 SplatMesh（设计如此，避免重复下载）。
          //   实测仅卸载后堆仍占 1240MB；必须把缓存里的高斯本体也淘汰，才能真正把内存还回去。
          try { globalModelCache.clear(); } catch { /* 清理失败不影响页面 */ }
        }, 60_000);
      } else {
        window.clearTimeout(timer);
        setCanvasSuspended(false);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    onVis();   // 后台标签直接打开本页（初始就是 hidden）也要按同样规则计时
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);
  /** ★ 选中航点 id（受控提升）：轨道选项栏「删除选中航点」可用性由它决定 */
  const [selectedWaypointId, setSelectedWaypointId] = useState<string | null>(null);
  /**
   * ★ 选中数据面板 id（S2，受控提升）：画布点选/放置回写 → 右栏检查器消费。
   *   与实例选中（store.selectedId）**互斥**由画布侧维护：点到面板即置本值、点到实例/空白清空。
   *   不进 store：面板选中不是文档状态、无需撤销。
   */
  const [selectedPanelId, setSelectedPanelId] = useState<string | null>(null);
  /** ★ 内容卡片选中态（M2）：与面板各自独立 —— 同屏既可能选中面板也可能选中卡片 */
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  /** 场景主体宽度：由 ResizeObserver 驱动，作为「窄屏自动折叠」的唯一依据（含 Admin 侧栏宽度变化） */
  const bodyRef = useRef<HTMLDivElement>(null);
  const [bodyWidth, setBodyWidth] = useState<number>(() => (
    typeof window === 'undefined' ? 1400 : Math.max(0, window.innerWidth - 240)
  ));
  const [narrowPanels, setNarrowPanels] = useState({ left: false, right: false });
  const narrowLayout = bodyWidth > 0 && bodyWidth < 1080;
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => setBodyWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!narrowLayout) setNarrowPanels({ left: false, right: false });
  }, [narrowLayout]);
  // ★ 实例选中（任意来源，含左栏列表/画布）→ 清空面板选中：保证右栏「一屏只讲一件事」。
  //   画布点面板**不调** store.select（selectSeq 不变）→ 面板选中不会被自己误清。
  useEffect(() => {
    setSelectedPanelId(null);
  }, [selectSeq]);
  /** ★ 编辑器偏好（工具栏选项栏 + ⚙️ 设置的单一真源；不进场景文档）
   *  ★ 2026-10-25：改为**从 localStorage 恢复**（刷新后保持；缺键/脏数据回落默认）。 */
  const [editor, setEditor] = useState<EditorPrefs>(() => loadEditorPrefs());
  const updateEditor = useCallback((patch: Partial<EditorPrefs>) => setEditor((p) => ({ ...p, ...patch })), []);
  // 偏好变化即持久化（刷新后保持；含「底模锁定为世界基准 / 跟随选中商品」等开关）
  useEffect(() => {
    saveEditorPrefs(editor);
  }, [editor]);
  /**
   * 脏数据离页保护（P0）：
   *   ① beforeunload：最后 900ms 防抖窗口内关页/刷新，浏览器必须拦一次；
   *   ② visibilitychange：切后台时主动 flush，降低移动端/笔记本合盖丢最后编辑的概率。
   * 自定义文案浏览器不会展示，但拦截弹窗由标准协议保证。
   */
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && dirty) void saveNow();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [dirty, saveNow]);

  /**
   * 版本冲突：只在状态进入 conflict 时弹一次顶部通知（5 秒自动消失），
   * 不再用常驻 banner 占画布高度。工具栏“版本冲突”状态仍可点击恢复。
   */
  const conflictNoticeRef = useRef<string | null>(null);
  const conflictTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const key = saveState === 'conflict' ? (saveMessage || 'conflict') : null;
    if (!key) {
      conflictNoticeRef.current = null;
      if (conflictTimerRef.current) {
        window.clearTimeout(conflictTimerRef.current);
        conflictTimerRef.current = null;
      }
      return;
    }
    if (conflictNoticeRef.current === key) return;
    conflictNoticeRef.current = key;
    const noticeKey = 'scene-composer-version-conflict';
    if (conflictTimerRef.current) window.clearTimeout(conflictTimerRef.current);
    conflictTimerRef.current = window.setTimeout(() => {
      notification.destroy(noticeKey);
      conflictTimerRef.current = null;
    }, 5000);
    notification.warning({
      key: noticeKey,
      placement: 'top',
      duration: 5,
      message: tf('版本冲突：该场景已被他人更新'),
      description: saveMessage || '自动保存已暂停。点击“载入服务端版本”丢弃本地改动并恢复最新版本。',
      actions: (
        <Button
          key="reload"
          size="small"
          danger
          onClick={() => {
            notification.destroy(noticeKey);
            void reload();
          }}
        >
          载入服务端版本
        </Button>
      ),
      onClose: () => {
        conflictNoticeRef.current = null;
      },
    });
    return () => {
      if (conflictTimerRef.current) {
        window.clearTimeout(conflictTimerRef.current);
        conflictTimerRef.current = null;
      }
    };
  }, [saveState, saveMessage, reload]);
  /** ★ 选项栏展开/收起：切工具时按注册表 TOOL_DEFAULTS 重置（高频展开，低频收起） */
  const [optionsOpen, setOptionsOpen] = useState(true);
  useEffect(() => {
    setOptionsOpen(TOOL_DEFAULTS[tool]);
  }, [tool]);
  /**
   * ★ 左右面板折叠态：折叠后画布拿满宽度（面板保持挂载，仅隐藏，状态不丢）。
   *   2026-10-28：改为**持久化到 editorPrefs**（刷新不再被强制展开）；
   *   宽度也改为可拖拽（draft 走本地 state，松手才落盘，避免拖拽中每帧写 localStorage）。
   */
  const leftCollapsed = editor.leftCollapsed;
  const rightCollapsed = editor.rightCollapsed;
  const setLeftCollapsed = (v: boolean | ((p: boolean) => boolean)) =>
    updateEditor({ leftCollapsed: typeof v === 'function' ? v(editor.leftCollapsed) : v });
  const setRightCollapsed = (v: boolean | ((p: boolean) => boolean)) =>
    updateEditor({ rightCollapsed: typeof v === 'function' ? v(editor.rightCollapsed) : v });
  /**
   * 窄屏自动折叠：主体宽度 < 1080px 时默认只留 18px 栏轨，把画布还给 3D。
   * 与持久化偏好分开：用户手动展开只在本次窄屏会话生效，不会篡改宽屏下的偏好。
   */
  const leftCollapsedEffective = narrowLayout ? !narrowPanels.left : leftCollapsed;
  const rightCollapsedEffective = narrowLayout ? !narrowPanels.right : rightCollapsed;
  const toggleLeftPanel = () => {
    if (narrowLayout) setNarrowPanels((p) => ({ ...p, left: !p.left }));
    else setLeftCollapsed((v) => !v);
  };
  const toggleRightPanel = () => {
    if (narrowLayout) setNarrowPanels((p) => ({ ...p, right: !p.right }));
    else setRightCollapsed((v) => !v);
  };
  /** 拖拽中的宽度草稿（null = 未拖拽，用持久化宽度） */
  const [dragW, setDragW] = useState<{ side: 'left' | 'right'; w: number } | null>(null);
  const leftW = dragW?.side === 'left' ? dragW.w : editor.leftWidth;
  const rightW = dragW?.side === 'right' ? dragW.w : editor.rightWidth;

  /** 开始拖拽面板边缘：走 window 级 mousemove/mouseup（鼠标移出面板也不丢） */
  const startResize = useCallback((side: 'left' | 'right') => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const aside = (e.currentTarget as HTMLElement).closest('.sc-col') as HTMLElement | null;
    if (!aside) return;
    const rect = aside.getBoundingClientRect();
    const min = side === 'left' ? PANEL_W_MIN.left : PANEL_W_MIN.right;
    const max = side === 'left' ? PANEL_W_MAX.left : PANEL_W_MAX.right;
    const onMove = (ev: MouseEvent) => {
      const raw = side === 'left' ? ev.clientX - rect.left : rect.right - ev.clientX;
      setDragW({ side, w: Math.round(Math.min(max, Math.max(min, raw))) });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('is-resizing-panel');
      setDragW((cur) => {
        if (cur) updateEditor(cur.side === 'left' ? { leftWidth: cur.w } : { rightWidth: cur.w });  // 松手一次性落盘
        return null;
      });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    document.body.classList.add('is-resizing-panel');
  }, [editor.leftWidth, editor.rightWidth, updateEditor]);
  const [picker, setPicker] = useState<{ open: boolean; kind: 'room' | 'model' }>({
    open: false,
    kind: 'model',
  });
  const [manifestOpen, setManifestOpen] = useState(false);
  /** ★ 新建画板弹层（画板标签栏 ＋ 打开） */
  const [createCanvasOpen, setCreateCanvasOpen] = useState(false);
  const [manifestLoading, setManifestLoading] = useState(false);
  const [serverManifest, setServerManifest] = useState<Record<string, unknown> | null>(null);
  const [publishing, setPublishing] = useState(false);
  /**
   * ★ 草稿落点（2026-09-16 用户实测「坐标乱跑」的根解）：
   * 用户在「落点」模式下点画布 → 记一个世界坐标；随后「添加商品」选模型即落在此处。
   * null=未指定（此时 handlePick 回退旧行为 computePlacement，零破坏）。
   */
  const [pendingDrop, setPendingDrop] = useState<[number, number, number] | null>(null);
  /** 清除草稿落点（稳定引用：SceneCanvas 的 Esc 键位与提示条按钮共用，避免监听反复重挂） */
  const clearDrop = useCallback(() => setPendingDrop(null), []);

  /**
   * 选中面板：用 clearSelection 清实例/底模（不递增 selectSeq），
   * 因此不会触发 `useEffect([selectSeq])` 把刚设的 panel 选中清空。
   */
  /**
   * ★ 新建内容卡片（M2）：落在**当前相机前方 5m**，建完立刻选中。
   *   为什么不放世界原点：一台设备在 34m 外时，原点处的卡既看不见也点不到，
   *   用户会以为"点了添加没反应"。跟着相机走才有"刚建的东西就在眼前"的确定感。
   */
  const addCardAt = useCallback((kind: SceneCardKind) => {
    /**
     * ★ 选中设备时**自动挂到该设备**（2026-11-08）：
     *   这是「标注数据信息」的主路径 —— 点设备 → 加卡 → 卡从此跟着设备走。
     *   此前一律 scene 级（instanceId=null），移动设备后卡片留在原地，用户会认为「标注丢了」，
     *   而且整条链路里没有任何入口能把卡片改挂到设备上（只能靠数值框盲填世界坐标）。
     */
    const attached = selectedId && selectedId !== ROOM_SELECTION_ID
      ? doc.instances.find((it) => it.instanceId === selectedId) ?? null
      : null;
    const cam = viewerRef.current?.getCamera() as THREE.PerspectiveCamera | null;
    let anchor: [number, number, number] = [0, 1.6, -4];
    if (attached) {
      // 局部坐标（内容空间、米）：贴在设备顶部上方 —— 枢轴在底面中心，故 y = 模型高 + 余量
      const topM = (attached.fit?.modelHeightM ?? 1.5) + 0.35;
      anchor = [0, Number(topM.toFixed(2)), 0];
    } else if (cam) {
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
      anchor = [
        Number((cam.position.x + dir.x * 5).toFixed(2)),
        Number((cam.position.y + dir.y * 5).toFixed(2)),
        Number((cam.position.z + dir.z * 5).toFixed(2)),
      ];
    }
    const card: SceneCard = {
      id: createCardId(),
      kind,
      title: CARD_NEW_TITLE[kind],
      instanceId: attached ? attached.instanceId : null,
      anchor,
      sizePx: CARD_DEFAULT_SIZE[kind],
      priority: 50,
      placement: 'billboard',
      occlusion: 'dim',
      binding: { datasourceId: '', fields: [], refreshMs: 5000 },
    };
    addCard(card);
    setSelectedCardId(card.id);
    clearSelection();
  }, [addCard, clearSelection, doc.instances, selectedId]);

  const deleteCard = useCallback((cardId: string) => {
    removeCard(cardId);
    setSelectedCardId((cur) => (cur === cardId ? null : cur));
  }, [removeCard]);

  const locateCard = useCallback((cardId: string) => {
    const card = cardsOf(doc.data).find((c) => c.id === cardId);
    if (!card) return;
    setSelectedCardId(cardId);
    const [x, y, z] = cardWorldAnchor(card, doc.instances);
    gotoCameraPoseRef.current?.([x + 2.2, y + 0.8, z + 2.2], [x, y, z]);
  }, [doc.data, doc.instances]);

  const selectPanel = useCallback((panelId: string) => {
    setSelectedPanelId(panelId);
    clearSelection();
  }, [clearSelection]);

  /**
   * 定位面板：先选中 → 再沿面板正面法线平滑飞到跟前。
   * 体检「定位面板」与左栏对象清单共用，不再让用户凭肉眼在 12 块面板里找。
   */
  const locatePanel = useCallback((panelId: string) => {
    const panel = doc.panels?.find((p) => p.id === panelId);
    if (!panel) return;
    selectPanel(panelId);
    const [x, y, z] = panelWorldAnchor(panel, doc.instances);
    const [nx, , nz] = panelNormalOfYaw(panel.rotationY ?? 0);
    const len = Math.hypot(nx, nz) || 1;
    const dist = Math.max(1.8, (panel.size?.w ?? 2) * 1.2);
    const ok = gotoCameraPoseRef.current?.(
      [x + (nx / len) * dist, y + 0.2, z + (nz / len) * dist],
      [x, y, z],
    );
    if (!ok) message.info(tf('面板已选中，可在画布中查看或使用「对准」'));
  }, [doc.instances, doc.panels, selectPanel]);

  const deletePanel = useCallback((panelId: string) => {
    removePanel(panelId);
    if (selectedPanelId === panelId) setSelectedPanelId(null);
  }, [removePanel, selectedPanelId]);

  /**
   * 底模锁定/解锁：解锁时立刻选中底模并挂 Gizmo，且用 'canvas' 来源避免左栏选择触发
   * “飞回默认机位”打断当前视角；锁定后 Gizmo 立即卸载，防误拖漂移。
   */
  const toggleRoomLock = useCallback(() => {
    const unlocked = !editor.roomAsWorldAnchor;
    updateEditor({ roomAsWorldAnchor: unlocked });
    if (!unlocked) {
      select(ROOM_SELECTION_ID, 'canvas');
      message.info(tf('底模已解锁：可拖动/旋转/缩放调整；完成后建议重新锁定为世界基准'));
    } else {
      message.success(tf('底模已锁定为世界基准'));
    }
  }, [editor.roomAsWorldAnchor, select, updateEditor]);

  // ★ 落点草稿跨工具保留（2026-10-27）：
  //   右键快捷落点 / 落点工具落点 都持续保留，直到被「添加商品」消费（addInstance 后 setPendingDrop(null)，见下方）
  //   或用户主动清除（Esc / 清除落点按钮 / 画布提示条「清除落点」）。
  //   原「切到非落点工具即清草稿」逻辑已移除——右键快捷落点本身就在非落点工具下工作，
  //   旧逻辑会立即清掉右键刚设的落点（表现「一闪就退」），与「右键代替落点工具」的新交互冲突。
  //   （历史实现见 git：S1-12 切工具清草稿）

  /**
   * ★ 切换画板/场景时丢弃草稿落点：落点是**当前空间的世界坐标**，带到另一个场景必然错位，
   *   若不清会「在 A 场景点了落点、切到 B 场景添加商品 → 商品飘到 B 场景的错误位置」。
   */
  useEffect(() => {
    setPendingDrop(null);
  }, [sceneId]);

  /**
   * ★ 实例模型引用自愈（每次会话对每个场景跑一次）：
   * 文档载入后按 modelId 与模型库最新资产对账——URL/流式标记/格式/资产级朝向校正
   * 自动跟进资产侧修正（如 PLY 转流式、加倒立校正），修复「资产改了、实例没跟上」
   * 导致的画布不显示/姿态不对。silent 对账不进撤销栈；异步不阻塞编辑。
   */
  const syncedSceneRef = useRef<string | null>(null);
  useEffect(() => {
    if (loading || !sceneId || syncedSceneRef.current === sceneId) return;
    syncedSceneRef.current = sceneId;
    let cancelled = false;
    fetchModels({ pageSize: 200 })
      .then((assets) => {
        if (cancelled) return;
        const fixed = syncModelRefs(assets);
        if (fixed > 0) {
          console.info(`[scene-composer] 模型引用自愈：${fixed} 个实例已同步资产最新引用（自动保存将跟进）`);
        }
      })
      .catch((e) => console.warn('[scene-composer] 模型引用对账失败（不影响编辑）', e));
    return () => {
      cancelled = true;
    };
  }, [loading, sceneId, syncModelRefs]);

  /**
   * 发布：先 flush 再体检式发布（由 useSceneSession.publish 保证「服务端版本 = 前端最新态」）。
   * 失败必须**留在本页**并列出阻断项，不得打开预览（规范 §3.1「发布失败不得打开预览」）。
   *
   * ★ S2.7 发布体检前移：点击即先跑 `publishGate`（与服务端 validate_for_publish 同口径）——
   *   有阻断项就地拦下并引导修复，不再"打了请求才拿到 400"；只有前端独有风险项时二次确认。
   */
  const handlePublish = () => {
    if (!sceneId) {
      message.info(tf('当前是本地草稿（未连接服务端），无法发布'));
      return;
    }
    // 判据由 checkSceneHealth 单一真源给出；publishGate 只做「服务端口径 / 前端额外风险」分流
    const gate = publishGate(checkSceneHealth(doc, libraryModelIds));
    if (gate.blocking.length) {
      select(null);   // 顺手取消选中：右栏回到「场景体检」清单，可逐条「去修复」直达设置
      Modal.error({
        title: tf('发布前检查未通过'),
        width: 520,
        content: (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <ul style={{ paddingInlineStart: 18, margin: 0 }}>
              {gate.blocking.map((p) => <li key={p}>{p}</li>)}
            </ul>
            <span style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>
              已切到右栏「场景体检」——每条都能一键跳到对应设置。
            </span>
          </div>
        ),
        okText: tf('知道了'),
      });
      return;
    }
    const risky = gate.risks.length > 0;
    // ★ 语音导览预热（P1 两段式第 1 段）：趁用户看确认弹窗这几秒，后台异步合成 MP3。
    //   fire-and-forget（不 await、不弹错）—— 发布时 publish 只做缓存命中检查，
    //   未命中则该条不出 audioUrl（前台不显示 🔊），**发布本身照常成功**。
    void warmAudioGuide(sceneId);
    Modal.confirm({
      title: risky ? '存在风险项，仍要发布？' : '发布到前台展厅？',
      width: risky ? 520 : 416,
      content: risky ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <ul style={{ paddingInlineStart: 18, margin: 0 }}>
            {gate.risks.map((p) => <li key={p}>{p}</li>)}
          </ul>
          <span style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>
            这类问题服务端不拦截，但前台访客可能看到缺件或加载失败。
          </span>
        </div>
      ) : '将生成发布快照，前台 /showroom 立即读取本次配置。',
      okText: risky ? '仍要发布' : '发布',
      cancelText: risky ? '先去修复' : '取消',
      onOk: async () => {
        setPublishing(true);
        try {
          const res = await publish();
          if (res.ok) {
            // ★ 发布令牌闭环（S2.6）：后端每次发布都会**轮换** publish_token，必须随链接分发给观众；
            //   否则受保护的场景在展厅取数 403 → 面板永远只能显示演示帧（P1 令牌链路在此收口）。
            const token = res.publishToken ?? '';
            try {
              if (token) sessionStorage.setItem(`showroom:pt:${sceneId}`, token);  // 预览/复查复用（见 readPublishedToken）
            } catch {
              /* 隐私模式可能禁用存储：不影响发布本身 */
            }
            const shareUrl =
              `${window.location.origin}/showroom?scene=${encodeURIComponent(sceneId)}` +
              (token ? `&pt=${encodeURIComponent(token)}` : '');
            const copyShareUrl = () => {
              if (!navigator.clipboard) {
                message.warning(tf('当前环境不支持自动复制，请手动选中链接复制'));
                return;
              }
              void navigator.clipboard.writeText(shareUrl).then(
                () => message.success(tf('展厅链接已复制')),
                () => message.warning(tf('复制失败，请手动选中链接复制')),
              );
            };
            Modal.success({
              title: tf('发布成功'),
              width: 520,
              content: (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <span>前台已可访问（编号 {res.hotspotCount ?? 0} 处）。</span>
                  {token ? (
                    <>
                      <span style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>
                        展厅链接（含匿名取数令牌，可直接分发给观众；每次发布会刷新令牌，旧链接随即失效）
                      </span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <Input readOnly value={shareUrl} onFocus={(e) => e.currentTarget.select()} />
                        <Button icon={<CopyOutlined />} onClick={copyShareUrl}>
                          复制
                        </Button>
                      </div>
                    </>
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>
                      本场景未启用取数令牌（灰度兼容），展厅链接无需携带令牌。
                    </span>
                  )}
                </div>
              ),
              okText: tf('查看前台'),
              cancelText: tf('留在编辑器'),
              onOk: () => window.open(shareUrl, '_blank'),
            });
          } else {
            Modal.warning({
              title: tf('发布未通过体检'),
              width: 480,
              content: res.problems?.length ? (
                <ul style={{ paddingInlineStart: 18, margin: 0 }}>
                  {res.problems.map((p) => <li key={p}>{p}</li>)}
                </ul>
              ) : res.message,
            });
          }
        } finally {
          setPublishing(false);
        }
      },
    });
  };

  const handlePick = (model: ModelRef) => {
    if (picker.kind === 'room') {
      // ★ 采纳「模型自带镜头」作为场景默认机位（2026-09-14）：
      //   模型库的 camera_params 是模型作者保存的**最佳机位**，是取景的单一真源。
      //   不采纳则回退引擎自动取景，实测会把镜头怼进点云内部（郴州别墅：中栏糊成一团）。
      //   解析走 utils/cameraParams（该列有 4 种形状，禁止在此自行 JSON.parse）。
      const inheritedCamera = cameraPoseFromModel(model);
      setRoom({
        model,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: inheritedCamera,
        description: '',
      });
      message.success(
        inheritedCamera
          ? `空间底模已设为「${model.name}」，并继承模型自带机位`
          : `空间底模已设为「${model.name}」（该模型未保存机位，请用右栏「记录机位」补一个）`,
      );
    } else {
      // ★ 落点优先：用户已点选落点 → 直接落在该世界坐标（点桌面站桌面、点地面站地面），
      //   不再用 computePlacement 跑到相机前方地面（即「坐标乱跑」的根源）。
      //   未指定落点时回退旧行为，保障「直接点添加商品」流程不变。
      if (pendingDrop) {
        const [dx, dyRaw, dz] = pendingDrop;
        // ★ 落到（表面/地面）由工具栏「落点选项栏」决定（editor 偏好单一真源）：
        //   表面 = 点击处表面高度；地面 = 强制世界地面 y=0。
        const dy = editor.landingMode === 'ground' ? 0 : dyRaw;
        const transform: InstanceTransform = {
          position: [Number(dx.toFixed(3)), Number(dy.toFixed(3)), Number(dz.toFixed(3))],
          rotation: [0, 0, 0],
          scale: 1,
        };
        // groundY = 点击处的表面高度：模型加载后自动贴到该面（而非世界地面 y=0）
        const inst = createInstance(model, model.name, transform, { groundY: Number(dy.toFixed(3)) });
        addInstance(inst);
        setPendingDrop(null);
        // ★ 落完回到选择（editor 偏好）：false = 留在落点模式，方便连续落多个
        if (editor.returnAfterDrop) setTool('select');
        message.success(tf('已落到你点击的位置（已记录落点高度，模型会自动站在该面上）'));
        return;
      }
      // 旧行为（未指定落点）：相机感知落位到视野前方地面、错开不重叠
      const transform = computePlacement(viewerRef.current, doc.instances.length);
      const inst = createInstance(model, model.name, transform);
      addInstance(inst);
      message.success(`已添加实例「${model.name}」并落在视野前方；右侧调摆放、中栏落编号`);
      if (editor.returnAfterDrop) setTool('select');
    }
  };

  /**
   * ★ 截取场景封面（⚙️ 设置快捷入口）：干净截图 → 压缩 → 上传管线（URL 引用，非 base64）
   *   → 落 doc.coverUrl。与左栏「空间 → 场景封面」同一能力（设置里是快捷入口，不重复实现逻辑）。
   */
  const handleCaptureCover = async () => {
    const raw = captureRef.current?.();
    if (!raw) {
      message.error(tf('截图失败，请重试'));
      return;
    }
    try {
      const dataUrl = await compressDataUrl(raw, 1280, 0.85);
      const url = await uploadNoteImage(dataUrlToFile(dataUrl, `scene-cover-${doc.id}`));
      commit((d) => ({ ...d, coverUrl: url }));
      message.success(tf('封面已截取，将随自动保存落库'));
    } catch (e: any) {
      message.error(e?.message || '封面上传失败');
    }
  };

  /** 拉服务端权威清单（含预计算的 worldAnchor 与 stats） */
  const openManifest = async () => {
    setManifestOpen(true);
    if (!sceneId) {
      setServerManifest(null);
      return;
    }
    setManifestLoading(true);
    try {
      setServerManifest(await sceneApi.fetchLiveManifest(sceneId));
    } catch (err: any) {
      message.error(`清单拉取失败：${err?.message || '未知错误'}`);
    } finally {
      setManifestLoading(false);
    }
  };

  const manifestData = (serverManifest?.data ?? null) as Record<string, any> | null;

  return (
    <div className={`sc-root${narrowLayout ? ' sc-root--narrow' : ''}`}>
      {/* ★ 单行紧凑工具栏 + 上下文选项栏（v1.2：主栏 8 组，工具参数下沉选项栏） */}
      <CanvasToolbar
        tool={tool}
        onToolChange={setTool}
        viewerRef={viewerRef}
        transformMode={transformMode}
        onTransformModeChange={setTransformMode}
        onOpenManifest={() => void openManifest()}
        onCreateCanvas={() => setCreateCanvasOpen(true)}
        topView={topView}
        onToggleTopView={() => setTopView((v) => !v)}
        waypointCount={doc.cruise.waypoints?.length ?? 0}
        selectedWaypointId={selectedWaypointId}
        onSelectedWaypointIdChange={setSelectedWaypointId}
        editor={editor}
        onEditorChange={updateEditor}
        overlayPanelMode={doc.data?.overlay?.panelMode ?? 'surface'}
        onOverlayPanelModeChange={(m) => setOverlay({ panelMode: m })}
        overlayDeclutter={doc.data?.overlay?.declutter !== false}
        onOverlayDeclutterChange={(v) => setOverlay({ declutter: v })}
        optionsOpen={optionsOpen}
        onToggleOptions={() => setOptionsOpen((v) => !v)}
        viewPresetRef={viewPresetRef}
        gotoCameraPoseRef={gotoCameraPoseRef}
        exitFlyRef={exitFlyRef}
        pendingDropPoint={pendingDrop}
        onClearPlacement={clearDrop}
        onCaptureCover={() => void handleCaptureCover()}
        onPreview={() => {
          // ★ 预览必须"所编即所见"：把**当前文档（含未保存的编辑）**交接给前台，
          //   否则草稿永远读不到（公开清单只服务已发布场景），用户看到的预览就与编辑脱节。
          try {
            sessionStorage.setItem('showroom:preview-doc', JSON.stringify({ doc, at: Date.now() }));
          } catch (e) {
            console.warn('[scene-composer] 预览草稿写入失败（可能超出存储配额）', e);
          }
          const id = sceneId ?? '';
          // ★ 预览同样带令牌（S2.6）：场景一旦发布并启用令牌，预览取数也受保护——
          //   不带令牌会让运营在预览里看到「面板取数失败」，误判成发布出了问题。
          const pt = id ? readPublishedToken(id) : '';
          const url = `/showroom?preview=1${id ? `&scene=${id}` : ''}${pt ? `&pt=${encodeURIComponent(pt)}` : ''}`;
          window.open(url, '_blank');
        }}
        publishing={publishing}
        onPublish={handlePublish}
      />

      {/* ★ 保存异常才打扰用户（error/offline）；版本冲突走顶部 5 秒通知，不占布局高度 */}
      {(saveState === 'error' || saveState === 'offline') && (
        <div className="sc-savebar">
          <Tag color={saveState === 'offline' ? 'orange' : saveState === 'error' ? 'error' : 'gold'} style={{ marginInlineEnd: 8 }}>
            {saveState === 'offline' ? '本地暂存（后端不可达）' : saveState === 'error' ? '保存失败' : '有未同步的改动'}
          </Tag>
          <span className="sc-savebar__msg">{saveMessage || ''}</span>
          <Button size="small" type="link" onClick={() => void saveNow()}>
            立即保存
          </Button>
        </div>
      )}

      {notice && (
        <Alert
          type="warning"
          showIcon
          banner
          closable
          style={{ borderRadius: 0, fontSize: 12 }}
          message={notice}
          onClose={() => setNotice(null)}
        />
      )}

      <Spin spinning={loading} tip="正在载入场景…" wrapperClassName="sc-spinwrap">
        <div className="sc-body" ref={bodyRef}>
          {/* ★ 载入骨架屏（2026-11-07 M6）：原来只有居中 Spin，看不出"在加载什么" */}
          {loading && (
            <div className="sc-skeleton" role="status" aria-label={tf('正在载入场景')}>
              <div className="sc-skeleton__col sc-skeleton__col--left">
                <div className="sc-skeleton__bar" style={{ height: 64 }} />
                <div className="sc-skeleton__bar" style={{ height: 120 }} />
                <div className="sc-skeleton__bar sc-skeleton__bar--tall" />
              </div>
              <div className="sc-skeleton__col sc-skeleton__col--mid">
                <div className="sc-skeleton__bar sc-skeleton__bar--tall" />
              </div>
              <div className="sc-skeleton__col sc-skeleton__col--right">
                <div className="sc-skeleton__bar" style={{ height: 120 }} />
                <div className="sc-skeleton__bar sc-skeleton__bar--tall" />
              </div>
            </div>
          )}
          <aside
            className={`sc-col sc-col--left${leftCollapsedEffective ? ' is-collapsed' : ''}`}
            style={leftCollapsedEffective ? undefined : { flexBasis: leftW, width: leftW }}
          >
            <div className="sc-col__body">
              <InstanceList
                onOpenRoomPicker={() => setPicker({ open: true, kind: 'room' })}
                onOpenModelPicker={() => setPicker({ open: true, kind: 'model' })}
                hasPendingDrop={pendingDrop !== null}
                roomLocked={editor.roomAsWorldAnchor}
                onToggleRoomLock={toggleRoomLock}
                cards={cardsOf(doc.data)}
                selectedCardId={selectedCardId}
                onSelectCard={setSelectedCardId}
                onAddCard={addCardAt}
                onDeleteCard={deleteCard}
                selectedPanelId={selectedPanelId}
                onSelectPanel={selectPanel}
                onLocatePanel={locatePanel}
                onDeletePanel={deletePanel}
                selectedWaypointId={selectedWaypointId}
                onSelectWaypoint={setSelectedWaypointId}
              />
            </div>
            <button
              type="button"
              className="sc-col__tab"
              title={leftCollapsedEffective ? '展开空间面板' : '收起空间面板（画布加宽）'}
              aria-label={leftCollapsedEffective ? '展开空间和对象面板' : '收起空间和对象面板'}
              onClick={toggleLeftPanel}
            >
              {leftCollapsedEffective ? <RightOutlined /> : <LeftOutlined />}
            </button>
            {!leftCollapsedEffective && (
              <div
                className="sc-col__resizer sc-col__resizer--l"
                title={tf('拖动调整宽度（双击恢复默认）')}
                onMouseDown={startResize('left')}
                onDoubleClick={() => updateEditor({ leftWidth: 250 })}
              />
            )}
          </aside>

          <main className="sc-col sc-col--center">
            {canvasSuspended ? (
              <div className="sc-canvas-suspended">
                <CloudDownloadOutlined style={{ fontSize: 30, color: '#8c8c8c' }} />
                <div className="sc-canvas-suspended__title">已释放 3D 内存（页面在后台）</div>
                <div className="sc-canvas-suspended__hint">
                  整场高斯底模约占 1.2GB 内存，后台挂着会拖垮整台机器并触发「页面崩溃」。
                  切回本页会自动重新加载场景，也可以点下面按钮立即恢复。
                </div>
                <button type="button" className="sc-canvas-suspended__btn" onClick={() => setCanvasSuspended(false)}>
                  立即恢复
                </button>
              </div>
            ) : (
            <SceneCanvas
              tool={tool}
              onToolChange={setTool}
              viewerRef={viewerRef}
              transformMode={transformMode}
              onTransformModeChange={setTransformMode}
              captureRef={captureRef}
              topView={topView}
              onTopViewChange={setTopView}
              previewPathRef={previewPathRef}
              pendingDropPoint={pendingDrop}
              onPickPlacement={setPendingDrop}
              onClearPlacement={clearDrop}
              editor={editor}
              onEditorChange={updateEditor}
              selectedWaypointId={selectedWaypointId}
              onSelectedWaypointIdChange={setSelectedWaypointId}
              selectedPanelId={selectedPanelId}
              onSelectedPanelIdChange={setSelectedPanelId}
              onSelectedCardIdChange={setSelectedCardId}
              viewPresetRef={viewPresetRef}
              gotoCameraPoseRef={gotoCameraPoseRef}
              motionPreviewRef={motionPreviewRef}
            />
            )}
          </main>

          <aside
            className={`sc-col sc-col--right${rightCollapsedEffective ? ' is-collapsed' : ''}`}
            style={rightCollapsedEffective ? undefined : { flexBasis: rightW, width: rightW }}
          >
            <button
              type="button"
              className="sc-col__tab"
              title={rightCollapsedEffective ? '展开属性面板' : '收起属性面板（画布加宽）'}
              aria-label={rightCollapsedEffective ? '展开属性检查器' : '收起属性检查器'}
              onClick={toggleRightPanel}
            >
              {rightCollapsedEffective ? <LeftOutlined /> : <RightOutlined />}
            </button>
            {!rightCollapsedEffective && (
              <div
                className="sc-col__resizer sc-col__resizer--r"
                title={tf('拖动调整宽度（双击恢复默认）')}
                onMouseDown={startResize('right')}
                onDoubleClick={() => updateEditor({ rightWidth: 280 })}
              />
            )}
            <div className="sc-col__body">
              <InspectorPanel
                onToolChange={setTool}
                viewerRef={viewerRef}
                onOpenRoomPicker={() => setPicker({ open: true, kind: 'room' })}
                captureRef={captureRef}
                previewPathRef={previewPathRef}
                gotoCameraPoseRef={gotoCameraPoseRef}
                selectedWaypointId={selectedWaypointId}
                onSelectedWaypointIdChange={setSelectedWaypointId}
                selectedPanelId={selectedPanelId}
                onLocatePanel={locatePanel}
                selectedCardId={selectedCardId}
                onPatchCard={(id, patch) => updateCard(id, patch)}
                onDeleteCard={deleteCard}
                onLocateCard={locateCard}
                sensLevel={editor.sensLevel}
                onSensLevelChange={(v) => updateEditor({ sensLevel: v })}
                onPreviewMotion={(instanceId) => motionPreviewRef.current?.(instanceId)}
              />
            </div>
          </aside>
        </div>
      </Spin>

      <ModelPickerDrawer
        open={picker.open}
        title={picker.kind === 'room' ? '选择空间底模' : '选择商品模型'}
        spaceOnly={picker.kind === 'room'}
        onClose={() => setPicker({ open: false, kind: picker.kind })}
        onPick={handlePick}
      />

      {/* ★ 新建画板（名称 + 底模两条路径；创建后自动入槽位并激活） */}
      <CreateCanvasModal open={createCanvasOpen} onClose={() => setCreateCanvasOpen(false)} />

      <Modal
        title={tf('SceneManifest v3（服务端派生 · 前台三栏界面读它渲染）')}
        open={manifestOpen}
        onCancel={() => setManifestOpen(false)}
        footer={[
          <Button
            key="copy"
            disabled={!manifestData}
            onClick={() => {
              navigator.clipboard?.writeText(JSON.stringify(manifestData, null, 2));
              message.success(tf('已复制到剪贴板'));
            }}
          >
            复制 JSON
          </Button>,
          <Button key="close" type="primary" onClick={() => setManifestOpen(false)}>
            关闭
          </Button>,
        ]}
        width={780}
      >
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
          这份 JSON 就是前台展厅渲染所需的全部输入（空间底模、实例摆放、编号热点、子标注、运营信息）。
          热点同时给出 <Typography.Text code>anchor</Typography.Text>（实例局部坐标·仲裁真源）与{' '}
          <Typography.Text code>worldAnchor</Typography.Text>（服务端预计算的世界坐标·便捷值）。
        </Typography.Paragraph>
        {!sceneId ? (
          <Alert
            type="info"
            showIcon
            message="当前为本地草稿模式（未连接服务端）"
            description={tf('SceneManifest 由服务端派生以保持单一真源，本地草稿暂无清单。后端恢复后重新载入即可查看。')}
          />
        ) : (
          <Spin spinning={manifestLoading}>
            <pre className="sc-manifest">
              {manifestData ? JSON.stringify(manifestData, null, 2) : '加载中…'}
            </pre>
          </Spin>
        )}
      </Modal>
    </div>
  );
}
