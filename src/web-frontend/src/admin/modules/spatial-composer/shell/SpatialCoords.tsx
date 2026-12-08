/**
 * 空间坐标：位置 / 旋转 / 缩放 三组 XYZ（红绿蓝与 3D 轴同色）
 * —— 设计依据：OK编辑器核心设计 §3.2 中半部分
 *
 * ★ 双向同步（单一真源 = 文档）：
 *   画布拖 Gizmo → doc 变 → 本面板读 doc 显示；
 *   本面板输入 → updateTransform / updatePanel 写 doc → 画布跟着动。
 * ★ 覆盖面：商品实例（摆放变换）与模板引用（面板锚点）都要能改，
 *   否则「选中海报时左栏还是 0.000」——那正是上一版被指出的问题。
 * ★ 输入不打断打字：draft 只在聚焦期间生效，失焦/Enter 才提交。
 */
import { useState } from 'react';
import { useComposer } from '../../scene-composer/store';
import { ROOM_SELECTION_ID, type Vec3 } from '../../scene-composer/types';
import { Ic } from './icons';
import { tf } from '@/i18n/dict';

const AX = ['x', 'y', 'z'] as const;

function NumCell({
  axis,
  value,
  disabled,
  decimals,
  onCommit,
}: {
  axis: 'x' | 'y' | 'z' | 's';
  value: number;
  disabled: boolean;
  decimals: number;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value.toFixed(decimals);
  return (
    <span className={`sp-cell sp-cell--${axis === 's' ? 'x' : axis}`}>
      <input
        type="text"
        inputMode="decimal"
        value={shown}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={() => setDraft(value.toFixed(decimals))}
        onBlur={() => {
          if (draft !== null) {
            const n = Number(draft);
            if (Number.isFinite(n)) onCommit(n);
          }
          setDraft(null);
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        aria-label={`${axis.toUpperCase()} 轴数值`}
      />
      {axis !== 's' && <span className="sp-cell__ax">{axis.toUpperCase()}</span>}
    </span>
  );
}

export function SpatialCoords({ panelId, cardId, roomLocked = true, locked = false, defaultOpen = false }: { panelId?: string | null; cardId?: string | null; roomLocked?: boolean; locked?: boolean; defaultOpen?: boolean }) {
  const { selected, selectedId, selectedIds = [], updateTransform, doc, updatePanel, updateCard, commit } = useComposer();
  const [open, setOpen] = useState(defaultOpen);

  const panel = panelId ? doc.panels.find((p) => p.id === panelId) ?? null : null;
  /** ★ 2026-11-10（用户：移动卡片后左栏坐标显示 0 像"回到原点"）：卡片也要有坐标面板 */
  const card = cardId ? (doc.data?.cards ?? []).find((c) => c.id === cardId) ?? null : null;
  const room = doc.room;
  /** ★ 底模也能纠偏（用户 2026-11-09：底模颠倒歪斜时要能摆正）——锁定/解锁在左栏底模行切换 */
  const isRoom = !panel && !card && !selected && selectedId === ROOM_SELECTION_ID && !!room;
  /** 面板/卡片优先（用户刚点的是引用），其次底模，最后实例 */
  const target = panel
    ? { kind: 'panel' as const, pos: panel.anchor, rot: [0, panel.rotationY ?? 0, 0] as Vec3 | null, scale: null as number | null }
    : card
      ? { kind: 'card' as const, pos: card.anchor, rot: null as Vec3 | null, scale: null as number | null }
    : isRoom && room
      ? { kind: 'room' as const, pos: room.transform.position, rot: room.transform.rotation, scale: room.transform.scale }
      : selected
        ? { kind: 'instance' as const, pos: selected.transform.position, rot: selected.transform.rotation, scale: selected.transform.scale }
        : null;
  // 底模锁定 = 世界基准不可动；实例锁定 = 编辑器防误改（不进文档）
  const disabled = !target || (target?.kind === 'room' && roomLocked) || (locked && target?.kind === 'instance');

  const patchRoom = (patch: { position?: Vec3; rotation?: Vec3; scale?: number }) =>
    commit((d) => (d.room ? { ...d, room: { ...d.room, transform: { ...d.room.transform, ...patch } } } : d));

  const commitCoord = (idx: number, v: number) => {
    if (!target) return;
    const next: Vec3 = [target.pos[0], target.pos[1], target.pos[2]];
    next[idx] = Number(v.toFixed(4));
    if (target.kind === 'panel' && panel) updatePanel(panel.id, { anchor: next });
    else if (target.kind === 'card' && card) updateCard(card.id, { anchor: next });
    else if (target.kind === 'room') patchRoom({ position: next });
    else if (target.kind === 'instance' && selected) updateTransform(selected.instanceId, { position: next });
  };

  const commitScale = (v: number) => {
    const s = Math.max(0.01, v);
    if (target?.kind === 'room') patchRoom({ scale: s });
    else if (selected && target?.kind === 'instance') updateTransform(selected.instanceId, { scale: s });
  };

  const commitRot = (idx: number, v: number) => {
    if (!target) return;
    const next: Vec3 = [target.rot?.[0] ?? 0, target.rot?.[1] ?? 0, target.rot?.[2] ?? 0];
    next[idx] = Number(v.toFixed(2));
    if (target.kind === 'room') patchRoom({ rotation: next });
    else if (selected && target.kind === 'instance') updateTransform(selected.instanceId, { rotation: next });
    // ★ 面板/卡片只有"朝向"一个自由度（绕 Y）—— 在这里改，右栏不再重复显示一个只读角度
    else if (target.kind === 'panel' && panel) updatePanel(panel.id, { rotationY: Number(((next[1] % 360) + 360) % 360) });
  };

  const hint = !target
    ? ''
    : target.kind === 'instance' && selectedIds.length > 1
      ? `已选 ${selectedIds.length} 个实例：这里的数值只改主选中「${selected?.alias || '商品实例'}」；整组请用画布 Gizmo 或方向键/[ ]/-=（[ ] 旋转 · - = 缩放，均一次撤销）。`
      : locked && target.kind === 'instance'
      ? '该实例已锁定：先在左栏点锁解锁，才能移动/旋转/缩放（锁定不进文档、不影响发布）。'
      : target.kind === 'panel'
      ? (panel?.instanceId
        ? '这块模板挂在设备上：锚点是**实例局部坐标**（移动/旋转设备，标签跟着走）；朝向是相对世界（仅 Y）。'
        : '改的是这块模板引用的锚点（世界坐标）与朝向（仅 Y）；拖箭头同样回写这里。')
      : target.kind === 'card'
        ? '改的是这张标签卡的锚点（挂模型时为实例局部坐标），拖箭头同样回写这里。'
      : target.kind === 'room'
        ? (roomLocked ? '底模锁定中：先在左栏底模行点「锁定」解锁，才能纠偏。' : '底模已解锁：这里是整场的纠偏变换；已落位内容的锚点是世界坐标，不跟着动。')
        : '拖红绿蓝箭头实时回写；也可直接改数值回车生效（F 聚焦）。';
  /** 头部显示"当前在改谁"——与两侧清单同一套叫法，避免"坐标改了哪个"要靠猜 */
  const targetName = panel
    ? (panel.title || '模板引用')
    : card ? (card.title || '标签卡')
    : isRoom ? '空间底模'
      : selected ? (selected.alias || '商品实例') : '';

  return (
    <section className="sp-sec" id="sp-sec-coords">
      <div
        className="sp-sec__hd"
        role="button"
        tabIndex={0}
        data-collapsed={open ? '0' : '1'}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => { if (e.key === 'Enter') setOpen((v) => !v); }}
      >
        <span className="sp-sec__ico"><Ic name="move" size={13} /></span>
        空间坐标
        {targetName && (
          <span className="sp-sec__n" title={targetName}>
            {target?.kind === 'instance' && selectedIds.length > 1 ? `多选 ${selectedIds.length} · ${targetName}` : targetName}
          </span>
        )}
        <span className="sp-sec__arr">▼</span>
      </div>

      <div className="sp-sec__bd" hidden={!open}>
        <div className="sp-coord">
          <div className="sp-coord__row">
            <span className="sp-coord__lab">{tf('位置')}</span>
            <span className="sp-coord__cells">
              {AX.map((a, i) => (
                <NumCell
                  key={a}
                  axis={a}
                  value={target?.pos[i] ?? 0}
                  decimals={3}
                  disabled={disabled}
                  onCommit={(v) => commitCoord(i, v)}
                />
              ))}
            </span>
          </div>

          <div className="sp-coord__row">
            <span className="sp-coord__lab">{tf('旋转')}</span>
            <span className="sp-coord__cells">
              {AX.map((a, i) => (
                <NumCell
                  key={a}
                  axis={a}
                  value={target?.rot?.[i] ?? 0}
                  decimals={1}
                  // 面板只有绕 Y 的朝向（X/Z 无意义）；卡片是屏幕空间浮层（无世界朝向）
                  disabled={disabled || target?.kind === 'card' || (target?.kind === 'panel' && i !== 1)}
                  onCommit={(v) => commitRot(i, v)}
                />
              ))}
            </span>
          </div>

          <div className="sp-coord__row">
            <span className="sp-coord__lab">{tf('缩放')}</span>
            <span className="sp-coord__cells">
              <NumCell
                axis="s"
                value={target?.scale ?? 1}
                decimals={2}
                disabled={disabled || target?.kind === 'panel'}
                onCommit={commitScale}
              />
            </span>
          </div>

          {hint && <p className="sp-coord__hint">{hint}</p>}
        </div>
      </div>
    </section>
  );
}
