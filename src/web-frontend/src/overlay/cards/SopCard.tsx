/**
 * SopCard —— 维修 SOP 步骤条（参考帧 185：序号步骤 + 图文正文 + 上一步/下一步）
 * @date 2026-11-07
 */
import { useState } from 'react';
import type { OverlayCardProps } from '../cardRegistry';
import { tf } from '@/i18n/dict';

export function SopCard({ state }: OverlayCardProps) {
  const steps = state.content?.steps ?? [];
  const [picked, setPicked] = useState(0);
  if (steps.length === 0) return <p className="ov-empty">{tf('未配置作业步骤')}</p>;

  // 步骤数变少时钳回末位：不钳会出现「第 5 步」显示空白（越界索引在 React 里不报错，只画空）
  const at = Math.min(picked, steps.length - 1);
  const step = steps[at];

  return (
    <div className="ov-sop">
      <ol className="ov-sop__steps">
        {steps.map((s, i) => (
          <li key={`${s.title}-${i}`}>
            <button
              type="button"
              className={`ov-sop__step${i === at ? ' is-current' : ''}`}
              onClick={() => setPicked(i)}
              aria-current={i === at ? 'step' : undefined}
            >
              <span className="ov-sop__seq twin-num">{i + 1}</span>
              <span className="ov-sop__name">{s.title}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="ov-sop__pane">
        {step.imageUrl ? <img className="ov-sop__img" src={step.imageUrl} alt={step.title} /> : null}
        {step.text ? <p className="ov-sop__text">{step.text}</p> : null}
      </div>
      <div className="ov-sop__pager">
        <button type="button" className="ov-btn" onClick={() => setPicked(Math.max(0, at - 1))} disabled={at === 0}>
          上一步
        </button>
        <span className="ov-sop__at twin-num" aria-live="polite">{at + 1}/{steps.length}</span>
        <button type="button" className="ov-btn" onClick={() => setPicked(Math.min(steps.length - 1, at + 1))} disabled={at >= steps.length - 1}>
          下一步
        </button>
      </div>
    </div>
  );
}
