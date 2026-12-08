/**
 * 价格表插件 - PricingTablePlugin
 * 多档定价卡片展示，适合 SaaS / 会员方案页（截图生成 UI 的典型产物）
 */
import React from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface Plan {
  name: string;
  price: string;
  period?: string;
  features: string[];
  highlight?: boolean;
  ctaText?: string;
}

interface PricingTableRendererProps {
  title?: string;
  subtitle?: string;
  plans?: Plan[];
  [key: string]: unknown;
}

const defaultPlans: Plan[] = [
  { name: '基础版', price: '¥0', period: '/月', features: ['1 个项目', '基础模型查看', '社区支持'], ctaText: '免费开始' },
  { name: '专业版', price: '¥99', period: '/月', features: ['10 个项目', '高级渲染', '优先支持', '去水印'], highlight: true, ctaText: '立即升级' },
  { name: '企业版', price: '¥399', period: '/月', features: ['无限项目', '私有部署', '专属客服', 'API 接入'], ctaText: '联系销售' },
];

const PricingTableRenderer: React.FC<PricingTableRendererProps> = ({
  title = '选择适合你的方案',
  subtitle = '随时升级或取消',
  plans = defaultPlans,
  ...rest
}) => (
  <div style={{ width: '100%', padding: '48px 24px', background: '#0d0d3d', ...rest }}>
    <div style={{ maxWidth: 1000, margin: '0 auto', textAlign: 'center' }}>
      <h2 style={{ color: '#fff', fontSize: 32, margin: '0 0 8px' }}>{title}</h2>
      <p style={{ color: 'rgba(255,255,255,0.6)', margin: '0 0 32px' }}>{subtitle}</p>
      <div style={{ display: 'flex', gap: 24, justifyContent: 'center', flexWrap: 'wrap' }}>
        {plans.map((plan, i) => (
          <div key={i} style={{
            flex: '1 1 260px', maxWidth: 300, padding: 28, textAlign: 'left', borderRadius: 16,
            background: plan.highlight ? 'linear-gradient(135deg,#1677ff,#0a3aa8)' : 'rgba(255,255,255,0.05)',
            border: plan.highlight ? 'none' : '1px solid rgba(255,255,255,0.1)',
            boxShadow: plan.highlight ? '0 12px 40px rgba(22,119,255,0.35)' : 'none',
          }}>
            <div style={{ color: plan.highlight ? '#fff' : 'rgba(255,255,255,0.9)', fontSize: 18, fontWeight: 600 }}>{plan.name}</div>
            <div style={{ margin: '12px 0' }}>
              <span style={{ color: plan.highlight ? '#fff' : '#1677ff', fontSize: 36, fontWeight: 700 }}>{plan.price}</span>
              <span style={{ color: 'rgba(255,255,255,0.5)', fontSize: 14 }}>{plan.period}</span>
            </div>
            <ul style={{ listStyle: 'none', padding: 0, margin: '16px 0', color: plan.highlight ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.7)', fontSize: 14, lineHeight: 2 }}>
              {plan.features.map((f, fi) => (<li key={fi}>✓ {f}</li>))}
            </ul>
            <button style={{ width: '100%', padding: '10px 0', borderRadius: 8, border: 'none', cursor: 'pointer',
              background: plan.highlight ? '#fff' : 'rgba(22,119,255,0.15)', color: '#1677ff', fontWeight: 600 }}>
              {plan.ctaText || '选择'}
            </button>
          </div>
        ))}
      </div>
    </div>
  </div>
);

export const PricingTablePlugin: IComponentPlugin = {
  id: 'builtin.pricing-table',
  name: '价格表',
  category: ComponentCategory.MARKETING,
  version: '1.0.0',
  icon: '💰',
  description: '多档定价卡片，适合 SaaS / 会员方案页',
  renderer: PricingTableRenderer as React.FC<Record<string, unknown>>,
  defaultConfig: { title: '选择适合你的方案', subtitle: '随时升级或取消', plans: defaultPlans },
  defaultStyles: { width: '100%' },
};

export default PricingTablePlugin;
