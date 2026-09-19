/**
 * ScenePanelLayer —— 空间锚定活数据面板叠加层（2026-09-18）
 * =========================================================
 *
 * 数据链（对应 docs/03-技术文档/场景标注与数据内容融合技术方案-v1.0.md §5）：
 *   清单快照只含**绑定引用** → 本层按面板 id 走匿名白名单代理端点
 *   `GET /api/v1/scenes/public/{sceneId}/panel-frame?panel_id=…` 取活帧；
 *   服务端保证「永不白屏」：数据源停用/取数失败回退演示帧（fallback=true + error）。
 *
 * 三条护栏（性能 §5.4）：
 *   ① 面板数量由编辑器/后端收敛（≤12），本层不再放大；
 *   ② 取数节流：refreshMs 下限 2s（后端已收敛，这里只信任快照）；
 *   ③ 投影循环与 useHotspotProjection 同款（rAF + 脏检查 + 相机朝向可见性），
 *      面板被相机背对/出屏时不渲染；距离过远自动隐藏并暂停取数（离屏护栏）。
 *
 * 网络失败降级：保留上一帧继续显示（陈旧数据也比空白好），不打断轮询。
 *
 * ⚠ 2026-09-19 S1 起本层已被真 3D 层 `ScenePanelSurfaceLayer` 取代（ShowroomPage 不再引用），
 *   仅作回退保留；其取数工具已抽到 `panelFrameUtils.ts`，**删除本文件时无需迁移任何逻辑**。
 *
 * @date 2026-09-18
 */
import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import * as THREE from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { buildApiUrl } from '@/utils/apiConfig';
import type { ManifestPanel } from './manifestClient';

/** 面板可视距离上限（米）：超过即隐藏（离屏护栏，避免远处一堆小字还白白取数） */
const MAX_VISIBLE_DISTANCE_M = 30;

/** 匿名取帧令牌：展厅分享链接 ?pt=…（场景设置 publish_token 后必须携带，未设置不校验） */
const PUBLISH_TOKEN = (() => {
  try {
    return new URLSearchParams(window.location.search).get('pt') || '';
  } catch {
    return '';
  }
})();

/** 断连判定阈值（数据源处理设计 v1.0 §4.2）：超时未续帧 →「数据已过期」并冻结上一帧 */
const STALE_AFTER_MS = 5000;

interface FramePayload {
  data: Record<string, unknown> | null;
  raw: Record<string, unknown> | null;
  fallback: boolean;
  error: string | null;
  updated_at: string | null;
  server_ts?: string | null;
}

/** 点路径取值（与后端 dashboard_frame_service.resolve_json_path 同语义） */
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

/** 匿名取帧的永久性失败（区别于网络抖动）：404=面板/场景不存在，403=令牌无效 */
class PanelFrameHTTPError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/** 匿名取一帧（面板必须在发布快照中；404=未发布/面板不存在，403=令牌无效） */
async function fetchPanelFrame(sceneId: string, panelId: string, signal?: AbortSignal): Promise<FramePayload | null> {
  const qs = new URLSearchParams({ panel_id: panelId });
  if (PUBLISH_TOKEN) qs.set('token', PUBLISH_TOKEN);
  const url = buildApiUrl(
    `/api/v1/scenes/public/${encodeURIComponent(sceneId)}/panel-frame?${qs.toString()}`,
  );
  const resp = await fetch(url, { signal });
  if (!resp.ok) throw new PanelFrameHTTPError(resp.status);
  const payload = (await resp.json()) as { data?: FramePayload };
  return payload?.data ?? null;
}

interface HistorySeries {
  label: string;
  path: string;
  unit?: string | null;
  points: { ts: string | null; value: number }[];
}

/** 匿名取历史序列（P2 回填：面板折线一次性补满最近 5 分钟窗口） */
async function fetchPanelHistory(sceneId: string, panelId: string, signal?: AbortSignal): Promise<HistorySeries[] | null> {
  const qs = new URLSearchParams({ panel_id: panelId, minutes: '5' });
  if (PUBLISH_TOKEN) qs.set('token', PUBLISH_TOKEN);
  const url = buildApiUrl(
    `/api/v1/scenes/public/${encodeURIComponent(sceneId)}/panel-history?${qs.toString()}`,
  );
  const resp = await fetch(url, { signal });
  if (!resp.ok) throw new PanelFrameHTTPError(resp.status);
  const payload = (await resp.json()) as { data?: { series?: HistorySeries[] } };
  return payload?.data?.series ?? null;
}

/** 主槽位取值：优先映射槽位（frame.data[label]），回退原始路径（frame.raw[path]） */
function primaryValue(panel: ManifestPanel, frame: FramePayload | null): { v: unknown; unit?: string } {
  const f = panel.binding.fields[0];
  if (!f) return { v: null };
  const mapped = frame?.data ? readPath(frame.data, f.label) : undefined;
  if (mapped !== undefined && mapped !== null) return { v: mapped, unit: f.unit };
  const raw = frame?.raw ? readPath(frame.raw, f.path) : undefined;
  return { v: raw ?? null, unit: f.unit };
}

function formatStale(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** 取数标签：fallback→演示数据；超时未续帧→数据已过期（冻结上一帧）；正常→更新时刻 */
function frameBadge(frame: FramePayload | null, lastOkAt: number, now: number): string {
  if (!frame) return '加载中…';
  if (frame.fallback) return '演示数据';
  if (now - lastOkAt > STALE_AFTER_MS) return `数据已过期 ${formatStale(now - lastOkAt)}`;
  const t = frame.server_ts
    ? new Date(frame.server_ts)
    : frame.updated_at
      ? new Date(frame.updated_at)
      : null;
  return t && !Number.isNaN(t.getTime()) ? `更新 ${t.toLocaleTimeString('zh-CN', { hour12: false })}` : '已更新';
}

/** 单面板卡：自带轮询 + line 组件的滚动历史（≤40 点） */
function PanelCard({
  panel,
  sceneId,
  active,
  paused,
  onFocus,
}: {
  panel: ManifestPanel;
  sceneId: string;
  active: boolean;
  paused: boolean;
  onFocus?: () => void;
}) {
  const [frame, setFrame] = useState<FramePayload | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const historyRef = useRef<number[]>([]);
  const lastOkAtRef = useRef<number>(Date.now());
  const [nowTick, setNowTick] = useState(Date.now());

  // 断连走字：每秒刷新一次本地时钟（驱动「数据已过期 mm:ss」角标）
  useEffect(() => {
    const t = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (paused) return; // 离屏护栏：不可见即暂停取数
    const ctrl = new AbortController();
    let timer: number | undefined;
    let stopped = false;

    const tick = async () => {
      try {
        const f = await fetchPanelFrame(sceneId, panel.id, ctrl.signal);
        if (!stopped && f) {
          lastOkAtRef.current = Date.now();
          setFrame(f);
          if (panel.component === 'line') {
            const { v } = primaryValue(panel, f);
            const n = typeof v === 'number' ? v : Number(v);
            if (Number.isFinite(n)) {
              historyRef.current = [...historyRef.current, n].slice(-40);
              setHistory(historyRef.current);
            }
          }
        }
      } catch (e) {
        if (e instanceof PanelFrameHTTPError && (e.status === 403 || e.status === 404)) {
          // 永久性失败（面板下架/令牌无效）：停止无效轮询，冻结上一帧 + 过期角标
          stopped = true;
          return;
        }
        /* 其余网络抖动：保留上一帧继续显示（降级策略），不打断轮询 */
      }
      if (!stopped) timer = window.setTimeout(tick, Math.max(2000, panel.binding.refreshMs));
    };
    tick();

    return () => {
      stopped = true;
      ctrl.abort();
      if (timer) window.clearTimeout(timer);
    };
  }, [sceneId, panel.id, panel.binding.refreshMs, panel.component, paused]);

  // P2 历史回填：折线面板挂载时一次拉最近窗口，断连重连后折线即刻补满（不打断实时轮询）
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

  const primary = panel.binding.fields[0];
  const { v, unit } = primaryValue(panel, frame);
  const isDemo = !!frame?.fallback;
  const isStale = !!frame && !isDemo && nowTick - lastOkAtRef.current > STALE_AFTER_MS;
  const errText = !isDemo && frame?.error ? frame.error : null;

  // line 组件：把历史画成 96×28 的 sparkline（零依赖，不为此引入图表库）
  let spark: string | null = null;
  if (panel.component === 'line' && history.length >= 2) {
    const min = Math.min(...history);
    const max = Math.max(...history);
    const span = max - min || 1;
    spark = history
      .map((n, i) => `${(i / (history.length - 1)) * 96},${28 - ((n - min) / span) * 26 - 1}`)
      .join(' ');
  }

  return (
    <div className={`sr-panel-card${active ? ' is-active' : ''}${isDemo ? ' is-demo' : ''}${isStale ? ' is-stale' : ''}`}>
      <div className="sr-panel-card__head">
        <span className="sr-panel-card__title">{panel.title || '数据面板'}</span>
        <span className="sr-panel-card__badge">{frameBadge(frame, lastOkAtRef.current, nowTick)}</span>
      </div>

      {panel.component === 'line' && spark ? (
        <>
          <div className="sr-panel-card__kpi">
            <em className="sr-panel-card__value">{formatValue(v, unit)}</em>
            {primary && <span className="sr-panel-card__label">{primary.label}</span>}
          </div>
          <svg className="sr-panel-card__spark" viewBox="0 0 96 28" preserveAspectRatio="none">
            <polyline points={spark} />
          </svg>
        </>
      ) : (
        <div className="sr-panel-card__kpi">
          <em className="sr-panel-card__value">{formatValue(v, unit)}</em>
          {primary && <span className="sr-panel-card__label">{primary.label}</span>}
        </div>
      )}

      {panel.binding.fields.length > 1 && (
        <dl className="sr-panel-card__rows">
          {panel.binding.fields.slice(1, 4).map((f) => (
            <div key={f.path} className="sr-panel-card__row">
              <dt>{f.label}</dt>
              <dd>{formatValue(frame?.data ? readPath(frame.data, f.label) : readPath(frame?.raw ?? {}, f.path), f.unit)}</dd>
            </div>
          ))}
        </dl>
      )}

      {(isDemo || errText) && (
        <div className="sr-panel-card__note" title={errText || frame?.error || undefined}>
          {errText || '演示数据：尚未接入真实数据源'}
        </div>
      )}

      {panel.instanceId && onFocus && (
        <button type="button" className="sr-panel-card__locate" onClick={onFocus}>
          ⟡ 定位关联商品
        </button>
      )}
    </div>
  );
}

export interface ScenePanelLayerProps {
  panels: ManifestPanel[];
  sceneId: string;
  viewerRef: React.RefObject<Base3DViewerRef>;
  /** 承载容器（尺寸基准，= .sr-stage） */
  containerRef: React.RefObject<HTMLElement>;
  /** 当前选中商品（面板关联商品高亮联动） */
  selectedKey: string | null;
  /** 点击「定位关联商品」→ 选中并飞达 */
  onFocusProduct?: (productKey: string) => void;
}

/** 空间锚定面板层：每帧投影 worldAnchor → 屏幕坐标（脏检查 + 朝向/距离剔除） */
export function ScenePanelLayer({ panels, sceneId, viewerRef, containerRef, selectedKey, onFocusProduct }: ScenePanelLayerProps) {
  const [positions, setPositions] = useState<Record<string, { x: number; y: number; scale: number; visible: boolean }>>({});

  useEffect(() => {
    if (panels.length === 0) return;
    let raf = 0;
    const v = new THREE.Vector3();
    const forward = new THREE.Vector3();
    let last: Record<string, { x: number; y: number; scale: number; visible: boolean }> = {};

    const tick = () => {
      raf = requestAnimationFrame(tick);
      const cam = viewerRef.current?.getCamera();
      const el = containerRef.current;
      if (!cam || !el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const next: typeof last = {};
      let dirty = false;
      for (const p of panels) {
        v.set(p.worldAnchor[0], p.worldAnchor[1], p.worldAnchor[2]);
        const dist = v.distanceTo(cam.position);
        forward.set(0, 0, -1).applyQuaternion(cam.quaternion);
        const inFront = v.clone().sub(cam.position).dot(forward) > 0;
        const vis = inFront && dist <= MAX_VISIBLE_DISTANCE_M;
        v.project(cam);
        const x = (v.x * 0.5 + 0.5) * rect.width;
        const y = (-v.y * 0.5 + 0.5) * rect.height;
        const scale = Math.max(0.7, Math.min(1.25, 4 / Math.max(1, dist)));
        const visible = vis && v.z > -1 && v.z < 1;
        const prev = last[p.id];
        if (!prev || Math.abs(prev.x - x) > 0.5 || Math.abs(prev.y - y) > 0.5 || prev.visible !== visible) dirty = true;
        next[p.id] = { x, y, scale, visible };
      }
      if (dirty || Object.keys(next).length !== Object.keys(last).length) {
        last = next;
        setPositions(next);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [panels, viewerRef, containerRef]);

  if (panels.length === 0) return null;

  return (
    <div className="sr-panels">
      {panels.map((p) => {
        const pos = positions[p.id];
        if (!pos || !pos.visible) return null;
        return (
          <div
            key={p.id}
            className="sr-panel-anchor"
            style={{ left: pos.x, top: pos.y, transform: `translate(-50%, -50%) scale(${pos.scale})` }}
          >
            <PanelCard
              panel={p}
              sceneId={sceneId}
              active={!!p.instanceId && p.instanceId === selectedKey}
              paused={!pos.visible}
              onFocus={p.instanceId ? () => onFocusProduct?.(p.instanceId!) : undefined}
            />
          </div>
        );
      })}
    </div>
  );
}
