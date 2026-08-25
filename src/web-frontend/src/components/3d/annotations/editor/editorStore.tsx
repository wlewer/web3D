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
import { fetchAnnotations, saveAnnotations } from '../api/annotation.api';
import { buildApiUrl } from '../../../../utils/apiConfig';
import { useTranslation } from '../../../../i18n';
import type { AnnotationModalData } from '../AnnotationEditModal';
import {
  DEFAULT_BACKGROUND, DEFAULT_DECORATION, DEFAULT_TOOL_DEFAULTS,
  type BackgroundSettings, type DecorationSettings, type ExtendedAnnotation,
  type ToolDefaults, type ToolType,
} from './editorTypes';
import { COLOR_PRESETS, defaultAnnotationTitle } from './toolConfig';
import { useToast } from './ToastProvider';
import { type ViewerInMsg, isViewerOutMsg } from './viewerProtocol';
import { logAction } from '../../../../utils/actionLogger';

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
  save: () => Promise<void>;
  exportJSON: () => void;
  importJSON: (json: string) => void;
  editable: boolean;
  pendingPick: [number, number, number] | null;
  /** ★ E2：pendingPick 对应的表面法线（模型局部坐标），创建标注时写入 annotation.normal */
  pendingNormal: [number, number, number] | null;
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
  updateAnnotation: (id: string, patch: Partial<ExtendedAnnotation>) => void;
  engineReady: boolean;
  postToEngine: (msg: ViewerInMsg) => void;
  background: BackgroundSettings;
  decoration: DecorationSettings;
  setBackground: (updater: (prev: BackgroundSettings) => BackgroundSettings) => void;
  setDecoration: (updater: (prev: DecorationSettings) => DecorationSettings) => void;
  showSwitcher: boolean;
  setShowSwitcher: (b: boolean) => void;
  // ★ 第 8 轮：右侧栏整体收拢/展开（用户要求 ☰ 收拢整个右侧面板让画布扩大）
  rightCollapsed: boolean;
  toggleRightPanel: () => void;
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

/** 两点中点（模型局部坐标） */
const midPoint = (a: [number, number, number], b: [number, number, number]): [number, number, number] =>
  [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
/** 两点欧氏距离 */
const distBetween = (a: [number, number, number], b: [number, number, number]): number =>
  Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
/** 多点质心 */
const centroidOf = (pts: [number, number, number][]): [number, number, number] => {
  if (pts.length === 0) return [0, 0, 0];
  const sum = pts.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]);
  return [sum[0] / pts.length, sum[1] / pts.length, sum[2] / pts.length];
};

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
      loadModels: async () => {
        set({ loading: true, error: null });
        try {
          const data = await fetchPublicModels();
          const list = Array.isArray(data) ? data : [];
          set({ models: list });
          const prev = get().currentModel;
          const target =
            (prev && list.find((m) => m.id === prev.id)
              ? prev
              : init.defaultModelId
                ? list.find((m) => m.id === init.defaultModelId)
                : undefined) ?? list[0] ?? null;
          set({ currentModel: target });
        } catch (e: any) {
          const msg = String(e?.message ?? e);
          set({ error: msg });
          get()._toast.error(init.isZh ? `模型加载失败：${msg}` : `Models failed: ${msg}`);
        } finally {
          set({ loading: false });
        }
      },
      setCurrentModel: (m) => set({ currentModel: m, engineReady: false }),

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
        if (t !== 'pin') {
          s.postToEngine({ type: 'pick', enable: false });
          set({ placingMode: false });
        }
        // 切到选择/图层这类纯浏览工具时，同时退出绘图态
        if ((t === 'select' || t === 'layer') && s.cancelDraw) {
          s.cancelDraw();
        }
        set({ activeTool: t });
        // 切到标注工具直接进入拾取
        if (t === 'pin') {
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
      save: async () => {
        const s = get();
        if (!s.currentModel?.id || s.saving) return;
        logAction('annotation:save', { model: s.currentModel.id, count: s.annotations.length });
        set({ saving: true, saveBanner: s.isZh ? '💾 正在保存...' : '💾 Saving...' });
        try {
          const token = localStorage.getItem('token') || '';
          if (!token) {
            set({ saveBanner: s.isZh ? 'ℹ️ 本地编辑中，登录后可同步到云端' : 'ℹ️ Local edits, sign in to sync' });
            return;
          }
          // 剥离同步元数据（syncUuid/syncVersion/_deleted），避免污染老 REST 的 annotation blob
          const forBackend = s.annotations.map((a) => {
            const { syncUuid, syncVersion, _deleted, ...rest } = a as Record<string, any>;
            void syncUuid; void syncVersion; void _deleted;
            return { ...rest, updatedAt: new Date().toISOString() };
          });
          await saveAnnotations(s.currentModel.id, forBackend, token);
          const existingMeta = s.currentModel.metadata_json || {};
          const nextMeta = { ...existingMeta, annotations: forBackend };
          try {
            await fetch(buildApiUrl(`/models/${s.currentModel.id}`), {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ metadata_json: nextMeta }),
            });
          } catch { /* blob 镜像失败不影响主真源 */ }
          set((st) => ({
            currentModel: st.currentModel ? { ...st.currentModel, metadata_json: nextMeta } : st.currentModel,
            saveBanner: s.isZh ? '✅ 已保存' : '✅ Saved',
            refreshKey: st.refreshKey + 1,
          }));
        } catch (e: any) {
          const status = String(e?.message ?? e);
          set({ saveBanner: s.isZh ? `⚠️ 保存失败 ${status}` : `⚠️ Save failed ${status}` });
          get()._toast.error(s.isZh ? `保存失败：${status}` : `Save failed: ${status}`);
        } finally {
          set({ saving: false });
        }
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
        if (!s.editing || (tool !== 'rect' && tool !== 'measure' && tool !== 'shape')) return;
        set({
          activeTool: tool,
          drawMode: tool,
          drawPoints: [],
          drawHint:
            tool === 'shape'
              ? (s.isZh ? '点击模型添加顶点，回车/完成按钮结束' : 'Click to add vertex, Enter to finish')
              : (s.isZh
                  ? `点击模型表面选${tool === 'rect' ? '两角' : '两端点'}`
                  : `Click surface for 2 ${tool === 'rect' ? 'corners' : 'points'}`),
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
                  ...(data.media?.width ? { mediaWidth: data.media.width } : {}),
                  ...(data.media?.height ? { mediaHeight: data.media.height } : {}),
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
        if ((s.drawMode === 'rect' || s.drawMode === 'measure') && pts.length === 2) {
          const [a, b] = pts;
          const center = midPoint(a, b);
          if (s.drawMode === 'rect') {
            const corners: [number, number, number][] = [
              [a[0], a[1], a[2]], [b[0], a[1], a[2]], [b[0], b[1], a[2]], [a[0], b[1], a[2]],
            ];
            s.placeAnnotationAt(center, {
              type: 'rect', corners,
              title: s.isZh ? `楼栋框 ${s.annotations.length + 1}` : `Rect ${s.annotations.length + 1}`,
            });
          } else {
            const dist = distBetween(a, b);
            s.placeAnnotationAt(center, {
              type: 'measure', points: pts, measureValue: dist, measureUnit: 'm',
              title: s.isZh ? `测距 ${s.annotations.length + 1}` : `Measure ${s.annotations.length + 1}`,
            });
          }
          s.endDraw();
        } else {
          set({ drawPoints: pts });
          set({
            drawHint:
              s.drawMode === 'shape'
                ? (s.isZh ? `已选 ${pts.length} 顶点，回车/完成按钮结束` : `${pts.length} vertices, Enter to finish`)
                : (s.isZh ? `已选 ${pts.length}/2 点` : `${pts.length}/2 points`),
          });
          s.postToEngine({ type: 'pick', once: true });
        }
      },
      completeDraw: () => {
        const s = get();
        if (s.drawMode !== 'shape') { s.endDraw(); return; }
        const pts = s.drawPoints;
        if (pts.length >= 3) {
          s.placeAnnotationAt(centroidOf(pts), {
            type: 'shape', points: pts,
            title: s.isZh ? `区域 ${s.annotations.length + 1}` : `Shape ${s.annotations.length + 1}`,
          });
        }
        s.endDraw();
      },

      // ---------- CRUD ----------
      placeAnnotationAt: (pos, patch) => {
        const s = get();
        logAction('annotation:place', { pos: pos.map((v) => +v.toFixed(3)), hasMedia: !!patch?.media, type: patch?.type ?? 'pin' });
        const seqNum = s.annotations.length + 1;
        const baseAnn: ExtendedAnnotation = {
          id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: patch?.type ?? (s.activeTool === 'select' ? 'pin' : (s.activeTool as ExtendedAnnotation['type'])),
          number: seqNum,
          title: patch?.title ?? defaultAnnotationTitle(s.activeTool, seqNum, s.isZh),
          subtitle: patch?.subtitle,
          description: patch?.description ?? '',
          position: pos,
          normal: patch?.normal,
          corners: patch?.corners,
          points: patch?.points ?? [pos],
          measureValue: patch?.measureValue,
          measureUnit: patch?.measureUnit,
          links: patch?.links,
          media: patch?.media,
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
        };
        if (s.activeTool === 'measure') {
          baseAnn.measureValue = 10; baseAnn.standardValue = 10;
        } else if (s.activeTool === 'shape') {
          baseAnn.measureValue = 1; baseAnn.measureUnit = 'm'; baseAnn.standardValue = 1;
        } else if (s.activeTool === 'text') {
          baseAnn.richContent = s.isZh ? '这是一段说明文字...' : 'Some description...';
          baseAnn.decorBg = 'rgba(15,17,23,0.92)';
        }
        const curType = baseAnn.type || 'pin';
        const defaults = s.toolDefaults[curType] || {};
        if (defaults.size) baseAnn.size = defaults.size;
        if (defaults.color) baseAnn.color = defaults.color;
        if (defaults.animation) baseAnn.animation = defaults.animation;
        if (defaults.fontSize) baseAnn.decorFontSize = defaults.fontSize;
        if (defaults.bg) baseAnn.decorBg = defaults.bg;
        if (defaults.align) baseAnn.align = defaults.align;
        if (defaults.unit) baseAnn.measureUnit = defaults.unit;
        if (defaults.decimals !== undefined) baseAnn.decimals = defaults.decimals;
        if (defaults.showValue !== undefined) baseAnn.showValue = defaults.showValue;
        if (defaults.fill) baseAnn.fill = defaults.fill;
        if (defaults.stroke) baseAnn.decorLeader = defaults.stroke;
        if (defaults.borderStyle) baseAnn.decorBorder = defaults.borderStyle;
        if (defaults.fillOpacity !== undefined) baseAnn.fillOpacity = defaults.fillOpacity;
        // ★ 从 media 对象提取图片自然宽高 → mediaWidth/mediaHeight（修复图片变形根因）
        if (patch.media?.width && patch.media?.height) {
          baseAnn.mediaWidth = patch.media.width;
          baseAnn.mediaHeight = patch.media.height;
        }

        s.pushUndo(s.annotations);
        set((st) => ({ annotations: [...st.annotations, baseAnn], selectedIds: new Set([baseAnn.id]) }));
        // ★ 媒体标注：通知 viewer26 创建贴墙平面（真实 3D 贴墙渲染）
        if (baseAnn.media?.dataUrl) {
          get().postToEngine({
            type: 'media:upsert',
            annId: baseAnn.id,
            dataUrl: baseAnn.media.dataUrl,
            position: pos,
            normal: (patch?.normal as any) ?? null,
            width: (baseAnn.mediaWidth ?? 40) / 100,
            height: (baseAnn.mediaHeight ?? 40) / 100,
            mediaType: baseAnn.media.type,
          });
        }
      },
      deleteAnnotation: (id) => {
        const s = get();
        s.pushUndo(s.annotations);
        set((st) => ({
          annotations: st.annotations.filter((a) => a.id !== id),
          selectedIds: new Set([...st.selectedIds].filter((x) => x !== id)),
        }));
        // ★ 媒体标注删除 → 通知 viewer26 移除贴墙平面
        get().postToEngine({ type: 'media:remove', annId: id });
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
      updateAnnotation: (id, patch) => {
        set((st) => ({ annotations: st.annotations.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
        // ★ 媒体标注位置/尺寸变化 → 同步 viewer26 贴墙平面
        const a = get().annotations.find((x) => x.id === id);
        if (a?.media?.dataUrl && (patch.position || patch.mediaWidth || patch.mediaHeight)) {
          get().postToEngine({
            type: 'media:upsert',
            annId: id,
            dataUrl: a.media.dataUrl,
            position: a.position,
            normal: (a as any).normal ?? null,
            width: (a.mediaWidth ?? 40) / 100,
            height: (a.mediaHeight ?? 40) / 100,
            mediaType: a.media.type,
          });
        }
      },

      // ---------- 加载标注（store action，供 Provider 订阅触发） ----------
      loadAnnotations: async () => {
        const s = get();
        if (!s.currentModel?.id) return;
        let arr: any[] = [];
        try {
          arr = await fetchAnnotations(s.currentModel.id, localStorage.getItem('token') || undefined);
        } catch {
          arr = [];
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
        set({ annotations: list, selectedIds: new Set() });
      },
      setAnnotations: (list) => set({ annotations: list }),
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
      // ★ 第 8 轮：右侧面板整体收拢
      rightCollapsed: false,
      toggleRightPanel: () => set((s) => ({ rightCollapsed: !s.rightCollapsed })),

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
            set({ pendingPick: pos, pendingNormal: normal, placingMode: false, editModalOpen: true });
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
        if (e.key === 'Delete' || e.key === 'Backspace') {
          s.deleteSelected();
          return;
        }
        if (!s.editing) return;
        const toolMap: Record<string, ToolType> = { v: 'select', p: 'pin', t: 'text', m: 'measure', r: 'rect', g: 'shape', l: 'layer' };
        const tool = toolMap[e.key.toLowerCase()];
        if (tool) {
          s.setActiveTool(tool);
          if (tool === 'pin') s.startPick();
          else if (tool === 'rect' || tool === 'measure' || tool === 'shape') s.startDraw(tool);
        }
        if (e.key === 'Escape') set({ selectedIds: new Set() });
      },
    })),
  );
}

// ---------- React 绑定（context + hooks） ----------

const EditorStoreContext = createContext<ReturnType<typeof createEditorStore> | null>(null);

/** 细粒度订阅（D3-3 目标：真正消除全树重渲染） */
export function useEditorStore<T>(selector: (s: EditorStore) => T): T {
  const store = useContext(EditorStoreContext);
  if (!store) throw new Error('useEditorStore must be used within AnnotationEditorProvider');
  return useStore(store, selector);
}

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
  const defaultModelId = cfg.default_model_id as string | undefined;
  const presetAnnotationsJson = useMemo(() => {
    const raw = cfg.annotations_json;
    return typeof raw === 'string' ? raw : raw ? JSON.stringify(raw) : '';
  }, [cfg.annotations_json]);

  const storeRef = useRef<ReturnType<typeof createEditorStore> | null>(null);
  if (!storeRef.current) {
    storeRef.current = createEditorStore({ isZh, toast, editable, presetAnnotationsJson, defaultModelId });
  }
  const store = storeRef.current;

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    const unsubAnn = store.subscribe(
      (s) => s.annotations,
      () => { /* 渲染交由 AnnotationLayer，无需向引擎推送 */ },
    );
    const unsubBg = store.subscribe(
      (s) => s.background,
      (bg) => {
        const s = store.getState();
        if (!s.engineReady || !bg.applyToEngine) return;
        if (bg.mode === 'color') s.postToEngine({ type: 'background', mode: 'color', color: bg.color });
        else if (bg.mode === 'gradient') s.postToEngine({ type: 'background', mode: 'gradient', gradient: bg.gradient });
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

  return <EditorStoreContext.Provider value={store}>{children}</EditorStoreContext.Provider>;
};
