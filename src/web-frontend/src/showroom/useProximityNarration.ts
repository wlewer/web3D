/**
 * useProximityNarration —— 走近商品自动弹卡 + 自动讲解（2026-11-13 用户定稿）
 * ============================================================================
 * 需求：观众把镜头拉近到模型一定范围，自动弹出该商品的提示卡并播放讲解；
 *       离开再回来可以再播一次（滞回防抖，避免在边界反复触发）。
 *
 * 三条硬约束：
 *   ① **必须有用户手势**才播：浏览器禁止无手势出声，镜头拉近本身是手势（滚轮/拖拽为
 *      指针事件）——这里用「首次 pointerdown/keydown/wheel」解锁，解锁前只弹卡不播音也
 *      不做判定（避免"看起来播了其实被浏览器静默拒绝"）。
 *   ② 全局单播：真正播放走 `playNarration`（与点击朗读共用 claim/release），不另造一套。
 *   ③ 共享 ticker + 5Hz：沿用 useFenceAlert 的调度纪律，不新开 rAF；相机没动不判。
 *
 * @date 2026-11-13
 */
import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { subscribe } from '@/overlay/ticker';

const CHECK_MS = 200;
const RETRIGGER_MS = 5000;

export interface ProximityNarrationItem {
  key: string;
  /** 商品世界坐标（米） */
  pos: [number, number, number];
  /** 半径（米）；缺省走 defaultRadius */
  radiusM?: number;
}

export function useProximityNarration(args: {
  viewerRef: RefObject<Base3DViewerRef | null> | RefObject<Base3DViewerRef>;
  items: ProximityNarrationItem[];
  enabled: boolean;
  defaultRadiusM?: number;
  onEnter: (key: string) => void;
}): void {
  const { viewerRef, items, enabled, defaultRadiusM = 5, onEnter } = args;
  const onEnterRef = useRef(onEnter);
  onEnterRef.current = onEnter;
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    if (!enabled) return;
    /** 已播过的商品（离开半径后重新武装，允许"走开再回来再听一次"；5s 冷却防边界抖动） */
    const announced = new Set<string>();
    const lastFire = new Map<string, number>();
    let inside: string | null = null;
    let unlocked = false;
    let last = 0;
    let lastPos = '';

    const unlock = () => { unlocked = true; };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    window.addEventListener('wheel', unlock, { capture: true, passive: true });

    const handle = subscribe((self) => {
      self.markDirty();
      if (!unlocked) return;
      const now = performance.now();
      if (now - last < CHECK_MS) return;
      last = now;
      const cam = viewerRef.current?.getCamera();
      if (!cam) return;
      const p = cam.position;
      const pk = `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`;
      if (pk === lastPos) return;
      lastPos = pk;

      if (import.meta.env.DEV) {
        const w = window as unknown as { __srProxD?: Array<{ k: string; d: number; r: number }> };
        w.__srProxD = itemsRef.current.map((it) => ({
          k: it.key,
          d: Math.hypot(p.x - it.pos[0], p.y - it.pos[1], p.z - it.pos[2]),
          r: it.radiusM ?? defaultRadiusM,
        }));
      }
      let bestKey: string | null = null;
      let bestD = Infinity;
      for (const it of itemsRef.current) {
        const r = it.radiusM ?? defaultRadiusM;
        const d = Math.hypot(p.x - it.pos[0], p.y - it.pos[1], p.z - it.pos[2]);
        // 离开半径：重新武装（下次再走近还能播）
        if (d > r) announced.delete(it.key);
        if (d <= r && d < bestD) { bestD = d; bestKey = it.key; }
      }
      if (bestKey && bestKey !== inside) {
        inside = bestKey;
        const t = performance.now();
        const cool = lastFire.get(bestKey) ?? -Infinity;
        if (!announced.has(bestKey) && t - cool > RETRIGGER_MS) {
          announced.add(bestKey);
          lastFire.set(bestKey, t);
          onEnterRef.current(bestKey);
        }
      } else if (!bestKey) {
        inside = null;
      }
    });

    return () => {
      try { handle.stop(); } catch { /* ticker 已停：忽略 */ }
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
      window.removeEventListener('wheel', unlock, true);
    };
  }, [enabled, viewerRef, defaultRadiusM]);
}
