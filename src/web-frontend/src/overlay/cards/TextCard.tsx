/**
 * TextCard —— 纯文字卡（参考帧顶部「请注意检查辊道电机运转时异响情况」那类提示条）
 * @date 2026-11-07
 */
import type { OverlayCardProps } from '../cardRegistry';

export function TextCard({ state }: OverlayCardProps) {
  return <p className="ov-text">{state.text || '—'}</p>;
}
