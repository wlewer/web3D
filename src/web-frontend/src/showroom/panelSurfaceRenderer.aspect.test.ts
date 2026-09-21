/**
 * panelDesignAspect 单测（S3：编辑器「自动高度」的唯一真源）
 * ============================================================================
 * 编辑器检查器的「尺寸」只让用户改宽、高按本比例派生写回 `size.h`；
 * 一旦比例表被改而检查器不同步，会出现「文档里的高 ≠ 渲染出来的高」——
 * 症状极隐蔽（只有量尺寸才发现）。这里把 4 类组件的比例锁死到 DESIGN 表。
 *
 * @date 2026-09-19
 */
import { describe, expect, it } from 'vitest';
import { panelDesignAspect, type PanelComponent } from './panelSurfaceRenderer';

/** 与渲染器 DESIGN 表同源的期望值（h / w） */
const CASES: Array<[PanelComponent, number, number]> = [
  ['kpi', 528, 320],
  ['line', 512, 288],
  ['table', 480, 320],
  ['status', 288, 352],
  ['video', 512, 288],
  ['sign', 480, 300],
];

describe('panelDesignAspect —— 组件设计宽高比', () => {
  it.each(CASES)('%s：比例 = 设计高 / 设计宽（%i × %i）', (component, w, h) => {
    expect(panelDesignAspect(component)).toBeCloseTo(h / w, 6);
    expect(panelDesignAspect(component)).toBeGreaterThan(0);
  });

  it('状态列是竖版（比例 > 1），其余为横版（比例 < 1）——防止误改设计表方向', () => {
    expect(panelDesignAspect('status')).toBeGreaterThan(1);
    for (const c of ['kpi', 'line', 'table'] as const) {
      expect(panelDesignAspect(c)).toBeLessThan(1);
    }
  });
});
