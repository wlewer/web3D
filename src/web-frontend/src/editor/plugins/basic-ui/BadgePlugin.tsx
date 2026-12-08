/**
 * 徽章插件 - BadgePlugin
 * 小型状态 / 标签标记
 */
import React from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface BadgeRendererProps {
  text?: string;
  color?: string;
  bg?: string;
  [key: string]: unknown;
}

const BadgeRenderer: React.FC<BadgeRendererProps> = ({
  text = '新功能', color = '#fff', bg = '#1677ff', ...rest
}) => (
  <span style={{
    display: 'inline-block', padding: '2px 10px', borderRadius: 999, fontSize: 12, fontWeight: 600,
    color, background: bg, ...rest,
  }}>{text}</span>
);

export const BadgePlugin: IComponentPlugin = {
  id: 'builtin.badge',
  name: '徽章',
  category: ComponentCategory.BASIC_UI,
  version: '1.0.0',
  icon: '🏷️',
  description: '小型标签 / 状态标记',
  renderer: BadgeRenderer as React.FC<Record<string, unknown>>,
  defaultConfig: { text: '新功能', color: '#fff', bg: '#1677ff' },
  defaultStyles: {},
};

export default BadgePlugin;
