/**
 * 用户评价插件 - TestimonialPlugin
 * 客户证言卡片：头像 + 姓名 + 角色 + 内容
 */
import React from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface Quote { name: string; role: string; content: string; avatar: string; }
interface TestimonialRendererProps {
  title?: string;
  items?: Quote[];
  [key: string]: unknown;
}

const defaultItems: Quote[] = [
  { name: '张工', role: '前端负责人', content: '零代码搭建大幅缩短了我们的页面交付周期，3D 展示效果也很惊艳。', avatar: '🧑‍💻' },
  { name: '李经理', role: '产品总监', content: 'AI 截图生成组件的能力很实用，运营也能自助产出高质量落地页。', avatar: '👩‍💼' },
];

const TestimonialRenderer: React.FC<TestimonialRendererProps> = ({
  title = '用户怎么说',
  items = defaultItems,
  ...rest
}) => (
  <div style={{ width: '100%', padding: '56px 24px', background: '#0d0d3d', ...rest }}>
    <div style={{ maxWidth: 1000, margin: '0 auto', textAlign: 'center' }}>
      <h2 style={{ color: '#fff', fontSize: 28, margin: '0 0 36px' }}>{title}</h2>
      <div style={{ display: 'flex', gap: 24, justifyContent: 'center', flexWrap: 'wrap' }}>
        {items.map((q, i) => (
          <div key={i} style={{ flex: '1 1 300px', maxWidth: 380, padding: 28, textAlign: 'left', background: 'rgba(255,255,255,0.05)', borderRadius: 16, border: '1px solid rgba(255,255,255,0.1)' }}>
            <p style={{ color: 'rgba(255,255,255,0.85)', fontSize: 15, lineHeight: 1.8, margin: '0 0 20px' }}>“{q.content}”</p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ width: 44, height: 44, borderRadius: '50%', background: 'rgba(22,119,255,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22 }}>{q.avatar}</div>
              <div>
                <div style={{ color: '#fff', fontSize: 15, fontWeight: 600 }}>{q.name}</div>
                <div style={{ color: 'rgba(255,255,255,0.55)', fontSize: 13 }}>{q.role}</div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  </div>
);

export const TestimonialPlugin: IComponentPlugin = {
  id: 'builtin.testimonial',
  name: '用户评价',
  category: ComponentCategory.MARKETING,
  version: '1.0.0',
  icon: '💬',
  description: '客户证言卡片，头像+姓名+角色+内容',
  renderer: TestimonialRenderer as React.FC<Record<string, unknown>>,
  defaultConfig: { title: '用户怎么说', items: defaultItems },
  defaultStyles: { width: '100%' },
};

export default TestimonialPlugin;
