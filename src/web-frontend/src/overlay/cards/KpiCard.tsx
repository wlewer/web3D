/**
 * KpiCard —— KPI 卡（参考帧 214「伺服阀给定反馈 4.5%」：主读数 + 副行）
 * ============================================================================
 * ★ 字号只有 32 / 22 两档（--twin-num-lg / --twin-num-sm），与贴片 drawKpiBody 同档；
 *   主读数拆成「数字 + 单位小字灰」是贴片的既有排版约定，数字必须走 twin-num 才不抖行。
 * @date 2026-11-07
 */
import type { OverlayCardProps } from '../cardRegistry';
import { resolveValues } from '../cardRegistry';

/** 「4.5%」→ 数字与单位分开排（单位永远比读数小一档，这是贴片的读向） */
function splitValue(value: string): { num: string; unit: string } {
  const m = /^(-?[\d.]+)\s*(.*)$/.exec(value.trim());
  return m ? { num: m[1], unit: m[2] } : { num: value, unit: '' };
}

export function KpiCard({ state, frame }: OverlayCardProps) {
  const rows = resolveValues(state, frame);
  const main = rows[0] ?? { label: state.title ?? '读数', value: '—' };
  const { num, unit } = splitValue(main.value);

  return (
    <div className="ov-kpi">
      <div className="ov-kpi__main">
        <span className="ov-kpi__label">{main.label}</span>
        <span className="ov-kpi__read twin-num">
          {num}
          {unit ? <em className="ov-kpi__unit">{unit}</em> : null}
        </span>
      </div>
      {rows.length > 1 ? (
        <ul className="ov-kpi__rows">
          {rows.slice(1, 4).map((r, i) => (
            <li key={`${r.label}-${i}`}>
              <span className="ov-kpi__sub-label">{r.label}</span>
              <span className="ov-kpi__sub-value twin-num">{r.value}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
