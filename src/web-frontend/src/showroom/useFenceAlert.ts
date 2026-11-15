/**
 * useFenceAlert —— 进入电子围栏的告警状态（M5，2026-11-07）
 * ============================================================================
 * 判定完全交给 `overlay/fenceVolume.ts` 的 `FenceTracker`（含凹形轮廓 + 滞回防抖，已单测）。
 * 本 hook 只做两件事：按 5fps 读相机位置喂给 tracker；把**边沿**翻成 React 状态。
 *
 * ★ 为什么用共享 ticker 而不是自己的 rAF：仓内已经因为"每种元素一条循环"吃过大亏
 *   （审查项 #2/#9）。ticker 有脏标记协议 + 页面隐藏自动停，订阅一个任务几乎零成本。
 * ★ 为什么相机没动就不判：围栏判定只取决于相机位置，位置不变则结果必然不变 ——
 *   省掉 5fps 的射线/多边形计算，也避免无意义的 setState。
 *
 * @date 2026-11-07
 */
import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { SceneFence } from '@/admin/modules/scene-composer/types';
import { FenceTracker, type FenceVolume } from '@/overlay/fenceVolume';
import { subscribe } from '@/overlay/ticker';

/** 判定频率（Hz）：人走路 1.5m/s，5Hz 足够；再高是无意义的开销 */
const CHECK_FPS = 5;

export interface FenceAlertState {
  /** 当前所在的围栏（同时可能在多个里，取优先级最低者即第一个进入的） */
  fence: SceneFence | null;
  insideIds: string[];
}

export function useFenceAlert(
  viewerRef: RefObject<Base3DViewerRef | null> | RefObject<Base3DViewerRef>,
  fences: SceneFence[] | null | undefined,
): FenceAlertState {
  const [insideIds, setInsideIds] = useState<string[]>([]);

  useEffect(() => {
    const list = (fences ?? []).filter((f) => f.ring.length >= 3);
    if (list.length === 0) { setInsideIds([]); return; }

    const tracker = new FenceTracker(list.map((f) => ({
      id: f.id,
      name: f.name,
      ring: f.ring,
      yRange: f.yRange,
      hysteresisM: f.hysteresisM,
    })) as FenceVolume[]);

    const inside = new Set<string>();
    let lastPos = '';

    const handle = subscribe((self) => {
      // 保持被调度（ticker 的脏协议要求主动续期）；空闲时这一步就是全部开销
      self.markDirty();
      const cam = viewerRef.current?.getCamera();
      if (!cam) return;
      const p = cam.position;
      const key = `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`;
      if (key === lastPos) return;          // 没动 → 结果不可能变
      lastPos = key;
      const { entered, exited } = tracker.update([p.x, p.y, p.z]);
      if (entered.length === 0 && exited.length === 0) return;
      entered.forEach((id) => inside.add(id));
      exited.forEach((id) => inside.delete(id));
      setInsideIds([...inside]);
    }, { maxFps: CHECK_FPS });

    return () => handle.stop();
  }, [viewerRef, fences]);

  const fence = fences?.find((f) => f.id === insideIds[0]) ?? null;
  return { fence: insideIds.length ? (fence ?? null) : null, insideIds };
}
