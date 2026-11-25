import { describe, expect, it } from 'vitest';
import { componentKeyToRoute, componentRegistry, resolveComponent } from '../../core/menu/registry';

describe('开发经验菜单注册', () => {
  it('任务管理下的菜单键能解析到已注册的真实页面', () => {
    expect(componentKeyToRoute.DevKnowledgePage).toBe('/admin/dev-knowledge');
    expect(componentRegistry['/admin/dev-knowledge']).toBeDefined();
    expect(resolveComponent('DevKnowledgePage')).toBe(componentRegistry['/admin/dev-knowledge']);
  });
});
