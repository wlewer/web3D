// @vitest-environment node
/**
 * cameraPoseFromModel —— 模型自带镜头 → 场景机位的映射
 *
 * 钉的是「选底模/自愈时到底拿到什么机位」这条链路：
 * ModelRef.cameraParams(原始 JSON 串) → CameraPose{position,target,zoom}。
 *
 * @date 2026-09-14
 */
import { describe, expect, it } from 'vitest';
import { cameraPoseFromModel } from './types';

describe('cameraPoseFromModel', () => {
  it('shape ③ {position, angles, distance}（郴州别墅真实样本）→ 生成机位', () => {
    const pose = cameraPoseFromModel({
      cameraParams:
        '{"position":[-0.5352554718253839,0.26432903831699617,0.5813932689412316],"angles":[-17.056956279071166,-25.47868129595186,0],"distance":0.6727286345479243,"fov":75,"mode":"orbit"}',
    });
    expect(pose).not.toBeNull();
    expect(pose!.position[0]).toBeCloseTo(-0.5353, 4);
    // 注视点必须落在距 position = distance 的球面上（方向约定正确性的硬校验）
    expect(
      Math.hypot(
        pose!.position[0] - pose!.target[0],
        pose!.position[1] - pose!.target[1],
        pose!.position[2] - pose!.target[2],
      ),
    ).toBeCloseTo(0.6727286345479243, 9);
    expect(pose!.zoom).toBe(1);
    expect(pose!.id).toBe('model-default');
  });

  it('shape ① {position, target, zoom} 原样映射', () => {
    const pose = cameraPoseFromModel({
      cameraParams: '{"position":[1,2,3],"target":[0,0,0],"zoom":2}',
    });
    expect(pose).toEqual({
      id: 'model-default',
      label: '模型自带机位',
      position: [1, 2, 3],
      target: [0, 0, 0],
      zoom: 2,
    });
  });

  it('无镜头 / 空串 / null / 非法 JSON → null（调用方回退自动取景）', () => {
    expect(cameraPoseFromModel({})).toBeNull();
    expect(cameraPoseFromModel({ cameraParams: undefined })).toBeNull();
    expect(cameraPoseFromModel({ cameraParams: null as any })).toBeNull();
    expect(cameraPoseFromModel({ cameraParams: '' })).toBeNull();
    expect(cameraPoseFromModel({ cameraParams: '{"foo":1}' })).toBeNull();
  });
});
