import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { buildStaticTransforms, buildRigTransforms, actualRadiusM, buildRigZipBlob } from './zip';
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

describe('4D metadata 的播放语义与 README 时长', () => {
  const frames = [{
    name: 'cam_00/00000.png',
    blob: 'x' as unknown as Blob, // JSZip 在 Node 测试环境不接受 Blob，用字符串占位
    thumb: '',
    pose,
    width: 16,
    height: 16,
    camId: 'cam_00',
    moment: 0,
    timeSec: 0,
    quality: { cover: 0.3, edgeTouch: 0, brightness: 0.5, blurVar: 20 },
  }];
  const opts = (durationSec: number, clipDur: number) => {
    const moments = 10; // fps=10 → 实际采集 1.00s
    return {
      modelUrl: 'm', fovDeg: 50, fps: 10,
      rig: {
        layout: 'ring', sync: 'virtual', cameraCount: 1, durationSec, timelineFps: 10,
        cameras: [{ id: 'cam_00', azimuthDeg: 0, elevationDeg: 0, distanceScale: 1, enabled: true }],
      },
      motion: { source: 'skeletal', clipIndex: 0, spinTurnsPerSec: 0.25, bobAmpRatio: 0, bobHz: 0.5 },
      clips: [{ index: 0, name: 'walk', durationSec: clipDur }],
      moments,
      times: Array.from({ length: moments }, (_, i) => i / 10),
    };
  };
  const metaOf = async (durationSec: number, clipDur: number) => {
    const blob = await buildRigZipBlob(frames as never, opts(durationSec, clipDur) as never);
    const z = await JSZip.loadAsync(await blob.arrayBuffer());
    return {
      meta: JSON.parse(await z.file('metadata.json')!.async('string')),
      readme: await z.file('README.txt')!.async('string'),
    };
  };

  it('实际采集超过 clip：标注 hold_last_pose，README 写实际时长', async () => {
    const { meta, readme } = await metaOf(4, 0.5);
    expect(meta.motion.clip_playback).toBe('hold_last_pose');
    expect(meta.motion.clip_loop).toBeCloseTo(2, 3);
    expect(readme).toContain('实际 1.00s / 配置 4s');
    expect(meta.training_grade.grade).toBe('reject');
    expect(readme).toContain('训练等级 / training');
  });

  it('实际采集不超 clip：标注 once（以截断后的时长判断）', async () => {
    const { meta } = await metaOf(4, 1);
    expect(meta.motion.clip_playback).toBe('once');
  });
});
