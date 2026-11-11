/**
 * 看板模板编辑器 —— chart/map 区块的真实 ECharts 渲染
 *
 * 将占位文案替换为实际 ECharts 实例，支持 line/bar/pie/radar/gauge，
 * 并能在编辑模式下禁用交互、避免拖拽冲突。
 *
 * ★ S1 接线（2026-09-11）：接入数据绑定层与 widget 插件层——
 *   - `useDashboardBindingData(block.binding)`：区块绑定真实数据源（mock/rest/ws）时动态取数；
 *   - `buildWidgetOption(...)`：走 `dashboardWidgets` 注册表构建 option（新增图表=注册 widget）；
 *   - 无 binding / 无数据 → 回退 `seededNumbers` 示例数据，**永不白屏**。
 *
 * ★ S3 联动（2026-09-11）：
 *   - 取数失败降级 → 「演示数据」黄标（避免误认为真实数据）；
 *   - 点击图表 → 广播 `PANEL_FOCUS`，3D 相机飞向对应实体（2D → 3D）；
 *   - `binding.alertAbove` 越阈值 → 「告警」红标 + 广播 `METRIC_ALERT`（去抖，仅跳变时发一次）。
 *
 * ★ S3 质量修复（2026-09-11 晚）：
 *   - 点击回调改用 `bindingRef` 读**最新** binding（原先闭包捕获初始化时的 entityId，
 *     binding 改了但 `data.length` 未变时点击会飞向旧实体）；
 *   - 广播只填 `entityId`，不再把 entityId 硬塞进 `annotationId`（语义污染会导致误匹配）。
 */
import React, { useEffect, useRef } from 'react';
import * as echarts from '@/utils/echartsCore';
import type { DashboardBlock, DashboardChartType, DashboardTheme } from '../templateAssets';
import { useDashboardBindingData } from '../lib/dashboardBinding';
import { buildWidgetOption } from '../lib/dashboardWidgets';
import { emitMetricAlert, emitPanelFocus } from '../../../../core/events/twinEventBus';
import { tf } from '@/i18n/dict';

type Mode = 'edit' | 'preview';

export interface ChartBlockProps {
  block: DashboardBlock;
  theme: DashboardTheme;
  mode: Mode;
}

const CATEGORIES = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

function seededNumbers(seed: string, count: number, min = 10, max = 100): number[] {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h << 5) - h + seed.charCodeAt(i);
    h |= 0;
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    h = (h * 9301 + 49297) % 233280;
    out.push(Math.round(min + ((h / 233280) * (max - min))));
  }
  return out;
}

export function inferChartType(title = ''): DashboardChartType {
  const t = title.toLowerCase();
  if (t.includes('告警') || t.includes('压力') || t.includes('率') || t.includes('占比') || t.includes('完成度')) return 'gauge';
  if (t.includes('地图') || t.includes('区域') || t.includes('分布')) return 'map';
  if (t.includes('画像') || t.includes('能力') || t.includes('综合')) return 'radar';
  if (t.includes('趋势') || t.includes('走势') || t.includes('实时') || t.includes('流量') || t.includes('营收')) return 'line';
  if (t.includes('top') || t.includes('排行') || t.includes('排名') || t.includes('对比')) return 'bar';
  if (t.includes('结构') || t.includes('来源') || t.includes('占比')) return 'pie';
  return 'bar';
}

function buildOption(type: DashboardChartType, title: string, data: number[], theme: DashboardTheme): echarts.EChartsCoreOption {
  const text = theme.textColor;
  const sub = theme.subTextColor;
  const accent = theme.accent;
  const number = theme.numberColor;

  switch (type) {
    case 'line': {
      return {
        backgroundColor: 'transparent',
        grid: { left: 10, right: 10, top: 30, bottom: 20, containLabel: true },
        tooltip: { trigger: 'axis' },
        xAxis: {
          type: 'category',
          data: CATEGORIES.slice(0, data.length),
          axisLine: { lineStyle: { color: sub } },
          axisLabel: { color: sub, fontSize: 10 },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: 'rgba(64,158,255,0.12)' } },
          axisLabel: { color: sub, fontSize: 10 },
        },
        series: [
          {
            name: title,
            type: 'line',
            smooth: true,
            symbol: 'none',
            lineStyle: { color: accent, width: 2 },
            areaStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: accent + '80' },
                { offset: 1, color: accent + '05' },
              ]),
            },
            data,
          },
        ],
      };
    }
    case 'bar': {
      const cats = data.map((_, i) => `Item${i + 1}`);
      return {
        backgroundColor: 'transparent',
        grid: { left: 10, right: 10, top: 20, bottom: 20, containLabel: true },
        tooltip: { trigger: 'item' },
        xAxis: {
          type: 'category',
          data: cats,
          axisLine: { lineStyle: { color: sub } },
          axisLabel: { color: sub, fontSize: 10 },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: 'rgba(64,158,255,0.12)' } },
          axisLabel: { color: sub, fontSize: 10 },
        },
        series: [
          {
            name: title,
            type: 'bar',
            itemStyle: {
              color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: accent },
                { offset: 1, color: accent + '60' },
              ]),
              borderRadius: [3, 3, 0, 0],
            },
            data,
          },
        ],
      };
    }
    case 'pie': {
      const names = ['线上', '线下', '渠道A', '渠道B', '其它'];
      const pieData = data.slice(0, 5).map((v, i) => ({ value: v, name: names[i] || `项${i + 1}` }));
      return {
        backgroundColor: 'transparent',
        tooltip: { trigger: 'item' },
        legend: { show: false },
        series: [
          {
            name: title,
            type: 'pie',
            radius: ['40%', '65%'],
            center: ['50%', '55%'],
            itemStyle: { borderRadius: 4, borderColor: '#0a1a30', borderWidth: 2 },
            label: { color: text, fontSize: 10 },
            labelLine: { lineStyle: { color: sub } },
            data: pieData,
          },
        ],
      };
    }
    case 'radar': {
      const indicators = [
        { name: '活跃度', max: 100 },
        { name: '留存', max: 100 },
        { name: '转化', max: 100 },
        { name: '客单价', max: 100 },
        { name: '满意度', max: 100 },
      ];
      return {
        backgroundColor: 'transparent',
        tooltip: {},
        radar: {
          indicator: indicators,
          axisName: { color: sub, fontSize: 10 },
          splitArea: { areaStyle: { color: ['rgba(64,158,255,0.05)', 'rgba(64,158,255,0.1)'] } },
          axisLine: { lineStyle: { color: sub } },
          splitLine: { lineStyle: { color: sub } },
        },
        series: [
          {
            name: title,
            type: 'radar',
            lineStyle: { color: accent, width: 2 },
            areaStyle: { color: accent + '40' },
            data: [{ value: data.slice(0, 5), name: title }],
          },
        ],
      };
    }
    case 'gauge': {
      return {
        backgroundColor: 'transparent',
        series: [
          {
            type: 'gauge',
            startAngle: 200,
            endAngle: -20,
            min: 0,
            max: 100,
            splitNumber: 10,
            itemStyle: { color: number },
            progress: { show: true, width: 12 },
            pointer: { show: false },
            axisLine: { lineStyle: { width: 12, color: [[1, 'rgba(64,158,255,0.15)']] } },
            axisTick: { show: false },
            splitLine: { length: 8, lineStyle: { width: 2, color: sub } },
            axisLabel: { distance: 14, color: sub, fontSize: 10 },
            title: { show: false },
            detail: {
              valueAnimation: true,
              fontSize: 22,
              color: number,
              offsetCenter: [0, '20%'],
              formatter: '{value}',
            },
            data: [{ value: Math.round(data[0] ?? 72) }],
          },
        ],
      };
    }
    case 'map':
    default:
      return null as unknown as echarts.EChartsCoreOption;
  }
}

/** 构建 option：优先走 widget 注册表；未注册/返回 null 时回退内置 switch */
function resolveOption(
  type: DashboardChartType,
  block: DashboardBlock,
  data: number[],
  theme: DashboardTheme,
): echarts.EChartsCoreOption | null {
  return buildWidgetOption(type, block, data, theme) ?? buildOption(type, block.title ?? '', data, theme);
}

/** 角标样式（演示数据 / 告警） */
const badgeStyle = (color: string): React.CSSProperties => ({
  position: 'absolute',
  right: 4,
  top: 2,
  zIndex: 1,
  fontSize: 10,
  lineHeight: '15px',
  padding: '0 4px',
  borderRadius: 2,
  color,
  border: `1px solid ${color}80`,
  background: `${color}1f`,
  cursor: 'help',
});

const ChartBlock: React.FC<ChartBlockProps> = ({ block, theme, mode }) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const chartInstance = useRef<echarts.ECharts | null>(null);
  const alertEmittedRef = useRef(false);

  // ★ P0 修复：用 ref 持有最新 binding，供 ECharts 事件回调读取
  //   （初始化 effect 不依赖 binding，闭包会捕获旧值 → 点击会飞向旧实体）
  const bindingRef = useRef(block.binding);
  useEffect(() => {
    bindingRef.current = block.binding;
  }, [block.binding]);

  const chartType = block.chartType ?? inferChartType(block.title);

  // ★ S1：区块数据绑定——有 binding 走真实数据源（mock/rest/ws），无则回退示例数据
  const { rows } = useDashboardBindingData(block.binding, 5000);
  // ★ 有绑定但取数失败（已降级 mock）→ 显示「演示数据」角标，避免被误认为真实数据
  const showFallback = !!block.binding && rows.some((r) => r.fallback);
  const liveData = React.useMemo(
    () => rows.map((r) => Number(r.raw)).filter((n) => Number.isFinite(n)),
    [rows],
  );
  const data = React.useMemo(
    () =>
      liveData.length
        ? liveData
        : block.data ?? seededNumbers(block.id, chartType === 'gauge' ? 1 : chartType === 'radar' ? 5 : 8),
    [liveData, block.data, block.id, chartType],
  );

  // ★ S3：阈值告警（仅「未告警 → 告警」跳变时广播一次，避免每轮轮询刷屏）
  const alertAbove = block.binding?.alertAbove;
  const breached = React.useMemo(
    () => (typeof alertAbove === 'number' ? liveData.filter((v) => v > alertAbove) : []),
    [liveData, alertAbove],
  );
  const alertHit = breached.length > 0;

  useEffect(() => {
    if (!alertHit) {
      alertEmittedRef.current = false;
      return;
    }
    if (alertEmittedRef.current || typeof alertAbove !== 'number') return;
    alertEmittedRef.current = true;
    emitMetricAlert({
      metric: block.title ?? block.id,
      value: Math.max(...breached),
      threshold: alertAbove,
      // ★ 只填 entityId：annotationId 应为「标注 id」，不可用 entityId 顶替（语义污染）
      entityId: block.binding?.entityId,
      label: block.title,
      level: 'warning',
    });
  }, [alertHit, alertAbove, breached, block.title, block.id, block.binding?.entityId]);

  useEffect(() => {
    if (!chartRef.current) return;
    const instance = echarts.init(chartRef.current, undefined, { renderer: 'canvas' });
    chartInstance.current = instance;
    const option = resolveOption(chartType, block, data, theme);
    if (option) instance.setOption(option, true);

    // ★ S3（2D → 3D）：点击图表 → 请求 3D 相机飞向该绑定实体
    //   读 bindingRef.current（最新值），避免闭包捕获初始化时的 entityId
    instance.on('click', () => {
      emitPanelFocus({
        entityId: bindingRef.current?.entityId,
        label: block.title,
      });
    });

    const handleResize = () => instance.resize();
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      instance.dispose();
      chartInstance.current = null;
    };
  }, [block.id, chartType, block.title, data.length]); // theme changes rarely; if needed add theme

  // 尺寸/数据变化时重绘
  useEffect(() => {
    const instance = chartInstance.current;
    if (!instance) return;
    const option = resolveOption(chartType, block, data, theme);
    if (option) instance.setOption(option, true);
    instance.resize();
  }, [block.w, block.h, chartType, data, block.title, theme]);

  if (chartType === 'map') {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: theme.subTextColor,
          fontSize: 14,
          background:
            'repeating-linear-gradient(0deg, rgba(64,158,255,0.08) 0 1px, transparent 1px 28px), repeating-linear-gradient(90deg, rgba(64,158,255,0.08) 0 1px, transparent 1px 28px)',
        }}
      >
        🗺 地图需配置 GeoJSON 后渲染
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      {showFallback && (
        <span title={tf('数据源取数失败，当前展示的是演示数据')} style={badgeStyle('#faad14')}>
          演示数据
        </span>
      )}
      {alertHit && (
        <span
          title={`指标超过阈值 ${alertAbove}（当前 ${Math.max(...breached)}）`}
          style={{ ...badgeStyle('#ff4d4f'), right: showFallback ? 62 : 4 }}
        >
          告警
        </span>
      )}
      <div
        ref={chartRef}
        style={{
          width: '100%',
          height: '100%',
          pointerEvents: mode === 'edit' ? 'none' : 'auto',
        }}
      />
    </div>
  );
};

export default ChartBlock;
