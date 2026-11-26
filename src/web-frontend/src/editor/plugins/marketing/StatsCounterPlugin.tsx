/**
 * 数据指标插件 - StatsCounterPlugin
 * 一行多列关键数据指标，适合首页/关于页展示实力
 */
import React from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface StatItem { label: string; value: string; }
interface StatsRendererProps {
  title?: string;
  stats?: StatItem[];
  [key: string]: unknown;
}

const defaultStats: StatItem[] = [
  { label: '活跃用户', value: '120K+' },
  { label: '生成模型', value: '34K+' },
  { label: '企业客户', value: '800+' },
  { label: '国家地区', value: '40+' },
];

const StatsRenderer: React.FC<StatsRendererProps> = ({
  title = '用数据说话',
  stats = defaultStats,
  ...rest
}) => (
  <div style={{ width: '100%', padding: '48px 24px', background: 'linear-gradient(135deg,#0d0d3d,#1a1a5e)', ...rest }}>
    <div style={{ maxWidth: 1000, margin: '0 auto', textAlign: 'center' }}>
      <h2 style={{ color: '#fff', fontSize: 28, margin: '0 0 32px' }}>{title}</h2>
      <div style={{ display: 'flex', gap: 24, justifyContent: 'center', flexWrap: 'wrap' }}>
        {stats.map((s, i) => (
          <div key={i} style={{ minWidth: 140 }}>
            <div style={{ color: '#1677ff', fontSize: 40, fontWeight: 800 }}>{s.value}</div>
            <div style={{ color: 'rgba(255,255,255,0.7)', fontSize: 14, marginTop: 4 }}>{s.label}</div>
          </div>
        ))}
      </div>
    </div>
  </div>
);

export const StatsCounterPlugin: IComponentPlugin = {
  id: 'builtin.stats-counter',
  name: '数据指标',
  category: ComponentCategory.MARKETING,
  version: '1.0.0',
  icon: '📊',
  description: '一行多列关键数据指标，展示实力与成果',
  renderer: StatsRenderer as React.FC<Record<string, unknown>>,
  defaultConfig: { title: '用数据说话', stats: defaultStats },
  defaultStyles: { width: '100%' },
};

export default StatsCounterPlugin;
