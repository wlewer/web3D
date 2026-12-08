import { describe, it, expect } from 'vitest';
import { coverageGrid } from './coverage';

const poses = [
  { azimuthDeg: 0, elevationDeg: 45 },
  { azimuthDeg: 90, elevationDeg: 45 },
  { azimuthDeg: 180, elevationDeg: 45 },
  { azimuthDeg: 270, elevationDeg: 45 },
  { azimuthDeg: 0, elevationDeg: -15 },
  { azimuthDeg: 90, elevationDeg: -15 },
  { azimuthDeg: 180, elevationDeg: -15 },
  { azimuthDeg: 270, elevationDeg: -15 },
];

describe('coverageGrid 角度覆盖刻度盘', () => {
  it('30° 分箱 → 12 列；两层 → 2 行', () => {
    const g = coverageGrid(poses);
    expect(g.azBins).toBe(12);
    expect(g.rows.map((r) => r.el)).toEqual([45, -15]);
    expect(g.rows[0].planned.filter(Boolean).length).toBe(4);
    expect(g.rows[1].planned.filter(Boolean).length).toBe(4);
  });
  it('前 N 个机位标记为已执行', () => {
    const g = coverageGrid(poses, 4);
    expect(g.rows[0].done.filter(Boolean).length).toBe(4);
    expect(g.rows[1].done.filter(Boolean).length).toBe(0);
  });
  it('az=360 归入 0°，负数归一', () => {
    const g = coverageGrid([{ azimuthDeg: 360, elevationDeg: 0 }, { azimuthDeg: -30, elevationDeg: 0 }]);
    expect(g.rows[0].planned.filter(Boolean).length).toBe(2);
  });
  it('空输入不崩', () => {
    const g = coverageGrid([]);
    expect(g.rows).toEqual([]);
  });
});
