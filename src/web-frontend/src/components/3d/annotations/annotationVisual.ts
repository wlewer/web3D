/**
 * annotationVisual - 标注「外观参数」的共享落点（opacity / animation）
 *
 * ★ 背景（第 22 轮修复的死参数问题）：
 *   属性面板「外观」组里一直有「不透明度 / 动画」两个字段，schema 也定义了 min/max，
 *   但渲染层压根没读 ann.opacity / ann.animation —— 用户拖了半天画布上毫无变化。
 *   这类「UI 有、代码零消费」的死参数比缺功能更伤信任，必须收口。
 *
 * ★ 设计要点：
 *   1. 本模块**零 import**（不引 store / 不引 React），供 AnnotationLayer 与各渲染器共用，
 *      杜绝 schema→renderer→store 循环依赖。
 *   2. opacity 采用「遮挡/可见性基准值 × 标注级不透明度」的乘法叠加，
 *      保证 LOD 隐藏（0）、被墙遮挡（0.3）等既有语义不被覆盖。
 *   3. animation 走 CSS class，且**只动 box-shadow / filter**——
 *      绝不碰 transform 与 opacity：这两项由 rAF 每帧改写，CSS 动画上去会被逐帧覆盖而失效。
 */
import type { ModelAnnotation } from './types/ModelAnnotationTypes';

/** 动画 class 全集（切换时先整体移除，避免残留） */
export const ANIM_CLASSES = ['ann-anim-pulse', 'ann-anim-breathe', 'ann-anim-flash'] as const;

/** 标注级不透明度（ann.opacity，0~1，缺省 1） */
export function userOpacity(ann: ModelAnnotation | any): number {
  const o = ann?.opacity;
  if (typeof o !== 'number' || !Number.isFinite(o)) return 1;
  return Math.max(0, Math.min(1, o));
}

/**
 * 写入最终 DOM 透明度 = 遮挡/可见性基准值 × 标注级不透明度。
 * @param base 0=隐藏，1=正常，0.25/0.3=被遮挡降透
 */
export function applyOpacity(el: HTMLElement | null, base: number, ann: ModelAnnotation | any): void {
  if (!el) return;
  const v = Math.max(0, Math.min(1, base * userOpacity(ann)));
  el.style.opacity = String(v);
}

/** 取该标注应挂的动画 class（'none'/未设置 → ''） */
export function animClassOf(ann: ModelAnnotation | any): string {
  const a = ann?.animation;
  if (a === 'pulse' || a === 'breathe' || a === 'flash') return `ann-anim-${a}`;
  return '';
}

/**
 * 切换动画 class。
 * ★ 必须是**幂等**的：project 由 rAF 每帧调用，若每帧都 remove 再 add 同一个 class，
 *   浏览器会判定为「重新应用动画」而从头播放 —— 表现为动画卡在第一帧、完全看不出效果。
 *   故目标 class 已在元素上时直接返回，什么都不做。
 */
export function applyAnim(el: HTMLElement | null, cls: string): void {
  if (!el) return;
  if (cls) {
    if (el.classList.contains(cls)) return;
    for (const c of ANIM_CLASSES) el.classList.remove(c);
    el.classList.add(cls);
    return;
  }
  for (const c of ANIM_CLASSES) {
    if (el.classList.contains(c)) { el.classList.remove(c); return; }
  }
}

/* ==================== 地理配准比例（米 / 模型单位） ====================
 * ★ 由 AnnotationLayer（唯一合法订阅 store 的一方）写入，渲染器读取。
 *   渲染器拿不到 ctx.store（project 签名里没有），又不能 import editorStore
 *   （会形成 schema→renderer→store 运行时循环，第 10 轮血案），
 *   故用这个零依赖模块做单向传递。
 */
let geoScale = 1;

/** 设置比例（<=0 / 非数字 一律按 1 处理） */
export function setGeoScale(v: number | undefined | null): void {
  geoScale = typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 1;
}

/** 当前比例：1 模型单位 = geoScale 米 */
export function getGeoScale(): number {
  return geoScale;
}
