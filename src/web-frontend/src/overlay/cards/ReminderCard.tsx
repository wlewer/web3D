/**
 * ReminderCard —— 知识提醒卡（薄荷绿：是"知道就好"，不是"出事了"）
 * @date 2026-11-07
 */
import type { OverlayCardProps } from '../cardRegistry';

export function ReminderCard({ state }: OverlayCardProps) {
  return (
    <div className="ov-reminder">
      <svg className="ov-reminder__icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <circle cx="10" cy="10" r="8" />
        <path d="M10 6.2v0.1M10 9v4.6" />
      </svg>
      <p className="ov-reminder__body">{state.text || '—'}</p>
    </div>
  );
}
