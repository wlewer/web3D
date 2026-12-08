/**
 * 编辑器「操作组件」操控性能守卫（静态反向断言，2026-11-26）
 *
 * 背景（CPU/帧探针实测，tests/_sp_manip_probe.mjs）：
 *   · 卡片是 DOM 浮层，拖动不需要 WebGL 帧；旧实现每帧 requestRender →
 *     Spark 排序深度回读（getBufferSubData 66~207ms）+ 纹理上传压进拖动主线程。
 *   · Base3DViewer 的渲染门把「排序冻结(frozen)」当作持续渲染理由 ⇒ 卡片拖动期
 *     也不能 setSortFrozen(true)，否则 paints 60/60。
 *   · OverlayLayer 在卡片 pointerdown 上叫醒按需渲染 300ms，同样是无谓的排序开销。
 *   · 选中面板的操作条跟随循环每帧 setState 会触发整编辑器重渲染（环绕"越转越卡"）。
 *
 * 这几条都是"看一眼代码就能防回到旧写法"的不变量，故做静态守卫。
 * 运行：node scripts/editor-manip-guard.mjs
 */
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const between = (src, a, b) => {
  const i = src.indexOf(a);
  if (i < 0) return '';
  const j = src.indexOf(b, i + a.length);
  return j < 0 ? src.slice(i) : src.slice(i, j);
};

const canvas = read('src/web-frontend/src/admin/modules/scene-composer/components/SceneCanvas.tsx');
const overlay = read('src/web-frontend/src/overlay/OverlayLayer.tsx');
const surfaces = read('src/web-frontend/src/admin/modules/scene-composer/hooks/usePanelSurfaces.ts');
const kernel = read('src/web-frontend/src/overlay/kernel.ts');

const checks = [];
const ok = (name, cond, info = '') => {
  checks.push({ name, ok: !!cond });
  console.log(`${cond ? '✅' : '❌'} ${name}${info ? `  (${info})` : ''}`);
};

const dragMove = stripComments(between(canvas, 'const cardDragCoreMove = useCallback', 'const cardDragFinish = useCallback'));
ok('卡片拖动移动路径不发 WebGL 渲染请求', dragMove.length > 0 && !dragMove.includes('requestRender'));

const resizeMove = stripComments(between(canvas, 'const cardResizeCoreMove = useCallback', 'const cardResizeFinish = useCallback'));
ok('卡片改尺寸移动路径不发 WebGL 渲染请求', resizeMove.length > 0 && !resizeMove.includes('requestRender'));
ok('卡片改尺寸手势期零落库（移动路径无 silent）', resizeMove.length > 0 && !resizeMove.includes('silent('));

const resizeFinish = stripComments(between(canvas, 'const cardResizeFinish = useCallback', 'const cardResizeBegin = useCallback'));
ok('改尺寸松手一次提交（最终尺寸随 commit 入栈）', resizeFinish.includes('cardResizePendingRef.current') && resizeFinish.includes('sizePx') && resizeFinish.includes('drag.baseline') && !resizeFinish.includes('silent('));

const dragBegin = stripComments(between(canvas, 'const cardDragBegin = useCallback', '/* ── 卡片拖角改尺寸'));
ok('卡片拖动期不冻排序（frozen 会被渲染门当成持续渲染）', dragBegin.length > 0 && !dragBegin.includes('setEngineSortFrozen'));

const follow = stripComments(between(canvas, 'const panelActionsMounted =', '/* ── 卡片拖动'));
ok('面板操作条跟随循环不再每帧 setState', follow.length > 0 && !follow.includes('setPanelActionsPos') && !follow.includes('setState('));
ok('面板操作条跟随直接写 DOM（left/top/--sp-pa-rot）', follow.includes('node.style.left') && follow.includes('--sp-pa-rot'));

ok('OverlayLayer 卡片按下不再叫醒渲染（仅滚轮）', !overlay.includes('onPointerDown={onGesture}') && overlay.includes('onWheel={onWheelForward}'));
ok('OverlayLayer 滚轮转发给画布（卡片上也能缩放相机）', overlay.includes("dispatchEvent(new WheelEvent('wheel'") && overlay.includes('onWheelForward'));
ok('拾取器主射线命中即返回（不再固定 9 枪）', canvas.includes('if (centerHit) return centerHit;'));

const dragFinish = stripComments(between(canvas, 'const cardDragFinish = useCallback', 'const cardDragBegin = useCallback'));
ok('卡片松手帧不做点云拾取（拾取移到空闲回调）', dragFinish.length > 0
  && !dragFinish.includes('surfacePickRef') && !dragFinish.includes('pickers.scene')
  && dragFinish.includes('cardSnapAfterDrop'));

ok('拖动/改尺寸 HUD 不再走 setState（直接写 DOM）', !canvas.includes('setDragCardPos') && !canvas.includes('setResizeCardSize')
  && canvas.includes('dragHudValRef') && canvas.includes('resizeHudValRef'));

const panelWrite = stripComments(between(canvas, 'const writeAnchor = (final: boolean)', '// ── ★ 旋转/缩放手柄'));
ok('面板拖拽预览写库有 150ms 节流（2D 浮层保 33ms）', panelWrite.length > 0 && panelWrite.includes('panelPreviewAtRef') && panelWrite.includes('isOverlayDrag') && panelWrite.includes('? 33 : 150'));
ok('Gizmo 拖拽期贴片同步跳过被拖面板', surfaces.includes('skipAnchorIdRef') && surfaces.includes("p.id !== (skipAnchorIdRef?.current ?? null)"));
ok('实例/底模拖拽：无挂载浮层不写预览（有挂载才 150ms）', canvas.includes('hasAttachedOverlay') && canvas.includes('Number.POSITIVE_INFINITY') && canvas.includes('? 150 : Number.POSITIVE_INFINITY'));
ok('浮层内核优先用宿主缓存尺寸（拖拽期不再逐帧读 DOM）', kernel.includes('getContainerRect?.()') && overlay.includes('new ResizeObserver'));
ok('引线重绘用缓存尺寸（不再每帧读 DOM）', overlay.includes('sizeRef.current ?? el.getBoundingClientRect()'));
ok('无视频面板时不做 hover 拾取（useVideoScrub 有闸门）', surfaces.includes('hasVideoPanel') && surfaces.includes('enableVideoScrub === true && hasVideoPanel'));

const fail = checks.filter((c) => !c.ok).length;
console.log(fail ? `\n❌ ${fail} 项失败：编辑器操控性能不变量被改坏` : '\n✅ 通过：卡片拖动零渲染 / 操作条零 setState / 拾取早退 等不变量成立');
process.exit(fail ? 1 : 0);
