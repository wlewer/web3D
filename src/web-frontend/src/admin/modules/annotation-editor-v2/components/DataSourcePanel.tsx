/**
 * DataSourcePanel —— 数据源/数据集面板（设计稿 §2 左栏三选一之三，E1 数据对象）
 *
 * 用途：一眼看清"场景里用了哪些数据"——数据集 → 指标/维度 → 被哪些标注引用。
 * 这是"数据优先"在左栏的体现：数据不是藏在右栏深处，而是与图层并列的一等公民。
 *
 * @date 2026-09-15
 */
import React, { useMemo } from 'react';
import { Button, Empty, Tag } from 'antd';
import { DatabaseOutlined, PlusOutlined } from '@ant-design/icons';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import { listDatasets } from '@/components/3d/annotations/dataset/datasetRegistry';
import { useShallow } from 'zustand/react/shallow';

export const DataSourcePanel: React.FC = () => {
  const { annotations, isZh, setSelectedIds } = useEditorStore(useShallow((s) => ({
    annotations: s.annotations, isZh: s.isZh, setSelectedIds: s.setSelectedIds,
  })));
  const datasets = useMemo(() => listDatasets(), []);

  /** 数据集 → 引用它的标注 id 列表 */
  const usage = useMemo(() => {
    const map = new Map<string, string[]>();
    annotations.forEach((a) => {
      if (!a.datasetId) return;
      const list = map.get(a.datasetId) || [];
      list.push(a.id);
      map.set(a.datasetId, list);
    });
    return map;
  }, [annotations]);

  return (
    <div className="aev2-dsp">
      <div className="aev2-dsp__head">
        <span className="aev2-hint">{isZh ? '数据集 = 指标 + 维度 + 数据源；选中标注后在右栏「数据」绑定' : 'Datasets'}</span>
        <Button size="small" type="link" href="/admin/datasources" target="_blank" icon={<PlusOutlined />}>
          {isZh ? '管理' : 'Manage'}
        </Button>
      </div>

      {datasets.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={<span className="aev2-hint">{isZh ? '暂无数据集，去「数据源管理」接入' : 'No datasets'}</span>} />
      ) : (
        datasets.map((d) => {
          const used = usage.get(d.id) || [];
          return (
            <div key={d.id} className={`aev2-dsitem${used.length ? ' is-used' : ''}`}
              onClick={() => used.length && setSelectedIds(new Set(used))}
              title={used.length ? (isZh ? '点击选中使用该数据集的标注' : 'Select users') : ''}
            >
              <span className="aev2-dsitem__icon"><DatabaseOutlined /></span>
              <div className="aev2-dsitem__main">
                <div className="aev2-dsitem__name">{d.name}</div>
                <div className="aev2-dsitem__meta">
                  <Tag bordered={false} color={d.source === 'mock' ? 'default' : 'blue'} style={{ fontSize: 10, marginInlineEnd: 4 }}>
                    {d.source}
                  </Tag>
                  <span>{d.metrics.length} 指标</span>
                  <span>·</span>
                  <span>{d.dimensions.length} 维度</span>
                </div>
              </div>
              <span className={`aev2-dsitem__count${used.length ? ' is-on' : ''}`}>{used.length}</span>
            </div>
          );
        })
      )}
    </div>
  );
};
