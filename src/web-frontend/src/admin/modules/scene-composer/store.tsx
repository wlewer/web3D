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
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { SceneDocument, SceneInstance, SceneNote, RoomRef, SceneInfo, InstanceMotion, InstanceTransform, ModelTransformParams, CameraPose, ModelRef, ScenePanel, SceneCard, OverlaySettings, TwinSettings, SceneFence } from './types';
import { attachDefaultHotspot, cameraPoseFromModel, copySceneInstance, createEmptyScene, normalizeSceneDocument, ROOM_SELECTION_ID, cardsOf, withPanelCullM } from './types';
import { useAutoSave, type FlushOutcome, type SaveState } from './hooks/useAutoSave';
import { useSceneSession } from './hooks/useSceneSession';
import { useCanvasWorkspace, readSceneIdFromUrl } from './hooks/useCanvasWorkspace';
import type { PublishResult, SceneSummary } from './api';

const HISTORY_LIMIT = 50;

interface ComposerState {
  doc: SceneDocument;
  selectedId: string | null;
  /** ★ 选择来源：canvas=画布点选（挂 Gizmo 编辑）；list=左栏点击（镜头定位，不挂 Gizmo） */
  selectSource: 'canvas' | 'list' | 'idle' | null;
  /** 每次选择自增——重复点击同一列表项也能再次触发镜头定位 */
  selectSeq: number;
  past: SceneDocument[];
  future: SceneDocument[];
  /**
   * ★ T-16：模型库已知模型 id 集合（`syncModelRefs` 对账时写入）。
   *   `null` = **尚未对账**，此时体检**不得**报缺件（否则会在加载途中误报"模型已删"）。
   *   场景文档里存的是**软引用**，模型被删后引用会变哑——这是唯一能识别的地方。
   */
  libraryModelIds: Set<string> | null;
}

interface ComposerApi {
  // —— 文档 ——
  doc: SceneDocument;
  selectedId: string | null;
  selectSource: 'canvas' | 'list' | 'idle' | null;
  /** 每次选择自增（供「重复点击同一项再次定位镜头」监听） */
  selectSeq: number;
  selected: SceneInstance | null;
  canUndo: boolean;
  canRedo: boolean;
  /** 记一步撤销。`baseline`＝拖拽类编辑的起点快照：拖拽中 silent() 已把 live doc 改成中途态，
   *  松手若用当前态入栈＝撤销等于没撤（取证见 tests/_gizmo_undo_probe.mjs） */
  commit: (updater: (doc: SceneDocument) => SceneDocument, baseline?: SceneDocument | null) => void;
  /** 不做历史记录的静默变更（如渲染器回填模型原高） */
  silent: (updater: (doc: SceneDocument) => SceneDocument) => void;
  undo: () => void;
  redo: () => void;
  /** 选择实例/底模；source 区分画布点选（挂 Gizmo）与左栏点击（镜头定位） */
  select: (instanceId: string | null, source?: 'canvas' | 'list' | 'idle') => void;
  /** 清空实例/底模选中，但**不递增 selectSeq**（供面板选择使用，避免清掉 panel 选中） */
  clearSelection: () => void;
  setRoom: (room: RoomRef | null) => void;
  /** 设置场景级模型朝向覆盖（纠正倒立，不修改原模型数据） */
  setRoomOverrideTransform: (override: ModelTransformParams | undefined) => void;
  addInstance: (inst: SceneInstance) => void;
  /** 复制实例（新 id / 新 note id / 位置轻移），并自动选中副本 */
  duplicateInstance: (instanceId: string) => void;
  removeInstance: (instanceId: string) => void;
  /** ★ 实例模型引用自愈：按 modelId 对账模型库最新资产（silent），返回修复的实例数 */
  syncModelRefs: (assets: ModelRef[]) => number;
  /**
   * ★ T-16：模型库已知 id 集合（对账后写入）；`null` = 尚未对账，体检不报缺件。
   *   消费方：`checkSceneHealth(doc, libraryModelIds ?? undefined)`。
   */
  libraryModelIds: Set<string> | null;
  updateTransform: (instanceId: string, patch: Partial<InstanceTransform>) => void;
  updateFit: (instanceId: string, patch: Partial<SceneInstance['fit']>) => void;
  updateInfo: (instanceId: string, patch: Partial<SceneInfo>) => void;
  updateAlias: (instanceId: string, alias: string) => void;
  /**
   * ★ 实例动效（2026-09-24）：整体替换 motion。
   *   传 undefined = 清除动效（**删键**而非写 undefined，文档保持干净）；
   *   参数经 `sanitizeMotion` 归一后落库（非法值一律回退缺省）。
   */
  updateMotion: (instanceId: string, motion: InstanceMotion | undefined) => void;
  /** ★ 设置拍照海报 + 镜头坐标（配对更新） */
  setPoster: (instanceId: string, posterImage: string | null, shotCamera: CameraPose | null) => void;
  // ── 数据面板 CRUD（S2）：面板是**文档级实体**（与实例解耦），全部走 commit 进撤销栈 ──
  addPanel: (panel: ScenePanel) => void;
  /** 局部更新（binding 需整对象替换）；patch 不允许改 id */
  updatePanel: (id: string, patch: Partial<Omit<ScenePanel, 'id'>>) => void;
  removePanel: (id: string) => void;
  // ── 轻量卡片 CRUD（2026-11-07 M0）：落 `doc.data.cards`，与面板同为文档级实体 ──
  addCard: (card: SceneCard) => void;
  /** 局部更新（binding 需整对象替换）；patch 不允许改 id */
  updateCard: (id: string, patch: Partial<Omit<SceneCard, 'id'>>) => void;
  removeCard: (id: string) => void;
  /** 悬浮层场景级设置（渲染模式会改变输出 ⇒ 属场景数据，不是 EditorPrefs） */
  setOverlay: (patch: Partial<OverlaySettings>) => void;
  /** 作业空间编排（整体替换；无 spaces = 前台不渲染导航，旧场景零变化） */
  setTwin: (twin: TwinSettings | null) => void;
  /** 电子围栏（整体替换；空数组 = 不下发 fences 键，前台零变化） */
  setFences: (fences: SceneFence[]) => void;
  /**
   * ★ 看板剔除阈值：**一次 commit 同时写顶层投影与 `data.panel.cullM` 真源**。
   *   分两个入口各写一次，就会留下"只改了一处"的窗口 —— 那正是 panelCullM
   *   当年"编辑器有值、清单永远 None"的成因结构。
   */
  setPanelCullM: (cullM: number) => void;
  setHotspot: (instanceId: string, anchor: [number, number, number] | null) => void;
  addNote: (instanceId: string, title: string, anchor: [number, number, number]) => void;
  removeNote: (instanceId: string, noteId: string) => void;
  /**
   * ★ 子标注更新（标题/正文/配图/展签形态/大小/锚点统一 patch）
   * title 传空串时保持原题（防前台无名胶囊）；description 可清空；imageUrl 传 null 清配图；
   * style 决定 3D 展签形态（auto/pole/leader）；badgeSize = 徽章直径（米，直接输入）；
   * anchor = 实例局部坐标（数值挪移展签；渲染层走 setAnchor 零纹理快路径）。
   */
  updateNote: (
    instanceId: string,
    noteId: string,
    patch: Partial<Pick<SceneNote, 'title' | 'description' | 'imageUrl' | 'style' | 'badgeSize' | 'anchor'>>,
  ) => void;
  renameScene: (name: string) => void;
  reorderInstance: (instanceId: string, delta: -1 | 1) => void;
  resetScene: () => void;
  // —— 场景存续 ——
  sceneId: string | null;
  scenes: SceneSummary[];
  loading: boolean;
  notice: string | null;
  setNotice: (text: string | null) => void;
  switchScene: (id: string) => Promise<boolean>;
  newScene: (name?: string) => Promise<string | null>;
  /** 软删画板；preferNext = 删除激活项后优先载入的画板；返回是否删除成功 */
  deleteScene: (id: string, preferNext?: string) => Promise<boolean>;
  publish: () => Promise<PublishResult>;
  reload: () => Promise<void>;
  // —— 画板工作区（§14.2/§14.3：槽位 ≤3 / URL 同步 / 关闭不删数据 / 删除软删）——
  /** 工作区槽位（≤3，按顺序；已剔除失效项） */
  canvasSlots: SceneSummary[];
  /** 库中不在槽位的其余场景（「全部画板」下拉换入用） */
  otherScenes: SceneSummary[];
  /** 槽位是否已满（禁用「＋」） */
  canvasFull: boolean;
  /** 打开画板：已在槽位→切换；未满→入槽位并切换；已满/切换失败→false */
  openCanvas: (id: string) => Promise<boolean>;
  /**
   * 关闭画板：仅移出工作区（不删数据），关闭激活项时顺位激活替代画板；
   * 返回 false = 被拒绝（库中已无其它画板可换入，工作区至少保留一个画板）。
   */
  closeCanvas: (id: string) => boolean;
  /** 删除画板：软删（调用方先过「删除决策表」提示）；返回是否删除成功 */
  removeCanvas: (id: string) => Promise<boolean>;
  /** 新建画板并激活入槽位；返回新 id（失败/已满 → null） */
  createCanvas: (name?: string) => Promise<string | null>;
  // —— 保存状态 ——
  saveState: SaveState;
  saveMessage: string | null;
  savedAt: Date | null;
  dirty: boolean;
  /** ★ S2-1：等待落地并返回结果（ok=false = 未落库，调用方须中止后续动作） */
  saveNow: () => Promise<FlushOutcome>;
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
    libraryModelIds: null,
  }));
  const [sceneId, setSceneId] = useState<string | null>(null);

  const {
    state: saveState, message: saveMessage, savedAt, dirty,
    flush, skipNext, setVersion, markClean,
  } = useAutoSave(state.doc, sceneId);

  // ★ 仅 DEV：Provider 重渲染计数（拖拽「不丝滑」的第一嫌疑就是它——api 的 useMemo 依赖
  //   state，任何 silent() 写文档都会换掉 api 引用 ⇒ 所有 useComposer() 消费者同步重渲染）。
  //   见 tests/_drag_perf_probe.mjs。
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __scPerf?: { storeRenders: number } };
    if (w.__scPerf) w.__scPerf.storeRenders += 1;
    else w.__scPerf = { storeRenders: 1 };
  });

  /** 把文档灌入编辑器。serverBacked=false 表示本地草稿（不写服务端） */
  const hydrate = useCallback(
    (doc: SceneDocument, version?: number, serverBacked = true) => {
      skipNext(); // 载入本身不是「编辑」，不该触发保存
      setSceneId(serverBacked ? doc.id : null);
      setVersion(serverBacked ? (version ?? doc.version) : undefined);
      // ★ 旧契约归一：rotationY（单轴）→ rotation（完整欧拉），本地草稿/旧缓存兜底
      // ★ 默认选中「空间底模」：进入即可看到底模信息与机位，而不是一屏非阻断体检提示
      const normalized = normalizeSceneDocument(doc);

      // ★ 旧场景自愈（2026-09-14）：底模已选但**未记录机位**时，采纳模型库自带的镜头
      //   （`models_3d.camera_params` 是取景的单一真源）。
      //   不自愈会双标：编辑器自动取景糊成一团、前台又用另一套取景。
      //   与 handlePick 采纳逻辑同源（cameraPoseFromModel），此处覆盖「本次上线前已存在」的场景。
      if (normalized.room && !normalized.room.defaultCamera) {
        const inherited = cameraPoseFromModel(normalized.room.model);
        if (inherited) normalized.room = { ...normalized.room, defaultCamera: inherited };
      }
      // ★ 2026-11-09（用户：导入后镜头"萎缩一团"）：老场景的 defaultCamera 是旧代码写的，
      //   只有 position/target 没有 fov —— 而模型库快照常是 fov=75。这里按模型参数自愈补齐，
      //   否则按默认 50 取景，看起来像贴脸/裁掉一半。
      if (normalized.room?.defaultCamera && normalized.room.defaultCamera.fov === undefined) {
        const meta = cameraPoseFromModel(normalized.room.model);
        if (typeof meta?.fov === 'number') {
          normalized.room = { ...normalized.room, defaultCamera: { ...normalized.room.defaultCamera, fov: meta.fov } };
        }
      }

      // 注意用函数式 setState：`libraryModelIds` 是**模型库级**状态（与当前文档无关），
      // 灌入新文档时必须保留，否则换场景后体检的「已删模型」检测会退回未对账态。
      setState((prev) => ({
        doc: normalized,
        selectedId: normalized.room ? ROOM_SELECTION_ID : null,
        selectSource: null,
        selectSeq: 0,
        past: [],
        future: [],
        libraryModelIds: prev.libraryModelIds,
      }));
    },
    [skipNext, setVersion],
  );

  const commit = useCallback((updater: (doc: SceneDocument) => SceneDocument, baseline?: SceneDocument | null) => {
    setState((s) => {
      const next = resequence(updater(s.doc));
      const pastDoc = baseline ?? s.doc;   // 起点快照入栈；没有就沿用当前态（非拖拽编辑的原语义）
      return {
        ...s,
        doc: next,
        past: [...s.past.slice(-(HISTORY_LIMIT - 1)), pastDoc],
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

  /**
   * ★ URL 指定画板只读一次（首屏 preference）：
   *   挂载时取值固定，避免后续 replaceState 改写 URL 触发 session 重新 bootstrap。
   *   （用 useMemo 而非 useRef(expr)：后者每次渲染都会执行一次 URL 解析。）
   */
  const preferredSceneId = useMemo(() => readSceneIdFromUrl(), []);

  const session = useSceneSession({
    sceneId,
    hydrate,
    flush,
    setVersion,
    markClean,
    patchDoc: silent,
    skipNext,
    preferredSceneId,
  });

  /**
   * ★ 画板工作区（§14.2/§14.3）：槽位 ≤3、URL 同步、失效对账、关闭/删除语义。
   * 与 session 分离：session 管文档存续，workspace 管工作区编排。
   */
  const workspace = useCanvasWorkspace({
    scenes: session.scenes,
    sceneId,
    switchScene: session.switchScene,
    newScene: session.newScene,
    deleteScene: session.deleteScene,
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
      libraryModelIds: state.libraryModelIds,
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
      clearSelection: () =>
        setState((s) => ({
          ...s,
          selectedId: null,
          selectSource: null,
        })),
      setRoom: (room) => commit((d) => ({ ...d, room })),
      setRoomOverrideTransform: (override) =>
        commit((d) => {
          if (!d.room) return d;
          return { ...d, room: { ...d.room, overrideTransform: override } };
        }),
      addInstance: (inst) => {
        // ★ 编号自动落（编号逻辑闭环，2026-10-23）：新建商品即挂默认热点，消除「未落热点」发布阻断弹框。
        //   已带 hotspot 的实例（测试/将来手动指定）原样保留；seq 由下方 commit→resequence 重写为列表序。
        const seeded = attachDefaultHotspot(inst);
        commit((d) => ({ ...d, instances: [...d.instances, seeded] }));
        // ★ 新增商品视同「左栏选择」：镜头飞过去看位置（不直接挂 Gizmo，画布点选后再编辑）
        setState((s) => ({ ...s, selectedId: inst.instanceId, selectSource: 'list', selectSeq: s.selectSeq + 1 }));
      },
      duplicateInstance: (instanceId) => {
        const source = state.doc.instances.find((it) => it.instanceId === instanceId);
        if (!source) return;
        const copy = copySceneInstance(source);
        commit((d) => ({ ...d, instances: [...d.instances, copy] }));
        setState((s) => ({
          ...s,
          selectedId: copy.instanceId,
          selectSource: 'list',
          selectSeq: s.selectSeq + 1,
        }));
      },
      removeInstance: (instanceId) =>
        commit((d) => ({ ...d, instances: d.instances.filter((it) => it.instanceId !== instanceId) })),
      /**
       * ★ 模型引用自愈（silent，不进撤销栈）：
       * 按 modelId 与模型库最新资产对账，URL/流式标记/格式/资产级朝向校正自动跟进。
       *
       * 背景：资产侧修正（如 PLY 转流式、加倒立校正、补存机位）后，场景里已摆放的实例若持有
       * 旧引用，会出现「画布不显示/姿态不对/机位丢失」——资产是这些字段的单一真源。
       *
       * ★ 2026-09-14 扩展：**底模也要照顾**。
       *   旧快照的 `room.model` 里没有 `cameraParams` 字段（该字段是本次新增），
       *   所以「选底模采纳机位」拿不到数据 → 中栏依旧自动取景糊成一团（用户实测：郴州别墅）。
       *   这里用模型库权威资产补齐 `cameraParams`，再据此补记 `room.defaultCamera`。
       *
       * 纪律：
       *   1. 只同步 model.* 引用字段，**绝不触碰实例摆放 transform**（用户场景数据）；
       *   2. **底模只补 `cameraParams`/`thumbnail`，不跟着改 url/format** —— 底模换 URL 会让
       *      整个中栏 viewer remount 并重载「整个空间」（代价远大于实例），而 URL 在选模时
       *      已由用户确定；机位才是本次真正缺失的一环。
       *
       * @returns 变更条数（实例 + 底模机位），>0 时自动保存会跟进落库
       */
      syncModelRefs: (assets) => {
        const byId = new Map(assets.map((a) => [a.modelId, a]));
        // ★ T-16：记录「模型库已知 id」——体检据此识别软引用已删模型（哑引用）
        setState((s) => ({ ...s, libraryModelIds: new Set(byId.keys()) }));
        let fixed = 0;
        silent((d) => {
          const instances = d.instances.map((it) => {
            const asset = it.model.modelId ? byId.get(it.model.modelId) : null;
            if (!asset) return it;
            const needsSync =
              it.model.url !== asset.url ||
              !!it.model.streaming !== !!asset.streaming ||
              it.model.format !== asset.format ||
              // ★ 2026-11-09：结构比较（引用比较每次 fetch 都"不等" ⇒ 每次进场景都无谓弄脏自动保存）
              JSON.stringify(it.model.modelTransform ?? null) !== JSON.stringify(asset.modelTransform ?? null);
            if (!needsSync) return it;
            fixed += 1;
            return {
              ...it,
              model: {
                ...it.model,
                url: asset.url,
                streaming: asset.streaming,
                format: asset.format,
                modelTransform: asset.modelTransform,
                thumbnail: asset.thumbnail ?? it.model.thumbnail,
              },
            };
          });

          // ── 底模：补 cameraParams + 资产级朝向校正 + 补记/跟随自带机位 ──
          let room = d.room;
          if (room) {
            const asset = room.model.modelId ? byId.get(room.model.modelId) : null;
            if (asset) {
              /**
               * ★ 2026-11-09（用户：模型库里的模型都是调好的，编辑器导入却倒立/歪斜）：
               *   `modelTransform`（后台「变换参数」的旋转/位移/缩放）是**资产级朝向的真源**，
               *   旧快照没有该字段 ⇒ 编辑器按原始坐标渲染 —— 正是"库里程调好的、进来倒立"。
               *   这里与实例同一把尺子：资产有值时对齐；资产没值不动（不擅自清掉快照）。
               */
              const sameMt = JSON.stringify(room.model.modelTransform ?? null) === JSON.stringify(asset.modelTransform ?? null);
              const needMt = !!asset.modelTransform && !sameMt;
              const needCam = !!asset.cameraParams && room.model.cameraParams !== asset.cameraParams;
              const needThumb = !!asset.thumbnail && room.model.thumbnail !== asset.thumbnail;
              if (needMt || needCam || needThumb) {
                room = {
                  ...room,
                  model: {
                    ...room.model,
                    ...(needMt ? { modelTransform: asset.modelTransform } : {}),
                    ...(needCam ? { cameraParams: asset.cameraParams } : {}),
                    ...(needThumb ? { thumbnail: asset.thumbnail } : {}),
                  },
                };
                fixed += 1;
              }
              // 机位：只在"没有机位 / 仍是模型自带机位"时跟随资产 —— 用户手动存过的机位绝不覆盖
              const isModelDefault = !room.defaultCamera || room.defaultCamera.id === 'model-default';
              if (isModelDefault) {
                const inherited = room.defaultCamera && !needCam
                  ? null // 参数没变：保留当前机位（避免重复写入）
                  : cameraPoseFromModel(room.model);
                if (inherited) {
                  room = { ...room, defaultCamera: inherited };
                  fixed += 1;
                }
              }
            }
          }

          return { ...d, instances, room };
        });
        return fixed;
      },
      updateTransform: (instanceId, patch) =>
        commit((d) => {
          // ★ S1-11：底模（__room__）也有 transform——拖拽 / transform 回写链路（SceneCanvas）都在写
          //   room.transform。旧实现只 map instances ⇒ 选中底模点「重置该变换」零变化却 push 撤销记录
          //   + 弹「已重置」（谎报成功，用户以为 Ctrl+Z 坏了）。此处补 room 分支，与实例同语义按模式重置。
          if (instanceId === ROOM_SELECTION_ID) {
            return d.room
              ? { ...d, room: { ...d.room, transform: { ...d.room.transform, ...patch } } }
              : d; // 无底模（空新建场景）：无可重置对象，原样返回（commit 仍会记一次撤销——与实例 stale id 的旧行为一致，不另行扩散改动）
          }
          return mapInstance(d, instanceId, (it) => ({ ...it, transform: { ...it.transform, ...patch } }));
        }),
      updateFit: (instanceId, patch) =>
        commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, fit: { ...it.fit, ...patch } }))),
      updateInfo: (instanceId, patch) =>
        commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, info: { ...it.info, ...patch } }))),
      updateAlias: (instanceId, alias) => commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, alias }))),
      // ★ 实例动效（2026-09-24）：清除时删键（不留 `motion: undefined` 脏键，JSON 化后文档干净）
      updateMotion: (instanceId, motion) =>
        commit((d) => mapInstance(d, instanceId, (it) => {
          const next: SceneInstance = { ...it };
          if (motion) next.motion = motion;
          else delete next.motion;
          return next;
        })),
      setPoster: (instanceId, posterImage, shotCamera) =>
        commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, posterImage, shotCamera }))),
      // ★ 数据面板 CRUD（S2）：数组一律**换新引用**（禁止 push 原地改），usePanelSurfaces 靠引用变化跟随
      addPanel: (panel) => commit((d) => ({ ...d, panels: [...(d.panels ?? []), panel] })),
      updatePanel: (id, patch) =>
        commit((d) => ({ ...d, panels: (d.panels ?? []).map((p) => (p.id === id ? { ...p, ...patch } : p)) })),
      removePanel: (id) => commit((d) => ({ ...d, panels: (d.panels ?? []).filter((p) => p.id !== id) })),
      // ★ 轻量卡片 CRUD（2026-11-07 M0）：与面板同纪律 —— 数组一律**换新引用**，
      //   悬浮层靠引用变化跟随重建；原地 push 会让"加了卡但画布不动"。
      addCard: (card) => commit((d) => ({ ...d, data: { ...d.data, cards: [...cardsOf(d.data), card] } })),
      updateCard: (id, patch) =>
        commit((d) => ({
          ...d,
          data: { ...d.data, cards: cardsOf(d.data).map((c) => (c.id === id ? { ...c, ...patch } : c)) },
        })),
      removeCard: (id) =>
        commit((d) => ({ ...d, data: { ...d.data, cards: cardsOf(d.data).filter((c) => c.id !== id) } })),
      setOverlay: (patch) =>
        commit((d) => ({ ...d, data: { ...d.data, overlay: { ...(d.data?.overlay ?? {}), ...patch } } })),
      // 传 null = 清空空间编排（清单随即**不下发 twin 键**）⇒ 前台回到无导航的历史形态
      setTwin: (twin) =>
        commit((d) => {
          const next = { ...d.data };
          if (twin) next.twin = twin;
          else delete next.twin;
          return { ...d, data: next };
        }),
      setPanelCullM: (cullM) =>
        commit((d) => ({ ...d, panelCullM: cullM, data: withPanelCullM(d.data, cullM) })),
      setFences: (fences) =>
        commit((d) => {
          const next = { ...d.data };
          if (fences.length > 0) next.fences = fences;
          else delete next.fences;
          return { ...d, data: next };
        }),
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
            // ★ 2026-10-02 修复 id 碰撞：原只有 Date.now() 段，「连续落点」同毫秒建两条标注
            //   会得到同一个 id → 渲染层 key（`${instanceId}:${noteId}`）撞车、编辑/删除串条。
            //   补随机段，与 createWaypointId / instanceId 同范。
            notes: [...it.notes, { id: `note-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`, title, anchor, description: '', imageUrl: null }],
          })),
        ),
      removeNote: (instanceId, noteId) =>
        commit((d) => mapInstance(d, instanceId, (it) => ({ ...it, notes: it.notes.filter((n) => n.id !== noteId) }))),
      /**
       * ★ 子标注更新（标题/正文/配图统一 patch；silent 之外的常规 commit 保留撤销）
       * title 空串回退原值（防前台出现无名胶囊）；description 允许清空。
       */
      updateNote: (instanceId, noteId, patch) =>
        commit((d) =>
          mapInstance(d, instanceId, (it) => ({
            ...it,
            notes: it.notes.map((n) => {
              if (n.id !== noteId) return n;
              const next = { ...n, ...patch };
              if (typeof patch.title === 'string' && !patch.title.trim()) next.title = n.title;
              return next;
            }),
          })),
        ),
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
      // —— 画板工作区（§14.2/§14.3）——
      canvasSlots: workspace.slots,
      otherScenes: workspace.others,
      canvasFull: workspace.full,
      openCanvas: workspace.openCanvas,
      closeCanvas: workspace.closeCanvas,
      removeCanvas: workspace.removeCanvas,
      createCanvas: workspace.createCanvas,
      // ★ 发布前先把防抖中的编辑落库：发布快照由后端从数据库实时构建，
      //   若 900ms 防抖未到就点「发布」，最后几次编辑（如空间介绍）会漏出快照
      publish: async () => {
        // ★ S2-1：flush 返回落地结果——未成功落库（冲突/错误/离线降级）必须中止发布，
        //   否则后端从数据库构建的快照缺最后几次编辑（旧实现 flush 只保证"发起"）。
        const saved = await flush();
        if (!saved.ok) {
          return { ok: false as const, message: saved.message || `保存未完成（${saved.state}），发布已取消` };
        }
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
  }, [state, sceneId, session, workspace, saveState, saveMessage, savedAt, dirty, flush, commit, silent, undo, redo]);

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useComposer(): ComposerApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useComposer 必须在 <SceneComposerProvider> 内使用');
  return ctx;
}
