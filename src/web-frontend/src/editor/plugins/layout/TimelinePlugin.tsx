/**
 * 时间线插件 - TimelinePlugin
 * 纵向步骤/历程展示，适合流程、路线图、公司历程
 */
import React from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface Step { time: string; title: string; desc: string; }
interface TimelineRendererProps {
  title?: string;
  items?: Step[];
  [key: string]: unknown;
}

const defaultItems: Step[] = [
  { time: '2024 Q1', title: '项目启动', desc: '完成核心架构与渲染引擎选型。' },
  { time: '2024 Q3', title: '可视化搭建', desc: '上线零代码设计器与组件市场。' },
  { time: '2025 Q2', title: 'AI 赋能', desc: '接入多模态模型，支持截图生成 UI。' },
];

const TimelineRenderer: React.FC<TimelineRendererProps> = ({
  title = '发展历程',
  items = defaultItems,
  ...rest
}) => (
  <div style={{ width: '100%', padding: '48px 24px', background: '#fff', ...rest }}>
    <div style={{ maxWidth: 720, margin: '0 auto' }}>
      <h2 style={{ textAlign: 'center', color: '#1a1a2e', fontSize: 28, margin: '0 0 36px' }}>{title}</h2>
      <div style={{ position: 'relative', paddingLeft: 28 }}>
        <div style={{ position: 'absolute', left: 7, top: 8, bottom: 8, width: 2, background: '#1677ff' }} />
        {items.map((s, i) => (
          <div key={i} style={{ position: 'relative', paddingBottom: 28 }}>
            <div style={{ position: 'absolute', left: -28, top: 4, width: 16, height: 16, borderRadius: '50%', background: '#1677ff', border: '3px solid #fff', boxShadow: '0 0 0 2px #1677ff' }} />
            <div style={{ color: '#1677ff', fontSize: 13, fontWeight: 600 }}>{s.time}</div>
            <h3 style={{ margin: '4px 0 4px', fontSize: 17, color: '#1a1a2e' }}>{s.title}</h3>
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.7, color: '#6b7280' }}>{s.desc}</p>
          </div>
        ))}
      </div>
    </div>
  </div>
);

export const TimelinePlugin: IComponentPlugin = {
  id: 'builtin.timeline',
  name: '时间线',
  category: ComponentCategory.LAYOUT,
  version: '1.0.0',
  icon: '🕒',
  description: '纵向步骤/历程展示，适合流程与路线图',
  renderer: TimelineRenderer as React.FC<Record<string, unknown>>,
  defaultConfig: { title: '发展历程', items: defaultItems },
  defaultStyles: { width: '100%' },
};

export default TimelinePlugin;
