/**
 * noteSignLayout 单测 —— 展签排布「口径防线」
 * ============================================================================
 * 立柱 / 引线的判定与卡片落点是**渲染器唯一真源**：一处改错 →
 * 「卡片穿进商品」「杆子悬空」「挂墙商品立了根 3m 杆」三类症状都会出现，
 * 且只有肉眼在 3D 里才看得出来。这里把判据与关键几何锁死。
 *
 * @date 2026-09-21
 */
import { describe, expect, it } from 'vitest';
import {
  horizontalDirFrom,
  noteSignBadgeDiameter,
  noteSignCardSize,
  noteSignCardSizeForBadge,
  noteSignLayout,
  normalizeBadgeSize,
  normalizeNoteSignFont,
  normalizeNoteSignStyle,
  resolveNoteSignBadgeDiameter,
  resolveNoteSignMode,
  POLE_MAX_ANCHOR_H_M,
  NOTE_CARD_DESIGN,
} from './noteSignLayout';

describe('normalizeNoteSignStyle —— 新旧样式归一', () => {
  it('新值原样返回', () => {
    expect(normalizeNoteSignStyle('auto')).toBe('auto');
    expect(normalizeNoteSignStyle('pole')).toBe('pole');
    expect(normalizeNoteSignStyle('leader')).toBe('leader');
  });

  it('历史值映射：pin→立柱、bubble→引线、label/未知→自动', () => {
    expect(normalizeNoteSignStyle('pin')).toBe('pole');
    expect(normalizeNoteSignStyle('bubble')).toBe('leader');
    expect(normalizeNoteSignStyle('label')).toBe('auto');
    expect(normalizeNoteSignStyle(undefined)).toBe('auto');
    expect(normalizeNoteSignStyle('随便')).toBe('auto');
  });
});

describe('normalizeNoteSignFont / 尺寸派生', () => {
  it('字号非法值回落「中」', () => {
    expect(normalizeNoteSignFont('s')).toBe('s');
    expect(normalizeNoteSignFont(undefined)).toBe('m');
    expect(normalizeNoteSignFont('xl')).toBe('m');
  });

  it('卡片高 = 宽 × 设计比例；字号越大卡片越大', () => {
    const s = noteSignCardSize('s');
    const m = noteSignCardSize('m');
    const l = noteSignCardSize('l');
    expect(m.h / m.w).toBeCloseTo(NOTE_CARD_DESIGN.h / NOTE_CARD_DESIGN.w, 3);
    expect(s.w).toBeLessThan(m.w);
    expect(m.w).toBeLessThan(l.w);
    expect(noteSignBadgeDiameter('s')).toBeLessThan(noteSignBadgeDiameter('l'));
  });
});

describe('resolveNoteSignMode —— auto 判据（多场景适用）', () => {
  it('显式样式优先，不受高度影响', () => {
    expect(resolveNoteSignMode('leader', 0.1, 0)).toBe('leader');
    expect(resolveNoteSignMode('pole', 9.9, 0)).toBe('pole');
  });

  it('auto：低于阈值 → 立柱；高于阈值 → 引线', () => {
    expect(resolveNoteSignMode('auto', 0.9, 0)).toBe('pole');
    expect(resolveNoteSignMode('auto', POLE_MAX_ANCHOR_H_M, 0)).toBe('pole');
    expect(resolveNoteSignMode('auto', POLE_MAX_ANCHOR_H_M + 0.01, 0)).toBe('leader');
  });

  it('auto：几何口径是「离地高度」而非绝对 y（3DGS 地板可能不在 y=0，实测茶馆≈-3m）', () => {
    // 地面 -3m、锚点 -2m（离地 1m）→ 仍可立柱
    expect(resolveNoteSignMode('auto', -2, -3)).toBe('pole');
    // 地面 -3m、锚点 0m（离地 3m）→ 引线
    expect(resolveNoteSignMode('auto', 0, -3)).toBe('leader');
  });

  it('历史值经归一后参与判定（pin→立柱）', () => {
    expect(resolveNoteSignMode('pin', 5, 0)).toBe('pole');
  });
});

describe('resolveNoteSignBadgeDiameter / noteSignCardSizeForBadge —— 直接输数值（小/中/大已废）', () => {
  it('显式数值优先，域外/非法回退字号档兜底', () => {
    expect(resolveNoteSignBadgeDiameter(0.18, 'm')).toBe(0.18);
    expect(resolveNoteSignBadgeDiameter(0.02, 'm')).toBe(0.02);   // ★ 微缩场景小牌（下限 0.01）
    expect(resolveNoteSignBadgeDiameter(undefined, 'm')).toBe(0.12);
    expect(resolveNoteSignBadgeDiameter(9, 'm')).toBe(0.12);      // 越域 → 兜底
    expect(resolveNoteSignBadgeDiameter('abc', 'l')).toBe(0.15);  // 非法 → 兜底
  });

  it('卡片随徽章锁定设计比例（0.12↔0.40、0.15↔0.50）并钳域', () => {
    expect(noteSignCardSizeForBadge(0.12).w).toBeCloseTo(0.4, 3);
    expect(noteSignCardSizeForBadge(0.15).w).toBeCloseTo(0.5, 3);
    expect(noteSignCardSizeForBadge(0.06).w).toBeCloseTo(0.2, 3);
    expect(noteSignCardSizeForBadge(0.01).w).toBeCloseTo(0.06, 3);   // 下钳（微缩场景）
    expect(noteSignCardSizeForBadge(0.3).w).toBeCloseTo(1.0, 3);
    expect(noteSignCardSizeForBadge(0.6).w).toBeCloseTo(1.2, 3);     // 上钳（2.0 被钳回）
    const s = noteSignCardSizeForBadge(0.12);
    expect(s.h / s.w).toBeCloseTo(NOTE_CARD_DESIGN.h / NOTE_CARD_DESIGN.w, 3);
  });

  it('normalizeBadgeSize：合法保留三位、非法/越域为 null', () => {
    expect(normalizeBadgeSize(0.135)).toBe(0.135);
    expect(normalizeBadgeSize(0.02)).toBe(0.02);
    expect(normalizeBadgeSize(0.005)).toBeNull();   // 低于下限 0.01
    expect(normalizeBadgeSize(0.61)).toBeNull();
    expect(normalizeBadgeSize(undefined)).toBeNull();
  });
});

describe('horizontalDirFrom —— 卡片偏出方向', () => {
  it('从参考点指向锚点的水平单位向量', () => {
    expect(horizontalDirFrom([1, 0, 0], [0, 0, 0])).toEqual([1, 0]);
    expect(horizontalDirFrom([0, 0, 2], [0, 0, 0])).toEqual([0, 1]);
  });

  it('忽略高度分量（锚点高于商品中心不影响方向）', () => {
    const d = horizontalDirFrom([1, 5, 0], [0, 0, 0]);
    expect(d[0]).toBeCloseTo(1, 6);
    expect(d[1]).toBeCloseTo(0, 6);
  });

  it('退化（锚点几乎在正上方）→ 兜底 +X，且结果恒为单位向量', () => {
    expect(horizontalDirFrom([0, 3, 0], [0, 0, 0])).toEqual([1, 0]);
    const d = horizontalDirFrom([0.0005, 1, 0], [0, 0, 0]);
    expect(Math.hypot(d[0], d[1])).toBeCloseTo(1, 6);
  });
});

describe('noteSignLayout —— 立柱态', () => {
  const base = {
    anchor: [0, 0.9, 0] as [number, number, number],
    dirH: [1, 0] as [number, number],
    mode: 'pole' as const,
    cardW: 0.4,
    cardH: 0.25,
    floorY: 0,
  };

  it('卡片沿 dirH 偏出、抬到可读高度；立柱从地面到卡片下缘（留缝）', () => {
    const L = noteSignLayout(base);
    expect(L.mode).toBe('pole');
    expect(L.cardCenter[0]).toBeCloseTo(0.34, 3);
    expect(L.cardCenter[1]).toBeCloseTo(1.08, 3);
    expect(L.pole).not.toBeNull();
    expect(L.pole!.x).toBeCloseTo(0.34, 3);
    expect(L.pole!.y0).toBe(0);
    // 杆顶 = 卡片下缘 - 1.5cm 缝
    expect(L.pole!.y1).toBeCloseTo(1.08 - 0.125 - 0.015, 3);
    expect(L.pole!.y1).toBeLessThan(L.cardCenter[1] - base.cardH / 2);
  });

  it('低处锚点卡片高度被钳制（不贴地）；高处锚点杆不会高过卡片太多', () => {
    const low = noteSignLayout({ ...base, anchor: [0, 0.1, 0] });
    expect(low.cardCenter[1]).toBeCloseTo(0.7, 3);
    const high = noteSignLayout({ ...base, anchor: [0, 1.7, 0] });
    expect(high.cardCenter[1]).toBeCloseTo(1.5, 3);
    expect(high.pole!.y1).toBeLessThan(high.cardCenter[1]);
  });

  it('离地高度按 floorY 折算（地板不在 y=0 的场景不飘杆）', () => {
    // 地面 -3m、锚点 -2m（离地 1m）：卡片 -1.82，杆从 -3 起到卡片下缘
    const L = noteSignLayout({ ...base, anchor: [0, -2, 0], floorY: -3 });
    expect(L.pole!.y0).toBe(-3);
    expect(L.cardCenter[1]).toBeCloseTo(-1.82, 3);
    expect(L.pole!.y1).toBeCloseTo(-1.82 - 0.125 - 0.015, 3);
    expect(L.cardCenter[1]).toBeGreaterThan(-3 + 0.7 - 1e-6);
  });

  it('引线接点是卡片朝向锚点一侧的边缘中点（在卡片与锚点之间）', () => {
    const L = noteSignLayout(base);
    expect(L.leader.from).toEqual([0, 0.9, 0]);
    expect(L.leader.to[0]).toBeCloseTo(0.34 - 0.2, 3);
    expect(L.leader.to[1]).toBeCloseTo(L.cardCenter[1], 3);
  });
});

describe('noteSignLayout —— 引线态', () => {
  const base = {
    anchor: [0, 2.4, 0] as [number, number, number],
    dirH: [0, 1] as [number, number],
    mode: 'leader' as const,
    cardW: 0.4,
    cardH: 0.25,
    floorY: 0,
  };

  it('无立柱；卡片沿 dirH 偏出并略微抬高（挂墙/悬空商品不立杆）', () => {
    const L = noteSignLayout(base);
    expect(L.pole).toBeNull();
    expect(L.cardCenter[2]).toBeCloseTo(0.4, 3);
    expect(L.cardCenter[1]).toBeCloseTo(2.46, 3);
  });

  it('徽章沿 dirH 微外移，避免与商品表面 z-fighting', () => {
    const L = noteSignLayout(base);
    expect(L.badgeCenter[2]).toBeGreaterThan(base.anchor[2]);
    expect(Math.abs(L.badgeCenter[1] - base.anchor[1])).toBeLessThan(1e-9);
  });
});
