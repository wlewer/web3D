/**
 * AlertBridge —— 订阅 `twinEventBus.METRIC_ALERT`，把告警写进 3D 侧告警态（设计稿 §6）
 *
 * 数据流：看板卡/数据预览越阈值 → emitMetricAlert → 本组件 → alertStore → 标注/HUD 呈现告警样式
 * 并负责**过期复位**（避免数据恢复后标注永久红着）。
 *
 * @date 2026-09-14
 */
import React, { useEffect } from 'react';
import { onMetricAlert } from '@/core/events/twinEventBus';
import { ALERT_TTL_MS, useAlertStore } from './alertStore';

export const AlertBridge: React.FC = () => {
  useEffect(() => {
    // ① 订阅告警
    const off = onMetricAlert((a) => useAlertStore.getState().mark(a));
    // ② 定时清理过期告警（数据恢复后自动复位）
    const timer = window.setInterval(() => {
      const { alerts, clear } = useAlertStore.getState();
      const now = Date.now();
      Object.entries(alerts).forEach(([k, v]) => {
        if (now - v.at > ALERT_TTL_MS) clear(k);
      });
    }, 3000);
    return () => { off(); window.clearInterval(timer); };
  }, []);

  return null;
};
