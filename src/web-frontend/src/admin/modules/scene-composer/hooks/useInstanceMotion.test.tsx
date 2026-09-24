// @vitest-environment jsdom
/**
 * useInstanceMotion 驱动契约单测（2026-09-24 P1 自转）
 *
 * 为什么必须测这一层：hook 与引擎/文档有三条隐式契约，任何一条破了都不会报错、只会"效果不对"：
 *  ① **按住主循环**：有自转实例时必须 `setContinuousRender(key, true)`，全部停止/暂停时必须 false
 *     （否则要么动效不刷新，要么渲染永不停机）；
 *  ② **不写文档**：只改 object3D 的四元数，绝不触碰 instance.transform（否则与撤销/Gizmo 打架）；
 *  ③ **基准角来自文档**：文档 rotation + 累计角度，而不是覆盖。
 * 用假 viewer + 可控 rAF 时间轴测，避免依赖真实 WebGL 环境。
 */
import { renderHook } from '@testing-library/react';
import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useInstanceMotion } from './useInstanceMotion';
import type { SceneInstance } from '../types';

/** 可控 rAF：手工推进时间轴，让 `elapsed` 精确可算 */
let rafCbs: FrameRequestCallback[] = [];
let now = 0;
const stepFrame = (deltaMs: number) => {
  now += deltaMs;
  const cbs = rafCbs;
  rafCbs = [];
  cbs.forEach((cb) => cb(now));
};

/**
 * 断言「绕 Y 转了多少度」——必须比较**四元数**而不是 `obj.rotation.y`：
 * 欧拉 XYZ 分解不唯一（Y=180° 会分解成 X=180,Y=0,Z=180；Y=130° 会变 X=180,Y=50,Z=180），
 * 直接读 .rotation.y 会得到"看起来错"的等效值（本次单测已踩过）。
 */
const expectYaw = (obj: THREE.Object3D, deg: number, tol = 1e-3) => {
  const expected = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(0, THREE.MathUtils.degToRad(deg), 0, 'XYZ'),
  );
  expect(obj.quaternion.angleTo(expected)).toBeLessThan(tol);
};

/** 断言「文档基准角 + 动画角」的合成结果（同样用四元数等价） */
const expectYawFrom = (obj: THREE.Object3D, baseDeg: number, animDeg: number, tol = 1e-3) => {
  const expected = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(0, THREE.MathUtils.degToRad(baseDeg + animDeg), 0, 'XYZ'),
  );
  expect(obj.quaternion.angleTo(expected)).toBeLessThan(tol);
};

const makeInstance = (over: Partial<SceneInstance> = {}): SceneInstance => ({
  instanceId: 'inst-a',
  alias: '测试商品',
  model: { modelId: 'm1', name: '测试模型', url: '/x.glb', format: 'glb' },
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
  fit: {},
  hotspot: null,
  notes: [],
  info: { category: '未分类', tagline: '', price: null, dimension: null, specs: [], summary: '' },
  posterImage: null,
  shotCamera: null,
  ...over,
} as SceneInstance);

describe('useInstanceMotion', () => {
  let calls: Array<[string, boolean]>;
  let viewer: { setContinuousRender: (k: string, a: boolean) => void };
  let obj: THREE.Object3D;
  const getObject3D = () => obj;

  beforeEach(() => {
    rafCbs = [];
    now = 0;
    calls = [];
    viewer = { setContinuousRender: (k, a) => { calls.push([k, a]); } };
    obj = new THREE.Object3D();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { rafCbs.push(cb); return rafCbs.length; });
    vi.stubGlobal('cancelAnimationFrame', () => { /* 测试内无需真正取消 */ });
  });

  it('按速度自转：90°/秒 → 1 秒后绕 Y 转 90°', () => {
    const instances = [makeInstance({ motion: { spin: { enabled: true, speedDegPerSec: 90, axis: 'y' } } })];
    renderHook(() => useInstanceMotion({
      viewerRef: { current: viewer as never },
      ready: true,
      instances,
      getObject3D,
      maxFps: 60,
    }));

    stepFrame(0);      // 首帧建立时间基准
    expectYaw(obj, 0);

    stepFrame(1000);
    expectYaw(obj, 90);

    stepFrame(1000);
    expectYaw(obj, 180);
  });

  it('基准角来自文档：文档已转 40° → 结果 = 40° + 动画角度（不覆盖文档）', () => {
    const instances = [makeInstance({
      transform: { position: [0, 0, 0], rotation: [0, 40, 0], scale: 1 },
      motion: { spin: { enabled: true, speedDegPerSec: 90, axis: 'y' } },
    })];
    renderHook(() => useInstanceMotion({
      viewerRef: { current: viewer as never },
      ready: true,
      instances,
      getObject3D,
      maxFps: 60,
    }));
    stepFrame(0);
    stepFrame(1000);
    expectYawFrom(obj, 40, 90);
    // ★ 只改渲染对象：文档（测试里的入参对象）保持原值
    expect(instances[0].transform.rotation[1]).toBe(40);
  });

  it('按住主循环：有自转时 setContinuousRender(key,true)，关闭后置 false', () => {
    const spinning = [makeInstance({ motion: { spin: { enabled: true, speedDegPerSec: 30, axis: 'y' } } })];
    const { rerender } = renderHook(
      ({ list }: { list: SceneInstance[] }) => useInstanceMotion({
        viewerRef: { current: viewer as never },
        ready: true,
        instances: list,
        getObject3D,
        maxFps: 60,
      }),
      { initialProps: { list: spinning } },
    );
    stepFrame(0);
    expect(calls).toContainEqual(['instance-motion', true]);

    // 关闭自转 → 释放主循环（否则渲染永不停机）
    // 步进 100ms（> 60fps 的 16.7ms 节流窗口，避免被节流吞掉而误判）
    rerender({ list: [makeInstance({ motion: { spin: { enabled: false } } })] });
    stepFrame(100);
    expect(calls[calls.length - 1]).toEqual(['instance-motion', false]);
  });

  it('拖拽让位：pausedRef=true 时不自转且释放主循环；松手后恢复', () => {
    const pausedRef = { current: true };
    const instances = [makeInstance({ motion: { spin: { enabled: true, speedDegPerSec: 90, axis: 'y' } } })];
    const { rerender } = renderHook(
      ({ paused }: { paused: boolean }) => {
        pausedRef.current = paused;
        return useInstanceMotion({
          viewerRef: { current: viewer as never },
          ready: true,
          instances,
          getObject3D,
          maxFps: 60,
          pausedRef,
        });
      },
      { initialProps: { paused: true } },
    );
    stepFrame(0);
    stepFrame(1000);
    expectYaw(obj, 0);   // 拖拽期间不写四元数

    rerender({ paused: false });
    stepFrame(100);     // 恢复帧：建立基准（此前 tick 因暂停直接返回）
    stepFrame(1000);
    expectYaw(obj, 90);
  });

  it('点击播放：未触发时静止在文档朝向、且不按住主循环；令牌递增后播放', () => {
    const clickSpin = { enabled: true, speedDegPerSec: 90, axis: 'y' as const, trigger: 'click' as const, loop: false };
    const instances = [makeInstance({
      transform: { position: [0, 0, 0], rotation: [0, 40, 0], scale: 1 },
      motion: { spin: clickSpin },
    })];
    const { rerender } = renderHook(
      ({ tokens }: { tokens: Record<string, number> }) => useInstanceMotion({
        viewerRef: { current: viewer as never },
        ready: true,
        instances,
        getObject3D,
        maxFps: 60,
        playTokens: tokens,
      }),
      { initialProps: { tokens: {} as Record<string, number> } },
    );

    stepFrame(0);
    stepFrame(3000);
    expectYawFrom(obj, 40, 0);                       // 未触发：停在文档朝向
    expect(calls).toEqual([]);                        // 也不该按住主循环（默认关闭不耗 GPU）

    rerender({ tokens: { 'inst-a': 1 } });            // 点了一下
    stepFrame(100);                                    // 建立播放基准
    stepFrame(1000);
    expectYawFrom(obj, 40, 90);                       // 播放中
    expect(calls).toContainEqual(['instance-motion', true]);

    // 缺省时长 = 一整圈（90°/秒 → 4s）；播完定格回基准角，并释放主循环
    stepFrame(4000);
    expectYawFrom(obj, 40, 0);
    expect(calls[calls.length - 1]).toEqual(['instance-motion', false]);
  });

  it('点击播放：再点一次（令牌递增）从头重播', () => {
    const instances = [makeInstance({
      motion: { spin: { enabled: true, speedDegPerSec: 90, axis: 'y', trigger: 'click', loop: false } },
    })];
    const { rerender } = renderHook(
      ({ tokens }: { tokens: Record<string, number> }) => useInstanceMotion({
        viewerRef: { current: viewer as never },
        ready: true,
        instances,
        getObject3D,
        maxFps: 60,
        playTokens: tokens,
      }),
      { initialProps: { tokens: { 'inst-a': 1 } } },
    );
    stepFrame(0);
    stepFrame(1000);
    expectYaw(obj, 90);

    rerender({ tokens: { 'inst-a': 2 } });            // 再点一次
    stepFrame(100);                                    // 新基准帧（角度归 0）
    expectYaw(obj, 0);
    stepFrame(1000);
    expectYaw(obj, 90);
  });

  it('颗粒特效 load：播放期间接管（隐藏原网格+按住主循环），播完恢复并停机', () => {
    // 内容 = 小 Box（会被面积加权采样成粒子）
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5));
    const wrapper = new THREE.Group();
    wrapper.add(box);
    const instances = [makeInstance({
      motion: { particles: { enabled: true, trigger: 'load', durationMs: 2000 } },
    })];
    renderHook(() => useInstanceMotion({
      viewerRef: { current: viewer as never },
      ready: true,
      instances,
      getObject3D: () => wrapper,
      maxFps: 60,
    }));

    stepFrame(0);       // 起播（u=0：实体可见）
    stepFrame(500);     // u=0.25 → progress≈0.71：粒子接管
    expect(box.visible).toBe(false);
    expect(calls[calls.length - 1]).toEqual(['instance-motion', true]);

    stepFrame(2500);    // t=3s ≥ 2s 周期 → 播完：恢复实体 + 释放主循环
    expect(box.visible).toBe(true);
    expect(calls[calls.length - 1]).toEqual(['instance-motion', false]);
  });

  it('启动延迟：延迟内不动，之后按 (已过时间 − 延迟) 计角', () => {
    const instances = [makeInstance({
      motion: { spin: { enabled: true, speedDegPerSec: 60, axis: 'y', startDelayMs: 2000 } },
    })];
    renderHook(() => useInstanceMotion({
      viewerRef: { current: viewer as never },
      ready: true,
      instances,
      getObject3D,
      maxFps: 60,
    }));
    stepFrame(0);
    stepFrame(1000);
    expectYaw(obj, 0);
    stepFrame(2000);    // 共 3s → 有效时间 1s
    expectYaw(obj, 60);
  });
});
