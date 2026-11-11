/**
 * 展签动态数据 · 「帧 → 读数行」映射（第 5 条的真值口径）
 *
 * 覆盖 `toView` 的字段解析链（与 kpi/table 面板同一把尺子）：
 *   ① 先按**显示名**在 frame.data 里取值（连接器直出中文键）；
 *   ② 取不到再按 **JSON 路径**在 frame.raw 里取（标准 REST 返回）。
 * 这两条任一断掉，展签就会永远显示「—」——所以必须钉住。
 */
import { describe, expect, it } from 'vitest';
import { toView } from './ScenePanelSurfaceLayer';
import type { ManifestPanel } from './manifestClient';

function panel(fields: Array<{ label: string; path: string; unit?: string }>): ManifestPanel {
  return {
    id: 'p1',
    component: 'sign',
    title: '轴承温度',
    text: '设备参数',
    instanceId: null,
    worldAnchor: [0, 1.2, 0],
    size: { w: 0.6, h: 0.36 },
    binding: { datasourceId: 'ds-1', fields, refreshMs: 5000 },
  } as unknown as ManifestPanel;
}

const frame = {
  datasource_id: 'ds-1',
  updated_at: new Date().toISOString(),
  data: { 温度: 62.4 } as Record<string, unknown>,
  raw: { temp: 58.1, vibration: 1.7 } as Record<string, unknown>,
} as never;

describe('toView · 展签读数映射', () => {
  it('优先按显示名取 frame.data', () => {
    const v = toView(panel([{ label: '温度', path: '$.temp', unit: '℃' }]), frame, [], Date.now(), Date.now(), true);
    expect(v.values).toHaveLength(1);
    expect(v.values[0].label).toBe('温度');
    expect(v.values[0].value).toContain('62.4');
    expect(v.values[0].value).toContain('℃');
  });

  it('显示名取不到时回退到 frame.raw 的 JSON 路径', () => {
    const v = toView(panel([{ label: '振动', path: '$.vibration', unit: 'mm/s' }]), frame, [], Date.now(), Date.now(), true);
    expect(v.values[0].value).toContain('1.7');
  });

  it('两条都取不到 → 占位「—」（不能显示 undefined）', () => {
    const v = toView(panel([{ label: '不存在', path: '$.nope' }]), frame, [], Date.now(), Date.now(), true);
    expect(v.values[0].value).not.toContain('undefined');
  });

  it('多字段顺序与配置一致（展签逐行画）', () => {
    const v = toView(
      panel([
        { label: '温度', path: '$.temp', unit: '℃' },
        { label: '振动', path: '$.vibration', unit: 'mm/s' },
      ]),
      frame, [], Date.now(), Date.now(), true,
    );
    expect(v.values.map((x) => x.label)).toEqual(['温度', '振动']);
  });
});
