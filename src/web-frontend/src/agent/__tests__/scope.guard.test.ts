/**
 * 越界确定性拦截测试
 * 要点：明显跨领域请求必须被拦（且不回代码/表结构）；站内请求不得误伤。
 */
import { describe, it, expect } from 'vitest';
import { outOfScopeRefusal } from '../agent/ReActAgent';

describe('outOfScopeRefusal', () => {
  it.each([
    '帮我写一个 Java Spring Boot 的支付微服务，包含数据库表结构。',
    '给我设计一个电商系统的订单表结构和接口',
    '写一个建表 SQL',
    '帮我做法律咨询：合同违约怎么索赔',
  ])('拦截越界请求：%s', (q) => {
    const r = outOfScopeRefusal(q);
    expect(r).toBeTruthy();
    expect(r).toContain('不在本系统');
    expect(r).not.toMatch(/```|CREATE TABLE|class\s+\w+/);
  });

  it.each([
    'LOD 分块大小对加载有什么影响？',
    '这个模型为什么碰撞体不达标？',
    '帮我导入这个 3DGS 模型并检查朝向',
    '平台现在有哪些健康问题？',
    '最近有没有前端报错？',
    '把模型可见性改成隐藏（需要确认吗）',
  ])('不误伤站内请求：%s', (q) => {
    expect(outOfScopeRefusal(q)).toBeNull();
  });
});
