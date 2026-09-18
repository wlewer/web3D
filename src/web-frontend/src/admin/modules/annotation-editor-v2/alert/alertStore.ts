/**
 * alertStore —— 实时告警态（设计稿 §6 阈值告警闭环）
 *
 * ★ 为什么需要它：`twinEventBus.METRIC_ALERT` 在 admin 看板侧**已经会发**（ChartBlock 越阈值时 emit），
 *   但 3D 侧此前**无人订阅** ⇒ "数据越阈值 → 标注变色/脉冲"这条链路是断的。
 *   本 store 是 3D 侧的告警态真源：AlertBridge 订阅事件写入，各处（HUD 卡/图层树/状态栏）读取。
 *
 * @date 2026-09-14
 */
import { create } from 'zustand';
import type { TwinMetricAlert } from '@/core/events/twinEventBus';

export interface LiveAlert extends TwinMetricAlert {
  /** 进入告警态的时间戳（用于自动过期，避免陈年告警常驻） */
  at: number;
}

/** 告警自动过期时长（毫秒）：数据恢复正常后由下一次不上报自然过期 */
export const ALERT_TTL_MS = 30000;

interface AlertState {
  /** key = annotationId（优先）或 entityId */
  alerts: Record<string, LiveAlert>;
  mark: (alert: TwinMetricAlert) => void;
  clear: (key: string) => void;
  clearAll: () => void;
}

export const useAlertStore = create<AlertState>((set) => ({
  alerts: {},
  mark: (alert) => {
    const key = alert.annotationId || alert.entityId;
    if (!key) return;
    set((s) => ({ alerts: { ...s.alerts, [key]: { ...alert, at: Date.now() } } }));
  },
  clear: (key) => set((s) => {
    if (!s.alerts[key]) return s;
    const next = { ...s.alerts };
    delete next[key];
    return { alerts: next };
  }),
  clearAll: () => set({ alerts: {} }),
}));

/** 非 React 场景读取（如渲染器/事件回调） */
export function alertKeysOf(): string[] {
  const now = Date.now();
  return Object.entries(useAlertStore.getState().alerts)
    .filter(([, a]) => now - a.at < ALERT_TTL_MS)
    .map(([k]) => k);
}
