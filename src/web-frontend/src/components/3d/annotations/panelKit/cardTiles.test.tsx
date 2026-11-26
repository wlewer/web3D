import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { FieldRenderer, type FieldDef } from '../FieldRenderer';
import './cardType';

const field: FieldDef = {
  key: 'cardTemplate',
  type: 'tplTiles',
  labelZh: '面板模板',
  labelEn: 'Template',
  options: [
    { value: 'a', labelZh: 'A', labelEn: 'A' },
    { value: 'b', labelZh: 'B', labelEn: 'B' },
    { value: 'c', labelZh: 'C', labelEn: 'C' },
  ],
};

describe('tplTiles 字段渲染', () => {
  it('渲染下拉 + 每个模板一个磁贴，选中项高亮', () => {
    const html = renderToStaticMarkup(
      React.createElement(FieldRenderer, { field, value: 'b', isZh: true, onChange: () => {} }),
    );
    expect(html).toContain('<select');
    expect((html.match(/<button/g) || []).length).toBe(3);
    expect(html).toContain('2px solid #3b82f6'); // 选中项边框
  });
});
