/**
 * TableCard —— 点检项次表（参考帧 110/125：页签 + 翻页 1/12 + 状态胶囊 + 批量处理入口）
 * ============================================================================
 * ★ 页签与翻页都是**前端切片**：本期没有项次表（见方案「明确不做」§1/§3），
 *   能做的只有对**单帧数组**做过滤与分页。`SceneCardRow` 里还没有「行→页签」键，
 *   所以页签 id 命中行状态枚举（normal/warn/fault/done）时按状态过滤，
 *   其余 id（如「定量项次」）显示全部行 —— 这是数据模型的真实边界，不做假筛选。
 * @date 2026-11-07
 */
import { useState } from 'react';
import type { SceneCardRowState } from '@/admin/modules/scene-composer/types';
import type { OverlayCardProps } from '../cardRegistry';
import { ROW_STATE_KEYS, ROW_STATE_LABEL } from '../cardRegistry';
import { tf } from '@/i18n/dict';

/** 每页行数：与参考帧那一屏能容纳的行数对齐（表头 + 6 行 + 页脚 ≈ 248px 默认卡高） */
const PAGE_ROWS = 6;

export function TableCard({ state }: OverlayCardProps) {
  const tabs = state.content?.tabs ?? [];
  const columns = state.content?.columns ?? [];
  const rows = state.content?.rows ?? [];
  const [tabId, setTabId] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  if (rows.length === 0) return <p className="ov-empty">{tf('未配置项次行')}</p>;

  const activeTab = tabId ?? tabs[0]?.id ?? null;
  const stateKey = activeTab && (ROW_STATE_KEYS as readonly string[]).includes(activeTab)
    ? (activeTab as SceneCardRowState)
    : null;
  const list = stateKey ? rows.filter((r) => (r.state ?? 'normal') === stateKey) : rows;

  const pageCount = Math.max(1, Math.ceil(list.length / PAGE_ROWS));
  const at = Math.min(page, pageCount - 1);
  const slice = list.slice(at * PAGE_ROWS, at * PAGE_ROWS + PAGE_ROWS);

  return (
    <div className="ov-table">
      {tabs.length > 0 ? (
        <div className="ov-tabs" role="tablist" aria-label={tf('项次筛选')}>
          {tabs.map((t) => {
            const on = t.id === activeTab;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={on}
                className={`ov-tabs__item${on ? ' is-on' : ''}`}
                onClick={() => { setTabId(t.id); setPage(0); }}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="ov-table__scroll">
        <table className="ov-table__el">
          <colgroup>
            {columns.map((c) => (
              <col key={c.key} style={c.widthPx ? { width: `${c.widthPx}px` } : undefined} />
            ))}
            <col />
          </colgroup>
          <thead>
            <tr>
              {columns.map((c) => <th key={c.key} scope="col">{c.label}</th>)}
              <th scope="col">{tf('状态')}</th>
            </tr>
          </thead>
          <tbody>
            {slice.map((r, i) => (
              <tr key={i}>
                {r.cells.map((cell, j) => <td key={j}>{cell}</td>)}
                <td>
                  <span className={`ov-chip ov-chip--${r.state ?? 'normal'}`}>
                    {ROW_STATE_LABEL[r.state ?? 'normal']}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="ov-pager">
        <button type="button" className="ov-btn" onClick={() => setPage(Math.max(0, at - 1))} disabled={at === 0} aria-label={tf('上一页')}>
          ‹
        </button>
        <span className="ov-pager__at twin-num" aria-live="polite">{at + 1}/{pageCount}</span>
        <button type="button" className="ov-btn" onClick={() => setPage(Math.min(pageCount - 1, at + 1))} disabled={at >= pageCount - 1} aria-label={tf('下一页')}>
          ›
        </button>
      </div>
    </div>
  );
}
