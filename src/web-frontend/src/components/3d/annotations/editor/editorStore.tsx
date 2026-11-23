/**
 * editorStore - 标注编辑器状态层（D3 · Zustand 切片重构）
 *
 * ★ 设计：
 *   - 全部状态 + actions 收敛到单一 Zustand store（按功能分组：models/annotations/tools/undo/
 *     save/viewer/pick/draw/background），类型安全、可切片、可实例隔离。
 *   - Provider 仅「编排副作用」（viewer:ready / pick / 引擎同步 / 加载 / 快捷键）通过 store.subscribe
 *     挂载，自身绝不订阅 store state → 不会因标注变化触发整树重渲染。
 *   - 消费层两种用法：
 *       useAnnotationEditor()  —— 门面（向后兼容，过渡用，返回整个 store）
 *       useEditorStore(s => s.x) —— 细粒度 selector（D3-3 目标：真正消除全树重渲染）
 *
 * @date 2026-08-24（D3 · 状态层切片）
 */
import React, { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import type { GalleryModelItem } from '../../../../pages/Gallery/gallery.api';
import { fetchPublicModels } from '../../../../pages/Gallery/gallery.api';
import { fetchAnnotations, saveAnnotations, getAnnotationsMeta } from '../api/annotation.api';
import { buildApiUrl } from '../../../../utils/apiConfig';
import { useTranslation } from '../../../../i18n';
import type { AnnotationModalData } from '../AnnotationEditModal';
import {
  DEFAULT_BACKGROUND, DEFAULT_DECORATION, DEFAULT_TOOL_DEFAULTS,
  type BackgroundSettings, type DecorationSettings, type ExtendedAnnotation,
  type ToolDefaults, type ToolType, type EditorTheme, type ModelGeo,
} from './editorTypes';
import { COLOR_PRESETS } from './toolConfig';
// ★ Phase 1：Schema 统一——创建/绘制/快捷键全部改由标注类型 Schema 驱动（插件化钥匙）
import {
  getAnnotationType, getAnnotationFlow, annotationDefaultTitle, anchorFor,
  resolveTypeDefaults, buildToolShortcutMap,
} from '../annotationTypeSchema';
import { useToast } from './ToastProvider';
import { type ViewerInMsg, isViewerOutMsg } from './viewerProtocol';
import type { AnnotationViewerHandle } from '../types/ModelAnnotationTypes';
import { logAction } from '../../../../utils/actionLogger';

// ---------- 本地草稿兜底（保存失败/未同步时 localStorage 持久化，刷新不丢） ----------
const DRAFT_PREFIX = 'web3d-ann-draft:';
const draftKeyOf = (modelId: string) => `${DRAFT_PREFIX}${modelId}`;
/** 写入草稿（全量快照；配额满等异常静默） */
function saveDraft(modelId: string, annotations: any[]): void {
  try {
    localStorage.setItem(draftKeyOf(modelId), JSON.stringify(annotations));
  } catch { /* 配额满/隐私模式静默 */ }
}
/** 读取草稿；无则返回 null */
function loadDraft(modelId: string): any[] | null {
  try {
    const raw = localStorage.getItem(draftKeyOf(modelId));
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
/** 清除草稿（成功同步后调用） */
function clearDraft(modelId: string): void {
  try { localStorage.removeItem(draftKeyOf(modelId)); } catch { /* ignore */ }
}

/* ==================== 撤销合并（属性级修改） ====================
 * 问题：属性面板/输入框每敲一个字符都会调用一次 updateAnnotation，
 *       若每次都 pushUndo，撤销栈会被单字符噪声刷爆（用户按一次 Ctrl+Z 只回退一个字符）。
 * 方案：以「标注 id + 字段键」为合并键，在 UNDO_COALESCE_MS 时间窗内的连续修改只压一条 undo，
 *       快照取窗口内第一次修改前的 annotations —— 正好是用户期望的"回退到我开始编辑之前"。
 */
const UNDO_COALESCE_MS = 700;
let undoCoalesce: { key: string; at: number } | null = null;
const resetUndoCoalesce = () => { undoCoalesce = null; };

/** 门面契约（与旧 AnnotationEditorContextValue 对齐；消费点零改动） */
export interface AnnotationEditorContextValue {
  isZh: boolean;
  models: GalleryModelItem[];
  loading: boolean;
  error: string | null;
  currentModel: GalleryModelItem | null;
  refreshKey: number;
  loadModels: () => Promise<void>;
  setCurrentModel: (m: GalleryModelItem | null) => void;
  annotations: ExtendedAnnotation[];
  selectedIds: Set<string>;
  setSelectedIds: (ids: Set<string>) => void;
  hoveredId: string | null;
  setHoveredId: (id: string | null) => void;
  editing: boolean;
  setEditing: (b: boolean) => void;
  activeTool: ToolType;
  setActiveTool: (t: ToolType) => void;
  toolDefaults: ToolDefaults;
  setToolDefaults: (updater: (prev: ToolDefaults) => ToolDefaults) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  saving: boolean;
  saveBanner: string;
  /** ★ 是否已完全同步到后端（false=有未同步修改，beforeunload 时写草稿兜底） */
  savedFully: boolean;
  /** ★ 标注读取失败=状态未知：置位后拒绝整表保存，避免用空表覆盖远端 */
  _annLoadFailed: boolean;
  /** ★ P0-7 乐观锁：当前模型标注版本基线（模型 updated_at，ISO8601）；保存时原样回传 */
  modelVersion: string | null;
  /** ★ P0-7 并发冲突态：非 null 时表示上次保存被 409 拒绝，需用户决策 */
  saveConflict: { message: string; serverVersion?: string } | null;
  save: (opts?: { silent?: boolean; force?: boolean }) => Promise<void>;
  /** ★ P0-7：冲突后"以服务端为准"——重新载入标注并刷新 CAS 基线 */
  resolveConflictReload: () => Promise<void>;
  /** ★ P0-7：冲突后"以我的为准"——不带版本强制覆盖保存 */
  forceSave: () => Promise<void>;
  exportJSON: () => void;
  importJSON: (json: string) => void;
  editable: boolean;
  pendingPick: [number, number, number] | null;
  /** ★ E2：pendingPick 对应的表面法线（模型局部坐标），创建标注时写入 annotation.normal */
  pendingNormal: [number, number, number] | null;
  /** ★ 重锚：非空时表示正在为该标注拾取新表面位置（高级"贴附表面"功能） */
  rePosingId: string | null;
  startRePose: (annId: string) => void;
  cancelRePose: () => void;
  editModalOpen: boolean;
  editModalMode: 'create' | 'edit';
  editModalInit: Partial<AnnotationModalData>;
  startPick: () => void;
  openEditModal: (ann: ExtendedAnnotation) => void;
  confirmModal: (data: AnnotationModalData) => void;
  cancelModal: () => void;
  drawMode: ToolType | null;
  drawHint: string;
  startDraw: (tool: ToolType) => void;
  completeDraw: () => void;
  cancelDraw: () => void;
  focusAnnotation: (ann: ExtendedAnnotation) => void;
  deleteAnnotation: (id: string) => void;
  deleteSelected: () => void;
  duplicateSelected: () => void;
  updateAnnotation: (id: string, patch: Partial<ExtendedAnnotation>) => void;
  /**
   * ★ 属性级修改（带 undo）：面板/输入框类修改走这里，否则 Ctrl+Z 无法回退。
   *   内置「时间窗合并」：同一标注 + 同一字段在 UNDO_COALESCE_MS 内的连续修改只压一条 undo，
   *   避免用户每敲一个字符就产生一条撤销记录。
   * @param coalesceKey 合并键（默认用 patch 的字段名拼接；连续输入建议显式传稳定的 key）
   */
  updateAnnotationUndo: (id: string, patch: Partial<ExtendedAnnotation>, coalesceKey?: string) => void;
  /** ★ 批量属性修改（多选场景）：整体只压一条 undo，避免 N 个标注压 N 条 */
  batchUpdateAnnotations: (ids: string[], patch: Partial<ExtendedAnnotation>) => void;
  /**
   * ★ 方向键微移：把选中标注沿**屏幕平面**平移 (dxPx, dyPx) 像素（缩放级别无关，手感一致）。
   * @returns 是否真的移动了（false = 无选中 / 引擎未就绪 / 全部锁定）
   */
  nudgeSelected: (dxPx: number, dyPx: number) => boolean;
  /** ★ Ctrl+A 全选 */
  selectAll: () => void;
  engineReady: boolean;
  /** 当前激活的 3D viewer 句柄（相机/模型），供 AdvancedPanel 等无 props 组件取用 */
  viewer: AnnotationViewerHandle | null;
  setViewer: (v: AnnotationViewerHandle | null) => void;
  /** ★ 模型级地理配准（外景硬需求）：scale=米/模型单位、northDeg=北向偏角(度)、origin=锚点 */
  modelGeo: ModelGeo;
  setModelGeo: (patch: Partial<ModelGeo>) => void;
  postToEngine: (msg: ViewerInMsg) => void;
  background: BackgroundSettings;
  decoration: DecorationSettings;
  setBackground: (updater: (prev: BackgroundSettings) => BackgroundSettings) => void;
  setDecoration: (updater: (prev: DecorationSettings) => DecorationSettings) => void;
  showSwitcher: boolean;
  setShowSwitcher: (b: boolean) => void;
  // ★ 第 17 轮：设置抽屉显隐（TopBar/RightPanelContainer 引用，必须在 store 实现）
  showSettings: boolean;
  setShowSettings: (b: boolean) => void;
  // ★ 第 8 轮：右侧栏整体收拢/展开（用户要求 ☰ 收拢整个右侧面板让画布扩大）
  rightCollapsed: boolean;
  toggleRightPanel: () => void;
  /** ★ 跨面板跳转：其它面板请求右侧切换到指定 tab（如高级页「编辑内容」→ 数据看板） */
  rightTabRequest: string | null;
  requestRightTab: (id: string) => void;
  // ★ 主题（CSS 变量驱动，dark/light/pro）与左侧工具栏收拢
  theme: EditorTheme;
  setTheme: (t: EditorTheme) => void;
  leftCollapsed: boolean;
  toggleLeftPanel: () => void;
  // ★ 数字孪生大屏 HUD（山海鲸式场景覆盖层）显隐
  showBigScreen: boolean;
  setShowBigScreen: (b: boolean) => void;
  // ★ 数据屏模板库当前选中的图表类型（line/bar/donut/gauge…）
  screenType: string;
  setScreenType: (t: string) => void;
  // ★ 数据屏完整大屏模板 id（有则放整块大屏；无则单面板 screenType）
  screenLayoutId: string | null;
  setScreenLayoutId: (id: string | null) => void;
  // ★ 看板模板总库 id（admin dashboard-templates）
  screenTemplateId: string | null;
  setScreenTemplateId: (id: string | null) => void;
  // ★ 一步放置看板：选看板后点模型即放置（跳过弹窗），true=等待点模型
  screenPlacePending: boolean;
  setScreenPlacePending: (b: boolean) => void;
  // ★ 拖入即 HUD 屏显看板：直接创建 screenMode='hud' 的看板标注（屏幕空间，非世界点）
  addHudScreen: (source: { screenType?: string; screenLayoutId?: string; screenTemplateId?: string; datasetId?: string; title?: string }, drop: { x: number; y: number }) => void;
}

export interface EditorStore extends AnnotationEditorContextValue {
  // ---- 内部字段（门面兼容，外部不直接用） ----
  defaultModelId?: string;
  presetAnnotationsJson: string;
  placingMode: boolean;
  setPlacingMode: (b: boolean) => void;
  editTargetId: string | null;
  drawPoints: [number, number, number][];
  undoStack: ExtendedAnnotation[][];
  redoStack: ExtendedAnnotation[][];
  _toast: { error: (m: string) => void; warning: (m: string) => void; info: (m: string) => void };
  _setIsZh: (b: boolean) => void;
  _setToast: (t: EditorStore['_toast']) => void;
  setEngineReady: (b: boolean) => void;
  setPendingPick: (p: [number, number, number] | null) => void;
  setEditModalOpen: (b: boolean) => void;
  setAnnotations: (list: ExtendedAnnotation[]) => void;
  /** 同步下行：用 pull 合并结果替换 annotations（软删项已剔除）并 bump refreshKey */
  applyPull: (merged: ExtendedAnnotation[]) => void;
  /** 同步上行：回写后端返回的新 syncVersion / 生成的 syncUuid 到本地 annotations */
  applyPushResult: (newVersions: Record<string, number>, generatedUuids: Record<string, string>) => void;
  loadAnnotations: () => Promise<void>;
  pushUndo: (snapshot: ExtendedAnnotation[]) => void;
  endDraw: () => void;
  placeAnnotationAt: (
    pos: [number, number, number],
    patch?: Partial<Pick<ExtendedAnnotation, 'title' | 'subtitle' | 'description' | 'links' | 'media' | 'type' | 'corners' | 'points' | 'measureValue' | 'measureUnit' | 'normal'>>,
  ) => void;
  handleDrawPoint: (pos: [number, number, number]) => void;
  // 副作用编排入口（Provider 调用，封装原 useEffect 逻辑）
  _handlePickMessage: (data: unknown) => void;
  _handlePickKey: (e: KeyboardEvent) => void;
  _handleShortcut: (e: KeyboardEvent) => void;
}

export interface CreateEditorStoreInit {
  isZh: boolean;
  toast: EditorStore['_toast'];
  editable: boolean;
  presetAnnotationsJson: string;
  defaultModelId?: string;
}

/** 两点中点/欧氏距离/质心 已迁移至 annotationTypeSchema（anchorFor/onCreate），此处不再重复定义 */

/**
 * 媒体标注基础屏幕尺寸（@refDist 时的 px 值）。
 * ★ 修复"海报跟着屏幕"：不用图像原生像素（数百~上千）当媒体尺寸——那会被 480 上限压着、
 *   拉远时看不出透视收缩。改为按自然宽高比推一个适中的 120px 基础宽，配合 AnnotationLayer
 *   的线性透视收缩(refDist/distance)，实现真实立体空间锚定（近大远小、随模型投影后移）。
 */
export function mediaBaseSize(media?: { width?: number; height?: number } | null): { baseW: number; baseH: number } {
  const natW = media?.width ?? 0;
  const natH = media?.height ?? 0;
  const baseW = 120;
  const aspect = natW > 0 && natH > 0 ? natH / natW : 0.5625; // height/width（缺省 16:9）
  return { baseW, baseH: Math.max(24, Math.round(baseW * aspect)) };
}

export function createEditorStore(init: CreateEditorStoreInit) {
  return createStore<EditorStore>()(
    subscribeWithSelector((set, get) => ({
      // ---------- 配置 / i18n ----------
      isZh: init.isZh,
      editable: init.editable,
      defaultModelId: init.defaultModelId,
      presetAnnotationsJson: init.presetAnnotationsJson,

      // ---------- 模型 ----------
      models: [],
      loading: true,
      error: null,
      currentModel: null,
      refreshKey: 0,
      // ★ P0-7 乐观锁：版本基线与冲突态初始为空
      modelVersion: null,
      saveConflict: null,
      loadModels: async () => {
        set({ loading: true, error: null });
        try {
          const resp: any = await fetchPublicModels();
          /**
           * ★ 兼容两种返回形状——这是「永远显示未选模型」的**真正根因**：
           *   - `pages/Gallery/gallery.api.fetchPublicModels` 返回**列表信封**
           *     `{ data: [...], total, page, ... }`（本编辑器导入的就是它 → **实际形状**）
           *   - `services/modelService.fetchPublicModels` 返回裸数组
           * 原实现只判 `Array.isArray(data)`，而实际拿到的是信封对象 → `list` 恒为 `[]`
           * → 编辑器永远选不到模型（用户只能看到「请选择一个模型开始标注」）。
           */
          const list: GalleryModelItem[] = Array.isArray(resp)
            ? resp
            : Array.isArray(resp?.data)
              ? resp.data
              : [];
          set({ models: list });
          const prev = get().currentModel;
          const wanted = init.defaultModelId;
          // 1) 当前模型仍存在 → 保持不变（避免刷新/重载后跳走）
          const stay = prev && list.find((m) => m.id === prev.id) ? prev : undefined;
          // 2) 深链 / pageConfig 指定的模型
          const wantedHit = wanted ? list.find((m) => m.id === wanted) : undefined;
          /**
           * ★ P0-A3：区分「未指定模型」与「指定了但不存在」。
           * 原实现 `(...) ?? list[0] ?? null` 在 `?model=<不存在>` 时会**静默加载另一个模型**，
           * 用户以为打开的是 A、实际把标注写到了 B 上（数据事故）；且规范 §11.1 明确
           * 「深链指向的模型不存在」应属 **S0 无模型态**。现在：指定了但未命中 →
           * `currentModel = null` + 明确提示，**不再回退 list[0]**。
           */
          const missingWanted = !!wanted && !wantedHit && !stay;
          const target = stay ?? wantedHit ?? (wanted ? null : (list[0] ?? null));
          set({ currentModel: target });

          if (missingWanted) {
            get()._toast.warning(
              init.isZh
                ? `指定模型不存在或未公开（${wanted}），请重新选择`
                : `Model not found or not public (${wanted}). Please choose again.`,
            );
          }
          /**
           * ★ P0-1：没有可用模型时**自动打开模型抽屉**并给出指引。
           * 否则用户会停在画布空态「请选择一个模型开始标注」而无路可走
           * （顶栏「模型」按钮并不显眼，用户极易卡死）——这是"界面不完整"的首要来源。
           */
          if (!target) {
            set({ showSwitcher: true });
            if (list.length === 0) {
              get()._toast.info(
                init.isZh
                  ? '暂无可用模型：请先在「模型库」上传，并把模型标记为「公开」'
                  : 'No models available: upload one in the gallery and mark it public',
              );
            }
          }
        } catch (e: any) {
          const msg = String(e?.message ?? e);
          set({ error: msg });
          get()._toast.error(init.isZh ? `模型加载失败：${msg}` : `Models failed: ${msg}`);
        } finally {
          set({ loading: false });
        }
      },
      // ★ 切换模型前强制 flush save：防 1.5s 防抖未触发导致最近修改丢失（看板跨模型保留）
      setCurrentModel: async (m) => {
        const s = get();
        if (s.currentModel?.id && s.currentModel.id !== m?.id && s.annotations.length > 0 && !s.savedFully) {
          try { await s.save({ silent: true }); } catch { /* 静默失败不影响切换 */ }
        }
        set({ currentModel: m, engineReady: false, selectedIds: new Set<string>() });
      },

      // ---------- 标注 ----------
      annotations: [],
      selectedIds: new Set<string>(),
      setSelectedIds: (ids) => set({ selectedIds: ids }),
      hoveredId: null,
      setHoveredId: (id) => set({ hoveredId: id }),

      // ---------- 编辑 / 工具 ----------
      // ★ 进来即编辑态：editing 默认跟随 editable（pageConfig.editable 未显式 false 即为可编辑）。
      //   取消"先点编辑模式"双门禁——选左侧工具即进入对应状态，符合"进来就能标注"直觉。
      editing: init.editable,
      setEditing: (b) => set({ editing: b }),
      activeTool: 'pin',
      setActiveTool: (t) => {
        const s = get();
        logAction('tool:select', { from: s.activeTool, to: t });
        // 选任意工具即视为进入编辑态（落实"进来就能标注"，取消双门禁）
        if (!s.editing) set({ editing: true });
        // 切到非拾取工具时，向引擎发停止拾取，并清掉 placingMode
        if (t !== 'pin' && t !== 'screen') {
          s.postToEngine({ type: 'pick', enable: false });
          set({ placingMode: false });
        }
        // 切到选择/图层这类纯浏览工具时，同时退出绘图态
        if ((t === 'select' || t === 'layer') && s.cancelDraw) {
          s.cancelDraw();
        }
        set({ activeTool: t });
        // 切到标注/数据屏工具直接进入拾取（点模型放置）
        if (t === 'pin' || t === 'screen') {
          s.startPick();
        }
      },
      toolDefaults: DEFAULT_TOOL_DEFAULTS,
      setToolDefaults: (updater) => set((s) => ({ toolDefaults: updater(s.toolDefaults) })),

      // ---------- 撤销 / 重做 ----------
      undoStack: [],
      redoStack: [],
      canUndo: false,
      canRedo: false,
      pushUndo: (snapshot) =>
        set((s) => ({ undoStack: [...s.undoStack.slice(-49), snapshot], redoStack: [], canUndo: true, canRedo: false })),
      undo: () => {
        const s = get();
        if (s.undoStack.length === 0) return;
        const snapshot = s.undoStack[s.undoStack.length - 1];
        resetUndoCoalesce();
        set((st) => ({
          undoStack: st.undoStack.slice(0, -1),
          redoStack: [...st.redoStack, st.annotations],
          annotations: snapshot,
          canUndo: st.undoStack.length - 1 > 0,
          canRedo: true,
        }));
      },
      redo: () => {
        const s = get();
        if (s.redoStack.length === 0) return;
        const snapshot = s.redoStack[s.redoStack.length - 1];
        resetUndoCoalesce();
        set((st) => ({
          redoStack: st.redoStack.slice(0, -1),
          undoStack: [...st.undoStack, st.annotations],
          annotations: snapshot,
          canRedo: st.redoStack.length - 1 > 0,
          canUndo: true,
        }));
      },

      // ---------- 保存 ----------
      saving: false,
      saveBanner: '',
      savedFully: true,
      _annLoadFailed: false,
      save: async (opts?: { silent?: boolean; force?: boolean }) => {
        const s = get();
        if (!s.currentModel?.id || s.saving) return;
        if (s._annLoadFailed) {
          set({ saveBanner: s.isZh ? '⚠️ 标注读取失败，已拒绝保存以免覆盖云端' : '⚠️ Annotation load failed; save refused to protect remote data' });
          get()._toast.error(s.isZh ? '标注读取失败，已拒绝保存（请重新载入后再试）' : 'Load failed; save refused (reload first)');
          return;
        }
        logAction('annotation:save', { model: s.currentModel.id, count: s.annotations.length, silent: !!opts?.silent });
        set({ saving: true, saveConflict: null, ...(opts?.silent ? {} : { saveBanner: s.isZh ? '💾 正在保存...' : '💾 Saving...' }) });
        try {
          const token = localStorage.getItem('token') || '';
          if (!token) {
            // ★ 无 token（登录态失效等）：写本地草稿兜底，绝不让数据丢；不弹"登录引导"干扰
            saveDraft(s.currentModel.id, s.annotations);
            if (!opts?.silent) set({ saveBanner: s.isZh ? '📥 已保存到本地草稿' : '📥 Saved to local draft' });
            return;
          }
          // 剥离同步元数据（syncUuid/syncVersion/_deleted），避免污染老 REST 的 annotation blob
          const forBackend = s.annotations.map((a) => {
            const { syncUuid, syncVersion, _deleted, ...rest } = a as Record<string, any>;
            void syncUuid; void syncVersion; void _deleted;
            return { ...rest, updatedAt: new Date().toISOString() };
          });
          // ★ P0-7 乐观锁：传版本基线触发 409（force=以我的为准时强制覆盖不传基线）
          const baseline = opts?.force ? null : s.modelVersion;
          const res = await saveAnnotations(s.currentModel.id, forBackend, token, baseline);
          // ★ 成功同步 → 清本地草稿 + 标记已完全同步
          clearDraft(s.currentModel.id);
          const existingMeta = s.currentModel.metadata_json || {};
          const nextMeta = { ...existingMeta, annotations: forBackend };
          try {
            // ★ P0 修复：必须含 `/api/v1` 前缀（buildApiUrl 只拼 base 地址，不补版本段）。
            //   原为 `/models/...` → 缺版本段，开发环境被 Vite `/models` 代理 rewrite 到
            //   `/static-models`、生产被 Nginx `/models` 规则吞掉，PUT 永远打不到后端 API
            //   （错误又被 catch 静默，导致 metadata_json 镜像长期失效而无人察觉）。
            await fetch(buildApiUrl(`/api/v1/models/${s.currentModel.id}`), {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ metadata_json: nextMeta }),
            });
          } catch { /* blob 镜像失败不影响主真源 */ }
          // ★ P0-7：保存成功后重新对齐 CAS 基线（metadata 镜像会推进 updated_at，须以服务端为准）
          let nextVersion = res.version ?? null;
          try {
            const meta = await getAnnotationsMeta(s.currentModel.id, token);
            if (meta.version) nextVersion = meta.version;
          } catch { /* 取不到则用保存响应版本 */ }
          set((st) => ({
            currentModel: st.currentModel ? { ...st.currentModel, metadata_json: nextMeta } : st.currentModel,
            savedFully: true,
            modelVersion: nextVersion,
            ...(opts?.silent ? {} : { saveBanner: s.isZh ? '✅ 已保存' : '✅ Saved' }),
            // ★ silent 自动保存不递增 refreshKey（否则触发重载→再保存循环）
            ...(opts?.silent ? {} : { refreshKey: st.refreshKey + 1 }),
          }));
        } catch (e: any) {
          // ★ P0-7：并发冲突（409）→ 进入冲突态，提示用户重新载入或以我的为准
          if (e?.status === 409) {
            set({ savedFully: false, saveConflict: { message: e?.message || '已被他人更新', serverVersion: e?.serverVersion } });
            if (!opts?.silent) get()._toast.warning(s.isZh ? '⚠️ 标注已被他人更新，请重新载入或以你的版本为准' : '⚠️ Conflict: annotations updated by others');
            return;
          }
          const status = String(e?.message ?? e);
          // ★ 保存失败 → 本地草稿兜底，绝不丢用户数据
          if (s.currentModel?.id) saveDraft(s.currentModel.id, s.annotations);
          set({ savedFully: false });
          if (!opts?.silent) set({ saveBanner: s.isZh ? `⚠️ 保存失败 ${status} · 已存本地草稿` : `⚠️ Save failed ${status} · kept locally` });
          get()._toast.error(s.isZh ? `保存失败，已存本地草稿：${status}` : `Save failed, kept locally: ${status}`);
        } finally {
          set({ saving: false });
        }
      },

      // ★ P0-7：冲突后"以服务端为准"——重新载入标注并刷新 CAS 基线
      resolveConflictReload: async () => {
        const s = get();
        if (!s.currentModel?.id) return;
        set({ saving: true });
        try {
          const token = localStorage.getItem('token') || '';
          const arr = await fetchAnnotations(s.currentModel.id, token || undefined);
          let ver: string | null = null;
          try { const meta = await getAnnotationsMeta(s.currentModel.id, token || undefined); ver = meta.version ?? null; } catch { /* ignore */ }
          set((st) => ({
            annotations: arr as ExtendedAnnotation[],
            selectedIds: new Set<string>(),
            modelVersion: ver,
            saveConflict: null,
            savedFully: true,
            refreshKey: st.refreshKey + 1,
          }));
          s._toast.info(s.isZh ? '已从服务端重新载入最新标注' : 'Reloaded latest from server');
        } catch (e: any) {
          s._toast.error(s.isZh ? `重新载入失败：${e?.message || e}` : `Reload failed: ${e?.message || e}`);
        } finally {
          set({ saving: false });
        }
      },

      // ★ P0-7：冲突后"以我的为准"——不带版本强制覆盖保存
      forceSave: async () => {
        await get().save({ force: true });
      },

      // ---------- 导入 / 导出 ----------
      exportJSON: () => {
        const s = get();
        const scene = {
          version: 2,
          modelId: s.currentModel?.id,
          modelName: s.currentModel?.name,
          annotations: s.annotations,
          exportedAt: new Date().toISOString(),
        };
        const blob = new Blob([JSON.stringify(scene, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `annotations-${s.currentModel?.name || 'model'}.json`;
        a.click();
        URL.revokeObjectURL(url);
      },
      importJSON: (json) => {
        const s = get();
        try {
          const imported = JSON.parse(json);
          const items = Array.isArray(imported)
            ? imported
            : Array.isArray(imported?.annotations)
              ? imported.annotations
              : [];
          const list = (items as any[]).map((a) => ({ ...a })) as ExtendedAnnotation[];
          if (list.length) {
            s.pushUndo(s.annotations);
            set({ annotations: list, selectedIds: new Set() });
          }
        } catch {
          get()._toast.error(s.isZh ? '导入失败：JSON 格式错误' : 'Import failed: invalid JSON');
        }
      },

      // ---------- viewer ----------
      engineReady: false,
      viewer: null,
      setViewer: (v: AnnotationViewerHandle | null) => set({ viewer: v }),
      modelGeo: { scale: 1, northDeg: 0, origin: [0, 0, 0] },
      setModelGeo: (patch: Partial<ModelGeo>) => set({ modelGeo: { ...get().modelGeo, ...patch } }),
      postToEngine: (msg: ViewerInMsg) => {
        try {
          const f = document.querySelector('iframe.ann-v2-viewer') as HTMLIFrameElement | null;
          if (f && f.contentWindow) f.contentWindow.postMessage(msg, '*');
          else window.postMessage(msg, '*');
        } catch { /* 跨域或 iframe 未就绪时静默 */ }
      },
      setEngineReady: (b) => set({ engineReady: b }),
      setPendingPick: (p) => set({ pendingPick: p }),
      setEditModalOpen: (b) => set({ editModalOpen: b }),

      // ---------- 两步走 / 绘制状态 ----------
      placingMode: false,
      setPlacingMode: (b) => set({ placingMode: b }),
      pendingPick: null,
      pendingNormal: null,
      rePosingId: null,
      editModalOpen: false,
      editModalMode: 'create',
      editModalInit: {},
      editTargetId: null,
      drawMode: null,
      drawPoints: [],
      drawHint: '',

      startPick: () => {
        const s = get();
        if (!s.editing) set({ editing: true });
        set({ placingMode: true });
        const sendPick = () => s.postToEngine({ type: 'pick', once: true });
        if (s.engineReady) sendPick();
        else {
          const waitReady = (e: MessageEvent) => {
            if (e.data?.type === 'viewer:ready') {
              window.removeEventListener('message', waitReady);
              sendPick();
            }
          };
          window.addEventListener('message', waitReady);
          window.setTimeout(() => window.removeEventListener('message', waitReady), 5000);
        }
      },
      startDraw: (tool) => {
        const s = get();
        if (!s.editing) set({ editing: true });
        // ★ Phase 1：按 schema.flow 判断是否绘制型工具（不再写死 rect/measure/shape）
        const flow = getAnnotationFlow(tool);
        if (!s.editing || (flow !== 'draw-2' && flow !== 'draw-vertices')) return;
        set({
          activeTool: tool,
          drawMode: tool,
          drawPoints: [],
          drawHint:
            flow === 'draw-vertices'
              ? (s.isZh ? '点击模型添加顶点，回车/完成按钮结束' : 'Click to add vertex, Enter to finish')
              : (s.isZh ? '点击模型表面选两端点' : 'Click surface for 2 points'),
          placingMode: true,
        });
        const sendPick = () => s.postToEngine({ type: 'pick', once: true });
        if (s.engineReady) sendPick();
        else {
          const waitReady = (e: MessageEvent) => {
            if (e.data?.type === 'viewer:ready') {
              window.removeEventListener('message', waitReady);
              sendPick();
            }
          };
          window.addEventListener('message', waitReady);
          window.setTimeout(() => window.removeEventListener('message', waitReady), 5000);
        }
      },
      cancelDraw: () => get().endDraw(),
      endDraw: () => {
        set({ drawMode: null, drawPoints: [], drawHint: '', placingMode: false });
        get().postToEngine({ type: 'pick', enable: false });
      },
      focusAnnotation: (ann) => {
        set({ selectedIds: new Set([ann.id]) });
        if (ann.position && ann.position.length === 3) {
          get().postToEngine({ type: 'focus', position: ann.position, duration: 600 });
        }
      },
      // ★ 高级"贴附到表面"：复用拾取链路，把命中点写入指定标注的 position+normal
      startRePose: (annId) => {
        const s = get();
        if (!s.annotations.find((a) => a.id === annId)) return;
        if (!s.editing) set({ editing: true });
        set({ rePosingId: annId, placingMode: true });
        const sendPick = () => s.postToEngine({ type: 'pick', once: true });
        if (s.engineReady) sendPick();
        else {
          const waitReady = (e: MessageEvent) => {
            if ((e.data as any)?.type === 'engine:ready') {
              window.removeEventListener('message', waitReady);
              sendPick();
            }
          };
          window.addEventListener('message', waitReady);
        }
      },
      cancelRePose: () => {
        const s = get();
        if (s.rePosingId == null && !s.placingMode) return;
        set({ rePosingId: null, placingMode: false });
        s.postToEngine({ type: 'pick', enable: false });
      },
      openEditModal: (ann) => {
        set({
          editTargetId: ann.id,
          editModalMode: 'edit',
          editModalInit: {
            title: ann.title,
            subtitle: ann.subtitle,
            description: ann.description,
            links: ann.links,
            media: ann.media,
          },
          editModalOpen: true,
        });
      },
      confirmModal: (data) => {
        const s = get();
        if (s.editModalMode === 'edit' && s.editTargetId) {
          set((st) => ({
            annotations: st.annotations.map((a) =>
              a.id === s.editTargetId
                ? { ...a, title: data.title, subtitle: data.subtitle, description: data.description, links: data.links, media: data.media,
                  ...(data.media ? mediaBaseSize(data.media) : {}),
                }
                : a,
            ),
          }));
        } else {
          const pos = s.pendingPick ?? [0, 0, 0];
          s.placeAnnotationAt(pos, {
            title: data.title,
            subtitle: data.subtitle,
            description: data.description,
            links: data.links,
            media: data.media,
            normal: s.pendingNormal ?? undefined,
          });
        }
        set({ editModalOpen: false, pendingPick: null, pendingNormal: null, editTargetId: null, editModalMode: 'create', editModalInit: {} });
      },
      cancelModal: () => {
        set({ editModalOpen: false, pendingPick: null, pendingNormal: null, editTargetId: null, editModalMode: 'create', editModalInit: {}, placingMode: false });
        get().postToEngine({ type: 'pick', enable: false });
      },

      // ---------- 绘制点收集 / 完成 ----------
      handleDrawPoint: (pos) => {
        const s = get();
        if (!s.drawMode) return;
        const pts = [...s.drawPoints, pos];
        // ★ Phase 1：按 schema.flow 通用分发；类型专属字段（measure 距离 / rect corners）
        //   交给 schema.onCreate 计算，store 不再写死各类型逻辑
        const flow = getAnnotationFlow(s.drawMode);
        if (flow === 'draw-2' && pts.length === 2) {
          s.placeAnnotationAt(anchorFor(getAnnotationType(s.drawMode), pts), {
            type: s.drawMode as ExtendedAnnotation['type'],
            points: pts,
          });
          s.endDraw();
        } else if (flow === 'draw-vertices') {
          set({ drawPoints: pts });
          set({
            drawHint: pts.length >= 3
              ? (s.isZh ? `已选 ${pts.length} 顶点，回车/完成按钮结束` : `${pts.length} vertices, Enter to finish`)
              : (s.isZh ? `已选 ${pts.length} 顶点` : `${pts.length} vertices`),
          });
          s.postToEngine({ type: 'pick', once: true });
        } else {
          // 未知流程：安全退出，绝不误建标注
          s.endDraw();
        }
      },
      completeDraw: () => {
        const s = get();
        if (!s.drawMode) { s.endDraw(); return; }
        if (getAnnotationFlow(s.drawMode) !== 'draw-vertices') { s.endDraw(); return; }
        const pts = s.drawPoints;
        if (pts.length >= 3) {
          s.placeAnnotationAt(anchorFor(getAnnotationType(s.drawMode), pts), {
            type: s.drawMode as ExtendedAnnotation['type'],
            points: pts,
          });
        }
        s.endDraw();
      },

      // ---------- CRUD ----------
      placeAnnotationAt: (pos, patch) => {
        const s = get();
        logAction('annotation:place', { pos: pos.map((v) => +v.toFixed(3)), hasMedia: !!patch?.media, type: patch?.type ?? 'pin' });
        const seqNum = s.annotations.length + 1;
        const type = (patch?.type ?? (s.activeTool === 'select' ? 'pin' : (s.activeTool as ExtendedAnnotation['type']))) || 'pin';
        // ★ Phase 1：类型专属字段由 schema.onCreate 计算（measure 距离 / rect corners / text 装饰），
        //   store 不再写死各类型的默认值分支
        const schema = getAnnotationType(type);
        const derived = schema?.onCreate
          ? schema.onCreate({ points: patch?.points ?? [pos], pendingNormal: patch?.normal, seq: seqNum, isZh: s.isZh })
          : {};
        // ★ 合并顺序：共享基础 → 类型专属(onCreate) → 默认值(schema.defaults+toolDefaults) → 调用方 patch
        const defaults = resolveTypeDefaults(type, s.toolDefaults[type]);
        const patchWithTitle = { title: annotationDefaultTitle(type, seqNum, s.isZh), ...patch };
        const baseAnn: ExtendedAnnotation = {
          id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type,
          number: seqNum,
          title: patch?.title ?? '',
          description: patch?.description ?? '',
          position: pos,
          points: [pos],
          color: COLOR_PRESETS[s.annotations.length % COLOR_PRESETS.length],
          size: 24,
          opacity: 1,
          shadow: true,
          strokeColor: 'rgba(255,255,255,0.3)',
          strokeWidth: 1,
          animation: 'pulse',
          locked: false,
          visible: true,
          order: s.annotations.length,
          severity: 'info',
          status: 'todo',
          category: '',
          owner: '',
          dueDate: '',
          priority: 3,
          tags: [],
          quantity: 1,
          rating: 0,
          standardValue: 0,
          images: [],
          decorBg: '',
          decorLeader: '',
          decorBorder: 'solid',
          decorRadius: 6,
          decorFontSize: 13,
          decorIcon: '',
          ...(derived as Record<string, any>),
          ...defaults,
          ...(patchWithTitle as Record<string, any>),
        };
        // ★ 数据屏：写入当前模板库选中的图表类型（screenType）或完整大屏模板（screenLayoutId/screenTemplateId）
        if (type === 'screen') {
          const _lid = get().screenLayoutId;
          const _tid = get().screenTemplateId;
          if (_tid) baseAnn.screenTemplateId = _tid;
          else if (_lid) baseAnn.screenLayoutId = _lid;
          else baseAnn.screenType = get().screenType || 'line';
        }
        // 保证 description 非空（旧行为 description ?? ''）
        if (!baseAnn.description) baseAnn.description = '';
        // ★ 从 media 对象推适中基础尺寸（非原生像素，配合线性透视收缩实现立体锚定）
        if (patch?.media) {
          const { baseW, baseH } = mediaBaseSize(patch.media);
          baseAnn.mediaWidth = baseW;
          baseAnn.mediaHeight = baseH;
        }
        s.pushUndo(s.annotations);
        set((st) => ({ annotations: [...st.annotations, baseAnn], selectedIds: new Set([baseAnn.id]) }));
      },
      deleteAnnotation: (id) => {
        const s = get();
        s.pushUndo(s.annotations);
        set((st) => ({
          annotations: st.annotations.filter((a) => a.id !== id),
          selectedIds: new Set([...st.selectedIds].filter((x) => x !== id)),
        }));
      },
      deleteSelected: () => {
        const s = get();
        if (s.selectedIds.size === 0) return;
        s.pushUndo(s.annotations);
        set((st) => ({
          annotations: st.annotations.filter((a) => !st.selectedIds.has(a.id)),
          selectedIds: new Set(),
        }));
      },
      // ★ 复制选中标注（Ctrl+D）：克隆并沿 +X/+Y 微偏移，避免重叠，自动选中副本
      duplicateSelected: () => {
        const s = get();
        const ids = [...s.selectedIds];
        if (!ids.length) return;
        s.pushUndo(s.annotations);
        const clones: any[] = [];
        ids.forEach((id) => {
          const a = s.annotations.find((x) => x.id === id);
          if (!a) return;
          const newId = `${a.type}-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
          const pos = (a.position as number[]) || [0, 0, 0];
          clones.push({ ...a, id: newId, position: [pos[0] + 0.05, pos[1] + 0.05, pos[2] + 0.05], syncUuid: undefined, syncVersion: undefined });
        });
        if (!clones.length) return;
        set((st) => ({ annotations: [...st.annotations, ...clones], selectedIds: new Set(clones.map((c) => c.id)) }));
      },
      updateAnnotation: (id, patch) => {
        set((st) => ({
          annotations: st.annotations.map((a) => {
            if (a.id !== id) return a;
            // ★ 媒体/看板互斥：贴图(图片/视频)时清看板字段；选看板时清媒体，避免混用
            const merged = { ...a, ...patch } as any;
            if (patch.media?.dataUrl) { merged.screenType = undefined; merged.screenLayoutId = undefined; merged.screenTemplateId = undefined; }
            if (patch.screenType || patch.screenLayoutId || patch.screenTemplateId) { merged.media = undefined; }
            return merged;
          }),
        }));
      },
      updateAnnotationUndo: (id, patch, coalesceKey) => {
        const s = get();
        const key = `${id}|${coalesceKey ?? Object.keys(patch).join(',')}`;
        const now = Date.now();
        if (!undoCoalesce || undoCoalesce.key !== key || now - undoCoalesce.at > UNDO_COALESCE_MS) {
          s.pushUndo(s.annotations);
        }
        undoCoalesce = { key, at: now };
        s.updateAnnotation(id, patch);
      },
      batchUpdateAnnotations: (ids, patch) => {
        if (!ids.length) return;
        const s = get();
        s.pushUndo(s.annotations);
        resetUndoCoalesce();
        const idSet = new Set(ids);
        set((st) => ({
          annotations: st.annotations.map((a) => (idSet.has(a.id) ? ({ ...a, ...patch } as ExtendedAnnotation) : a)),
        }));
      },

      /**
       * ★ 方向键微移：把选中的标注沿**屏幕平面**平移 dxPx/dyPx 像素（第 22 轮新增）。
       *
       * 为什么按像素而不是固定世界坐标：模型尺度差异极大（园区 vs 零件），
       * 固定世界步长在某些模型上"看不见"、在另一些上"一跳飞出屏幕"。
       * 按像素换算后，无论当前缩放级别如何，视觉位移都一致（Shift 加速同理）。
       *
       * ★ 刻意不 import three（store 不该再拉渲染库依赖）：直接从 camera/model 的
       *   matrixWorld.elements 读基向量。THREE.Matrix4 是**列主序**，
       *   elements[0..2]=第1列(right)，elements[4..6]=第2列(up)，elements[12..14]=平移。
       *
       * @returns 是否真的移动了（false = 无选中 / 引擎未就绪，调用方据此决定要不要压 undo）
       */
      nudgeSelected: (dxPx, dyPx) => {
        const s = get();
        const ids = [...s.selectedIds];
        if (!ids.length) return false;
        const v = s.viewer;
        const cam = v?.getCamera();
        const model = v?.getModel();
        const size = v?.getSize();
        if (!cam || !model || !size || size.height <= 0) return false;

        const ce = cam.matrixWorld.elements;
        const me = model.matrixWorld.elements;
        if (!ce || !me) return false;
        const right = [ce[0], ce[1], ce[2]];
        const up = [ce[4], ce[5], ce[6]];
        const camPos = [cam.position?.x ?? 0, cam.position?.y ?? 0, cam.position?.z ?? 0];
        const fovRad = ((cam as any).fov ?? 50) * Math.PI / 180;
        const tanHalf = Math.tan(fovRad / 2);
        const modelScale = Math.max(model.scale?.x ?? 1, model.scale?.y ?? 1, model.scale?.z ?? 1) || 1;

        const idSet = new Set(ids);
        let moved = false;
        set((st) => ({
          annotations: st.annotations.map((a) => {
            if (!idSet.has(a.id)) return a;
            if ((a as any).locked) return a; // 锁定标注不参与微移
            const p = a.position;
            if (!Array.isArray(p) || p.length < 3) return a;

            // 局部 → 世界：world = matrixWorld * local（列主序手工展开）
            const [lx, ly, lz] = [p[0], p[1], p[2]];
            const wx = me[0] * lx + me[4] * ly + me[8] * lz + me[12];
            const wy = me[1] * lx + me[5] * ly + me[9] * lz + me[13];
            const wz = me[2] * lx + me[6] * ly + me[10] * lz + me[14];
            const dist = Math.max(0.1, Math.hypot(wx - camPos[0], wy - camPos[1], wz - camPos[2]));
            const pixelsPerUnit = Math.max(1e-6, size.height / (2 * tanHalf * dist));

            // 屏幕位移 → 世界位移（与 EditorCanvas.onMoveDelta 完全同口径）
            const k = 1 / modelScale;
            const d: [number, number, number] = [
              (right[0] * (dxPx / pixelsPerUnit) + up[0] * (-dyPx / pixelsPerUnit)) * k,
              (right[1] * (dxPx / pixelsPerUnit) + up[1] * (-dyPx / pixelsPerUnit)) * k,
              (right[2] * (dxPx / pixelsPerUnit) + up[2] * (-dyPx / pixelsPerUnit)) * k,
            ];
            moved = true;

            const next: any = { ...a, position: [p[0] + d[0], p[1] + d[1], p[2] + d[2]] as [number, number, number] };
            // ★ 与拖拽保持一致：rect 的框体、measure/shape 的顶点必须同步平移，
            //   否则出现「圆点动了、框/线没动」
            const corners = (a as any).corners;
            if (Array.isArray(corners) && corners.length) {
              next.corners = corners.map((c: any) => [c[0] + d[0], c[1] + d[1], c[2] + d[2]]);
            }
            const points = (a as any).points;
            if (Array.isArray(points) && points.length) {
              next.points = points.map((c: any) => [c[0] + d[0], c[1] + d[1], c[2] + d[2]]);
            }
            return next as ExtendedAnnotation;
          }),
        }));
        return moved;
      },

      /** ★ Ctrl+A 全选（第 22 轮新增） */
      selectAll: () => {
        const s = get();
        if (!s.annotations.length) return;
        set({ selectedIds: new Set(s.annotations.map((a) => a.id)) });
      },

      // ---------- 加载标注（store action，供 Provider 订阅触发） ----------
      loadAnnotations: async () => {
        const s = get();
        if (!s.currentModel?.id) return;
        let arr: any[] = [];
        let loadFailed = false;
        // ★ 草稿优先兜底：本地存在草稿（上次保存失败/未同步）→ 优先恢复用户最近编辑，避免被旧后端覆盖
        const draft = loadDraft(s.currentModel.id);
        if (draft && draft.length > 0) {
          arr = draft;
          s._toast.info(s.isZh ? '已从本地草稿恢复（上次保存未同步到云端）' : 'Restored from local draft (last save not synced)');
        } else {
          try {
            arr = await fetchAnnotations(s.currentModel.id, localStorage.getItem('token') || undefined);
          } catch (e) {
            arr = [];
            loadFailed = true;
            s._toast.error(s.isZh ? `标注读取失败：${(e as Error)?.message || '未知错误'}（已禁止整表写回）` : `Annotation load failed: ${(e as Error)?.message || 'unknown'} (writes blocked)`);
          }
        }
        let list = (arr as any[]).map((a) => ({ ...a })) as ExtendedAnnotation[];
        if (list.length === 0 && s.presetAnnotationsJson) {
          try {
            const parsed = JSON.parse(s.presetAnnotationsJson);
            list = (Array.isArray(parsed) ? parsed : []) as ExtendedAnnotation[];
          } catch {
            list = [];
          }
        }
        set({ annotations: list, selectedIds: new Set(), _annLoadFailed: loadFailed });
        // ★ P0-7 乐观锁：加载时对齐 CAS 基线（仅当从服务端拉取、无草稿恢复时基线才有意义）
        if (!draft || draft.length === 0) {
          try {
            const meta = await getAnnotationsMeta(s.currentModel.id, localStorage.getItem('token') || undefined);
            if (meta.version) set({ modelVersion: meta.version });
          } catch { /* 取不到基线不阻塞加载 */ }
        }
      },
      setAnnotations: (list) => set({ annotations: list, savedFully: false }),
      applyPull: (merged) => set((s) => ({ annotations: merged, selectedIds: new Set(), refreshKey: s.refreshKey + 1 })),
      applyPushResult: (newVersions, generatedUuids) => set((s) => {
        if (!newVersions || !generatedUuids) return {};
        const next = s.annotations.map((a: any) => {
          let na = a;
          // 回写生成的 syncUuid（新建标注首次 push）
          if (generatedUuids[a.id]) {
            na = { ...na, syncUuid: generatedUuids[a.id] };
          }
          // 回写新 syncVersion（来自后端 applied.new_sync_version）
          if (na.syncUuid && newVersions[na.syncUuid]) {
            na = { ...na, syncVersion: newVersions[na.syncUuid] };
          }
          return na;
        });
        return { annotations: next };
      }),

      // ---------- 背景 / 装饰 ----------
      background: DEFAULT_BACKGROUND,
      decoration: DEFAULT_DECORATION,
      setBackground: (updater) => set((s) => ({ background: updater(s.background) })),
      setDecoration: (updater) => set((s) => ({ decoration: updater(s.decoration) })),

      // ---------- 侧栏 ----------
      showSwitcher: false,
      setShowSwitcher: (b) => set({ showSwitcher: b }),
      // ★ 第 17 轮：设置抽屉显隐（根治：补上缺失 state，否则 TopBar 调用 setShowSettings 报 undefined）
      showSettings: false,
      setShowSettings: (b) => set({ showSettings: b }),
      // ★ 第 8 轮：右侧面板整体收拢
      rightCollapsed: false,
      toggleRightPanel: () => set((s) => ({ rightCollapsed: !s.rightCollapsed })),
      rightTabRequest: null,
      requestRightTab: (id) => set({ rightTabRequest: id }),
      // ★ 主题 + 左侧工具收拢（动态调动）
      theme: 'dark',
      setTheme: (t) => set({ theme: t }),
      leftCollapsed: false,
      toggleLeftPanel: () => set((s) => ({ leftCollapsed: !s.leftCollapsed })),
      // ★ 数字孪生大屏 HUD 显隐
      showBigScreen: true,
      setShowBigScreen: (b) => set({ showBigScreen: b }),
      // ★ 数据屏模板库选中图表类型
      screenType: 'line',
      setScreenType: (t) => set({ screenType: t }),
      screenPlacePending: false,
      setScreenPlacePending: (b) => set({ screenPlacePending: b }),
      // ★ 数据屏完整大屏模板 id（有则放整块大屏，无则单面板 screenType）
      screenLayoutId: null,
      setScreenLayoutId: (id) => set({ screenLayoutId: id }),
      // ★ 看板模板总库 id
      screenTemplateId: null,
      setScreenTemplateId: (id) => set({ screenTemplateId: id }),
      // ★ 拖入即 HUD 屏显看板：直接创建 screenMode='hud' 的看板标注
      addHudScreen: (source, drop) => {
        set((s) => {
          const id = `screen-${Date.now()}`;
          const ann: any = {
            id, type: 'screen', title: source.title || '看板',
            screenMode: 'hud',
            screenType: source.screenType, screenLayoutId: source.screenLayoutId, screenTemplateId: source.screenTemplateId,
            datasetId: source.datasetId,
            hudX: drop.x, hudY: drop.y,
            position: [0, 0, 0], color: '#3b82f6', size: 24, visible: true, locked: false,
            status: 'todo', order: s.annotations.length, number: s.annotations.length + 1, propertyValues: {},
          };
          return { annotations: [...s.annotations, ann], selectedIds: new Set([id]) };
        });
      },

      // ---------- 内部初始化字段 ----------
      _toast: init.toast,
      _setIsZh: (b) => set({ isZh: b }),
      _setToast: (t) => set({ _toast: t }),

      // ---------- 副作用编排（封装原 useEffect 逻辑，Provider 调用） ----------
      _handlePickMessage: (data) => {
        if (!isViewerOutMsg(data)) return;
        const d = data;
        const s = get();
        if (!s.placingMode) return;
        // ★ 重锚（贴附到表面）：更新指定标注的 position+normal，优先于普通拾取
        if (s.rePosingId && d.type === 'pick:result' && Array.isArray(d.position) && d.position.length === 3) {
          const pos: [number, number, number] = [d.position[0], d.position[1], d.position[2]];
          if (!pos.every(Number.isFinite)) {
            s._toast.error(s.isZh ? '拾取坐标无效，请重试' : 'Invalid pick coordinates, please try again');
            set({ placingMode: false, rePosingId: null, pendingPick: null });
            s.postToEngine({ type: 'pick', enable: false });
            return;
          }
          const normal: [number, number, number] | null = Array.isArray((d as any).normal) && (d as any).normal.length === 3
            ? [(d as any).normal[0], (d as any).normal[1], (d as any).normal[2]]
            : null;
          const targetId = s.rePosingId;
          s.pushUndo(s.annotations);
          s.updateAnnotation(targetId, { position: pos, normal: normal ?? undefined } as any);
          set({ placingMode: false, rePosingId: null, pendingPick: null });
          s.postToEngine({ type: 'pick', enable: false });
          return;
        }
        if (d.type === 'pick:result' && Array.isArray(d.position) && d.position.length === 3) {
          const pos: [number, number, number] = [d.position[0], d.position[1], d.position[2]];
          if (!pos.every(Number.isFinite)) {
            s._toast.error(s.isZh ? '拾取坐标无效，请重试' : 'Invalid pick coordinates, please try again');
            set({ placingMode: false, pendingPick: null });
            return;
          }
          if (s.drawMode) {
            s.handleDrawPoint(pos);
          } else {
            // ★ E2：保存拾取法线，创建标注时写入 annotation.normal（用于贴墙倾斜）
            const normal: [number, number, number] | null = Array.isArray(d.normal) && d.normal.length === 3
              ? [d.normal[0], d.normal[1], d.normal[2]]
              : null;
            if (s.screenPlacePending) {
              // ★ 一步放置看板：直接放置（跳过弹窗）
              s.placeAnnotationAt(pos, { normal: normal ?? undefined } as any);
              set({ placingMode: false, screenPlacePending: false });
            } else {
              set({ pendingPick: pos, pendingNormal: normal, placingMode: false, editModalOpen: true });
            }
          }
        } else if (d.type === 'pick:error') {
          if (s.drawMode) {
            /* 绘制中拾取失败：保留绘制状态等待下次点击 */
          } else {
            // ★ 拾取失败不再默认塞到 [0,0,0]，避免所有标注堆在同一个固定点
            s._toast.error(s.isZh ? `拾取失败：${d.message || '未命中模型表面'}` : `Pick failed: ${d.message || 'no surface hit'}`);
            set({ pendingPick: null, placingMode: false });
          }
        } else if (d.type === 'pick:done') {
          set({ placingMode: false });
        }
      },
      _handlePickKey: (e) => {
        const s = get();
        if (e.key === 'Escape') {
          if (s.drawMode) s.endDraw();
          else {
            set({ placingMode: false });
            s.postToEngine({ type: 'pick', enable: false });
          }
        } else if (e.key === 'Enter' && s.drawMode === 'shape') {
          s.completeDraw();
        }
      },
      _handleShortcut: (e) => {
        const s = get();
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          if (e.shiftKey) s.redo(); else s.undo();
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
          e.preventDefault();
          s.redo();
          return;
        }
        if (e.key === 'Delete' || e.key === 'Backspace') {
          s.deleteSelected();
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
          e.preventDefault();
          s.duplicateSelected();
          return;
        }
        // ★ Ctrl+S 保存：必须 preventDefault，否则浏览器会弹"保存网页"对话框
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void s.save();
          return;
        }
        // ★ Ctrl+A 全选
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
          e.preventDefault();
          s.selectAll();
          return;
        }
        // ★ 方向键微移（屏幕平面像素级）：Shift 加速 10 倍。
        //   连续按住时做时间窗合并，避免按住 1 秒往撤销栈里塞几十条记录。
        if (e.key.startsWith('Arrow') && s.selectedIds.size > 0) {
          const NUDGE: Record<string, [number, number]> = {
            ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
          };
          const vec = NUDGE[e.key];
          if (vec) {
            e.preventDefault();
            const px = (e.shiftKey ? 10 : 1) * vec[0];
            const py = (e.shiftKey ? 10 : 1) * vec[1];
            const key = `nudge:${[...s.selectedIds].join(',')}`;
            const now = Date.now();
            if (!undoCoalesce || undoCoalesce.key !== key || now - undoCoalesce.at > UNDO_COALESCE_MS) {
              s.pushUndo(s.annotations);
            }
            undoCoalesce = { key, at: now };
            s.nudgeSelected(px, py);
            return;
          }
        }
        if (!s.editing) return;
        // ★ Phase 1：快捷键 map 由 AnnotationTypeSchema 生成（select/layer 为内置）
        const toolMap = buildToolShortcutMap();
        const tool = toolMap[e.key.toLowerCase()];
        if (tool) {
          s.setActiveTool(tool);
          if (tool === 'pin') s.startPick();
          else {
            const flow = getAnnotationFlow(tool);
            if (flow === 'draw-2' || flow === 'draw-vertices') s.startDraw(tool);
          }
        }
        if (e.key === 'Escape') set({ selectedIds: new Set() });
      },
    })),
  );
}

// ---------- React 绑定（context + hooks） ----------

const EditorStoreContext = createContext<ReturnType<typeof createEditorStore> | null>(null);

/** 细粒度订阅（D3-3 目标：真正消除全树重渲染） */
export interface EditorStoreHook {
  <T>(selector: (s: EditorStore) => T): T;
  /** 非 hook 上下文（事件回调 / renderer 门面）读取最新状态 */
  getState: () => EditorStore;
  setState: (partial: Partial<EditorStore> | ((s: EditorStore) => Partial<EditorStore>)) => void;
  subscribe: (listener: (s: EditorStore) => void) => () => void;
}

/** 当前激活的 editor store 实例（单例：页面通常只有一个标注编辑器） */
let _activeEditorStore: ReturnType<typeof createEditorStore> | null = null;

export const useEditorStore = (function useEditorStore<T>(selector: (s: EditorStore) => T): T {
  const store = useContext(EditorStoreContext);
  if (!store) throw new Error('useEditorStore must be used within AnnotationEditorProvider');
  return useStore(store, selector);
} as unknown) as EditorStoreHook;

useEditorStore.getState = (): EditorStore => {
  if (!_activeEditorStore) throw new Error('editor store not initialized');
  return _activeEditorStore.getState();
};
useEditorStore.setState = (partial): void => {
  if (!_activeEditorStore) throw new Error('editor store not initialized');
  _activeEditorStore.setState(partial as any);
};
useEditorStore.subscribe = (listener): (() => void) => {
  if (!_activeEditorStore) throw new Error('editor store not initialized');
  return _activeEditorStore.subscribe(listener as any);
};

/** 门面（向后兼容：返回整个 store，过渡期消费点零改动） */
export function useAnnotationEditor(): EditorStore {
  const store = useContext(EditorStoreContext);
  if (!store) throw new Error('useAnnotationEditor must be used within AnnotationEditorProvider');
  return useStore(store);
}

/** Provider：创建 store 实例 + 编排副作用（绝不订阅 store state → 不触发整树重渲染） */
export const AnnotationEditorProvider: React.FC<{
  children: React.ReactNode;
  pageConfig?: Record<string, any>;
}> = ({ children, pageConfig = {} }) => {
  const { language } = useTranslation();
  const isZh = language === 'zh-CN';
  const toast = useToast();
  const cfg = pageConfig || {};
  const editable = cfg.editable !== false;
  /**
   * ★ P0-1 深链：支持 `/admin/annotation-editor?model=<id>`。
   * 后台路由（`admin/core/menu/registry.ts`）惰性挂载时**不传 pageConfig** →
   * 若不从 URL 兜底，从后台进入永远是「未选模型」。pageConfig 优先于 query。
   */
  const urlModelId = useMemo(() => {
    if (typeof window === 'undefined') return undefined;
    try {
      return new URLSearchParams(window.location.search).get('model') || undefined;
    } catch {
      return undefined;
    }
  }, []);
  const defaultModelId = (cfg.default_model_id as string | undefined) || urlModelId;
  const presetAnnotationsJson = useMemo(() => {
    const raw = cfg.annotations_json;
    return typeof raw === 'string' ? raw : raw ? JSON.stringify(raw) : '';
  }, [cfg.annotations_json]);

  const storeRef = useRef<ReturnType<typeof createEditorStore> | null>(null);
  if (!storeRef.current) {
    storeRef.current = createEditorStore({ isZh, toast, editable, presetAnnotationsJson, defaultModelId });
  }
  const store = storeRef.current;
  _activeEditorStore = store;

  // 语言切换同步 isZh
  useEffect(() => { store.getState()._setIsZh(isZh); }, [isZh, store]);

  // 挂载加载模型
  useEffect(() => { void store.getState().loadModels(); }, [store]);

  // viewer:ready → engineReady
  useEffect(() => {
    const onReady = (e: MessageEvent) => {
      if (e.data?.type === 'viewer:ready') store.getState().setEngineReady(true);
    };
    window.addEventListener('message', onReady);
    return () => window.removeEventListener('message', onReady);
  }, [store]);

  // pick 编排：订阅 placingMode，进入/离开时挂载/卸载窗口监听
  useEffect(() => {
    const onMsg = (e: MessageEvent) => store.getState()._handlePickMessage(e.data);
    const escCapture = (e: KeyboardEvent) => store.getState()._handlePickKey(e);
    const attach = () => {
      window.addEventListener('message', onMsg);
      window.addEventListener('keydown', escCapture, true);
    };
    const detach = () => {
      window.removeEventListener('message', onMsg);
      window.removeEventListener('keydown', escCapture, true);
    };
    const unsub = store.subscribe(
      (s) => s.placingMode,
      (placing) => (placing ? attach() : detach()),
    );
    if (store.getState().placingMode) attach();
    return () => { unsub(); detach(); };
     
  }, [store]);

  // 快捷键（注册一次，handler 内读 getState）
  useEffect(() => {
    const handler = (e: KeyboardEvent) => store.getState()._handleShortcut(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [store]);

  // 引擎同步：标注 / 背景 / 装饰（store.subscribe，不触发 React 重渲染）
  useEffect(() => {
    // ★ A 路线2：标注渲染改由引擎无关 AnnotationLayer（components/3d/annotations/AnnotationLayer）
    //   直接消费 editorStore.annotations 投影渲染（经 IframeAnnotationViewerHandle 桥接 viewer26 相机），
    //   不再经 viewer26 原生 annotation:sync（仅渲染 title/text，不支持 LOD/层级/binding）。
    //   保留订阅仅作文档占位，避免双份渲染。
    // ★ 自动保存草稿：标注变更后防抖 1.5s 静默写库（刷新/断电/断网不丢标注，避免重标）。
    let saveDebounce: ReturnType<typeof setTimeout> | null = null;
    let prevAnnLen = 0;
    const unsubAnn = store.subscribe(
      (s) => s.annotations,
      () => {
        // ★ 有任何标注变更即标记"未完全同步"（beforeunload 据此决定是否写草稿兜底）
        const st = store.getState();
        if (st.savedFully) store.setState({ savedFully: false });
        if (saveDebounce) clearTimeout(saveDebounce);
        saveDebounce = setTimeout(() => {
          const s2 = store.getState();
          const len = s2.annotations.length;
          // 同步删除：曾有过标注、当前被删空也写库（修正「删最后一个标注不持久化」）；
          // 仅当 prevAnnLen===0（load 失败返回空数组）时不自动清服务器，防误删。
          if (s2.currentModel?.id && (len > 0 || prevAnnLen > 0)) void s2.save({ silent: true });
          prevAnnLen = len;
        }, 1500);
      },
    );
    const unsubBg = store.subscribe(
      (s) => s.background,
      (bg) => {
        const s = store.getState();
        if (!s.engineReady || !bg.applyToEngine) return;
        if (bg.mode === 'color') s.postToEngine({ type: 'background', mode: 'color', color: bg.color });
        // ★ 带上 gradient.angle（此前只取 from/to，角度被静默丢弃）
        else if (bg.mode === 'gradient') {
          s.postToEngine({
            type: 'background',
            mode: 'gradient',
            gradient: { from: bg.gradient.from, to: bg.gradient.to, angle: bg.gradient.angle },
          });
        }
        else if (bg.mode === 'image' && bg.imageUrl) s.postToEngine({ type: 'background', mode: 'image', imageUrl: bg.imageUrl });
        else if (bg.mode === 'skybox' && bg.imageUrl) s.postToEngine({ type: 'background', mode: 'skybox', skyboxUrl: bg.imageUrl });
      },
    );
    const unsubDec = store.subscribe(
      (s) => s.decoration,
      () => {
        const s = store.getState();
        if (!s.engineReady) return;
        s.postToEngine({ type: 'decoration', action: 'fog', enabled: s.decoration.fog.enabled, fogStart: s.decoration.fog.fogStart, fogEnd: s.decoration.fog.fogEnd, fogColor: s.decoration.fog.fogColor });
        s.postToEngine({ type: 'decoration', action: 'light', intensity: s.decoration.lightIntensity });
      },
    );
    return () => { unsubAnn(); unsubBg(); unsubDec(); };
  }, [store]);

  // 加载标注（currentModel.id / refreshKey 变化）
  useEffect(() => {
    const load = () => { void store.getState().loadAnnotations(); };
    const unsubModel = store.subscribe((s) => s.currentModel?.id, load);
    const unsubRefresh = store.subscribe((s) => s.refreshKey, load);
    load();
    return () => { unsubModel(); unsubRefresh(); };
  }, [store]);

  // ★ beforeunload 草稿兜底：刷新/关页瞬间，未同步修改写入 localStorage（绝不丢）；已同步则清草稿
  useEffect(() => {
    const onBeforeUnload = () => {
      const st = store.getState();
      if (!st.currentModel?.id) return;
      if (st.savedFully) clearDraft(st.currentModel.id);
      else if (st.annotations.length > 0) saveDraft(st.currentModel.id, st.annotations);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [store]);

  return <EditorStoreContext.Provider value={store}>{children}</EditorStoreContext.Provider>;
};
