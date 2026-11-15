/**
 * useSceneOverlay —— 编辑器侧悬浮层规格（**示意值，不取数**）
 * ============================================================================
 * ★ 为什么编辑器不取数：活帧归展厅页（`ScenePanelSurfaceLayer` 那条匿名白名单代理轮询）。
 *   编辑器要的是所见即所得的**版式**，不是实时读数 —— 这里给「编辑态」胶囊和「—」占位，
 *   与 `usePanelSurfaces` 的编辑态视图同一口径。两端各画一套占位样式，
 *   就会出现"编辑器排得好好的、展厅里全是没见过的空态"。
 *
 * ★ 规格由 `buildOverlaySpecs` 产出（展厅用同一个函数）：像素尺寸/剔除/避让参数
 *   只要有一端各算一遍就会错位，这是本仓已经赔过三次的 bug 类型。
 *
 * @date 2026-11-07
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import type { PerspectiveCamera } from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { buildOverlaySpecs } from '@/overlay/buildOverlaySpecs';
import type { OverlaySpec } from '@/overlay/types';
import { cardsOf, type SceneDocument } from '../types';

/** 卡上手势唤醒 WebGL 的事件键（与视频/自转键互不覆盖） */
const GESTURE_KEY = 'overlay-gesture';
/** 尾随时长：手势停了还要让相机阻尼/惯性把最后一帧走完 */
const GESTURE_TAIL_MS = 300;

export interface UseSceneOverlayOptions {
  doc: SceneDocument | null | undefined;
  viewerRef: RefObject<Base3DViewerRef | null> | RefObject<Base3DViewerRef>;
  /** 投影容器（视口高度基准；就是 OverlayLayer 挂在舞台里的那块容器） */
  containerRef: RefObject<HTMLElement | null>;
  /** ★ 强制面板渲染模式（编辑器 2D 内容模式：全部可 DOM 化的面板走浮层） */
  panelModeOverride?: 'surface' | 'overlay' | 'auto';
}

export interface SceneOverlayApi {
  specs: OverlaySpec[];
  /** 交给 `OverlayLayer.onGesture`：手势起于 DOM 卡时唤醒按需渲染的主循环 */
  onGesture: () => void;
}

export function useSceneOverlay({ doc, viewerRef, containerRef, panelModeOverride }: UseSceneOverlayOptions): SceneOverlayApi {
  const tailRef = useRef(0);

  const specs = useMemo<OverlaySpec[]>(() => {
    if (!doc) return [];
    // 米→像素的换算上下文在**构建时**快照一次（不是每帧）：overlay 是恒定像素，
    // 每帧跟着相机改尺寸就等于把"字永远清晰"这条根锯了。
    const cam = viewerRef.current?.getCamera() as PerspectiveCamera | null;
    const rect = containerRef.current?.getBoundingClientRect();
    const view = cam && rect && rect.height > 0 && typeof cam.fov === 'number'
      ? {
        fovDeg: cam.fov,
        viewportHPx: rect.height,
        camPos: [cam.position.x, cam.position.y, cam.position.z] as [number, number, number],
      }
      : undefined;
    return buildOverlaySpecs({
      panels: doc.panels,
      cards: cardsOf(doc.data),
      instances: doc.instances,
      overlaySettings: panelModeOverride ? { ...(doc.data?.overlay ?? {}), panelMode: panelModeOverride } : doc.data?.overlay,
      cullM: doc.data?.panel?.cullM ?? doc.panelCullM,
      view,
      stateBadge: '编辑态',
      // 编辑器只挂"该走 overlay 的那些"：解析成 surface 的面板由 3D 贴片层 owns，
      // 留进 DOM 集合就是一堆 display:none 的节点 + 一条白跑的循环（M1 数循环的验收项）
      modeFilter: (s) => s.active,
    });
  }, [doc, viewerRef, containerRef, panelModeOverride]);

  const onGesture = useCallback(() => {
    const viewer = viewerRef.current;
    viewer?.requestRender?.();
    viewer?.setContinuousRender?.(GESTURE_KEY, true);
    window.clearTimeout(tailRef.current);
    tailRef.current = window.setTimeout(
      () => viewerRef.current?.setContinuousRender?.(GESTURE_KEY, false),
      GESTURE_TAIL_MS,
    );
  }, [viewerRef]);

  // 卸载必须把键还回去：否则主循环被一个已经不存在的悬浮层永久按住（永不 idle）
  useEffect(() => () => {
    window.clearTimeout(tailRef.current);
    viewerRef.current?.setContinuousRender?.(GESTURE_KEY, false);
  }, [viewerRef]);

  return { specs, onGesture };
}
