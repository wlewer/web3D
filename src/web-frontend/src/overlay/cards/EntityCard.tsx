/**
 * EntityCard —— 设备属性列表卡（参考帧 214 左侧「设备资料查询」：标签/值成对，信息就近呈现）
 * ============================================================================
 * 行来源两条路：编排期静态行（content.rows，如规格表）与活数据槽位（binding.fields）。
 * 两者都画成同一张 dl，不再分两套视觉。
 * @date 2026-11-07
 */
import type { OverlayCardProps } from '../cardRegistry';
import { resolveValues } from '../cardRegistry';
import { tf } from '@/i18n/dict';

export function EntityCard({ state, frame }: OverlayCardProps) {
  const staticRows = (state.content?.rows ?? []).map((r) => ({
    label: r.cells[0] ?? '',
    value: r.cells.slice(1).join(' · ') || '—',
  }));
  const rows = staticRows.length ? staticRows : resolveValues(state, frame);

  return (
    <dl className="ov-entity">
      {rows.length === 0 ? <p className="ov-empty">{tf('未配置属性行')}</p> : null}
      {rows.map((r, i) => (
        <div className="ov-entity__row" key={`${r.label}-${i}`}>
          <dt>{r.label}</dt>
          <dd className="twin-num">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
