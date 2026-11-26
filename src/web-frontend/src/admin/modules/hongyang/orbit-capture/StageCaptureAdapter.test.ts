import { describe, expect, it, vi } from 'vitest';
import { buildStagePoses, loadStageScene, stageCoverageFor } from './StageCaptureAdapter';
import type { StageActorSlot } from './core/stagePlan';
import { stageGroupBounds } from './core/stageGroup';

const doc = {
  instances: [
    {
      instanceId: 'a1', alias: '演员A',
      model: { modelId: 'm1', url: 'https://x/a.glb', format: 'glb' },
      stageActor: { source: 'url_import', visible: true },
    },
    {
      instanceId: 'hidden',
      model: { modelId: 'm2', url: 'https://x/b.glb', format: 'glb' },
      stageActor: { visible: false },
    },
  ],
  data: { stage: { environment: { floor: 'stage', lightingPreset: 'showcase' } } },
};

function resp(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as Response;
}

describe('StageCaptureAdapter', () => {
  it('读取场景 → 演员槽/跳过/环境', async () => {
    const fetchImpl = vi.fn(async () => resp({ success: true, data: doc })) as unknown as typeof fetch;
    const out = await loadStageScene('scene-1', fetchImpl);
    expect(out.actors.map((a) => a.instanceId)).toEqual(['a1']);
    expect(out.skipped).toEqual([{ instanceId: 'hidden', reason: 'hidden' }]);
    expect(out.env).toEqual({ floor: 'stage', lightingPreset: 'showcase' });
    const url = String((fetchImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0]);
    expect(url).toContain('/api/v1/scenes/scene-1');
  });

  it('HTTP 错误抛出状态码', async () => {
    const fetchImpl = vi.fn(async () => resp({}, false, 404)) as unknown as typeof fetch;
    await expect(loadStageScene('missing', fetchImpl)).rejects.toThrow('HTTP 404');
  });

  it('真实包围盒生成 24 机位，目标指向中心', () => {
    const poses = buildStagePoses([], { center: [1, 2, 3], radius: 1.5 });
    expect(poses).toHaveLength(24);
    expect(poses.every((p) => p.target[0] === 1 && p.target[1] === 2 && p.target[2] === 3)).toBe(true);
    expect(poses.every((p) => Math.hypot(p.position[0] - 1, p.position[1] - 2, p.position[2] - 3) > 1)).toBe(true);
  });

  it('训练取景距离系数是「乘安全距离」：1.0 完整入镜，0.35 会变成特写', () => {
    const bounds = { center: [0, 1, 0] as [number, number, number], radius: 1.5 };
    const dist = (poses: { position: [number, number, number] }[]) =>
      Math.hypot(...(poses[0].position.map((v, i) => v - bounds.center[i]) as [number, number, number]));
    const safe = dist(buildStagePoses([], bounds));
    expect(dist(buildStagePoses([], bounds, undefined, 1.0))).toBeCloseTo(safe, 5);
    expect(dist(buildStagePoses([], bounds, undefined, 0.35))).toBeLessThan(safe * 0.5);
  });

  it('无演员无包围盒返回空；两演员覆盖完整', () => {
    expect(buildStagePoses([], null)).toEqual([]);
    const actors: StageActorSlot[] = [
      { instanceId: 'a', name: 'A', url: 'a.glb', format: 'glb', streaming: false, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, heightM: 1.8, groundY: 0, source: 'url_import' },
      { instanceId: 'b', name: 'B', url: 'b.glb', format: 'glb', streaming: false, position: [1.5, 0, 0], rotation: [0, 0, 0], scale: 1, heightM: 1.2, groundY: 0, source: 'url_import' },
    ];
    const bounds = stageGroupBounds(actors)!;
    const poses = buildStagePoses(actors, bounds);
    const cov = stageCoverageFor(actors, poses);
    expect(cov.complete).toBe(true);
    expect(cov.actorCoverCounts.a).toBeGreaterThan(0);
    expect(cov.actorCoverCounts.b).toBeGreaterThan(0);
  });
});
