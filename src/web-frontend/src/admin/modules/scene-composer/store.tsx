/**
 * 场景编排器 —— 前端状态内核
 *
 * 职责边界（单一职责：本文件只管**当前文档的编辑**）
 *   · 文档编辑 + 撤销/重做        → 本文件
 *   · 保存调度（防抖/串行/离线）  → hooks/useAutoSave
 *   · 场景存续（列表/切换/发布）  → hooks/useSceneSession
 *   · 数据访问（REST）            → api.ts
 *
 * 后端三表（scenes / scene_instances / scene_annotations）已于 2026-09-11 落地，
 * 编辑内容自动保存到服务端；后端不可达时自动降级为浏览器本地暂存（内容不丢）。
 *
 * @date 2026-09-11
 */
import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { SceneDocument, SceneInstance, RoomRef, SceneInfo, InstanceTransform, ModelTransformParams, CameraPose } from './types';
import { createEmptyScene, normalizeSceneDocument, ROOM_SELECTION_ID } from './types';
import { useAutoSave, type SaveState } from './hooks/useAutoSave';
import { useSceneSession } from './hooks/useSceneSession';
import type { PublishResult, SceneSummary } from './api';

const HISTORY_LIMIT = 50;

interface ComposerState {
  doc: SceneDocument;
  selectedId: string | null;
  /** ★ 选择来源：canvas=画布点选（挂 Gizmo 编辑）；list=左栏点击（镜头定位，不挂 Gizmo） */
  selectSource: 'canvas' | 'list' | null;
  /** 每次选择自增——重复点击同一列表项也能再次触发镜头定位 */
  selectSeq: number;
  past: SceneDocument[];
  future: SceneDocument[];
}

interface ComposerApi {
  // —— 文档 ——
  doc: SceneDocument;
  selectedId: string | null;
  selectSource: 'canvas' | 'list' | null;
  /** 每次选择自增（供「重复点击同一项再次定位镜头」监听） */
  selectSeq: number;
  selected: SceneInstance | null;
  canUndo: boolean;
  canRedo: boolean;
  commit: (updater: (doc: SceneDocument) => SceneDocument) => void;
  /** 不做历史记录的静默变更（如渲染器回填模型原高） */
  silent: (updater: (doc: SceneDocument) => SceneDocument) => void;
  undo: () => void;
  redo: () => void;
  /** 选择实例/底模；source 区分画布点选（挂 Gizmo）与左栏点击（镜头定位） */
  select: (instanceId: string | null, source?: 'canvas' | 'list') => void;
  setRoom: (room: RoomRef | null) => void;
  /** 设置场景级模型朝向覆盖（纠正倒立，不修改原模型数据） */
  setRoomOverrideTransform: (override: ModelTransformParams | undefined) => void;
  addInstance: (inst: SceneInstance) => void;
  removeInstance: (instanceId: string) => void;
  updateTransform: (instanceId: string, patch: Partial<InstanceTransform>) => void;
  updateFit: (instanceId: string, patch: Partial<SceneInstance['fit']>) => void;
  updateInfo: (instanceId: string, patch: Partial<SceneInfo>) => void;
  updateAlias: (instanceId: string, alias: string) => void;
  /** ★ 设置拍照海报 + 镜头坐标（配对更新） */
  setPoster: (instanceId: string, posterImage: string | null, shotCamera: CameraPose | null) => void;
  setHotspot: (instanceId: string, anchor: [number, number, number] | null) => void;
  addNote: (instanceId: string, title: string, anchor: [number, number, number]) => void;
  removeNote: (instanceId: string, noteId: string) => void;
  renameScene: (name: string) => void;
  reorderInstance: (instanceId: string, delta: -1 | 1) => void;
  resetScene: () => void;
  // —— 场景存续 ——
  sceneId: string | null;
  scenes: SceneSummary[];
  loading: boolean;
  notice: string | null;
  setNotice: (text: string | null) => void;
  switchScene: (id: string) => Promise<void>;
  newScene: (name?: string) => Promise<void>;
  deleteScene: (id: string) => Promise<void>;
  publish: () => Promise<PublishResult>;
  reload: () => Promise<void>;
  // —— 保存状态 ——
  saveState: SaveState;
  saveMessage: string | null;
  savedAt: Date | null;
  dirty: boolean;
  saveNow: () => Promise<void>;
}

const Ctx = createContext<ComposerApi | null>(null);

/** 更新实例并刷新时间戳 */
function mapInstance(
  doc: SceneDocument,
  instanceId: string,
  fn: (inst: SceneInstance) => SceneInstance,
): SceneDocument {
  return {
    ...doc,
    updatedAt: new Date().toISOString(),
    instances: doc.instances.map((it) => (it.instanceId === instanceId ? fn(it) : it)),
  };
}

/** 重新分配编号 01…N（按当前列表顺序，规格 §4 M3「序号自动分配」） */
export function resequence(doc: SceneDocument): SceneDocument {
  return {
    ...doc,
    instances: doc.instances.map((it, i) => ({
      ...it,
      hotspot: it.hotspot ? { ...it.hotspot, seq: i + 1 } : null,
    })),
  };
}

export function SceneComposerProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<ComposerState>(() => ({
    doc: createEmptyScene(),
    selectedId: null,
    selectSource: null,
    selectSeq: 0,
    past: [],
    future: [],
  }));
  const [sceneId, setSceneId] = useState<string | null>(null);

  const {
    state: saveState, message: saveMessage, savedAt, dirty,
    flush, skipNext, setVersion, markClean,
  } = useAutoSave(state.doc, sceneId);

  /** 把文档灌入编辑器。serverBacked=false 表示本地草稿（不写服务端） */
  const hydrate = useCallback(
    (doc: SceneDocument, version?: number, serverBacked = true) => {
      skipNext(); // 载入本身不是「编辑」，不该触发保存
      setSceneId(serverBacked ? doc.id : null);
      setVersion(serverBacked ? (version ?? doc.version) : undefined);
      // ★ 旧契约归一：rotationY（单轴）→ rotation（完整欧拉），本地草稿/旧缓存兜底
      // ★ 默认选中「空间底模」：进入即可看到底模信息与机位，而不是一屏非阻断体检提示
      const normalized = normalizeSceneDocument(doc);
      setState({
        doc: normalized,
        selectedId: normalized.room ? ROOM_SELECTION_ID : null,
        selectSource: null,
        selectSeq: 0,
        past: [],
        future: [],
      });
    },
    [skipNext, setVersion],
  );

  const commit = useCallback((updater: (doc: SceneDocument) => SceneDocument) => {
    setState((s) => {
      const next = resequence(updater(s.doc));
      return {
        ...s,
        doc: next,
        past: [...s.past.slice(-(HISTORY_LIMIT - 1)), s.doc],
        future: [],
      };
    });
  }, []);

  const silent = useCallback((updater: (doc: SceneDocument) => SceneDocument) => {
    setState((s) => ({ ...s, doc: updater(s.doc) }));
  }, []);

  const undo = useCallback(() => {
    setState((s) => {
      if (s.past.length === 0) return s;
      const prev = s.past[s.past.length - 1];
      return {
        ...s,
        doc: prev,
        past: s.past.slice(0, -1),
        future: [s.doc, ...s.future].slice(0, HISTORY_LIMIT),
      };
    });
  }, []);

  const redo = useCallback(() => {
    setState((s) => {
      if (s.future.length === 0) return s;
      const [next, ...rest] = s.future;
      return { ...s, doc: next, past: [...s.past, s.doc].slice(-HISTORY_LIMIT), future: rest };
    });
  }, []);

  const session = useSceneSession({
    sceneId,
    hydrate,
    flush,
    setVersion,
    markClean,
    patchDoc: silent,
    skipNext,
  });

  const api = useMemo<ComposerApi>(() => {
    const { doc, selectedId, selectSource, past, future } = state;
    return {
      doc,
      selectedId,
      selectSource,
      selectSeq: state.selectSeq,
      selected: doc.instances.find((it) => it.instanceId === selectedId) ?? null,
      canUndo: past.length > 0,
      canRedo: future.length > 0,
      commit,
      silent,
      undo,
      redo,
      select: (instanceId, source) =>
        setState((s) => ({
          ...s,
          selectedId: instanceId,
          selectSource: instanceId ? (source ?? 'canvas') : null,
          selectSeq: s.selectSeq + 1,
        })),
      setRoom: (room) => commit((d) => ({ ...d, room })),
      setRoomOverrideTransform: (override) =>
        commit((d) => {
          if (!d.room) return d;
          return { ...d, room: { ...d.room, overrideTransform: override } };
        }),
      addInstance: (inst) => {
        commit((d) => ({ ...d, instances: [...d.instances, inst] }));
        // ★ 新增商品视同「左栏选择」：镜头飞过去看位置（不直接挂 Gizmo，画布点选后再编辑）
        setState((s) => ({ ...s, selectedId: inst.instanceId, selectSource: 'list', selectSeq: s.selectSeq + 1 }));
      },
      removeInstance: (instanceId) =>
        commit((d) => ({ ...d, instances: d.instances.filter((it) => it.instanceId !== instanceId) })),
      updateTransform: (instanceId, patch) =>
        commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, transform: { ...it.transform, ...patch } }))),
      updateFit: (instanceId, patch) =>
        commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, fit: { ...it.fit, ...patch } }))),
      updateInfo: (instanceId, patch) =>
        commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, info: { ...it.info, ...patch } }))),
      updateAlias: (instanceId, alias) => commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, alias }))),
      setPoster: (instanceId, posterImage, shotCamera) =>
        commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, posterImage, shotCamera }))),
      setHotspot: (instanceId, anchor) =>
        commit((d) =>
          mapInstance(d, instanceId, (it) => ({
            ...it,
            hotspot: anchor
              ? { seq: it.hotspot?.seq ?? 999, anchor, offsetAlong: it.hotspot?.offsetAlong ?? 0.03 }
              : null,
          })),
        ),
      addNote: (instanceId, title, anchor) =>
        commit((d) =>
          mapInstance(d, instanceId, (it) => ({
            ...it,
            notes: [...it.notes, { id: `note-${Date.now().toString(36)}`, title, anchor }],
          })),
        ),
      removeNote: (instanceId, noteId) =>
        commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, notes: it.notes.filter((n) => n.id !== noteId) }))),
      renameScene: (name) => commit((d) => ({ ...d, name })),
      reorderInstance: (instanceId, delta) =>
        commit((d) => {
          const idx = d.instances.findIndex((it) => it.instanceId === instanceId);
          const to = idx + delta;
          if (idx < 0 || to < 0 || to >= d.instances.length) return d;
          const list = [...d.instances];
          [list[idx], list[to]] = [list[to], list[idx]];
          return { ...d, instances: list };
        }),
      // ★ 清空必须**保留 id/status**：换新 id 会让服务端 PUT 404（本地草稿模式除外）
      resetScene: () => commit((d) => ({ ...createEmptyScene(d.name), id: d.id, status: d.status })),
      // —— 场景存续 ——
      sceneId,
      scenes: session.scenes,
      loading: session.loading,
      notice: session.notice,
      setNotice: session.setNotice,
      switchScene: session.switchScene,
      newScene: session.newScene,
      deleteScene: session.deleteScene,
      // ★ 发布前先把防抖中的编辑落库：发布快照由后端从数据库实时构建，
      //   若 900ms 防抖未到就点「发布」，最后几次编辑（如空间介绍）会漏出快照
      publish: async () => {
        await flush();
        return session.publish();
      },
      reload: session.reload,
      // —— 保存状态 ——
      saveState,
      saveMessage,
      savedAt,
      dirty,
      saveNow: flush,
    };
  }, [state, sceneId, session, saveState, saveMessage, savedAt, dirty, flush, commit, silent, undo, redo]);

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useComposer(): ComposerApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useComposer 必须在 <SceneComposerProvider> 内使用');
  return ctx;
}
