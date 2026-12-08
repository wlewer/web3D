import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { buildRigZipBlob } from './zip';
import { buildRigCameras } from './rig';
import type { CapturedFrame } from './types';

const rig = {
  layout: 'dome' as const,
  cameraCount: 24,
  elevationDeg: 15,
  bandGapDeg: 30,
  tierCount: 4,
  elevationMaxDeg: 60,
  durationSec: 2,
  timelineFps: 10,
  cameras: buildRigCameras('dome', 24, 15, 30, 4, 60),
  sync: 'virtual' as const,
};

function framesFor(moments: number, fps: number): CapturedFrame[] {
  const out: CapturedFrame[] = [];
  for (let m = 0; m < moments; m++) {
    for (const c of rig.cameras) {
      const rad = (c.azimuthDeg * Math.PI) / 180;
      const el = (c.elevationDeg * Math.PI) / 180;
      out.push({
        name: `${c.id}/${String(m).padStart(5, '0')}.png`,
        blob: 'x' as unknown as Blob,
        thumb: '',
        width: 1920,
        height: 1080,
        camId: c.id,
        moment: m,
        timeSec: m / fps,
        pose: {
          position: [Math.cos(el) * Math.sin(rad) * 3, Math.sin(el) * 3, Math.cos(el) * Math.cos(rad) * 3],
          target: [0, 0, 0],
          up: [0, 1, 0],
          elevationDeg: c.elevationDeg,
          azimuthDeg: c.azimuthDeg,
        },
        quality: { cover: 0.3, edgeTouch: 0, brightness: 0.5, blurVar: 20 },
      });
    }
  }
  return out;
}

async function zipOf(moments: number, fps: number, clipSec: number): Promise<{ meta: any; readme: string; manifest: any }> {
  const blob = await buildRigZipBlob(framesFor(moments, fps), {
    modelUrl: 'sample',
    fovDeg: 50,
    fps,
    aspect: '16:9',
    format: 'png',
    rig,
    motion: { source: 'skeletal', clipIndex: 0, spinTurnsPerSec: 0.25, bobAmpRatio: 0, bobHz: 0.5 },
    clips: [{ index: 0, name: 'walk', durationSec: clipSec }],
    moments,
    times: Array.from({ length: moments }, (_, i) => i / fps),
  });
  const z = await JSZip.loadAsync(await blob.arrayBuffer());
  return {
    meta: JSON.parse(await z.file('metadata.json')!.async('string')),
    readme: await z.file('README.txt')!.async('string'),
    manifest: JSON.parse(await z.file('manifest.json')!.async('string')),
  };
}

describe('ZIP 遮挡元数据', () => {
  it('逐机位遮挡写进 metadata 与帧字段', async () => {
    const frames = framesFor(1, 10);
    const camA = rig.cameras[0].id;
    const blob = await buildRigZipBlob(frames, {
      modelUrl: 'stage:p1b', fovDeg: 50, fps: 10, rig,
      motion: { source: 'skeletal', clipIndex: 0, spinTurnsPerSec: 0, bobAmpRatio: 0, bobHz: 0 },
      moments: 1, times: [0],
      actors: [{ id: 'a', name: 'A', motion: { clip: 'Idle' } }, { id: 'b', name: 'B' }],
      occlusion: [{ camId: camA, actors: ['a'] }],
    });
    const z = await JSZip.loadAsync(await blob.arrayBuffer());
    const meta = JSON.parse(await z.file('metadata.json')!.async('string'));
    expect(meta.occlusion).toEqual([{ camId: camA, actors: ['a'] }]);
    const hidden = meta.frames.filter((f: any) => f.occluded_actors);
    expect(hidden).toHaveLength(1);
    expect(hidden[0].cam_id).toBe(camA);
    expect(hidden[0].occluded_actors).toEqual(['a']);
    const readme = await z.file('README.txt')!.async('string');
    expect(readme).toContain('遮挡 / Occlusion');
  });
});

describe('ZIP metadata 训练等级闭环', () => {
  it('24 台/4 层/1080p/10fps/2s → metadata 与 README 均判 T1', async () => {
    const { meta, readme, manifest } = await zipOf(20, 10, 2);
    expect(meta.training_grade.grade).toBe('T1');
    expect(meta.training_grade.blockers).toEqual([]);
    expect(meta.training_grade.metrics.minOverlapPct).toBeGreaterThanOrEqual(15);
    expect(readme).toContain('训练等级 / training : T1');
    expect(manifest.schema).toBe('orbit-capture-4dgs/v1');
    expect(manifest.training_grade.grade).toBe('T1');
    expect(manifest.clip.fps).toBe(10);
    expect(manifest.split.test_cameras).toEqual([]);
  });

  it('24 台/4 层/1080p/15fps/5s → metadata 与 README 均判 T2', async () => {
    const { meta, readme, manifest } = await zipOf(75, 15, 5);
    expect(meta.training_grade.grade).toBe('T2');
    expect(meta.training_grade.blockers).toEqual([]);
    expect(readme).toContain('训练等级 / training : T2');
    expect(manifest.clip.moments).toBe(75);
    expect(manifest.training_grade.grade).toBe('T2');
  });
});
