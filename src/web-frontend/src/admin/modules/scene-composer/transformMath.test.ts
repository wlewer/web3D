// @vitest-environment jsdom
/**
 * transformMath 往返一致性测试
 *
 * 用户诉求原话："每次拖拽箭头，旋转的数值应该保持不变……现在拖拽模型左右上下摇摆导致很不稳"。
 * 根因：拖拽回读时把「挂载对象姿态（含资产基准）」当成实例姿态回写 → 基准二次相乘 → 每次拖拽叠加一次翻转。
 * 本测试用**往返一致性**把修复钉死：apply(实例姿态) → read(挂载对象) 必须回到原值。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { applyInstanceTransform, instanceMatrix, readInstanceTransform, type InstanceTransformValues } from './transformMath';

/** 真实场景里的资产基准：倒立修正（绕 X 轴 π） */
const FLIP_X = new THREE.Matrix4().makeRotationX(Math.PI);

describe('transformMath · 实例姿态 ↔ 挂载对象 换算', () => {
  const cases: Array<{ name: string; t: InstanceTransformValues; basis: THREE.Matrix4 | null }> = [
    {
      name: '无基准：普通摆放',
      t: { position: [12.843, -8.092, 5], rotation: [0, 0, 0], scale: 1 },
      basis: null,
    },
    {
      name: '★ 带倒立基准（真实案例：海鲜鱼，rotation Z 11.6°）',
      t: { position: [12.843, -8.092, 5], rotation: [0, 0, 11.6], scale: 1 },
      basis: FLIP_X,
    },
    {
      name: '带基准 + 三轴旋转',
      t: { position: [-15.487, -7.433, -0.951], rotation: [30, -45, 60], scale: 0.467 },
      basis: FLIP_X,
    },
    {
      name: '带位移的基准（模型库校正含 recenter）',
      t: { position: [1, 2, 3], rotation: [0, 90, 0], scale: 1.5 },
      basis: new THREE.Matrix4().makeRotationX(Math.PI).setPosition(0, -0.85, 0),
    },
  ];

  for (const c of cases) {
    it(`往返一致：${c.name}`, () => {
      const obj = new THREE.Object3D();
      applyInstanceTransform(obj, c.t, c.basis);
      const back = readInstanceTransform(obj, c.basis);

      expect(back.position[0]).toBeCloseTo(c.t.position[0], 3);
      expect(back.position[1]).toBeCloseTo(c.t.position[1], 3);
      expect(back.position[2]).toBeCloseTo(c.t.position[2], 3);
      expect(back.rotation[0]).toBeCloseTo(c.t.rotation[0], 1);
      expect(back.rotation[1]).toBeCloseTo(c.t.rotation[1], 1);
      expect(back.rotation[2]).toBeCloseTo(c.t.rotation[2], 1);
      expect(back.scale).toBeCloseTo(c.t.scale, 3);
    });
  }

  it('★★ 回归：平移不改旋转 —— 拖箭头后回读的旋转必须与拖之前一模一样', () => {
    const before: InstanceTransformValues = { position: [12.843, -8.092, 5], rotation: [0, 0, 11.6], scale: 1 };
    const obj = new THREE.Object3D();
    applyInstanceTransform(obj, before, FLIP_X);

    // 模拟 Gizmo 平移：保持旋转/缩放不动，仅改世界位置
    obj.position.x += 2.5;
    obj.position.y += 0.75;

    const after = readInstanceTransform(obj, FLIP_X);
    expect(after.rotation).toEqual(before.rotation); // 旋转纹丝不动
    expect(after.scale).toBe(before.scale);
    expect(after.position[0]).toBeCloseTo(before.position[0] + 2.5, 3);
    expect(after.position[1]).toBeCloseTo(before.position[1] + 0.75, 3);
  });

  it('反例保护：若忘记除基准，旋转会被"翻"过去（说明基准处理是必需的）', () => {
    const t: InstanceTransformValues = { position: [0, 0, 0], rotation: [0, 0, 11.6], scale: 1 };
    const obj = new THREE.Object3D();
    applyInstanceTransform(obj, t, FLIP_X);

    const wrong = readInstanceTransform(obj, null); // 故意不传基准
    expect(Math.abs(wrong.rotation[0])).toBeGreaterThan(170); // 被翻成 ~180°，正是摇摆的由来
  });

  it('instanceMatrix：无基准时退化为纯 TRS', () => {
    const t: InstanceTransformValues = { position: [1, 2, 3], rotation: [0, 90, 0], scale: 2 };
    const m = instanceMatrix(t, null);
    const p = new THREE.Vector3();
    m.decompose(p, new THREE.Quaternion(), new THREE.Vector3());
    expect(p.toArray()).toEqual([1, 2, 3]);
  });
});
