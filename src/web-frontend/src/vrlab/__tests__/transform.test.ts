/**
 * VRLab · 朝向变换单测
 * ---------------------------------------------------------------------------
 * 为什么必须锁：不套 `modelTransform` ⇒ 模型倒立；套错（或对 identity 也强行套）⇒ 镜头与模型空间错位。
 * 而库里的 camera_params 是在**套过变换的显示空间**里存的，两者必须成对，不能各自为政。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  DEFAULT_GAUSSIAN_FLIP,
  applyModelTransform,
  encodeTransformParam,
  isIdentityTransform,
  parseModelTransform,
  parseTransformParam,
} from '../transform';

describe('transform · 解析 DB 的 renderConfig.modelTransform', () => {
  it('对象与字符串两种形态都能解析', () => {
    const obj = { renderConfig: { modelTransform: { rotation: [0.3864, 0, 3.1416], position: [0, 0, 0], scale: 1 } } };
    const fromObj = parseModelTransform(obj);
    expect(fromObj?.rotation[2]).toBeCloseTo(3.1416, 4);
    const fromStr = parseModelTransform(JSON.stringify(obj));
    expect(fromStr?.rotation[0]).toBeCloseTo(0.3864, 4);
  });

  it('缺字段用安全默认（rotation/position=0，scale=1）', () => {
    const t = parseModelTransform({ renderConfig: { modelTransform: { rotation: [1, 2, 3] } } });
    expect(t).toEqual({ rotation: [1, 2, 3], position: [0, 0, 0], scale: 1 });
  });

  it('无 renderConfig / 非法 JSON / null ⇒ null（调用方回退兜底）', () => {
    expect(parseModelTransform({})).toBeNull();
    expect(parseModelTransform({ renderConfig: {} })).toBeNull();
    expect(parseModelTransform('not json')).toBeNull();
    expect(parseModelTransform(null)).toBeNull();
  });

  it('非法 scale 不得放行（0/负数/NaN ⇒ 回 1）', () => {
    expect(parseModelTransform({ renderConfig: { modelTransform: { scale: 0 } } })?.scale).toBe(1);
    expect(parseModelTransform({ renderConfig: { modelTransform: { scale: -2 } } })?.scale).toBe(1);
  });
});

describe('transform · 应用与编码', () => {
  it('applyModelTransform 按"度→弧度"写 XYZ 欧拉角，并写位置/缩放', () => {
    const o = new THREE.Object3D();
    applyModelTransform(o, { rotation: [0, 0, 180], position: [1, 2, 3], scale: 2 });
    expect(o.rotation.z).toBeCloseTo(Math.PI, 6);
    expect(o.position.toArray()).toEqual([1, 2, 3]);
    expect(o.scale.x).toBe(2);
  });

  it('默认兜底必须是 Z 轴 180°（与生产 DEFAULT_GAUSSIAN_FLIP 同源）', () => {
    expect(DEFAULT_GAUSSIAN_FLIP.rotation).toEqual([0, 0, 180]);
    expect(isIdentityTransform(DEFAULT_GAUSSIAN_FLIP)).toBe(false);
  });

  it('identity 判定：全 0 + scale 1 视为"无需套"', () => {
    expect(isIdentityTransform({ rotation: [0, 0, 0], position: [0, 0, 0], scale: 1 })).toBe(true);
    expect(isIdentityTransform({ rotation: [0, 0, 180], position: [0, 0, 0], scale: 1 })).toBe(false);
    expect(isIdentityTransform({ rotation: [0, 0, 0], position: [0, 1, 0], scale: 1 })).toBe(false);
  });

  it('URL 编解码往返一致（7 个数：旋转3 + 位置3 + 缩放1）', () => {
    const t = { rotation: [10, -20, 90], position: [0.5, -1, 2], scale: 1.5 } as const;
    const s = encodeTransformParam({ ...t, rotation: [...t.rotation] as [number, number, number], position: [...t.position] as [number, number, number] });
    expect(s.split(',')).toHaveLength(7);
    expect(parseTransformParam(s)).toEqual({ rotation: [10, -20, 90], position: [0.5, -1, 2], scale: 1.5 });
  });

  it('非法 URL 参数 ⇒ null（不瞎套）', () => {
    expect(parseTransformParam('1,2,3')).toBeNull();
    expect(parseTransformParam('1,2,3,4,5,6,0')).toBeNull(); // scale=0
    expect(parseTransformParam('a,b,c,d,e,f,1')).toBeNull();
    expect(parseTransformParam(null)).toBeNull();
  });
});
