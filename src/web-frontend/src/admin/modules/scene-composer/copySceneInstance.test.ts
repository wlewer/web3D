import { describe, expect, it } from 'vitest';
import { copySceneInstance, createInstance } from './types';
import type { ModelRef } from './types';

const model: ModelRef = { modelId: 'm-1', name: '蝴蝶', url: 'http://x/a.spz', format: 'spz' };

describe('copySceneInstance（Ctrl+D / 左栏创建副本）', () => {
  it('生成新实例 id、副本别名与轻移位置，原实例不变', () => {
    const source = createInstance(model, '彩虹蝴蝶', {
      position: [1, 2, 3],
      rotation: [0, 30, 0],
      scale: 1.2,
    });
    source.hotspot = { seq: 2, anchor: [0.1, 0.2, 0.3], offsetAlong: 0.03 };
    source.notes = [{ id: 'note-old', title: '翅膀', description: '蓝', imageUrl: null, anchor: [0, 0, 0] }];

    const copy = copySceneInstance(source);

    expect(copy.instanceId).not.toBe(source.instanceId);
    expect(copy.alias).toBe('彩虹蝴蝶 副本');
    expect(copy.transform.position).toEqual([1.35, 2, 3.35]);
    expect(copy.hotspot?.seq).toBe(0);
    expect(copy.hotspot?.anchor).toEqual([0.1, 0.2, 0.3]);
    expect(copy.notes[0].id).not.toBe(source.notes[0].id);
    expect(copy.notes[0].title).toBe('翅膀');
    expect(source.notes[0].id).toBe('note-old');
    expect(source.alias).toBe('彩虹蝴蝶');
    expect(source.hotspot?.seq).toBe(2);
  });

  it('深拷贝可变字段，改副本不污染源实例', () => {
    const source = createInstance(model, '蝴蝶');
    source.info.specs = [['材质', '纱']];
    source.info.price = { amount: 100, currency: 'CNY' } as never;

    const copy = copySceneInstance(source, [0, 0, 0]);
    copy.info.specs[0][1] = '棉';
    copy.transform.position[0] = 99;

    expect(source.info.specs[0][1]).toBe('纱');
    expect(source.transform.position[0]).toBe(0);
  });
});
