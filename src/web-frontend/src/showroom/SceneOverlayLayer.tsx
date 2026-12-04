/**
 * SceneOverlayLayer —— 展厅侧的屏幕空间 2D 悬浮层（M3，2026-11-07）
 * ============================================================================
 * 与编辑器侧（`useSceneOverlay`）**共用同一份** `buildOverlaySpecs`：
 * 像素尺寸、剔除、避让参数只要有一端各算一遍，就会出现"编辑器里好看、展厅里错位"
 * —— 这是本仓赔过三次的 bug 类型，不再赌。
 *
 * 三件事必须在这里做对：
 *   ① **取数只有一个调度器**。审查项 #4：旧实现是每面板一条 setTimeout 链，
 *      无去重、无并发上限、错误无退避且零日志。这里统一一条 2s 节拍 + 在途去重 +
 *      连续失败退避（退避只影响该面板，不拖累别人）。
 *   ② **面板与卡片互斥**：渲染模式判定为 surface 的面板由 3D 贴片层接管，
 *      这里必须把它标 `active:false`，否则同一块内容会画两遍（一个平面的、一个浮的）。
 *   ③ **帧数据不进快照**：清单只带绑定引用，帧由本层按 id 走匿名白名单代理端点取。
 *
 * 不承诺的：点云遮挡（3DGS 不写深度，物理边界）；DOM 卡片进截图（不在 WebGL 内）。
 *
 * @date 2026-11-07
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { PerspectiveCamera } from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { OverlayLayer } from '@/overlay/OverlayLayer';
import { buildOverlaySpecs, resolvePanelRenderMode, type OverlayBuildView } from '@/overlay/buildOverlaySpecs';
import type { OverlaySpec } from '@/overlay/types';
import { fetchPanelFrame, PANEL_PUBLISH_TOKEN, PANEL_STALE_AFTER_MS, readPath, type PanelFramePayload } from './panelFrameUtils';
import { openPanelSocket } from './panelFrameSocket';
import type { ManifestPanel, SceneManifest } from './manifestClient';

/** 取数节拍（ms）：与后端 `refreshMs` 下限 2s 同量级，避免"取回来了但没人看"的空转 */
const TICK_MS = 2000;
/** 连续失败多少次后进入退避（每次失败把下次间隔翻倍，上限 30s） */
const BACKOFF_AFTER = 2;
const BACKOFF_MAX_MS = 30_000;

interface FrameState {
  frame: Record<string, unknown> | null;
  at: number;
  error: string | null;
}

/** 面板渲染模式 → 该走哪一层。宿主用它做"3D 层只拿 surface、悬浮层只拿 overlay"。 */
export function splitPanelsByMode(manifest: SceneManifest): { surface: ManifestPanel[]; overlay: ManifestPanel[] } {
  const surface: ManifestPanel[] = [];
  const overlay: ManifestPanel[] = [];
  for (const p of manifest.panels ?? []) {
    if (resolvePanelRenderMode(p.component, manifest.overlay?.panelMode, p.renderMode) === 'overlay') overlay.push(p);
    else surface.push(p);
  }
  return { surface, overlay };
}

interface Props {
  manifest: SceneManifest;
  viewerRef: RefObject<Base3DViewerRef | null> | RefObject<Base3DViewerRef>;
  containerRef: RefObject<HTMLElement | null>;
  /** 作业空间等宿主裁剪（返回 false 的规格不产出） */
  modeFilter?: (spec: OverlaySpec) => boolean;
  /** ★ 点卡片（2026-11-09）：展厅用它触发「点展签即朗读」；编辑器不传 */
  onPanelActivate?: (id: string) => void;
}

export function SceneOverlayLayer({ manifest, viewerRef, containerRef, modeFilter, onPanelActivate }: Props) {
  const [frames, setFrames] = useState<Record<string, FrameState>>({});
  /** 米→像素换算上下文：只在**构建规格时**取一次相机（overlay 是恒定像素，跟着相机改尺寸就等于毁掉"字永远清晰"） */
  const [view, setView] = useState<OverlayBuildView | undefined>(undefined);

  const { overlay: overlayPanels } = useMemo(() => splitPanelsByMode(manifest), [manifest]);

  useEffect(() => {
    const cam = viewerRef.current?.getCamera() as PerspectiveCamera | null;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!cam || !rect || rect.height <= 0 || typeof cam.fov !== 'number') return;
    setView({
      fovDeg: cam.fov,
      viewportHPx: rect.height,
      camPos: [cam.position.x, cam.position.y, cam.position.z],
    });
  }, [viewerRef, containerRef, manifest.sceneId]);

  const baseSpecs = useMemo(
    () => buildOverlaySpecs({
      manifestPanels: overlayPanels,
      manifestCards: manifest.cards ?? [],
      overlaySettings: manifest.overlay ?? null,
      cullM: manifest.panelCullM ?? undefined,
      view,
      stateBadge: '实时',
      modeFilter,
    }),
    [overlayPanels, manifest.cards, manifest.overlay, manifest.panelCullM, view, modeFilter],
  );

  /**
   * 取数调度：**一条定时器**管全部面板/卡片。
   * 在途去重（inFlight）避免慢请求叠加；连续失败退避只作用于该 id。
   */
  const inFlight = useRef(new Set<string>());
  const failures = useRef(new Map<string, number>());
  const nextAt = useRef(new Map<string, number>());

  const sources = useMemo(
    () => baseSpecs
      .filter((s) => s.tier === 'panel' && s.active)
      .map((s) => {
        const p = overlayPanels.find((x) => x.id === s.id);
        return p && p.binding.datasourceId ? { id: p.id, fields: p.binding.fields, refreshMs: p.binding.refreshMs } : null;
      })
      .filter((x): x is { id: string; fields: ManifestPanel['binding']['fields']; refreshMs: number } => x !== null),
    [baseSpecs, overlayPanels],
  );

  /**
   * 传输选择：绑定面板 ≥2 个时优先 WS 批量订阅（后端每 2s 一次泵），
   * 只有 1 个面板或通道不可用时才走 REST —— 两条路**不同时跑**（否则同一面板双取数）。
   */
  const [transport, setTransport] = useState<'ws' | 'rest'>(sources.length >= 2 ? 'ws' : 'rest');

  const applyFrame = (panelId: string, payload: PanelFramePayload, fields: Array<{ label: string; path: string }>) => {
    const frame: Record<string, unknown> = {};
    for (const f of fields) {
      // ★ 2026-11-22 取数口径根修：帧 data 的键=显示名(label)，raw 的键=JSON 路径(path)。
      //   此前按 path 读 data（label 键的 map）→ 恒 undefined → 展厅浮层数据面板永远显示「—」。
      //   与贴片层 ScenePanelSurfaceLayer 同一把尺子：先 label 读 data，再回退 path 读 raw。
      const mapped = payload.data ? readPath(payload.data, f.label) : undefined;
      const v = mapped !== undefined && mapped !== null ? mapped : payload.raw ? readPath(payload.raw, f.path) : undefined;
      frame[f.label] = v;
    }
    setFrames((prev) => ({ ...prev, [panelId]: { frame, at: performance.now(), error: payload.error ?? null } }));
  };

  // ── 通道一：WebSocket 批量订阅 ──
  useEffect(() => {
    if (transport !== 'ws' || sources.length === 0) return;
    const byId = new Map(sources.map((s) => [s.id, s]));
    const handle = openPanelSocket({
      sceneId: manifest.sceneId,
      token: PANEL_PUBLISH_TOKEN,
      panelIds: sources.map((s) => s.id),
      onFrame: (pid, payload) => {
        const src = byId.get(pid);
        if (src) applyFrame(pid, payload, src.fields);
      },
      onUnavailable: (reason) => {
        // 通道不可用就**永久退 REST**：不重连、不双跑（WS 在预览/代理未透传时本就不通）
        console.info('[showroom-overlay] WebSocket 不可用，退回 REST 每面板轮询', reason);
        setTransport('rest');
      },
    });
    return () => handle.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transport, manifest.sceneId, sources]);

  // ── 通道二：REST 单调度器（回退路径，行为与之前一致）──
  useEffect(() => {
    if (transport !== 'rest') return;
    if (sources.length === 0) return;
    const sceneId = manifest.sceneId;
    let stopped = false;

    const pump = () => {
      if (stopped) return;
      const now = performance.now();
      for (const src of sources) {
        if (inFlight.current.has(src.id)) continue;
        const due = nextAt.current.get(src.id) ?? 0;
        if (now < due) continue;
        inFlight.current.add(src.id);
        fetchPanelFrame(sceneId, src.id)
          .then((payload: PanelFramePayload | null) => {
            if (stopped) return;
            // ★ null = 该面板不被快照放行（403/404）。这不是网络抖动，重试无意义：
            //   留着上一帧并标「演示数据」，同时把间隔拉到最慢，别再打服务端。
            if (!payload) {
              console.warn('[showroom-overlay] 面板不在发布快照白名单内（403/404），已停止轮询', { panelId: src.id });
              nextAt.current.set(src.id, performance.now() + BACKOFF_MAX_MS);
              setFrames((prev) => ({
                ...prev,
                [src.id]: { frame: prev[src.id]?.frame ?? null, at: prev[src.id]?.at ?? 0, error: 'not-allowed' },
              }));
              return;
            }
            failures.current.delete(src.id);
            // ★ 路径→标签映射：卡的渲染层按 `frame[label]` 取值（与编辑器示意值同一契约）
            applyFrame(src.id, payload, src.fields);
            nextAt.current.set(src.id, performance.now() + Math.max(TICK_MS, src.refreshMs));
          })
          .catch((err: Error) => {
            if (stopped) return;
            const n = (failures.current.get(src.id) ?? 0) + 1;
            failures.current.set(src.id, n);
            // 失败留痕（审查项 #4：旧实现把网络抖动整个吞掉，线上只能靠猜）
            if (n === BACKOFF_AFTER) console.warn('[showroom-overlay] 取数连续失败，进入退避', { panelId: src.id, err: err.message });
            const backoff = n >= BACKOFF_AFTER ? Math.min(BACKOFF_MAX_MS, TICK_MS * 2 ** (n - 1)) : TICK_MS;
            nextAt.current.set(src.id, performance.now() + backoff);
            setFrames((prev) => ({ ...prev, [src.id]: { frame: prev[src.id]?.frame ?? null, at: prev[src.id]?.at ?? 0, error: err.message } }));
          })
          .finally(() => {
            inFlight.current.delete(src.id);
          });
      }
    };

    pump();
    const timer = window.setInterval(pump, TICK_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      inFlight.current.clear();
      nextAt.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transport, sources, manifest.sceneId]);

  /** 帧注入 + 过期状态（陈旧就标"数据已过期"，但**保留上一帧**——空卡比旧数更糟） */
  const specs = useMemo(() => {
    const now = performance.now();
    return baseSpecs.map((s) => {
      const st = frames[s.id];
      if (!st) return s;
      const stale = st.at > 0 && now - st.at > PANEL_STALE_AFTER_MS;
      const state = s.state as Record<string, unknown> | null;
      return {
        ...s,
        frame: st.frame,
        state: state ? { ...state, stateBadge: st.error || stale ? (stale ? '数据已过期' : '演示数据') : '实时' } : state,
      };
    });
  }, [baseSpecs, frames]);

  return (
    <OverlayLayer
      specs={specs}
      getCamera={() => (viewerRef.current?.getCamera() as PerspectiveCamera | null) ?? null}
      maxExpanded={manifest.overlay?.maxExpanded}
      declutterDisabled={manifest.overlay?.declutter === false}
      onGesture={() => {
        // 卡上起手的手势要唤醒按需渲染的主循环，否则"DOM 在动、3D 停着"
        viewerRef.current?.requestRender?.();
      }}
      loopId="showroom-overlay"
      onNodeActivate={onPanelActivate}
    />
  );
}
