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
}

export function OverlayLayer({ specs, getCamera, getOccluders, maxExpanded, declutterDisabled, onGesture, loopId = 'overlay', onNodeActivate }: OverlayLayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const nodesRef = useRef(new Map<string, HTMLElement>());
  const leadsRef = useRef(new Map<string, SVGPathElement>());
  const dotsRef = useRef(new Map<string, SVGCircleElement>());
  const kernelRef = useRef<OverlayKernel | null>(null);

  /**
   * 最新 props 快照：内核宿主每帧只从这里读。
   * ★ 写 ref 放在 effect 里（渲染期不碰 ref），且**不因回调引用变化重建内核**——
   *   重建会丢统计，并在 dev 循环登记表里凭空多一条（那正是本模块要消灭的东西）。
   */
  const liveRef = useRef({ specs, getCamera, getOccluders });
  useEffect(() => {
    liveRef.current = { specs, getCamera, getOccluders };
  }, [specs, getCamera, getOccluders]);

  /**
   * 引线重绘（2026-11-09 升级）：
   *  · **所有卡片**都画引线（不再只限 screen-edge）——参考"地块标签卡"：卡与锚点之间一条折线；
   *  · 形状为 **L 形折线**：从卡片边缘先水平出一小段，再斜线落到锚点圆点（一处折角，不是直线）；
   *  · 锚点画小圆点；锚点落在卡片内部（卡贴着它）时不画，避免自连。
   */
  const paintLeads = useCallback((kernel: OverlayKernel) => {
    const el = containerRef.current;
    if (!el || leadsRef.current.size === 0) return;
    const rect = el.getBoundingClientRect();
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
      getSpecs: () => liveRef.current.specs,
      getElement: (id) => nodesRef.current.get(id) ?? null,
      getOccluders: () => liveRef.current.getOccluders?.() ?? [],
      maxExpanded,
      declutterDisabled,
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
  }, [loopId, maxExpanded, declutterDisabled, paintLeads]);

  // 节点集合变化（增删卡 / 换 kind / 改尺寸）→ 强制下一帧全量重算，不等相机键
  useEffect(() => {
    kernelRef.current?.invalidate();
  }, [specs]);

  const leads: ReactNode[] = [];
  for (const s of specs) {
    leads.push(
      <g key={`lead-${s.id}`}>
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

  return (
    <div
      className="ov"
      data-twin-surface=""
      ref={containerRef}
      onWheel={onGesture}
      onPointerDown={onGesture}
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
          onClick={onNodeActivate ? (e) => { e.stopPropagation(); onNodeActivate(s.id); } : undefined}
          style={{ width: `${s.sizePx.w}px`, height: `${s.sizePx.h}px` }}
          ref={(el) => {
            if (el) nodesRef.current.set(s.id, el);
            else nodesRef.current.delete(s.id);
          }}
        >
          {renderOverlayCard(s)}
        </div>
      ))}
    </div>
  );
}
