import { describe, it, expect } from 'vitest';
import { buildStaticTransforms, buildRigTransforms, actualRadiusM } from './zip';
import { datasetFov } from './datasetIntrinsics';

const pose = { position: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], elevationDeg: 0, azimuthDeg: 0 };

describe('transforms 相机角度标准（水平 x / 垂直 y）', () => {
  it('3D transforms.json 写水平 FOV + fl_x/fl_y/cx/cy/w/h', () => {
    const meta = {
      width: 1920, height: 1080, frameCount: 1, fovDeg: 50,
      camera: { focal_length_px: [1158, 1158] },
      frames: [{ file: 'frame_0001.png', position: pose.position, target: pose.target, up: pose.up }],
    };
    const tf = JSON.parse(buildStaticTransforms(meta as never, 50));
    const f = datasetFov(50, 1920, 1080);
    expect(tf.camera_angle_x).toBeCloseTo(f.hRad, 6);
    expect(tf.camera_angle_y).toBeCloseTo(f.vRad, 6);
    expect(tf.fl_x).toBeCloseTo(f.fx, 3);
    expect(tf.fl_y).toBeCloseTo(f.fy, 3);
    expect(tf.w).toBe(1920);
    expect(tf.h).toBe(1080);
    expect(tf.frames[0].file_path).toBe('images/frame_0001');
  });

  it('4D transforms_train.json 同样水平 FOV，time 归一化 [0,1]', () => {
    const frames = [0, 1].map((m) => ({
      name: `cam_00/${String(m).padStart(5, '0')}.png`,
      pose, moment: m, timeSec: m / 10, camId: 'cam_00',
    }));
    const rt = JSON.parse(buildRigTransforms(frames as never, { fovDeg: 50, moments: 2 } as never, 1920, 1080));
    const f = datasetFov(50, 1920, 1080);
    expect(rt.camera_angle_x).toBeCloseTo(f.hRad, 6);
    expect(rt.camera_angle_y).toBeCloseTo(f.vRad, 6);
    expect(rt.fl_x).toBeCloseTo(f.fx, 3);
    expect(rt.frames[0].time).toBe(0);
    expect(rt.frames[1].time).toBe(1);
    expect(rt.frames[0].cam_id).toBe('cam_00');
    expect(rt.frames[0].file_path).toBe('images/cam_00/00000');
  });
});

describe('actualRadiusM 以实际位姿反推半径（自动取景后元数据不失真）', () => {
  it('3D：取首帧机位到目标距离', () => {
    const frames = [{ pose: { ...pose, position: [0, 0, 12] }, camId: 'cam_00' }];
    expect(actualRadiusM(frames as never)).toBe(12);
  });

  it('4D：先除掉机位 distanceScale 再得阵列基准半径', () => {
    const frames = [{ pose: { ...pose, position: [0, 0, 12] }, camId: 'cam_01' }];
    expect(actualRadiusM(frames as never, new Map([['cam_01', 2]]))).toBe(6);
  });

  it('无帧 / 退化位姿返回 null（调用方回退配置值）', () => {
    expect(actualRadiusM([])).toBeNull();
    expect(actualRadiusM([{ pose: { ...pose, position: [0, 0, 0] } }] as never)).toBeNull();
  });
});
