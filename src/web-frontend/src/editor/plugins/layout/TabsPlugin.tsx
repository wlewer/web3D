/**
 * 选项卡插件 - TabsPlugin
 * 横向选项卡切换内容区（配置驱动，展示型）
 */
import React, { useState } from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface TabItem { label: string; content: string; }

interface TabsRendererProps {
  tabs?: TabItem[];
  activeColor?: string;
  [key: string]: unknown;
}

const defaultTabs: TabItem[] = [
  { label: '产品', content: '展示 3D 模型与参数…' },
  { label: '方案', content: '不同行业的应用案例…' },
  { label: '支持', content: '文档、社区与工单…' },
];

const TabsRenderer: React.FC<TabsRendererProps> = ({
  tabs = defaultTabs, activeColor = '#1677ff', ...rest
}) => {
  const [active, setActive] = useState(0);
  return (
    <div style={{ width: '100%', border: '1px solid #e5e7eb', borderRadius: 12, overflow: 'hidden', background: '#fff', ...rest }}>
      <div style={{ display: 'flex', borderBottom: '1px solid #e5e7eb' }}>
        {tabs.map((t, i) => (
          <button key={i} onClick={() => setActive(i)} style={{
            flex: 1, padding: '14px 8px', border: 'none', background: 'transparent', cursor: 'pointer',
            fontSize: 15, fontWeight: active === i ? 600 : 400,
            color: active === i ? activeColor : '#6b7280',
            borderBottom: active === i ? `2px solid ${activeColor}` : '2px solid transparent',
          }}>{t.label}</button>
        ))}
      </div>
      <div style={{ padding: 24, color: '#374151', fontSize: 15, minHeight: 80 }}>
        {tabs[active]?.content || '暂无内容'}
      </div>
    </div>
  );
};

export const TabsPlugin: IComponentPlugin = {
  id: 'builtin.tabs',
  name: '选项卡',
  category: ComponentCategory.LAYOUT,
  version: '1.0.0',
  icon: '📑',
  description: '横向选项卡切换内容区，适合功能分区展示',
  renderer: TabsRenderer as React.FC<Record<string, unknown>>,
  defaultConfig: { tabs: defaultTabs, activeColor: '#1677ff' },
  defaultStyles: { width: '100%' },
};

export default TabsPlugin;
