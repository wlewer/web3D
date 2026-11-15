/**
 * AlertCard —— 警示卡（参考帧 5/170 的进入告警：红色三角 + 红色径向渐晕）
 * ============================================================================
 * ★ 渐晕是纯 CSS（见 overlay.css 的 .ov-alert::before），**不进 WebGL 录制**：
 *   DOM 卡本来就不在画布里，截图里没有它 —— 这条边界要如实说，不许藏。
 * ★ 动效走 --twin-anim-* 令牌：prefers-reduced-motion 下脉冲/渐晕自动关掉。
 * @date 2026-11-07
 */
import type { OverlayCardProps } from '../cardRegistry';

export function AlertCard({ state }: OverlayCardProps) {
  return (
    <div className="ov-alert">
      <svg className="ov-alert__icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <path d="M10 2.6 18.4 17.4H1.6z" />
        <path d="M10 7.4v4.2M10 14.2v0.1" />
      </svg>
      <p className="ov-alert__body">{state.text || '—'}</p>
    </div>
  );
}
