/**
 * OverlayLayer —— 悬浮层的 React 宿主（只管**节点集合**，不管位置）
 * ============================================================================
 * 分工是这一层存在的全部理由：
 *   · React：挂载/卸载节点、写尺寸、渲染 kind 内容、把元素交给内核；
 *   · 内核：一条 rAF 直接写 `el.style.transform / opacity / display / class`。
 * 相机每动一次就 setState 是 2026-10-28 编辑器砍掉 DOM 投影的直接原因之一，
 * 这里不再犯第二次。
 *
 * ★ 引线层为什么挂在 `kernel.onAfterStep` 而不是自己起一条 rAF：内核写完 DOM 之后
 *   引线才知道盒落哪；两条循环不仅多一条（M1 验收明令减少的就是它），还必然错相位
 *   （引线比卡慢一帧）。同帧后置钩子是唯一正确做法。
 *
 * @date 2026-11-07
 */
import { useCallback, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { Box3, Camera } from 'three';
import { buildLeaderPath } from './leaderPath';
import { OverlayKernel } from './kernel';
import { clampToViewport } from './project';
import { renderOverlayCard } from './cardRegistry';
import type { OverlayHost, OverlaySpec } from './types';
// ★ 令牌真源必须由本组件自己引入，不能"指望宿主页恰好加载过 App.css"。
//   实测事故：视觉台架只挂 OverlayLayer，卡片就变成无底无描边的裸文字
//   （--twin-* 未定义 ⇒ background/border/radius 全部无效），而编辑器里却正常 ——
//   这种"只在某一个宿主里成立"的组件最容易被当成玄学。Vite 对重复 import 去重。
import '@/styles/twin-tokens.css';
import './overlay.css';

export interface OverlayLayerProps {
  /** 由 buildOverlaySpecs 产出（编辑器与展厅同一构造器） */
  specs: OverlaySpec[];
  getCamera: () => Camera | null;
  /** 遮挡盒（不提供 = 关闭遮挡淡化，永不降透明度） */
  getOccluders?: () => Array<{ id: string; box: Box3 }>;
  /** 同屏最多完整展开几张（`doc.data.overlay.maxExpanded`） */
  maxExpanded?: number;
  /** 关掉避让（`doc.data.overlay.declutter === false`）：作者要"一个都别藏"时用 */
  declutterDisabled?: boolean;
  /**
   * 卡上起手的手势（滚轮/按下）。
   * ★ 必须有：卡片是 `pointer-events:auto`，手势落在卡上就命不中 canvas 的唤醒监听，
   *   症状是"DOM 在动、3D 停着"（按需渲染档下尤其明显）。
   */
  onGesture?: () => void;
  /** rAF 登记表里的循环名（多实例并存时用来自区分，dev 断言数循环要看它） */
  loopId?: string;
  /**
   * ★ 卡片被点击（2026-11-09 展厅「点展签即朗读」）：只在宿主传了才挂。
   *   编辑器不传 = 点卡不触发任何动作（编辑态要的是选中，不是播放）。
   */
  onNodeActivate?: (id: string) => void;
  /**
   * ★ 2026-11-13 编辑器「就地改内容」：双击卡片打开编辑浮层。
   *   只有编辑器传（展厅只读，双击不产生任何可写行为）。
   */
  onNodeEdit?: (id: string, at: { x: number; y: number }) => void;
  /**
   * ★ 2026-11-13 编辑器选中反馈：当前选中的卡片 id（展厅不传）。
   *   用 data 属性而不是 className —— 内核会往节点上追加 ov--collapsed/ov--behind 等类，
   *   React 重渲染写 className 会把这些类擦掉。
   */
  selectedId?: string | null;
  /** ★ 2026-11-13 卡片拖动（编辑器）：由宿主实现"屏幕位移 → 世界锚点"，本层只转发指针 */
  onNodePointerDown?: (id: string, ev: React.PointerEvent) => void;
  /** ★ 拖右下角改尺寸（编辑器）：卡是像素尺寸，屏幕位移直接映射 sizePx */
  onNodeResizeDown?: (id: string, ev: React.PointerEvent) => void;
  /** ★ 选中卡的就地操作条（编辑器）：由宿主渲染按钮，本层只给位置（贴在卡上方） */
  renderNodeActions?: (id: string) => React.ReactNode;
  resizingId?: string | null;
  /** 正在拖拽的卡片 id（加 grabbing 光标与提亮） */
  draggingId?: string | null;
  /** ★ 内核 tick 上限（缺省 30）：拖拽/缩放时由宿主提到 60，避免"一卡一卡" */
  maxFps?: number;
  /** ★ 瞬态拖拽偏移（编辑器）：拖动期间只移动 DOM，不写文档/不重建规格 */
  dragOffsetRef?: React.MutableRefObject<{ id: string; dx: number; dy: number } | null>;
  /** ★ 引线样式（px）：宿主按场景尺寸算出后传入；缺省 1.4px / 5 4 */
  leaderStyle?: { width: number; dash: number; gap: number };
  /**
   * ★ 2026-11-12：浮层是否接收指针事件。默认 true（展厅/编辑态都能点网页按钮）。
   *   编辑器在「落位工具」（drop-*）下必须传 false —— 否则网页面板/卡片会把点击吃掉，
   *   用户想在大屏前面再放一件展签时"怎么点都没反应"（实测）。
   */
  interactive?: boolean;
}

export function OverlayLayer({ specs, getCamera, getOccluders, maxExpanded, declutterDisabled, onGesture, loopId = 'overlay', onNodeActivate, onNodeEdit, selectedId, onNodePointerDown, onNodeResizeDown, renderNodeActions, draggingId, resizingId, maxFps, dragOffsetRef, leaderStyle, interactive = true }: OverlayLayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const nodesRef = useRef(new Map<string, HTMLElement>());
  /** ★ 触屏双击（2026-11-13）：touch 不保证派发 dblclick，这里自己做 320ms/24px 判定 */
  const tapRef = useRef<{ id: string; t: number; x: number; y: number } | null>(null);
  /** 触摸按下点（用于区分"轻点"与"拖动"：位移 >6px 的抬手不参与双击配对） */
  const downTapRef = useRef<{ id: string; x: number; y: number; t: number } | null>(null);
  const leadsRef = useRef(new Map<string, SVGPathElement>());
  const dotsRef = useRef(new Map<string, SVGCircleElement>());
  const kernelRef = useRef<OverlayKernel | null>(null);
  /**
   * ★ 2026-11-26 操控性能：容器尺寸缓存（ResizeObserver 维护）。
   *   内核每 tick 都要宽高；直接 getBoundingClientRect 会在拖拽期反复触发样式/布局计算。
   *   容器本身是坐标原点，只有尺寸参与投影，所以缓存宽高即可。
   */
  const sizeRef = useRef<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const r = el.getBoundingClientRect();
      sizeRef.current = { width: r.width, height: r.height };
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /**
   * 最新 props 快照：内核宿主每帧只从这里读。
   * ★ 写 ref 放在 effect 里（渲染期不碰 ref），且**不因回调引用变化重建内核**——
   *   重建会丢统计，并在 dev 循环登记表里凭空多一条（那正是本模块要消灭的东西）。
   */
  const liveRef = useRef({ specs, getCamera, getOccluders });
  useEffect(() => {
    liveRef.current = { specs, getCamera, getOccluders };
  }, [specs, getCamera, getOccluders]);
  /** ★ maxFps 走 ref 动态读：改 fps 不重建内核（重建会丢统计 + resize 起手长帧） */
  const maxFpsRef = useRef(maxFps ?? 30);
  useEffect(() => { maxFpsRef.current = maxFps ?? 30; }, [maxFps]);

  /**
   * 引线重绘（2026-11-09 升级）：
   *  · **所有卡片**都画引线（不再只限 screen-edge）——参考"地块标签卡"：卡与锚点之间一条折线；
   *  · 形状为 **L 形折线**：从卡片边缘先水平出一小段，再斜线落到锚点圆点（一处折角，不是直线）；
   *  · 锚点画小圆点；锚点落在卡片内部（卡贴着它）时不画，避免自连。
   */
  const paintLeads = useCallback((kernel: OverlayKernel) => {
    const el = containerRef.current;
    if (!el || leadsRef.current.size === 0) return;
    // ★ 2026-11-26：引线与卡同帧重绘，尺寸取同一份 RO 缓存（此处曾每帧读 DOM，实测 10~23ms/段）
    const rect = sizeRef.current ?? el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    for (const s of liveRef.current.specs) {
      const path = leadsRef.current.get(s.id);
      if (!path) continue;
      const dot = dotsRef.current.get(s.id);
      const st = kernel.stateOf(s.id);
      if (!st || !s.active || !st.show || !st.inFront) {
        path.style.display = 'none';
        if (dot) dot.style.display = 'none';
        continue;
      }
      // screen-edge 贴边卡：沿用内核的夹取端点（否则"卡贴边了、引线却指回自己"）
      let fx = st.x; let fy = st.y; let tx = st.ax; let ty = st.ay;
      if (s.placement === 'screen-edge') {
        const c = clampToViewport(st.x, st.y, s.sizePx.w, s.sizePx.h, rect, st.ax, st.ay);
        if (!c || !c.clamped) { path.style.display = 'none'; if (dot) dot.style.display = 'none'; continue; }
        [fx, fy] = c.leadFrom; [tx, ty] = c.leadTo;
      } else {
        // 普通卡：从"卡片矩形上离锚点最近的点"出发
        const w = s.sizePx.w; const h = s.sizePx.h;
        const px = Math.max(st.x, Math.min(st.x + w, st.ax));
        const py = Math.max(st.y, Math.min(st.y + h, st.ay));
        const inside = st.ax > st.x && st.ax < st.x + w && st.ay > st.y && st.ay < st.y + h;
        const dist = Math.hypot(px - st.ax, py - st.ay);
        if (inside || dist < 8) { path.style.display = 'none'; if (dot) dot.style.display = 'none'; continue; }
        fx = px; fy = py;
      }
      // L 形折线（几何在 leaderPath.ts，单测覆盖）：水平出 45% → 斜线落到锚点
      const lead = buildLeaderPath(fx, fy, tx, ty);
      if (!lead) { path.style.display = 'none'; if (dot) dot.style.display = 'none'; continue; }
      path.style.display = '';
      path.setAttribute('d', lead.d);
      if (dot) {
        dot.style.display = '';
        dot.setAttribute('cx', lead.dot[0].toFixed(1));
        dot.setAttribute('cy', lead.dot[1].toFixed(1));
      }
    }
  }, []);

  useEffect(() => {
    const host: OverlayHost = {
      getCamera: () => liveRef.current.getCamera(),
      getContainer: () => containerRef.current,
      getContainerRect: () => sizeRef.current,
      getSpecs: () => liveRef.current.specs,
      getElement: (id) => nodesRef.current.get(id) ?? null,
      getOccluders: () => liveRef.current.getOccluders?.() ?? [],
      maxExpanded,
      declutterDisabled,
      get maxFps() { return maxFpsRef.current ?? 30; },
      getDragOffsetPx: (id) => {
        const d = dragOffsetRef?.current;
        return d && d.id === id ? [d.dx, d.dy] : null;
      },
      isTransientActive: () => !!dragOffsetRef?.current,
    };
    const kernel = new OverlayKernel(host, loopId);
    // 引线必须与卡同帧落地（内核的唯一后置钩子就是为这件事开的）
    kernel.onAfterStep = paintLeads;
    kernelRef.current = kernel;
    kernel.start();
    return () => {
      kernel.stop();
      if (kernelRef.current === kernel) kernelRef.current = null;
    };
  }, [loopId, maxExpanded, declutterDisabled, paintLeads, dragOffsetRef]);

  // 节点集合变化（增删卡 / 换 kind / 改尺寸）→ 强制下一帧全量重算，不等相机键
  useEffect(() => {
    kernelRef.current?.invalidate();
  }, [specs]);

  const leads: ReactNode[] = [];
  for (const s of specs) {
    leads.push(
      <g key={`lead-${s.id}`} data-lead-id={s.id}>
        <path
          ref={(el) => {
            if (el) leadsRef.current.set(s.id, el);
            else leadsRef.current.delete(s.id);
          }}
        />
        <circle
          r={3}
          className="ov-lead-dot"
          ref={(el) => {
            if (el) dotsRef.current.set(s.id, el);
            else dotsRef.current.delete(s.id);
          }}
        />
      </g>,
    );
  }

  /**
   * ★ 2026-11-26 操控逻辑：滚轮落在卡片上时要能缩放相机。
   *   卡片是 pointer-events:auto 的兄弟层，滚轮不会命中画布 ⇒ OrbitControls 收不到；
   *   旧实现只叫醒渲染循环（相机实际不动，探针实测 wheelDelta=0）。这里把滚轮转发给 canvas。
   */
  const onWheelForward = (e: React.WheelEvent) => {
    onGesture?.();
    const canvas = containerRef.current?.parentElement?.querySelector('canvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    canvas.dispatchEvent(new WheelEvent('wheel', {
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      deltaMode: e.deltaMode,
      clientX: e.clientX,
      clientY: e.clientY,
      bubbles: true,
      cancelable: true,
    }));
  };

  return (
    <div
      className="ov"
      data-interactive={interactive ? '1' : '0'}
      data-draggable={onNodePointerDown ? '1' : '0'}
      data-twin-surface=""
      style={{
        ['--ov-lead-w' as string]: `${leaderStyle?.width ?? 1.4}px`,
        ['--ov-lead-dash' as string]: `${leaderStyle?.dash ?? 5} ${leaderStyle?.gap ?? 4}`,
      }}
      ref={containerRef}
      onWheel={onWheelForward}
      /* ★ 2026-11-26 操控性能：只保留滚轮唤醒。卡片按下不再叫醒按需渲染 ——
         卡片拖动只是 DOM 位移，3D 没有任何变化；旧写法每次按下都会持续渲染 300ms，
         实测卡片拖动期 17 帧「anim」把 Spark 排序深度回读（121ms）带进主线程。 */
    >
      <svg className="ov-leads" aria-hidden="true" focusable="false">
        {leads}
      </svg>
      {specs.map((s) => (
        <div
          key={s.id}
          className="ov__node"
          // ★ 暴露规格 id：e2e/排障时按 id 定位，别靠 innerText ——
          //   卡片一旦被避让折叠，正文会被隐藏，按文本匹配会得到"节点不存在"的假象。
          data-ov-id={s.id}
          data-kind={s.kind}
          data-selected={selectedId === s.id ? '1' : undefined}
          /* 拖拽标记改由宿主用 DOM 直设（data-dragging），不走 React 渲染 */
          data-resizing={resizingId === s.id ? '1' : undefined}
          onPointerDown={onNodePointerDown ? (e) => {
            if (e.pointerType === 'touch') downTapRef.current = { id: s.id, x: e.clientX, y: e.clientY, t: performance.now() };
            onNodePointerDown(s.id, e);
          } : undefined}
          onPointerUp={onNodeEdit ? (e) => {
            if (e.pointerType !== 'touch') return;
            const down = downTapRef.current;
            downTapRef.current = null;
            // 长按（>320ms）不是轻点：不参与双击配对
            if (!down || down.id !== s.id || performance.now() - down.t > 320 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) {
              tapRef.current = null;   // 拖动收尾 / 长按抬手：不参与双击配对
              return;
            }
            if (draggingId === s.id) { tapRef.current = null; return; }   // 拖完不算"点"
            const now = performance.now();
            const prev = tapRef.current;
            if (prev && prev.id === s.id && now - prev.t < 320 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 24) {
              tapRef.current = null;
              e.stopPropagation();
              onNodeEdit(s.id, { x: e.clientX, y: e.clientY });
              return;
            }
            tapRef.current = { id: s.id, t: now, x: e.clientX, y: e.clientY };
          } : undefined}
          onClick={onNodeActivate ? (e) => { e.stopPropagation(); onNodeActivate(s.id); } : undefined}
          onDoubleClick={onNodeEdit ? (e) => { e.stopPropagation(); e.preventDefault(); onNodeEdit(s.id, { x: e.clientX, y: e.clientY }); } : undefined}
          style={{ width: `${s.sizePx.w}px`, height: `${s.sizePx.h}px` }}
          ref={(el) => {
            if (el) nodesRef.current.set(s.id, el);
            else nodesRef.current.delete(s.id);
          }}
        >
          {renderOverlayCard(s)}
          {(onNodePointerDown || onNodeResizeDown) && (
            <span className="ov-card__hint" aria-hidden="true">
              {onNodePointerDown ? '拖动移动' : ''}{onNodePointerDown && onNodeEdit ? ' · ' : ''}{onNodeEdit ? '双击编辑' : ''}{onNodeResizeDown ? ' · 右下角缩放' : ''}
            </span>
          )}
          {renderNodeActions?.(s.id)}
          {onNodeResizeDown && (
            <span
              className="ov-card__resize"
              role="presentation"
              data-ov-resize="1"
              onPointerDown={(e) => { e.stopPropagation(); onNodeResizeDown(s.id, e); }}
              onDoubleClick={(e) => e.stopPropagation()}
            />
          )}
        </div>
      ))}
    </div>
  );
}
