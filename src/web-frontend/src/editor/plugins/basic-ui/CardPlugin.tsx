/**
 * 卡片插件 - CardPlugin
 * 通用内容卡片：图标 + 标题 + 描述 + 操作入口，营销/展示页常用
 */
import React from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface CardRendererProps {
  title?: string;
  description?: string;
  icon?: string;
  footerText?: string;
  [key: string]: unknown;
}

const CardRenderer: React.FC<CardRendererProps> = ({
  title = '卡片标题',
  description = '这是一段卡片描述文字，可用于展示功能要点或说明信息。',
  icon = '📦',
  footerText,
  ...rest
}) => (
  <div style={{ width: '100%', padding: 24, ...rest }}>
    <div style={{
      maxWidth: 360, margin: '0 auto', padding: 28, borderRadius: 16,
      background: '#fff', border: '1px solid #eef0f5', boxShadow: '0 8px 24px rgba(20,30,80,0.06)',
    }}>
      <div style={{ fontSize: 36, lineHeight: 1, marginBottom: 16 }}>{icon}</div>
      <h3 style={{ margin: '0 0 8px', fontSize: 18, color: '#1a1a2e' }}>{title}</h3>
      <p style={{ margin: 0, fontSize: 14, lineHeight: 1.7, color: '#5b5f6b' }}>{description}</p>
      {footerText && (
        <div style={{ marginTop: 16, fontSize: 14, fontWeight: 600, color: '#1677ff', cursor: 'pointer' }}>
          {footerText} →
        </div>
      )}
    </div>
  </div>
);

export const CardPlugin: IComponentPlugin = {
  id: 'builtin.card',
  name: '卡片',
  category: ComponentCategory.BASIC_UI,
  version: '1.0.0',
  icon: '📇',
  description: '通用内容卡片，展示标题、描述与操作入口',
  renderer: CardRenderer as React.FC<Record<string, unknown>>,
  defaultConfig: {
    title: '卡片标题',
    description: '这是一段卡片描述文字，可用于展示功能要点或说明信息。',
    icon: '📦',
    footerText: '了解更多',
  },
  defaultStyles: { width: '100%' },
};

export default CardPlugin;
