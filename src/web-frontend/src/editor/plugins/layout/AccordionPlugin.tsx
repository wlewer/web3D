/**
 * 手风琴插件 - AccordionPlugin
 * 可展开/收起的折叠列表，节省页面空间，适合 FAQ
 */
import React, { useState } from 'react';
import type { IComponentPlugin } from '../../types/plugin';
import { ComponentCategory } from '../../types/plugin';

interface Item { title: string; content: string; }
interface AccordionRendererProps {
  title?: string;
  items?: Item[];
  [key: string]: unknown;
}

const defaultItems: Item[] = [
  { title: '如何开始使用？', content: '注册后进入设计器，拖拽组件即可快速搭建页面。' },
  { title: '支持导出代码吗？', content: '支持，可将搭建结果导出为标准前端工程。' },
  { title: '是否支持私有部署？', content: '企业版支持私有化部署与 API 接入。' },
];

const AccordionRenderer: React.FC<AccordionRendererProps> = ({
  title = '常见问题',
  items = defaultItems,
  ...rest
}) => {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div style={{ width: '100%', padding: '48px 24px', background: '#f7f8fc', ...rest }}>
      <div style={{ maxWidth: 720, margin: '0 auto' }}>
        <h2 style={{ textAlign: 'center', color: '#1a1a2e', fontSize: 28, margin: '0 0 32px' }}>{title}</h2>
        <div>
          {items.map((it, i) => {
            const isOpen = open === i;
            return (
              <div key={i} style={{ background: '#fff', borderRadius: 12, border: '1px solid #eef0f5', marginBottom: 12, overflow: 'hidden' }}>
                <button
                  onClick={() => setOpen(isOpen ? null : i)}
                  style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', background: 'transparent', border: 'none', cursor: 'pointer', fontSize: 16, color: '#1a1a2e', fontWeight: 600 }}
                >
                  <span>{it.title}</span>
                  <span style={{ transform: isOpen ? 'rotate(45deg)' : 'rotate(0)', transition: 'transform .2s', color: '#1677ff', fontSize: 20 }}>＋</span>
                </button>
                {isOpen && (
                  <div style={{ padding: '0 20px 18px', fontSize: 14, lineHeight: 1.7, color: '#6b7280' }}>{it.content}</div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export const AccordionPlugin: IComponentPlugin = {
  id: 'builtin.accordion',
  name: '手风琴',
  category: ComponentCategory.LAYOUT,
  version: '1.0.0',
  icon: '🗂',
  description: '可展开/收起的折叠列表，适合 FAQ',
  renderer: AccordionRenderer as React.FC<Record<string, unknown>>,
  defaultConfig: { title: '常见问题', items: defaultItems },
  defaultStyles: { width: '100%' },
};

export default AccordionPlugin;
