/**
 * LeftDock —— 左栏坞（工具箱 / 图层 / 数据源 三页签）
 *
 * 设计稿 §2：左栏三选一。专业编辑器的左栏是"多工作区"而不是单列表格
 * （参考图 left-看板图层.png：组件库 / 图层 / 数据 分列）。
 *
 * @date 2026-09-15
 */
import React, { useState } from 'react';
import { Badge } from 'antd';
import { AppstoreOutlined, DatabaseOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { ToolboxPanel } from './ToolboxPanel';
import { OutlinerPanel } from './OutlinerPanel';
import { DataSourcePanel } from './DataSourcePanel';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import { useAlertStore } from '../alert/alertStore';
import { useShallow } from 'zustand/react/shallow';

type Tab = 'tools' | 'layers' | 'data';

export const LeftDock: React.FC = () => {
  const [tab, setTab] = useState<Tab>('layers');
  const { isZh, count } = useEditorStore(useShallow((s) => ({ isZh: s.isZh, count: s.annotations.length })));
  const alertCount = useAlertStore((s) => Object.keys(s.alerts).length);

  const items: { key: Tab; icon: React.ReactNode; label: string; badge?: number }[] = [
    { key: 'tools', icon: <AppstoreOutlined />, label: isZh ? '工具' : 'Tools' },
    { key: 'layers', icon: <UnorderedListOutlined />, label: isZh ? '图层' : 'Layers', badge: alertCount || count },
    { key: 'data', icon: <DatabaseOutlined />, label: isZh ? '数据' : 'Data' },
  ];

  return (
    <div className="aev2-dock">
      <div className="aev2-dock__tabs" role="tablist">
        {items.map((it) => (
          <button
            key={it.key}
            role="tab"
            aria-selected={tab === it.key}
            className={`aev2-dock__tab${tab === it.key ? ' is-active' : ''}`}
            onClick={() => setTab(it.key)}
          >
            <span className="aev2-dock__tabicon">{it.icon}</span>
            <span>{it.label}</span>
            {!!it.badge && (
              <Badge
                count={it.badge}
                size="small"
                color={it.key === 'layers' && alertCount ? '#ff4d4f' : '#4f7cff'}
                className="aev2-dock__badge"
              />
            )}
          </button>
        ))}
      </div>
      <div className="aev2-dock__body">
        {tab === 'tools' && <ToolboxPanel />}
        {tab === 'layers' && <OutlinerPanel />}
        {tab === 'data' && <DataSourcePanel />}
      </div>
    </div>
  );
};
