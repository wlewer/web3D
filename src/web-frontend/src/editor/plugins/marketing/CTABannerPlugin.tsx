/**
 * 行动号召横幅插件 - CTABannerPlugin
 * 醒目标题 + 副标题 + 按钮，引导用户转化
 */
import React from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface CTARendererProps {
  title?: string;
  subtitle?: string;
  buttonText?: string;
  [key: string]: unknown;
}

const CTARenderer: React.FC<CTARendererProps> = ({
  title = '准备好开始了吗？',
  subtitle = '立即体验零代码 3D 可视化搭建，免费创建你的第一个项目。',
  buttonText = '免费开始',
  ...rest
}) => (
  <div style={{ width: '100%', padding: '56px 24px', background: 'linear-gradient(135deg,#1677ff,#0a3aa8)', ...rest }}>
    <div style={{ maxWidth: 800, margin: '0 auto', textAlign: 'center' }}>
      <h2 style={{ color: '#fff', fontSize: 30, margin: '0 0 12px' }}>{title}</h2>
      <p style={{ color: 'rgba(255,255,255,0.85)', fontSize: 16, lineHeight: 1.7, margin: '0 0 28px' }}>{subtitle}</p>
      <button style={{ padding: '14px 36px', borderRadius: 999, border: 'none', cursor: 'pointer', fontSize: 16, fontWeight: 600, background: '#fff', color: '#1677ff' }}>
        {buttonText}
      </button>
    </div>
  </div>
);

export const CTABannerPlugin: IComponentPlugin = {
  id: 'builtin.cta-banner',
  name: '行动号召',
  category: ComponentCategory.MARKETING,
  version: '1.0.0',
  icon: '🚀',
  description: '醒目 CTA 横幅，引导用户转化',
  renderer: CTARenderer as React.FC<Record<string, unknown>>,
  defaultConfig: {
    title: '准备好开始了吗？',
    subtitle: '立即体验零代码 3D 可视化搭建，免费创建你的第一个项目。',
    buttonText: '免费开始',
  },
  defaultStyles: { width: '100%' },
};

export default CTABannerPlugin;
