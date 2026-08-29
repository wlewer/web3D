/**
 * geometryDrag - 外部渲染器（measure / shape / hazard …）通用「画布拖拽移动」能力
 *
 * ★ 背景：第 21 轮之前，measure/shape/hazard 三类渲染器只挂了 onClick，
 *   用户无法在画布上拖动它们——只能改右侧 XYZ 数字框，体验断崖。
 *
 * ★ 设计要点（避坑）：
 *   1. **用 window 原生监听，不用 React 合成事件**。原因同第 3 轮 8 角手柄的血案：
 *      React 17+ 事件委托到根容器，子元素上合成事件的 stopPropagation 在并发渲染下
 *      存在边缘时序不稳；拖拽这种「高频 + 必须抢占」的交互交给原生更可靠。
 *   2. **拖拽结束后抑制紧随的 click**。pointerup 之后浏览器必发 click，若不抑制会
 *      ① 触发 onSelect 把刚拖好的选中态翻掉；② 冒泡到画布 handleLayerClick 新增标注。
 *   3. **3px 死区**：按下后位移不足 3px 视为点击，不产生移动、不写 undo。
 *   4. **锁定（locked）直接拒绝拖拽**，与媒体卡/屏幕卡保持一致。
 *
 * ★ 与屏幕位移 → 世界坐标的换算无关：本模块只负责产出「累积屏幕位移 dx/dy」，
 *   真正的坐标换算由 EditorCanvas.onMoveDelta 统一处理（同时平移 corners/points）。
 */
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { ModelAnnotation } from '../types/ModelAnnotationTypes';
import type { AnnotationRenderContext } from '../registry';

/** 拖拽死区（px）：按下后累计位移小于此值不视为拖拽 */
const DRAG_THRESHOLD = 3;
/**
 * 拖拽结束后「假 click」的等待窗口（ms）。
 * ★ 不能直接用时间窗做判断（Date.now() < until）：那样窗口内的**正常**点击也会被吞
 *   —— 用户连点两个标注（间隔常小于 300ms）时第二个会莫名失效。
 *   正确做法是「一次性标志 + 超时兜底清除」：只吃掉紧随拖拽的那一次 click，
 *   吃掉后立即清零；若拖拽结束时浏览器压根没补发 click（在元素外松手），由定时器兜底清零。
 */
const CLICK_SUPPRESS_FALLBACK_MS = 400;

let suppressNextClick = false;
let suppressTimer = 0;
let cleanupActive: (() => void) | null = null;

/** 武装一次 click 抑制（拖拽结束时调用） */
function armClickSuppression(): void {
  suppressNextClick = true;
  if (typeof window !== 'undefined') {
    window.clearTimeout(suppressTimer);
    suppressTimer = window.setTimeout(() => { suppressNextClick = false; }, CLICK_SUPPRESS_FALLBACK_MS);
  }
}

/**
 * 当前 click 是否为「拖拽结束时浏览器补发」的假点击（渲染器应直接忽略）。
 * ⚠ 有副作用：命中一次即消费掉（返回 true 的同时清除标志）。
 */
export function isDragClickSuppressed(): boolean {
  if (!suppressNextClick) return false;
  suppressNextClick = false;
  if (typeof window !== 'undefined') window.clearTimeout(suppressTimer);
  return true;
}

/**
 * 启动一次几何标注拖拽。
 * @returns 是否已进入拖拽（false = 不可拖拽，如非编辑态/已锁定/缺回调）
 */
export function beginGeometryDrag(
  e: { clientX: number; clientY: number; button?: number },
  ann: ModelAnnotation,
  ctx: AnnotationRenderContext,
): boolean {
  if (!ctx.editable || !ctx.onMoveStart || !ctx.onMoveDelta || !ctx.onMoveEnd) return false;
  if ((ann as any).locked) return false;
  if (typeof e.button === 'number' && e.button !== 0) return false;

  const startX = e.clientX;
  const startY = e.clientY;
  const startPos: [number, number, number] = [
    ann.position?.[0] ?? 0,
    ann.position?.[1] ?? 0,
    ann.position?.[2] ?? 0,
  ];
  let moved = false;

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    if (cleanupActive === cleanup) cleanupActive = null;
  };
  const onMove = (ev: PointerEvent) => {
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!moved && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return;
    moved = true;
    ctx.onMoveDelta!(ann.id, startPos, dx, dy);
  };
  const onUp = () => {
    cleanup();
    if (!moved) return;
    ctx.onMoveEnd!(ann.id);
    armClickSuppression();
  };

  cleanupActive?.();
  cleanupActive = cleanup;
  ctx.onMoveStart(ann.id, startPos);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  return true;
}

/**
 * 渲染器 JSX 直接展开的事件包：`<svg {...geomDragProps(ann, ctx)}>`
 * - onPointerDown：进入拖拽（内含锁定/编辑态判定）
 * - onClick：先阻断冒泡（否则会冒泡到画布 handleLayerClick 新增标注），
 *   再过滤掉拖拽补发的假点击，最后才交给 ctx.onSelect（透传事件以支持 Shift 多选）
 */
export function geomDragProps(ann: ModelAnnotation, ctx: AnnotationRenderContext) {
  return {
    onPointerDown: (e: ReactPointerEvent) => {
      if (!beginGeometryDrag(e, ann, ctx)) return;
      // 已进入拖拽：阻断原生冒泡，避免被上层潜在的 React 委托处理器抢先消费
      e.stopPropagation();
    },
    onClick: (e: ReactMouseEvent) => {
      e.stopPropagation();
      if (isDragClickSuppressed()) return;
      ctx.onSelect(ann, e);
    },
  };
}
