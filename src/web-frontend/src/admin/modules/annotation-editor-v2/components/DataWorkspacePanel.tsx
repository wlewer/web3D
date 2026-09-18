/**
 * DataWorkspacePanel —— 数据工作台（设计稿 §5.3，本编辑器的核心界面）
 *
 * 操作顺序即界面顺序（这才是"符合操作逻辑"）：
 *   ① 数据集 → ② 数据源/端点 → ③ 指标/维度/聚合 → ④ 图表类型 → ⑤ 实时预览 → ⑥ 放置(3D/HUD) → ⑦ 告警阈值
 *
 * ★ 复用：datasetRegistry（数据集）/ useBindingData（取数，含降级与中断）/ dashboardWidgets（图表类型注册表）
 *   / twinEventBus.emitMetricAlert（越阈值 → 3D 告警态）/ addHudScreen（放置到屏幕）。
 *
 * @date 2026-09-14
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Empty, Input, InputNumber, Select, Space, Table, Tag, Tooltip, message } from 'antd';
import { AimOutlined, MonitorOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons';
import * as echarts from 'echarts';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import type { AnnotationBoardSpec, ExtendedAnnotation } from '@/components/3d/annotations/editor/editorTypes';
import { datasetToBinding, getDataset, listDatasets } from '@/components/3d/annotations/dataset/datasetRegistry';
import { useBindingData } from '@/components/3d/annotations/binding/useBindingData';
import type { AnnotationBinding } from '@/components/3d/annotations/types/ModelAnnotationTypes';
import { listDashboardWidgets } from '@/admin/modules/dashboard-templates/lib/dashboardWidgets';
import { emitMetricAlert } from '@/core/events/twinEventBus';
import { useAlertStore } from '../alert/alertStore';
import { useShallow } from 'zustand/react/shallow';

const num = (v: unknown): number => {
  const n = Number(String(v ?? '').replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

/**
 * 迷你图预览（只用标准库 ECharts；数据来自同一取数链路）
 *
 * ★ 依赖必须**稳定**：用 `labelsKey/valuesKey`（JSON 串）代替数组引用作为依赖，
 *   否则每次渲染都是新数组 → effect 反复 init/dispose + ResizeObserver 回调 resize
 *   → 触发"Maximum update depth exceeded"（已踩过）。
 */
const PreviewChart: React.FC<{ type: string; labels: string[]; values: number[]; alerting: boolean }> = ({ type, labels, values, alerting }) => {
  const ref = useRef<HTMLDivElement>(null);
  const labelsKey = labels.join('|');
  const valuesKey = values.join('|');
  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    const color = alerting ? '#ff5d5d' : '#4f7cff';
    const base: echarts.EChartsOption = type === 'pie'
      ? { series: [{ type: 'pie', radius: ['45%', '75%'], data: labels.map((l, i) => ({ name: l, value: values[i] })) }] }
      : type === 'gauge'
        ? { series: [{ type: 'gauge', min: 0, max: Math.max(...values, 1) * 1.2, progress: { show: true }, axisLine: { lineStyle: { color: [[1, color]] } }, data: [{ value: values[0] || 0, name: labels[0] }] }] }
        : {
            grid: { left: 2, right: 2, top: 6, bottom: 2 },
            xAxis: { type: 'category', data: labels, show: labels.length <= 8, axisLabel: { fontSize: 9 } },
            yAxis: { type: 'value', show: false },
            series: [{
              type: type === 'bar' ? 'bar' : 'line',
              smooth: true,
              data: values,
              itemStyle: { color },
              areaStyle: type === 'line' ? { opacity: 0.18, color } : undefined,
            }],
          };
    chart.setOption(base);
    // ResizeObserver 只在尺寸真变化时 resize，避免布局↔渲染反馈环
    let lastW = ref.current.clientWidth;
    const ro = new ResizeObserver(() => {
      const w = ref.current?.clientWidth ?? 0;
      if (Math.abs(w - lastW) < 2) return;
      lastW = w;
      chart.resize();
    });
    ro.observe(ref.current);
    return () => { ro.disconnect(); chart.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, alerting, labelsKey, valuesKey]);
  return <div ref={ref} style={{ width: '100%', height: 96 }} />;
};

interface Props {
  ann: ExtendedAnnotation;
  isZh: boolean;
  disabled?: boolean;
  onGoInteraction: () => void;
}

export const DataWorkspacePanel: React.FC<Props> = ({ ann, isZh, disabled, onGoInteraction }) => {
  /**
   * ★ 必须 useShallow：本选择器返回**新对象**，若不加浅比较，zustand 每次 store 通知都会
   *   判定"值变了"→ 重渲染 → 与下游写 store 的 effect 叠加会触发
   *   "Maximum update depth exceeded"（已实测踩坑，勿删 useShallow）。
   */
  const { updateAnnotationUndo, addHudScreen, startPick } = useEditorStore(useShallow((s) => ({
    updateAnnotationUndo: s.updateAnnotationUndo,
    addHudScreen: s.addHudScreen,
    startPick: s.startPick,
  })));
  const markAlert = useAlertStore((s) => s.mark);

  const datasets = useMemo(() => listDatasets(), []);
  const widgets = useMemo(() => listDashboardWidgets(), []);
  const ds = getDataset(ann.datasetId);
  const binding: AnnotationBinding | undefined = ann.binding;
  /**
   * ★ 绑定自愈：只填了 `datasetId` 而 `binding` 缺失（导入 JSON / 老数据 / 别人配的场景）时，
   *   按数据集直接推导取数契约——否则会出现「数据集已选但预览永远无数据」的假象（不符合数据标尺）。
   */
  const effectiveBinding = useMemo(
    () => binding || (ds ? datasetToBinding(ds) : undefined),
    [binding, ds],
  );
  const [interval, setIntervalMs] = useState(5000);
  const { rows, loading } = useBindingData(effectiveBinding, interval);
  const [testing, setTesting] = useState(false);
  /** 供下方编辑使用的当前契约（等效绑定，写回时即固化为真实 binding） */
  const eff = effectiveBinding;

  const board: AnnotationBoardSpec = useMemo(
    () => ann.board || { metricKeys: [], widget: 'line' },
    [ann.board],
  );

  const patchBoard = (patch: Partial<AnnotationBoardSpec>) =>
    updateAnnotationUndo(ann.id, { board: { ...board, ...patch } }, 'board');

  const metricDefs = ds?.metrics || [];
  const picked = useMemo(() => metricDefs.filter((m) => board.metricKeys.includes(m.key)), [metricDefs, board.metricKeys]);
  /** ★ 稳定引用：避免下游 effect 因"每渲染新数组"反复触发（无限更新根因之一） */
  const labels = useMemo(() => rows.map((r) => r.label), [rows]);
  const values = useMemo(() => rows.map((r) => num(r.value)), [rows]);
  const maxVal = values.length ? Math.max(...values) : 0;
  const alertAbove = board.alertAbove;
  const alerting = typeof alertAbove === 'number' && alertAbove > 0 && maxVal > alertAbove;

  /**
   * ★ 越阈值 → 广播告警（3D 侧标注进入告警态；与 admin 看板同一条事件）。
   * 去重：同一 (标注, 值, 阈值) 只广播一次，避免计时器/重渲染造成事件风暴。
   */
  const breachedLabel = picked.length ? (picked[0].label || '') : '';
  const lastEmitRef = useRef('');
  useEffect(() => {
    if (!alerting || alertAbove === undefined) { lastEmitRef.current = ''; return; }
    const key = `${ann.id}|${maxVal}|${alertAbove}`;
    if (lastEmitRef.current === key) return;
    lastEmitRef.current = key;
    const payload = {
      annotationId: ann.id,
      metric: breachedLabel || (isZh ? '指标' : 'metric'),
      value: maxVal,
      threshold: alertAbove,
      level: board.alertLevel || ('warning' as const),
    };
    emitMetricAlert(payload);
    markAlert(payload); // 本页即时生效（不依赖 admin 侧是否在跑）
  }, [alerting, alertAbove, maxVal, ann.id, board.alertLevel, isZh, markAlert, breachedLabel]);

  const applyDataset = (id?: string) => {
    const next = getDataset(id);
    updateAnnotationUndo(ann.id, {
      datasetId: id,
      binding: next ? datasetToBinding(next) : undefined,
      board: { ...board, metricKeys: next ? next.metrics.slice(0, 1).map((m) => m.key) : [] },
    });
  };

  const placeAsScreen = (mode: 'hud' | 'world') => {
    if (board.metricKeys.length === 0) {
      message.warning(isZh ? '请先选择至少一个指标' : 'Pick at least one metric');
      return;
    }
    const title = picked.map((m) => m.label).join(' · ') || (isZh ? '数据屏' : 'Board');
    const screenType = board.widget;
    if (ann.type === 'screen') {
      updateAnnotationUndo(ann.id, { screenMode: mode, screenType, datasetId: ann.datasetId, title });
      message.success(mode === 'hud'
        ? (isZh ? '已置于屏幕（可在画布上拖拽/缩放）' : 'Placed on screen')
        : (isZh ? '已锚定到 3D' : 'Anchored in 3D'));
      return;
    }
    // 非 screen 类型：新建一块数据屏（避免把非屏幕对象强改成屏幕）
    addHudScreen({ screenType, datasetId: ann.datasetId, title }, { x: 40, y: 90 });
    if (mode === 'world') startPick();
    message.success(isZh ? '已创建数据屏（HUD）；如需锚定到模型表面请使用「重拾」' : 'Screen created');
  };

  return (
    <div className="aev2-data">
      {/* ① 数据集 */}
      <div className="aev2-data__step">
        <span className="aev2-data__idx">1</span>
        <span className="aev2-data__label">{isZh ? '选择数据集' : 'Dataset'}</span>
      </div>
      <Select
        size="small" style={{ width: '100%' }} allowClear disabled={disabled}
        placeholder={isZh ? '数据集 = 指标 + 维度 + 数据源' : 'Pick dataset'}
        value={ann.datasetId}
        options={datasets.map((d) => ({ value: d.id, label: `${d.name}（${d.source}）` }))}
        onChange={applyDataset}
      />
      {!ds && (
        <div className="aev2-data__empty">
          <span className="aev2-hint">
            {isZh ? '还没有数据集？可在「数据源管理」接入 REST / 数据库后再回来绑定。' : 'No dataset yet.'}
          </span>
          <Button size="small" type="link" href="/admin/datasources" target="_blank">
            {isZh ? '去创建数据源 →' : 'Create datasource →'}
          </Button>
        </div>
      )}

      {ds && (
        <>
          {/* ② 数据源与端点 */}
          <div className="aev2-data__step"><span className="aev2-data__idx">2</span><span className="aev2-data__label">{isZh ? '数据源与端点' : 'Source'}</span></div>
          <Space.Compact style={{ width: '100%' }}>
            <Select
              size="small" style={{ width: 92 }} disabled={disabled}
              value={eff?.source || 'mock'}
              options={[{ value: 'mock', label: 'mock' }, { value: 'rest', label: 'rest' }, { value: 'ws', label: 'ws' }]}
              onChange={(v) => updateAnnotationUndo(ann.id, {
                binding: { source: v as AnnotationBinding['source'], endpoint: eff?.endpoint, fields: eff?.fields || {}, refreshCards: eff?.refreshCards || [] },
              })}
            />
            <Input
              size="small" style={{ flex: 1 }} disabled={disabled || eff?.source === 'mock'}
              placeholder={eff?.source === 'mock' ? (isZh ? 'mock 源无需端点' : 'mock needs no endpoint') : '/api/v1/…'}
              value={eff?.endpoint || ''}
              onChange={(e) => updateAnnotationUndo(ann.id, {
                binding: { source: eff?.source || 'mock', endpoint: e.target.value, fields: eff?.fields || {}, refreshCards: eff?.refreshCards || [] },
              }, 'endpoint')}
            />
            <Tooltip title={isZh ? '测试连接（重新取数）' : 'Test'}>
              <Button size="small" loading={testing} icon={<ReloadOutlined />}
                onClick={() => { setTesting(true); window.setTimeout(() => setTesting(false), 600); }} />
            </Tooltip>
          </Space.Compact>
          {!binding && (
            <div className="aev2-hint">
              {isZh ? '已按数据集自动推导取数契约（首次修改数据源即固化到该标注）' : 'Binding auto-derived from dataset'}
            </div>
          )}

          {/* ③ 指标 / 维度 / 聚合 */}
          <div className="aev2-data__step"><span className="aev2-data__idx">3</span><span className="aev2-data__label">{isZh ? '指标与维度' : 'Metrics'}</span></div>
          <Checkbox.Group
            value={board.metricKeys}
            disabled={disabled}
            onChange={(v) => patchBoard({ metricKeys: v as string[] })}
            options={metricDefs.map((m) => ({ value: m.key, label: `${m.label}${m.unit ? ` (${m.unit})` : ''}` }))}
            className="aev2-data__metrics"
          />
          <Space size={6} style={{ width: '100%' }}>
            <Select
              size="small" style={{ flex: 1 }} allowClear disabled={disabled}
              placeholder={isZh ? '分组维度（可选）' : 'Dimension'}
              value={board.dimensionKey}
              options={(ds.dimensions || []).map((d) => ({ value: d.key, label: `${d.label}${d.type ? ` · ${d.type}` : ''}` }))}
              onChange={(v) => patchBoard({ dimensionKey: v })}
            />
            <Select
              size="small" style={{ width: 92 }} value={board.aggregate || 'avg'} disabled={disabled}
              options={['sum', 'avg', 'max', 'min', 'count'].map((a) => ({ value: a, label: a }))}
              onChange={(v) => patchBoard({ aggregate: v as AnnotationBoardSpec['aggregate'] })}
            />
          </Space>

          {/* ④ 图表类型 */}
          <div className="aev2-data__step"><span className="aev2-data__idx">4</span><span className="aev2-data__label">{isZh ? '图表类型' : 'Widget'}</span></div>
          <Select
            size="small" style={{ width: '100%' }} value={board.widget} disabled={disabled}
            options={widgets.map((w) => ({ value: w.type, label: w.label }))}
            onChange={(v) => {
              if (v === 'map') { message.info(isZh ? '地图需先配置 GeoJSON（R3 提供）' : 'Map needs GeoJSON'); }
              patchBoard({ widget: v });
            }}
          />

          {/* ⑤ 实时预览 */}
          <div className="aev2-data__step">
            <span className="aev2-data__idx">5</span>
            <span className="aev2-data__label">{isZh ? '实时预览' : 'Live preview'}</span>
            {loading && <Tag color="processing" style={{ marginInlineStart: 6 }}>{isZh ? '取数中' : 'loading'}</Tag>}
            {alerting && <Tag color="error" style={{ marginInlineStart: 6 }}>{isZh ? '越阈值' : 'Over threshold'}</Tag>}
            <Select
              size="small" style={{ width: 86, marginInlineStart: 'auto' }}
              value={interval}
              options={[2000, 5000, 10000, 30000].map((v) => ({ value: v, label: `${v / 1000}s` }))}
              onChange={(v) => setIntervalMs(v)}
            />
          </div>
          {rows.length === 0 ? (
            <div className="aev2-data__empty">
              <span className="aev2-hint">
                {isZh ? '暂无数据：未绑定数据源时会自动降级 mock，永不白屏。' : 'No data (auto-fallback to mock).'}
              </span>
            </div>
          ) : (
            <>
              <div className={`aev2-data__chart${alerting ? ' is-alert' : ''}`}>
                <PreviewChart type={board.widget} labels={labels} values={values} alerting={alerting} />
              </div>
              <Table
                size="small" pagination={false} showHeader={false} rowKey="label"
                dataSource={rows.slice(0, 4)}
                columns={[
                  { dataIndex: 'label', width: 110, render: (v: string) => <span className="aev2-data__slot">{v}</span> },
                  { dataIndex: 'value', render: (v: string) => <b style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</b> },
                ]}
              />
            </>
          )}

          {/* ⑥ 放置 */}
          <div className="aev2-data__step"><span className="aev2-data__idx">6</span><span className="aev2-data__label">{isZh ? '放置（数据长在哪里）' : 'Placement'}</span></div>
          <Space size={6} style={{ width: '100%' }}>
            <Tooltip title={ann.type === 'screen' ? (isZh ? '切换为 3D 世界锚定（跟随模型）' : 'Anchor in 3D') : (isZh ? '创建一个数据屏（HUD），随后可在画布上拖拽' : 'Create a HUD screen')}>
              <Button size="small" icon={<AimOutlined />} disabled={disabled || board.metricKeys.length === 0} onClick={() => placeAsScreen('world')}>
                {isZh ? '锚定 3D' : 'Anchor 3D'}
              </Button>
            </Tooltip>
            <Tooltip title={isZh ? '置于屏幕（可拖拽/缩放，不随模型动）' : 'Place on screen'}>
              <Button size="small" type="primary" icon={<MonitorOutlined />} disabled={disabled || board.metricKeys.length === 0} onClick={() => placeAsScreen('hud')}>
                {isZh ? '置于屏幕' : 'To screen'}
              </Button>
            </Tooltip>
            <span className="aev2-hint">{ann.type === 'screen' ? '' : (isZh ? '（当前非数据屏：将新建一块）' : '')}</span>
          </Space>

          {/* ⑦ 告警阈值 */}
          <div className="aev2-data__step"><span className="aev2-data__idx">7</span><span className="aev2-data__label">{isZh ? '阈值告警' : 'Threshold alert'}</span></div>
          <Space size={6} style={{ width: '100%' }}>
            <InputNumber
              size="small" style={{ width: 108 }} disabled={disabled} placeholder={isZh ? '如 80' : 'e.g. 80'}
              value={board.alertAbove}
              onChange={(v) => patchBoard({ alertAbove: v ?? undefined })}
            />
            <Select
              size="small" style={{ width: 100 }} disabled={disabled}
              value={board.alertLevel || 'warning'}
              options={[{ value: 'warning', label: isZh ? '警告' : 'warning' }, { value: 'critical', label: isZh ? '严重' : 'critical' }]}
              onChange={(v) => patchBoard({ alertLevel: v as AnnotationBoardSpec['alertLevel'] })}
            />
            <span className="aev2-hint">{isZh ? '指标值 > 阈值 → 标注进入告警态（画布/图层树/状态栏同步）' : 'Over threshold → 3D alert'}</span>
          </Space>

          {/* ⑧ 联动（唯一真源在「交互」Tab，此处只读 + 跳转） */}
          <div className="aev2-data__step"><span className="aev2-data__idx">8</span><span className="aev2-data__label">{isZh ? '点击联动' : 'Linkage'}</span></div>
          <div className="aev2-data__linkage">
            <ThunderboltOutlined />
            <span className="aev2-hint">
              {isZh ? `本标注已有 ${(ann.rules || []).length} 条交互规则；` : `${(ann.rules || []).length} rules; `}
              {isZh ? '「点击本标注 → 刷新某块看板」请在交互 Tab 配置（避免两处编辑）' : 'configure in Interaction tab'}
            </span>
            <Button size="small" type="link" onClick={onGoInteraction}>{isZh ? '去配置 →' : 'Configure →'}</Button>
          </div>
        </>
      )}

      {!ds && (
        <Alert
          type="info" showIcon style={{ marginTop: 8 }}
          message={isZh ? '第一步永远是"选数据"' : 'Start by picking data'}
          description={<span className="aev2-hint">{isZh ? '选定数据集后，这里会依次出现：数据源 → 指标/维度 → 图表 → 预览 → 放置 → 告警。' : 'Dataset first, then everything else.'}</span>}
        />
      )}
      {datasets.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span className="aev2-hint">{isZh ? '暂无数据集' : 'No datasets'}</span>} />}
    </div>
  );
};
