/**
 * 底模朝向复合（override ∘ modelTransform）单测
 * ★ 判据：复合结果必须等于 M(override) × M(base) —— 即"在模型库校正之后再做世界系修正"，
 *   而不是旧实现的 `override ?? model` 覆盖（那会把库里的任意欧拉角校正整块丢掉）。
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { composeModelTransforms } from './transformMath';

function toMatrix(mt: { rotation?: [number, number, number]; position?: [number, number, number]; scale?: number | [number, number, number] } | undefined) {
  const r = mt?.rotation ?? [0, 0, 0];
  const p = mt?.position ?? [0, 0, 0];
  const s = mt?.scale ?? 1;
  const sv = Array.isArray(s) ? new THREE.Vector3(s[0], s[1], s[2]) : new THREE.Vector3(s, s, s);
  return new THREE.Matrix4().compose(
    new THREE.Vector3(p[0], p[1], p[2]),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0], r[1], r[2])),
    sv,
  );
}

describe('composeModelTransforms', () => {
  it('没有 override ⇒ 原样返回 base；没有 base ⇒ 原样返回 override', () => {
    const base = { rotation: [0.5, 0, 0] as [number, number, number], position: [1, 2, 3] as [number, number, number], scale: 1 };
    expect(composeModelTransforms(base, undefined)).toEqual(base);
    expect(composeModelTransforms(undefined, base)).toEqual(base);
    expect(composeModelTransforms(undefined, undefined)).toBeUndefined();
  });

  it('复合 = M(override) × M(base)（库里的任意欧拉角不被丢掉）', () => {
    const base = { rotation: [1.6978, -1.4708, 3.0242] as [number, number, number], position: [-0.008, 0.941, -0.012] as [number, number, number], scale: 1 };
    const override = { rotation: [Math.PI, 0, 0] as [number, number, number], position: [0, 0, 0] as [number, number, number], scale: 1 };
    const out = composeModelTransforms(base, override)!;
    const expected = toMatrix(override).multiply(toMatrix(base));
    const got = toMatrix(out as never);
    const diff = expected.elements.reduce((acc, v, i) => acc + Math.abs(v - got.elements[i]), 0);
    expect(diff).toBeLessThan(1e-6);
  });

  it('override 平移参与复合（不是简单相加）', () => {
    const base = { rotation: [0, Math.PI / 2, 0] as [number, number, number], position: [0, 0, 0] as [number, number, number], scale: 1 };
    const override = { rotation: [0, 0, 0] as [number, number, number], position: [2, 0, 0] as [number, number, number], scale: 1 };
    const out = composeModelTransforms(base, override)!;
    // 世界系平移 2,0,0 叠加在旋转之后的底座上 ⇒ 位置就是 [2,0,0]
    expect(out.position!.map((v) => +v.toFixed(6))).toEqual([2, 0, 0]);
    expect(out.rotation!.map((v) => +v.toFixed(6))).toEqual([0, 1.570796, 0]);
  });
});
