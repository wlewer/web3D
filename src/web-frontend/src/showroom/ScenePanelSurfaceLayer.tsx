/**
 * 真 3D 面板层（S1 落地）：`ScenePanelLayer` 的替代实现
 * ============================================================================
 * 与旧层的唯一区别：**渲染从 DOM 投影换成世界坐标真 3D 平面**
 *   （CanvasTexture → PlaneGeometry，见 panelSurfaceRenderer.ts）
 * 取数语义完全保留（同一套后端契约）：
 *   · 匿名白名单代理 panel-frame 轮询（间隔 max(2s, binding.refreshMs)）
 *   · 永不白屏：fallback 帧 → 「演示数据」；403/404 永久失败 → 停轮询 + 冻结上一帧
 *   · 断连：STALE_AFTER_MS 无续帧 → 「数据已过期 mm:ss」（1s 走字）
 *   · 历史回填：line 面板挂载时一次拉最近 5 分钟
 *   · 离屏暂停取数（相机背面 / 超距）
 * 交互：点击面板 → 定位关联商品（raycast 命中真 3D 平面）
 *
 * 备注：本层与 `ScenePanelLayer` 暂时并存（可一键回退）；取数逻辑后续抽成公共 hook 去重。
 * @date 2026-09-19
 */
import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import * as THREE from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { buildApiUrl } from '@/utils/apiConfig';
import type { ManifestPanel } from './manifestClient';
import { PanelSurfaceRenderer, type PanelComponent, type PanelFrameView } from './panelSurfaceRenderer';

/** 匿名取帧令牌：展厅分享链接 ?pt=…（场景设置 publish_token 后必须携带，未设置不校验） */
const PUBLISH_TOKEN = (() => {
  try {
    return new URLSearchParams(window.location.search).get('pt') || '';
  } catch {
    return '';
  }
})();

/** 断连判定阈值：超时未续帧 →「数据已过期」并冻结上一帧 */
const STALE_AFTER_MS = 5000;

/** 离屏护栏：超过该距离暂停取数（渲染层同样在 30m 外隐藏） */
const MAX_FETCH_DISTANCE_M = 30;

interface FramePayload {
  data: Record<string, unknown> | null;
  raw: Record<string, unknown> | null;
  fallback: boolean;
  error: string | null;
  updated_at: string | null;
  server_ts?: string | null;
}

interface HistorySeries {
  label: string;
  path: string;
  unit?: string | null;
  points: { ts: string | null; value: number }[];
}

/** 永久性失败（区别于网络抖动）：404=面板/场景不存在，403=令牌无效 */
class PanelFrameHTTPError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

function readPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split('.')) {
    if (!seg) continue;
    if (cur && typeof cur === 'object' && seg in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[seg];
    } else if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else {
      return undefined;
    }
  }
  return cur;
}

function formatValue(v: unknown, unit?: string): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') {
    const text = Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) < 10 ? 2 : 1);
    return unit ? `${text} ${unit}` : text;
  }
  const n = Number(v);
  if (Number.isFinite(n)) return unit ? `${n.toFixed(2)} ${unit}` : String(v);
  return `${v}${unit ? ` ${unit}` : ''}`;
}

async function fetchPanelFrame(sceneId: string, panelId: string, signal?: AbortSignal): Promise<FramePayload | null> {
  const qs = new URLSearchParams({ panel_id: panelId });
  if (PUBLISH_TOKEN) qs.set('token', PUBLISH_TOKEN);
  const resp = await fetch(buildApiUrl(`/api/v1/scenes/public/${encodeURIComponent(sceneId)}/panel-frame?${qs.toString()}`), { signal });
  if (!resp.ok) throw new PanelFrameHTTPError(resp.status);
  const payload = (await resp.json()) as { data?: FramePayload };
  return payload?.data ?? null;
}

async function fetchPanelHistory(sceneId: string, panelId: string, signal?: AbortSignal): Promise<HistorySeries[] | null> {
  const qs = new URLSearchParams({ panel_id: panelId, minutes: '5' });
  if (PUBLISH_TOKEN) qs.set('token', PUBLISH_TOKEN);
  const resp = await fetch(buildApiUrl(`/api/v1/scenes/public/${encodeURIComponent(sceneId)}/panel-history?${qs.toString()}`), { signal });
  if (!resp.ok) throw new PanelFrameHTTPError(resp.status);
  const payload = (await resp.json()) as { data?: { series?: HistorySeries[] } };
  return payload?.data?.series ?? null;
}

function formatStale(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** 把帧 + 断连状态折算成渲染层视图（渲染层不碰网络/时间语义） */
function toView(
  panel: ManifestPanel,
  frame: FramePayload | null,
  history: number[],
  lastOkAt: number,
  now: number,
  active: boolean,
): PanelFrameView {
  const isDemo = !!frame?.fallback;
  const isStale = !!frame && !isDemo && now - lastOkAt > STALE_AFTER_MS;
  let stateText = '实时';
  let state: PanelFrameView['state'] = 'live';
  if (isDemo) {
    state = 'demo';
    stateText = '演示数据';
  } else if (isStale) {
    state = 'stale';
    stateText = `数据已过期 ${formatStale(now - lastOkAt)}`;
  } else if (frame?.updated_at) {
    const t = new Date(frame.server_ts || frame.updated_at);
    stateText = Number.isNaN(t.getTime()) ? '实时' : `更新 ${t.toLocaleTimeString('zh-CN', { hour12: false })}`;
  }
  const values = (panel.binding?.fields ?? []).map((f) => {
    const mapped = frame?.data ? readPath(frame.data, f.label) : undefined;
    const raw = mapped !== undefined && mapped !== null ? mapped : frame?.raw ? readPath(frame.raw, f.path) : undefined;
    return { label: f.label, value: formatValue(raw, f.unit) };
  });
  return {
    state,
    stateText,
    values,
    series: history.length >= 2 ? history : undefined,
    beatAt: lastOkAt,
    active,
  };
}

interface PanelBridgeProps {
  panel: ManifestPanel;
  sceneId: string;
  viewerRef: React.RefObject<Base3DViewerRef>;
  active: boolean;
  renderer: PanelSurfaceRenderer | null;
}

/** 单面板桥接：负责取数 + 把状态推给真 3D 渲染层（不产出 DOM） */
function PanelBridge({ panel, sceneId, viewerRef, active, renderer }: PanelBridgeProps) {
  const [frame, setFrame] = useState<FramePayload | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const historyRef = useRef<number[]>([]);
  const lastOkAtRef = useRef<number>(Date.now());
  const [nowTick, setNowTick] = useState(Date.now());
  const offscreenRef = useRef(false);

  // 断连走字：每秒刷新本地时钟
  useEffect(() => {
    const t = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // 注册到渲染层（真 3D 平面）
  useEffect(() => {
    if (!renderer) return;
    renderer.addPanel({
      id: panel.id,
      title: panel.title ?? undefined,
      component: (panel.component ?? 'kpi') as PanelComponent,
      worldW: panel.size?.w,
      orientation: 'surface',
      anchor: new THREE.Vector3(panel.worldAnchor[0], panel.worldAnchor[1], panel.worldAnchor[2]),
      instanceId: panel.instanceId ?? undefined,
    });
    return () => renderer.removePanel(panel.id);
  }, [renderer, panel.id, panel.component, panel.size?.w, panel.worldAnchor, panel.title, panel.instanceId]);

  // 取数轮询（离屏暂停；403/404 永久失败即停）
  useEffect(() => {
    if (panel.binding.fields.length === 0) return;
    const ctrl = new AbortController();
    let timer: number | undefined;
    let stopped = false;
    const tick = async () => {
      if (!offscreenRef.current) {
        try {
          const f = await fetchPanelFrame(sceneId, panel.id, ctrl.signal);
          if (!stopped && f) {
            lastOkAtRef.current = Date.now();
            setFrame(f);
            if (panel.component === 'line') {
              const first = panel.binding.fields[0];
              const v = f.data ? readPath(f.data, first.label) : undefined;
              const n = typeof v === 'number' ? v : Number(v);
              if (Number.isFinite(n)) {
                historyRef.current = [...historyRef.current, n].slice(-40);
                setHistory(historyRef.current);
              }
            }
          }
        } catch (e) {
          if (e instanceof PanelFrameHTTPError && (e.status === 403 || e.status === 404)) {
            stopped = true;   // 永久性失败：面板下架/令牌无效 → 停止无效轮询
            return;
          }
          /* 网络抖动：保留上一帧继续显示 */
        }
      }
      if (!stopped) timer = window.setTimeout(tick, Math.max(2000, panel.binding.refreshMs));
    };
    tick();
    return () => {
      stopped = true;
      ctrl.abort();
      if (timer) window.clearTimeout(timer);
    };
  }, [sceneId, panel.id, panel.component, panel.binding.refreshMs, panel.binding.fields]);

  // 历史回填（line 面板挂载时一次拉齐最近 5 分钟）
  useEffect(() => {
    if (panel.component !== 'line') return;
    const ctrl = new AbortController();
    fetchPanelHistory(sceneId, panel.id, ctrl.signal)
      .then((series) => {
        if (!series?.length) return;
        const primary = panel.binding.fields[0];
        const hit = series.find((s) => s.path === primary?.path) || series[0];
        const vals = (hit.points || []).map((p) => p.value).filter(Number.isFinite).slice(-40);
        if (vals.length >= 2) {
          historyRef.current = vals;
          setHistory(vals);
        }
      })
      .catch(() => { /* 历史不可得则从零攒点 */ });
    return () => ctrl.abort();
  }, [sceneId, panel.id, panel.component, panel.binding.fields]);

  // 离屏判定（相机背面 / 超距 → 暂停取数）
  useEffect(() => {
    let raf = 0;
    const v = new THREE.Vector3();
    const forward = new THREE.Vector3();
    const panelPos = new THREE.Vector3(panel.worldAnchor[0], panel.worldAnchor[1], panel.worldAnchor[2]);
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const cam = viewerRef.current?.getCamera();
      if (!cam) return;
      const dist = v.copy(panelPos).distanceTo(cam.position);
      forward.set(0, 0, -1).applyQuaternion(cam.quaternion);
      const inFront = v.copy(panelPos).sub(cam.position).dot(forward) > 0;
      offscreenRef.current = !inFront || dist > MAX_FETCH_DISTANCE_M;
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [panel.worldAnchor, viewerRef]);

  // 状态 → 渲染层（数据/断连/高亮变化即重绘该面板纹理）
  useEffect(() => {
    if (!renderer) return;
    renderer.updateFrame(panel.id, toView(panel, frame, history, lastOkAtRef.current, nowTick, active));
  }, [renderer, panel, frame, history, nowTick, active]);

  return null;   // 真 3D 路径不产出 DOM
}

export interface ScenePanelSurfaceLayerProps {
  panels: ManifestPanel[];
  sceneId: string;
  viewerRef: React.RefObject<Base3DViewerRef>;
  containerRef: React.RefObject<HTMLElement>;
  selectedKey: string | null;
  onFocusProduct?: (productKey: string) => void;
}

/**
 * 真 3D 面板层：创建渲染器（场景就绪后）、每帧驱动 billboard/LOD、点击面板定位商品。
 */
export function ScenePanelSurfaceLayer({
  panels, sceneId, viewerRef, containerRef, selectedKey, onFocusProduct,
}: ScenePanelSurfaceLayerProps) {
  const rendererRef = useRef<PanelSurfaceRenderer | null>(null);
  const [ready, setReady] = useState(false);

  // 场景就绪后创建渲染器（Base3DViewer 的 scene 是异步就绪的）
  useEffect(() => {
    let raf = 0;
    const boot = () => {
      raf = requestAnimationFrame(boot);
      const scene = viewerRef.current?.getScene();
      if (!scene || rendererRef.current) return;
      rendererRef.current = new PanelSurfaceRenderer({ scene });
      setReady(true);
    };
    raf = requestAnimationFrame(boot);
    return () => {
      cancelAnimationFrame(raf);
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, [viewerRef]);

  // 每帧：billboard 朝向 + LOD 档位 + 离屏剔除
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

  // 点击面板 → 定位关联商品（真 3D 平面的 raycast 命中）
  useEffect(() => {
    if (!ready || !onFocusProduct) return;
    const el = containerRef.current;
    if (!el) return;
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const onUp = (ev: PointerEvent) => {
      const cam = viewerRef.current?.getCamera();
      const r = el.getBoundingClientRect();
      if (!cam || r.width === 0) return;
      ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, cam);
      const hit = rendererRef.current?.pick(ray);
      if (hit?.instanceId) onFocusProduct(hit.instanceId);
    };
    el.addEventListener('pointerup', onUp);
    return () => el.removeEventListener('pointerup', onUp);
  }, [ready, onFocusProduct, containerRef, viewerRef]);

  if (panels.length === 0) return null;
  return (
    <>
      {panels.map((p) => (
        <PanelBridge
          key={p.id}
          panel={p}
          sceneId={sceneId}
          viewerRef={viewerRef}
          active={!!p.instanceId && p.instanceId === selectedKey}
          renderer={rendererRef.current}
        />
      ))}
    </>
  );
}
