/**
 * 巡航时间轴：真实时间刻度 + 航点轨道 + 播放头 + 打点/更新机位 + 播放
 * ==========================================================================
 * ★ 单一真源：`doc.cruise.waypoints`（每点含 position/target/fov/label）。
 * ★ 播放复用画布内核注册的 `previewPathRef`（沿航点轨迹走一遍），不在时间轴里另写插值。
 * ★ 2026-11-09（用户：播放时必须有时间刻度；刻度要跟总时长对齐）：
 *     - 时间码/刻度 = 路径长度 ÷ 生效速度（由页面算好传进来），不再用「1.6s/段」估算；
 *     - 航点按钮放在**真实弧长位置**（waypointU），与刻度同一把尺子；
 *     - 刻度步长自动取 1/2/5/10/15/30/60… 保证 8 格以内，永不重叠。
 * ★ 2026-11-09（用户：底部巡航要能用工具调整每个时间点位）：
 *     - 左右拖动点位 = 调整访问顺序；点一下 = 镜头飞过去；
 *     - 「更新机位」= 把当前镜头写回选中点位（机位跑偏的修正口）。
 */
import { useCallback, useRef, useState } from 'react';
import { Ic } from './icons';
import type { CruiseWaypoint } from '../../scene-composer/types';
import { tf } from '@/i18n/dict';

interface Props {
  waypoints: CruiseWaypoint[];
  /** 打点：把当前机位记为一个航点（doc.cruise.waypoints） */
  onRecord: () => void;
  /** 删除当前选中航点 */
  onDelete: () => void;
  /** 把当前机位写回选中航点（修正跑偏） */
  onUpdatePose: () => void;
  /** 拖拽点位 → 调整访问顺序 */
  onReorder: (from: number, to: number) => void;
  /** 当前高亮航点序号（-1 = 未选中） */
  current: number;
  playing: boolean;
  /** 播放中的真实进度（0~1，画布回传）；null = 未在播（播放头停在所选航点） */
  progressU?: number | null;
  /** 真实总时长（秒，= 路径长度 ÷ 生效速度）；缺省退回旧的 1.6s/段估算 */
  durationSec?: number | null;
  /** 每个航点在轨迹上的弧长位置（0~1）——航点按钮与刻度共用一把尺子 */
  waypointU?: number[] | null;
  /** 编辑器预览倍速（只影响预览） */
  previewScale?: number;
  onCycleScale?: () => void;
  onJump: (index: number) => void;
  onPlayToggle: () => void;
  onStep: (delta: -1 | 1) => void;
  /** ★ 无航点时默认收起（用户 2026-11-09：默认没有就收缩起来，别占画布空间） */
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

/** 航点总时长估算：每段 1.6s + 停留（缺省 1.2s），只在没有轨迹时兜底 */
function estimate(total: number, dwellMs?: number) {
  if (total <= 0) return 0;
  const dwell = (dwellMs ?? 1200) / 1000;
  return Math.round(total * 1.6 + total * dwell);
}
const fmt = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
/** 刻度文案：≥60s 用 m:ss，否则 Ns */
const tickLabel = (t: number, total: number) =>
  total >= 60 ? `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}` : `${Math.round(t)}s`;

/** 刻度步长：从「好看」的档位里挑第一个使格数 ≤ 8 的 */
function niceStep(total: number): number {
  const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
  for (const s of STEPS) if (total / s <= 8) return s;
  return 1800;
}

export function CruiseTimeline({
  waypoints, current, playing, progressU = null, durationSec = null, waypointU = null,
  previewScale = 1, onCycleScale, onUpdatePose, onReorder, onJump, onPlayToggle, onStep, onRecord, onDelete,
  collapsed = false, onToggleCollapse,
}: Props) {
  const n = waypoints.length;
  const total = typeof durationSec === 'number' && durationSec > 0 ? durationSec : estimate(n, waypoints[0]?.dwellMs);
  const noWp = n === 0;
  const trackRef = useRef<HTMLDivElement | null>(null);

  /** 航点 i 在轨道上的百分比（真实弧长；没有 sampler 时退回等分） */
  const posOf = useCallback((i: number) => {
    const u = waypointU?.[i];
    if (typeof u === 'number' && Number.isFinite(u)) return u * 100;
    return n > 1 ? (i / (n - 1)) * 100 : 0;
  }, [waypointU, n]);

  const currentPos = current >= 0 ? posOf(current) / 100 : 0;
  // 播放中按画布真实进度；未播时停在所选航点真实位置（同一坐标系 0~1）
  const progress = typeof progressU === 'number' ? progressU : currentPos;

  // 刻度：0 与终点不画字（贴边会挤），中间按 niceStep 均匀
  const step = niceStep(total);
  const ticks: number[] = [];
  if (total > 0) for (let t = step; t < total - step * 0.25; t += step) ticks.push(t);

  /* ---------------- 拖拽：改顺序（>4px 才算拖，否则算点选） ---------------- */
  const dragRef = useRef<{ from: number; x0: number; moved: boolean } | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);

  const indexAtX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    const pct = Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100));
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < n; i += 1) {
      const d = Math.abs(posOf(i) - pct);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  };

  // ★ 收起态：只留一行"巡航 · N 个航点 + 展开"，把纵向空间还给画布
  if (collapsed) {
    return (
      <footer className="sp-tl sp-tl--collapsed" aria-label={tf('巡航时间轴（已收起）')}>
        <span className="sp-tl__collabel">{tf('巡航路径')}</span>
        <span className="sp-tl__hint">{noWp ? '还没有航点' : `${n} 个航点`}</span>
        <button type="button" className="sp-tl__expand" onClick={onToggleCollapse} title={tf('展开巡航时间轴')}>
          展开 ▴
        </button>
        {onRecord && (
          <button type="button" className="sp-tl__expand" style={{ marginLeft: 8 }} onClick={onRecord} title={tf('打点：把当前机位记为航点')}>
            ＋ 打点
          </button>
        )}
      </footer>
    );
  }

  return (
    <footer className="sp-tl" aria-label={tf('巡航时间轴')}>
      <div className="sp-tl__hd">
        <span className="sp-tl__code">
          {fmt(progress * total)} / {fmt(total)}
        </span>
        <span className="sp-tl__label">{tf('巡航路径')}</span>
        {playing && <span className="sp-tl__live">{tf('播放中')}</span>}
        {onToggleCollapse && (
          <button type="button" className="sp-tl__collapse" onClick={onToggleCollapse} title={tf('收起巡航时间轴')}>
            收起 ▾
          </button>
        )}
        {typeof durationSec === 'number' && durationSec > 0 && (
          <button
            type="button"
            className="sp-tl__scale"
            title={tf('编辑器预览倍速（成片速度不变，点它切换 1×/2×/4×/8×）')}
            onClick={onCycleScale}
          >
            预览 {previewScale}×
          </button>
        )}
        <span className="sp-tl__hint">
          {noWp ? '还没有航点：点 ⌖ 打点，或先在画布上摆好机位' : `${n} 个航点 · 点编号跳转 · 拖动编号改顺序`}
        </span>

        <div className="sp-tl__ctrl">
          {/* 打点：记录当前镜头位置 + 注视点（巡航编辑的核心动作） */}
          <button type="button" className="sp-tl__btn" title={tf('打点：把当前机位记为航点')} aria-label={tf('打点')} onClick={onRecord}>
            <Ic name="key" size={14} />
          </button>
          {/* 机位跑偏修正：把现在的镜头写回选中航点 */}
          <button
            type="button"
            className="sp-tl__btn"
            disabled={current < 0}
            title={tf('更新机位：把当前镜头位置/朝向写回选中的航点（修正跑偏）')}
            aria-label={tf('更新机位')}
            onClick={onUpdatePose}
          >
            <Ic name="target" size={14} />
          </button>
          <button
            type="button"
            className="sp-tl__btn"
            disabled={current < 0}
            title={tf('删除当前航点')}
            aria-label={tf('删除当前航点')}
            onClick={onDelete}
          >
            <Ic name="trash" size={14} />
          </button>
          <button
            type="button"
            className="sp-tl__btn"
            disabled={noWp || current <= 0}
            title={tf('上一个航点')}
            aria-label={tf('上一个航点')}
            onClick={() => onStep(-1)}
          >
            <Ic name="prev" size={14} />
          </button>
          {/* ★ 播放中必须还能点（旧版 disabled={playing} 把自己锁死：飞起来就停不下来） */}
          <button
            type="button"
            className={`sp-tl__btn${playing ? ' is-playing' : ''}`}
            disabled={n < 2}
            title={n < 2 ? '至少 2 个航点才能播放' : playing ? '停止巡航' : '播放巡航（沿轨迹走一遍）'}
            aria-label={playing ? '停止巡航' : '播放巡航'}
            aria-pressed={playing}
            onClick={onPlayToggle}
          >
            <Ic name={playing ? 'stop' : 'play'} size={14} />
          </button>
          <button
            type="button"
            className="sp-tl__btn"
            disabled={noWp || current >= n - 1}
            title={tf('下一个航点')}
            aria-label={tf('下一个航点')}
            onClick={() => onStep(1)}
          >
            <Ic name="next" size={14} />
          </button>
        </div>
      </div>

      <div className="sp-tl__track" ref={trackRef}>
        <div className="sp-tl__ruler" />
        <div className="sp-tl__line" />

        {/* 时间刻度（真实总时长） */}
        <div className="sp-tl__ticks" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} className="sp-tl__tick" style={{ left: `${(t / total) * 100}%` }}>
              <i />
              {tickLabel(t, total)}
            </span>
          ))}
        </div>

        {waypoints.map((wp, i) => {
          const dragging = drag?.from === i;
          const isDrop = drag !== null && drag.to === i && drag.from !== i;
          // ★ 两个航点靠得太近（同一段弧长）时上下错开半格，避免编号互相压住
          const crowded = i > 0 && Math.abs(posOf(i) - posOf(i - 1)) < 1.2;
          const lane = crowded ? 'calc(60% + 13px)' : undefined;
          return (
            <button
              key={wp.id}
              type="button"
              className={`sp-tl__kf${crowded ? ' is-crowded' : ''}${dragging ? ' is-dragging' : ''}${isDrop ? ' is-drop' : ''}`}
              style={{ left: `${posOf(i)}%`, ...(lane ? { top: lane } : {}) }}
              aria-current={i === current}
              title={`${i + 1}. ${wp.label || '航点'}（拖动可改顺序）`}
              onPointerDown={(e) => {
                dragRef.current = { from: i, x0: e.clientX, moved: false };
                setDrag({ from: i, to: i });
                try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
              }}
              onPointerMove={(e) => {
                const d = dragRef.current;
                if (!d) return;
                if (!d.moved && Math.abs(e.clientX - d.x0) > 4) d.moved = true;
                if (d.moved) setDrag({ from: d.from, to: indexAtX(e.clientX) });
              }}
              onPointerUp={(e) => {
                const d = dragRef.current;
                dragRef.current = null;
                setDrag(null);
                if (!d) return;
                if (d.moved) onReorder(d.from, indexAtX(e.clientX));
                else onJump(d.from);
              }}
              onPointerCancel={() => { dragRef.current = null; setDrag(null); }}
            >
              {i + 1}
            </button>
          );
        })}
        {n > 0 && <div className="sp-tl__ph" style={{ left: `${progress * 100}%` }} />}
      </div>
    </footer>
  );
}
