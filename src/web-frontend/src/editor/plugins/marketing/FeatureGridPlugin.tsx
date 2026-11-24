/**
 * 功能特性网格插件 - FeatureGridPlugin
 * 图标 + 标题 + 描述的多列网格，介绍产品能力
 */
import React from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface Feature { icon: string; title: string; desc: string; }
interface FeatureGridRendererProps {
  title?: string;
  subtitle?: string;
  features?: Feature[];
  [key: string]: unknown;
}

const defaultFeatures: Feature[] = [
  { icon: '🧩', title: '零代码搭建', desc: '拖拽组件即可生成页面，无需编写一行代码。' },
  { icon: '🤖', title: 'AI 辅助生成', desc: '上传截图或描述，自动生成可编辑 UI 组件。' },
  { icon: '🌐', title: '3D 模型集成', desc: '原生支持 3D 模型展示与交互预览。' },
  { icon: '⚡', title: '极速渲染', desc: '基于现代渲染引擎，秒级加载与流畅交互。' },
];

const FeatureGridRenderer: React.FC<FeatureGridRendererProps> = ({
  title = '核心能力',
  subtitle = '为你的项目提供一站式可视化搭建',
  features = defaultFeatures,
  ...rest
}) => (
  <div style={{ width: '100%', padding: '56px 24px', background: '#f7f8fc', ...rest }}>
    <div style={{ maxWidth: 1080, margin: '0 auto', textAlign: 'center' }}>
      <h2 style={{ color: '#1a1a2e', fontSize: 30, margin: '0 0 8px' }}>{title}</h2>
      <p style={{ color: '#6b7280', margin: '0 0 40px' }}>{subtitle}</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 24 }}>
        {features.map((f, i) => (
          <div key={i} style={{ padding: 24, background: '#fff', borderRadius: 14, border: '1px solid #eef0f5', textAlign: 'left' }}>
            <div style={{ fontSize: 32, marginBottom: 12 }}>{f.icon}</div>
            <h3 style={{ margin: '0 0 6px', fontSize: 17, color: '#1a1a2e' }}>{f.title}</h3>
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.7, color: '#6b7280' }}>{f.desc}</p>
          </div>
        ))}
      </div>
    </div>
  </div>
);

export const FeatureGridPlugin: IComponentPlugin = {
  id: 'builtin.feature-grid',
  name: '功能网格',
  category: ComponentCategory.MARKETING,
  version: '1.0.0',
  icon: '✨',
  description: '图标+标题+描述的多列特性网格',
  renderer: FeatureGridRenderer as React.FC<Record<string, unknown>>,
  defaultConfig: { title: '核心能力', subtitle: '为你的项目提供一站式可视化搭建', features: defaultFeatures },
  defaultStyles: { width: '100%' },
};

export default FeatureGridPlugin;
