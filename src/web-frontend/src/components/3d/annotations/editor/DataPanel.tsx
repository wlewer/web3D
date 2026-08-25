/**
 * DataPanel - 「数据看板」Tab 面板
 *
 * ★ 读取当前选中标注的 binding 字段，经 iotAdapter 拉取真实/模拟 IoT 读数（KPI + 趋势）。
 * ★ 接真实数据源：setIoTAdapter(restAdapter)，本组件零改动（对齐仿真 UI v2 数据看板）。
 */
import React, { useEffect, useState } from 'react';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { getIoTAdapter, type IoTBinding, type IoTReadout } from '../api/iotAdapter';

const BAR_HEIGHTS = [40, 60, 80, 55, 90, 70, 85];

export const DataPanel: React.FC = () => {
  const { annotations, selectedIds, isZh } = useEditorStore(useShallow((s) => ({
    annotations: s.annotations, selectedIds: s.selectedIds, isZh: s.isZh,
  })));
  const ann = annotations.find((a) => selectedIds.has(a.id));
  const [data, setData] = useState<IoTReadout | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ann) {
      setData(null);
      return;
    }
    const binding = (ann.binding || { source: 'mock', datasourceId: 'sensor', entityId: 'room-1s' }) as IoTBinding;
    let cancelled = false;
    setLoading(true);
    setError(null);
    getIoTAdapter()
      .read(binding, isZh ? 'zh' : 'en')
      .then((r) => {
        if (!cancelled) setData(r);
      })
      .catch((e) => {
        if (!cancelled) setError(isZh ? '数据加载失败' : String(e?.message ?? 'Load failed'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ann, isZh]);

  if (!ann) {
    return (
      <div className="aeed-empty" style={{ position: 'static', padding: 40 }}>
        {isZh ? '未选择标注，无法查看数据看板' : 'Select an annotation to view dashboard'}
      </div>
    );
  }

  const binding = (ann.binding || { source: 'mock', datasourceId: 'sensor', entityId: 'room-1s' }) as IoTBinding;
  const bars = data?.series.map((s) => s.v) ?? BAR_HEIGHTS;

  return (
    <div className="aeed-data-panel">
      <div className="aeed-data-section">
        <div className="aeed-data-title">{isZh ? '实时指标' : 'Live KPI'}</div>
        {error && <div className="aeed-data-error">⚠ {error}</div>}
        {loading && !data ? (
          <div className="aeed-data-loading">{isZh ? '加载中…' : 'Loading…'}</div>
        ) : (
          <div className="aeed-kpi-row">
            {(data?.kpi ?? []).map((k, i) => (
              <div className="aeed-kpi" key={i}>
                <b>{k.value.toFixed(1)}{k.unit}</b>
                <span>{k.label}</span>
              </div>
            ))}
            {(!data || data.kpi.length === 0) && (
              <>
                <div className="aeed-kpi"><b>24.6°C</b><span>{isZh ? '温度' : 'Temp'}</span></div>
                <div className="aeed-kpi"><b>62.4%</b><span>{isZh ? '湿度' : 'Humidity'}</span></div>
                <div className="aeed-kpi"><b>98.2%</b><span>{isZh ? '在线' : 'Online'}</span></div>
              </>
            )}
          </div>
        )}
      </div>

      <div className="aeed-data-section">
        <div className="aeed-data-title">{isZh ? '近 7 日趋势' : '7-Day Trend'}</div>
        <div className="aeed-chart-bar">
          {bars.map((h, i) => (
            <div key={i} style={{ height: `${Math.min(100, Math.max(4, h))}%` }} title={`${h.toFixed(1)}`} />
          ))}
        </div>
      </div>

      <div className="aeed-data-section">
        <div className="aeed-data-title">{isZh ? '绑定配置' : 'Binding'}</div>
        <pre className="aeed-binding-json">{JSON.stringify(binding, null, 2)}</pre>
      </div>
    </div>
  );
};
