// @vitest-environment jsdom
/**
 * dropTargeting 落点判定测试
 *
 * 用户核心诉求：点击画布上的商品必须能锚定编号（"点了鱼却说不在商品上" 已翻车三次）。
 * 本测试把两条判定路径钉死：
 *   1. 包围盒可用（网格族）→ 射线交点命中，且取最近者
 *   2. 包围盒退化（高斯 SplatMesh 实测）→ 屏幕投影兜底命中，锚点在商品中心附近
 *   3. 点得太远 / 无候选 → 返回 none（不能乱锚）
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { pickDropTarget, isUsableBox, type DropCandidate } from './dropTargeting';

/** 构造正对 -Z 看的相机（便于手算屏幕坐标） */
function makeCamera(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  cam.position.set(0, 0, 10);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  return cam;
}

function candidate(id: string, center: THREE.Vector3, opts?: { boxSize?: number; radius?: number }): DropCandidate {
  const boxSize = opts?.boxSize ?? 0; // 0 = 退化盒（不可用）
  const box = boxSize > 0
    ? new THREE.Box3().setFromCenterAndSize(center, new THREE.Vector3(boxSize, boxSize, boxSize))
    : null;
  return { id, box, center, radius: opts?.radius ?? 0.5 };
}

function rayAtPx(camera: THREE.Camera, width: number, height: number, px: number, py: number) {
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(
    new THREE.Vector2((px / width) * 2 - 1, -((py / height) * 2 - 1)),
    camera,
  );
  return raycaster;
}

describe('dropTargeting · 落点判定', () => {
  const W = 800;
  const H = 600;

  it('包围盒可用时：射线命中最近的那个商品', () => {
    const camera = makeCamera();
    const near = candidate('near', new THREE.Vector3(0, 0, 0), { boxSize: 1 });
    const far = candidate('far', new THREE.Vector3(0, 0, -5), { boxSize: 1 });
    const r = pickDropTarget({
      raycaster: rayAtPx(camera, W, H, W / 2, H / 2),
      camera, width: W, height: H, px: W / 2, py: H / 2,
      candidates: [far, near],
    });
    expect(r.via).toBe('box');
    expect(r.id).toBe('near');
    expect(r.world?.z).toBeCloseTo(0.5, 1); // 命中近盒前表面
  });

  it('包围盒退化（高斯点云）时：屏幕投影兜底命中', () => {
    const camera = makeCamera();
    // 商品中心投影正好在点击处，但几何盒退化不可用（SplatMesh 常见）
    const fish = candidate('fish', new THREE.Vector3(0, 0, 0), { radius: 0.5 });
    const other = candidate('other', new THREE.Vector3(8, 6, 0), { radius: 0.5 });
    const r = pickDropTarget({
      raycaster: rayAtPx(camera, W, H, W / 2, H / 2),
      camera, width: W, height: H, px: W / 2, py: H / 2,
      candidates: [fish, other],
    });
    expect(r.via).toBe('screen');
    expect(r.id).toBe('fish');
    // 锚点应落在商品中心附近（射线离中心最近点）
    expect(r.world?.length() ?? 99).toBeLessThan(0.2);
  });

  it('退化盒 + 点击偏离超过允许半径：判定失败（不乱锚）', () => {
    const camera = makeCamera();
    const fish = candidate('fish', new THREE.Vector3(0, 0, 0), { radius: 0.5 });
    const r = pickDropTarget({
      raycaster: rayAtPx(camera, W, H, W / 2 + 200, H / 2), // 偏 200px
      camera, width: W, height: H, px: W / 2 + 200, py: H / 2,
      candidates: [fish],
    });
    expect(r.via).toBe('none');
    expect(r.id).toBeNull();
    // 诊断里能看到偏差量，便于排障
    expect(r.diag[0].screenDistPx).toBeGreaterThan(100);
  });

  it('无候选（实例未挂载）：返回 none 且诊断为空', () => {
    const camera = makeCamera();
    const r = pickDropTarget({
      raycaster: rayAtPx(camera, W, H, W / 2, H / 2),
      camera, width: W, height: H, px: W / 2, py: H / 2,
      candidates: [],
    });
    expect(r.via).toBe('none');
    expect(r.diag).toHaveLength(0);
  });

  it('isUsableBox：退化极小盒视为不可用', () => {
    expect(isUsableBox(null)).toBe(false);
    expect(isUsableBox(new THREE.Box3())).toBe(false); // 空盒
    expect(isUsableBox(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(0.001, 0.001, 0.001)))).toBe(false);
    expect(isUsableBox(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1)))).toBe(true);
  });

  it('严格选中模式（radiusScale=1.0, minAllowPx=25）：偏离较远时不命中', () => {
    const camera = makeCamera();
    const fish = candidate('fish', new THREE.Vector3(0, 0, 0), { radius: 0.5 });

    // 宽松模式（默认）命中
    const loose = pickDropTarget({
      raycaster: rayAtPx(camera, W, H, W / 2 + 60, H / 2),
      camera, width: W, height: H, px: W / 2 + 60, py: H / 2,
      candidates: [fish],
    });
    expect(loose.via).not.toBe('none');

    // 严格模式不命中
    const strict = pickDropTarget({
      raycaster: rayAtPx(camera, W, H, W / 2 + 60, H / 2),
      camera, width: W, height: H, px: W / 2 + 60, py: H / 2,
      candidates: [fish],
      minAllowPx: 25,
      radiusScale: 1.0,
    });
    expect(strict.via).toBe('none');
    expect(strict.id).toBeNull();
  });
});
