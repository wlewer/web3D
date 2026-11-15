/**
 * useVideoScrub —— 视频屏 hover 进度条 + 拖拽 seek（编辑器/展厅共用，2026-10-01 抽离消重）
 * ============================================================================
 * 原逻辑在 `usePanelSurfaces`（编辑器）与 `ScenePanelSurfaceLayer`（展厅）各抄一份、逐字重复，
 * 已引发过「编辑器 lazyMedia 与展厅行为不一致」类漂移 bug。现抽成单一 Hook，两处共用，
 * 杜绝双份维护再次走形。
 *
 * 行为（与抽离前完全一致）：
 *   · 指针悬停视频贴片 → 渲染层画出进度条（setHovered）；
 *   · 落在条带热区按下 → 进入拖拽（beginScrub：暂停视频、按 uv.x seek），capture 阶段拦截
 *     先于场景选中 / Gizmo / 画布点选，热区外零变化；
 *   · 拖拽期间抑制轨道控制与面板聚焦（stopPropagation），松手/取消（pointerup/pointercancel）
 *     恢复播停态（endScrub 先 play 再 seek，HEVC 已转 H264 ⇒ seek 快）；
 *   · 指针捕获（setPointerCapture）保证拖出画布外松手仍收尾，否则 scrubbingRef 悬挂 → 视频
 *     永久暂停（「拖一下就哑了」）；
 *   · FrontSide 材质保证仅正面朝向相机的贴片可被 raycast 命中（用户命题「正面时才出进度条」）。
 *
 * 返回 scrubbingRef 供宿主在「聚焦/点击」effect 中判断是否正在拖拽（展厅用，编辑器忽略）。
 */
import { useEffect, useRef, type RefObject, type MutableRefObject } from 'react';
import * as THREE from 'three';
import type { PanelSurfaceRenderer } from './panelSurfaceRenderer';
import { armSceneClickSuppression } from './sceneClickGuard';

export interface UseVideoScrubParams {
  ready: boolean;
  /** 画布容器；未提供（编辑器未开 hover 预览）则本 Hook 完全不生效 */
  containerRef: RefObject<HTMLElement | null> | null | undefined;
  /** 任意持有 getCamera() 的 viewer 引用（编辑器/展厅 viewer 同构） */
  viewerRef: RefObject<{ getCamera?: () => THREE.Camera | null } | null>;
  rendererRef: RefObject<PanelSurfaceRenderer | null>;
  /** 是否启用进度条拖拽；默认 true。编辑器可在非预览态关闭 */
  enabled?: boolean;
  /**
   * ★ 外部提供 scrubbingRef（2026-10-01 抽离消重修复）：展厅聚焦逻辑要在 **pointerup
   *   捕获阶段先于本 Hook 注册**的 effect 里读此 ref 以抑制聚焦跳转；为保证「聚焦先注册、
   *   本 Hook 后注册」的时序，ref 必须在聚焦 effect 之前于组件顶部创建并传入，而本 Hook
   *   的调用放在聚焦 effect 之后。不提供则内部自建（编辑器无需读取时使用）。
   */
  scrubbingRef?: MutableRefObject<string | null>;
}

export function useVideoScrub(params: UseVideoScrubParams): { scrubbingRef: MutableRefObject<string | null> } {
  const { ready, containerRef, viewerRef, rendererRef, enabled = true, scrubbingRef: extRef } = params;
  const internalRef = useRef<string | null>(null);
  const scrubbingRef = extRef ?? internalRef;
  useEffect(() => {
    if (!ready || !enabled) return;
    const el = containerRef?.current;
    if (!el) return;
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const castAt = (ev: PointerEvent) => {
      const renderer = rendererRef.current;
      const cam = viewerRef.current?.getCamera?.() ?? null;
      const r = el.getBoundingClientRect();
      if (!renderer || !cam || r.width === 0) return null;
      ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, cam);
      return renderer.pickDetail(ray);
    };
    const onMove = (ev: PointerEvent) => {
      const renderer = rendererRef.current;
      if (!renderer) return;
      if (scrubbingRef.current) {
        // 拖拽中：只对该面板取 uv.x（指针滑出贴片则保持上一次进度，松手/取消时收尾）
        const hit = castAt(ev);
        if (hit && hit.id === scrubbingRef.current) {
          const u = renderer.videoScrubU(hit.id, hit.uv) ?? (hit.uv ? THREE.MathUtils.clamp(hit.uv.x, 0, 1) : null);
          if (u !== null) renderer.moveScrub(hit.id, u);
        }
        ev.stopPropagation();
        return;
      }
      // 轨道旋转/缩放进行中（任意按键按着）不做悬停射线：旋转时面板在指针下流动，
      // 逐 move 重绘进度条纯属浪费，且视觉上进度条跟着乱闪
      if (ev.buttons !== 0) {
        renderer.setHovered(null);
        return;
      }
      const hit = castAt(ev);
      renderer.setHovered(hit?.id ?? null);
    };
    const onDown = (ev: PointerEvent) => {
      const renderer = rendererRef.current;
      if (!renderer || ev.button !== 0) return;            // 只认左键：右键菜单/中键平移不劫持
      if (scrubbingRef.current) return;                    // 单拖拽 invariant：第二触点不叠加第二场拖拽
      const hit = castAt(ev);
      if (!hit) return;
      const u = renderer.videoScrubU(hit.id, hit.uv);
      if (u === null) return;                              // 不在条带热区：交给正常点击/聚焦逻辑
      scrubbingRef.current = hit.id;
      renderer.beginScrub(hit.id);
      renderer.moveScrub(hit.id, u);
      // ★ 指针捕获（质量审查修复）：拖出画布外松手时 pointerup 仍派发到 el——
      //   否则 scrubbingIdRef 悬挂、视频永久暂停（「拖一下就哑了」）
      try { el.setPointerCapture(ev.pointerId); } catch { /* 旧环境无捕获：退化为由 leave/下轮 move 兜底 */ }
      ev.stopPropagation();                                // 拖进度优先于轨道控制
      ev.preventDefault();
    };
    const onUpOrCancel = (ev: PointerEvent) => {
      if (!scrubbingRef.current) return;
      rendererRef.current?.endScrub(scrubbingRef.current);
      scrubbingRef.current = null;
      try { el.releasePointerCapture(ev.pointerId); } catch { /* 未捕获/已释放：无害 */ }
      // ★ 拖拽收尾 = 内容操作，不是「点面板」：同元素上的面板/展签 pointerup 监听
      //   若因重注册跑到本监听之后，会读到 scrubbingRef 已清空而误触发「飞近面板」。
      //   stopImmediatePropagation 让两种顺序都安全；再登记一次 click 抑制，
      //   避免松手后画布「点击重焦」把镜头拽走（与 sceneClickGuard 同一弱表）。
      armSceneClickSuppression(el);
      ev.stopImmediatePropagation();
    };
    const onLeave = () => {
      if (!scrubbingRef.current) rendererRef.current?.setHovered(null);
    };
    el.addEventListener('pointermove', onMove, true);
    el.addEventListener('pointerdown', onDown, true);
    el.addEventListener('pointerup', onUpOrCancel, true);
    el.addEventListener('pointercancel', onUpOrCancel, true);
    el.addEventListener('pointerleave', onLeave);
    return () => {
      el.removeEventListener('pointermove', onMove, true);
      el.removeEventListener('pointerdown', onDown, true);
      el.removeEventListener('pointerup', onUpOrCancel, true);
      el.removeEventListener('pointercancel', onUpOrCancel, true);
      el.removeEventListener('pointerleave', onLeave);
    };
  }, [ready, enabled, containerRef, viewerRef, rendererRef]);

  return { scrubbingRef };
}
