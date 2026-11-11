/**
 * echartsCore 冒烟测试 —— 证明"按需注册"足够画出我们用到的每一类图（2026-11-07 M6）
 * ============================================================================
 * ★ 为什么需要它：echarts 对**未注册的 series/组件只打 warning、不抛错**，
 *   图表会静默渲染成空白。只看 tsc 过、只测体积变小，都不足以说明"图表还能画"。
 *
 * 做法：用 echarts 的 SSR 模式（`init(null, null, {ssr:true, renderer:'svg'})`）
 * 无头渲染 —— 不需要 canvas / DOM，因此在 CI 与无头环境里可稳定复现。
 * 对 bar / line / pie / gauge / radar 各画一次，断言输出 SVG 里真有绘制指令。
 *
 * @date 2026-11-07
 */
import { describe, expect, it } from 'vitest';
import * as echarts from '@/utils/echartsCore';
import { SVGRenderer } from 'echarts/renderers';

// SSR 需要 SVG 渲染器；产品里只用 Canvas，这里仅为测试注册一次
echarts.use([SVGRenderer]);

function render(option: Record<string, unknown>): string {
  const chart = echarts.init(null as never, null, { renderer: 'svg', ssr: true, width: 320, height: 200 });
  chart.setOption(option);
  const svg = chart.renderToSVGString();
  chart.dispose();
  return svg;
}

const cases: Array<[string, Record<string, unknown>]> = [
  ['bar', { xAxis: { type: 'category', data: ['A', 'B'] }, yAxis: { type: 'value' }, series: [{ type: 'bar', data: [3, 5] }] }],
  ['line', { xAxis: { type: 'category', data: ['A', 'B'] }, yAxis: { type: 'value' }, series: [{ type: 'line', data: [3, 5] }] }],
  ['pie', { series: [{ type: 'pie', data: [{ value: 1, name: 'x' }, { value: 2, name: 'y' }] }] }],
  ['gauge', { series: [{ type: 'gauge', data: [{ value: 42 }] }] }],
  ['radar', { radar: { indicator: [{ name: 'a', max: 10 }, { name: 'b', max: 10 }] }, series: [{ type: 'radar', data: [{ value: [3, 6] }] }] }],
];

describe('echartsCore 注册完整性', () => {
  for (const [name, option] of cases) {
    it(`★ ${name} 能真的画出内容（未注册会渲染成空白）`, () => {
      const svg = render(option);
      expect(svg).toContain('<svg');
      // 有实际绘制指令（path/text），而不是一个空壳
      expect(svg.length).toBeGreaterThan(600);
      expect(/<(path|text|rect)/.test(svg)).toBe(true);
    });
  }

  it('tooltip/legend/title/grid 等组件已注册（配置了不会报 not exists）', () => {
    const warn: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { warn.push(a.map(String).join(' ')); };
    try {
      render({
        title: { text: 't' }, tooltip: { trigger: 'axis' }, legend: { data: ['s'] },
        xAxis: { type: 'category', data: ['A'] }, yAxis: { type: 'value' },
        series: [{ name: 's', type: 'bar', data: [1] }],
      });
    } finally {
      console.warn = orig;
    }
    expect(warn.filter((w) => /not exists|not been imported|Unknown/.test(w))).toEqual([]);
  });
});
