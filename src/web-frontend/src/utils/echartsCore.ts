/**
 * echartsCore —— 按需引入的唯一入口（2026-11-07 M6）
 * ============================================================================
 * 为什么要它：全仓 6 处 `import * as echarts from 'echarts'` 走的是**全量包**
 * （约 1MB min / 400KB gzip）。而我们实际只用到 6 类图 + 一小组组件。
 *
 * ★ 用法：把那些文件的 `from 'echarts'` 换成 `from '@/utils/echartsCore'`，
 *   `echarts.init / getInstanceByDom / graphic` 与 `echarts.ECharts / EChartsCoreOption`
 *   这些既有写法**一行都不用改**——本文件用 `export *` 把 core 的运行时与类型一起重导出。
 *
 * ★ 新增图表类型时必须在这里注册，否则该类图表会**静默渲染成空白**（不报错）。
 *   这不是理论风险：echarts 未注册的 series 类型只会打一条 warning。
 *
 * @date 2026-11-07
 */
import * as core from 'echarts/core';
import { BarChart, GaugeChart, LineChart, MapChart, PieChart, RadarChart } from 'echarts/charts';
import {
  DatasetComponent,
  GeoComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  PolarComponent,
  RadarComponent,
  TitleComponent,
  TooltipComponent,
  TransformComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

core.use([
  // charts（与现有代码里出现过的 series 类型一一对应：bar/line/pie/gauge/radar/map）
  BarChart, LineChart, PieChart, GaugeChart, RadarChart, MapChart,
  // components（坐标轴/提示/图例/标题/数据集/图形/雷达/极坐标/标注/geo）
  GridComponent, TooltipComponent, LegendComponent, TitleComponent,
  DatasetComponent, TransformComponent, GraphicComponent, RadarComponent,
  PolarComponent, MarkLineComponent, MarkPointComponent, GeoComponent,
  // renderer：项目只用 Canvas（无 WebGL/svg 用例）
  CanvasRenderer,
]);

export * from 'echarts/core';
export default core;
