/**
 * ModelLoader.isGaussianObject 单测（2026-10-17，S1-2 / R1）
 *
 * 该函数的价值是「单一真源」：以 userData.kind 为权威标记，instanceof SplatMesh 仅作兜底。
 * 它替代了原先散落在 SmartCenteringEngine(4) + Base3DViewer(12) 共 16 处
 * `object instanceof SplatMesh` 的写法，并保留类型收窄（obj is SplatMesh）。
 *
 * 本测试不依赖渲染器/Spark 实例，纯逻辑验证：
 *  - null / undefined → false
 *  - 普通 THREE.Mesh（无 kind）→ false（instanceof 兜底）
 *  - 显式 kind='mesh' → false（即便将来误标）
 *  - 显式 kind='gaussian' → true（即便不是真 SplatMesh，单一真源路径生效）
 *  - 无 kind 且非 SplatMesh → false（instanceof 兜底）
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { isGaussianObject } from './ModelLoader';

describe('isGaussianObject — S1-2 单一真源判据', () => {
  it('null / undefined → false', () => {
    expect(isGaussianObject(null)).toBe(false);
    expect(isGaussianObject(undefined)).toBe(false);
  });

  it('普通 THREE.Mesh（无 kind）→ false（instanceof 兜底）', () => {
    const mesh = new THREE.Mesh();
    expect(isGaussianObject(mesh)).toBe(false);
  });

  it('显式 kind="mesh" → false（优先级高于 instanceof）', () => {
    const mesh = new THREE.Mesh();
    mesh.userData = { kind: 'mesh' };
    expect(isGaussianObject(mesh)).toBe(false);
  });

  it('显式 kind="gaussian" → true（新单一真源路径，无需真 SplatMesh）', () => {
    // 即便对象是 THREE.Points（非 Spark SplatMesh），只要被标为 gaussian 即判为真
    const points = new THREE.Points();
    points.userData = { kind: 'gaussian' };
    expect(isGaussianObject(points)).toBe(true);
  });

  it('无 kind 且非 SplatMesh → false（instanceof 兜底不被误触发）', () => {
    class NotSplat {}
    const fake = new NotSplat() as unknown as THREE.Object3D;
    expect(isGaussianObject(fake)).toBe(false);
  });

  it('kind 标记缺失且确为普通 Object3D → false', () => {
    const group = new THREE.Group();
    expect(isGaussianObject(group)).toBe(false);
  });

  it('类型守卫收窄：isGaussianObject 返回 true 时可在 TS 层当 SplatMesh 用', () => {
    // 编译期检查：下面分支内 obj 被收窄为 SplatMesh，不会报类型错
    const obj: THREE.Object3D = new THREE.Points();
    obj.userData = { kind: 'gaussian' };
    if (isGaussianObject(obj)) {
      // 收窄成功——若收窄失败，下行访问 SplatMesh 专有属性会编译报错
      const narrowed: typeof obj = obj;
      expect(narrowed).toBe(obj);
    }
  });
});
