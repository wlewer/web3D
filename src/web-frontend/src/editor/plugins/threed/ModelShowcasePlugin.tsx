/**
 * 3D 模型展示插件 - ModelShowcasePlugin
 * 单模型聚光灯式展示卡片
 */
import React from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface ModelShowcaseRendererProps {
  title?: string;
  subtitle?: string;
  modelId?: string;
  [key: string]: unknown;
}

const ModelShowcaseRenderer: React.FC<ModelShowcaseRendererProps> = ({
  title = '3D 模型', subtitle = '旋转展示', modelId, ...rest
}) => (
  <div style={{
    width: '100%', minHeight: 320, borderRadius: 16, padding: 32,
    background: 'radial-gradient(circle at 50% 30%, #1a1a4e 0%, #0a0a2e 70%)',
    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    color: '#fff', textAlign: 'center', ...rest,
  }}>
    <div style={{ width: 160, height: 160, borderRadius: '50%', background: 'rgba(22,119,255,0.15)',
      border: '1px solid rgba(255,255,255,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: 14, color: 'rgba(255,255,255,0.6)' }}>
      {modelId ? `模型 ${modelId}` : '[3D 模型占位]'}
    </div>
    <h3 style={{ margin: '20px 0 4px', fontSize: 22 }}>{title}</h3>
    <p style={{ margin: 0, color: 'rgba(255,255,255,0.6)' }}>{subtitle}</p>
  </div>
);

export const ModelShowcasePlugin: IComponentPlugin = {
  id: 'builtin.model-showcase',
  name: '3D模型展示',
  category: ComponentCategory.THREE_D_ATOMIC,
  version: '1.0.0',
  icon: '🧊',
  description: '聚光灯式单模型展示卡片',
  renderer: ModelShowcaseRenderer as React.FC<Record<string, unknown>>,
  defaultConfig: { title: '3D 模型', subtitle: '旋转展示', modelId: '' },
  defaultStyles: { width: '100%', minHeight: '320px' },
};

export default ModelShowcasePlugin;
