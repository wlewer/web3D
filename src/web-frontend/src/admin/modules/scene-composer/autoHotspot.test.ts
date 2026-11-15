/**
 * 编号自动落（编号逻辑闭环，2026-10-23）——钉死「加模型即带编号热点」契约。
 *
 * 目标：消除「〔X〕未落热点，前台中栏不会出现编号 N」发布阻断弹框。
 * 单测锁死 attachDefaultHotspot 的两条行为：
 *   ① 无 hotspot 的实例 → 自动补默认热点（非 null，anchor=[0,0,0]，offsetAlong=0.03）；
 *   ② 已带 hotspot 的实例 → 字段完全不变（手动「落编号热点」覆盖写兼容）。
 * 阴性对照（见 publishGate.test.ts「未落热点 → 阻断」）：去掉本自动挂，createInstance 仍 hotspot:null
 *   → checkSceneHealth 必产出 publishBlocking 的「未落热点」，弹框不消失。
 */
import { describe, expect, it } from 'vitest';
import { attachDefaultHotspot, createEmptyScene, createInstance, type ModelRef } from './types';

const mkModel = (): ModelRef => ({ modelId: 'm-1', name: '测试模型', url: '/x.sog', format: 'sog' });

describe('attachDefaultHotspot —— 编号自动落', () => {
  it('① 无 hotspot 的实例 → 自动补默认热点（非 null）', () => {
    const inst = createInstance(mkModel(), '悟空');
    expect(inst.hotspot).toBeNull();
    const seeded = attachDefaultHotspot(inst);
    expect(seeded.hotspot).not.toBeNull();
    expect(seeded.hotspot!.anchor).toEqual([0, 0, 0]);
    expect(seeded.hotspot!.offsetAlong).toBe(0.03);
  });

  it('① 其余字段不被改动（只补 hotspot，不动摆放/信息）', () => {
    const inst = createInstance(mkModel(), '蝴蝶', { position: [1, 0.5, -2], rotation: [0, 90, 0], scale: 1.2 });
    const seeded = attachDefaultHotspot(inst);
    expect(seeded.instanceId).toBe(inst.instanceId);
    expect(seeded.transform).toEqual(inst.transform);
    expect(seeded.info).toBe(inst.info);
  });

  it('② 已带 hotspot 的实例 → 完全原样返回（不覆盖手动落点）', () => {
    const inst = createInstance(mkModel(), '已落点');
    const manual = { seq: 7, anchor: [0.1, 0.3, 0.2] as [number, number, number], offsetAlong: 0.05 };
    inst.hotspot = manual;
    const seeded = attachDefaultHotspot(inst);
    expect(seeded).toBe(inst); // 引用不变，零拷贝
    expect(seeded.hotspot).toEqual(manual);
  });

  it('② 与手动落点覆盖写兼容：先自动挂再手动覆盖，覆盖生效且 hotspot 仍非 null', () => {
    const a = attachDefaultHotspot(createInstance(mkModel(), 'A'));
    const b = attachDefaultHotspot(createInstance(mkModel(), 'B'));
    // 模拟手动「落编号热点」改写 B 的锚点（覆盖写，不动 seq 也未置 null）
    b.hotspot = { ...b.hotspot!, anchor: [0.5, 0.5, 0.5], offsetAlong: 0.08 };
    // 自动挂的占位 seq 保留（最终由 store commit→resequence 重写为列表序 i+1）
    expect(a.hotspot!.seq).toBe(0);
    expect(b.hotspot!.seq).toBe(0);
    // 手动覆盖的锚点/offset 生效，且 hotspot 仍非 null（不会回到「未落热点」）
    expect(b.hotspot!.anchor).toEqual([0.5, 0.5, 0.5]);
    expect(b.hotspot!.offsetAlong).toBe(0.08);
    expect(b.hotspot).not.toBeNull();
    // createEmptyScene 仍是合法文档（确保本测试用的构造路径可用，间接护卫发布闸门基线）
    expect(createEmptyScene('t').instances).toEqual([]);
  });
});
