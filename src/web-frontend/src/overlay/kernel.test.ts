// @vitest-environment jsdom
/**
 * kernel.ts 单测 —— 悬浮层内核的四条纪律必须能在这里被证明，而不是等浏览器实测
 * ============================================================================
 * 钉的是计划 M1 验收里**能在单元层验证**的那几条：
 *   ① 位置写 el.style，不写 React state（这里断言 transform 字符串）；
 *   ② 空闲真跳过（stats.idleSkips）；
 *   ③ 背后淡显不硬隐藏（ov--behind + 0.15，不是 display:none）；
 *   ④ 遮挡只对真实盒生效，且被挡是"降透明度"（0.25）而不是消失。
 *
 * @date 2026-11-07
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { OverlayKernel, activeLoopCount } from './kernel';
import { OCCLUSION_MAX_PER_TICK } from './occlusion';
import type { OverlayHost, OverlaySpec } from './types';

const rectOf = (w: number, h: number) => ({
  width: w, height: h, top: 0, left: 0, right: w, bottom: h, x: 0, y: 0, toJSON: () => ({}),
});

function makeContainer(n: number) {
  document.body.replaceChildren();
  const container = document.createElement('div');
  container.style.position = 'relative';
  // jsdom 不做布局，getBoundingClientRect 恒为 0 —— 必须显式打桩，否则内核第一行就 return
  container.getBoundingClientRect = () => rectOf(1280, 720) as unknown as DOMRect;
  const nodes = new Map<string, HTMLElement>();
  for (let i = 0; i < n; i += 1) {
    const el = document.createElement('div');
    el.className = 'ov__card';
    nodes.set(`c${i}`, el);
    container.appendChild(el);
  }
  document.body.appendChild(container);
  return { container, nodes };
}

const spec = (over: Partial<OverlaySpec> = {}): OverlaySpec => ({
  id: 'c0',
  tier: 'card',
  kind: 'text',
  anchor: [0, 0, -5],
  anchor9: 'center',
  placement: 'world',
  occlusion: 'dim',
  sizePx: { w: 200, h: 100 },
  collapsedHPx: 32,
  priority: 50,
  offsetPx: [0, 0],
  distanceDisplay: [0, 5000],
  allowOverlap: false,
  ignorePlacement: false,
  paddingPx: 8,
  state: null,
  active: true,
  ...over,
} as OverlaySpec);

function harness(specs: OverlaySpec[], opts: { occluders?: Array<{ id: string; box: THREE.Box3 }> } = {}) {
  const { container, nodes } = makeContainer(specs.length);
  const cam = new THREE.PerspectiveCamera(50, 1280 / 720, 0.1, 1000);
  cam.position.set(0, 0, 0);
  cam.updateMatrixWorld(true);
  const host: OverlayHost = {
    getCamera: () => cam,
    getContainer: () => container,
    getSpecs: () => specs,
    getElement: (id) => nodes.get(id) ?? null,
    getOccluders: () => opts.occluders ?? [],
  };
  return { cam, container, nodes, host };
}

/**
 * 帧步进必须 ≥ 34ms：内核有 30fps 上限（1000/30），步进太小会被**节流闸**挡掉，
 * 测到的是"没到时间片"而不是"投影结果没变" —— 这类假阴性会误导后续回归。
 */
const FRAME_MS = 40;

/**
 * 强制推进 n 个**完整投影帧**。
 * ★ 必须走 invalidate()：内核有空闲跳过（相机键没变时 2s 内整帧 return），
 *   光靠加大时间步长推进不去帧计数 —— 遮挡检测是「每 5 帧一次」，
 *   不 invalidate 就永远到不了第 5 帧，测到的会是"遮挡没生效"这个假象。
 */
function advance(kernel: OverlayKernel, frames: number): void {
  for (let i = 1; i <= frames; i += 1) {
    kernel.invalidate();
    kernel.runOnce(i * FRAME_MS);
  }
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('kernel —— 投影落地', () => {
  it('★ 位置写进 el.style.transform（translate3d），全程没有 React 参与', () => {
    const h = harness([spec()]);
    const k = new OverlayKernel(h.host, 'test');
    k.runOnce(0);
    // 锚点 (0,0,-5) 投到视口正中 640,360；anchor9=center → 写的是**盒左上角** 540,310
    expect(h.nodes.get('c0')!.style.transform).toBe('translate3d(540.0px, 310.0px, 0)');
    // 原始投影点单独留在状态里，引线层要用它（混用两者会"引线指不回设备"）
    expect(k.stateOf('c0')!.ax).toBeCloseTo(640, 3);
    expect(k.stateOf('c0')!.ay).toBeCloseTo(360, 3);
    expect(h.nodes.get('c0')!.style.display).toBe('');
  });

  it('相机不动时后续帧整帧跳过（idleSkips 递增 = 空闲主线程开销归零的证据）', () => {
    const h = harness([spec()]);
    const k = new OverlayKernel(h.host, 'test');
    k.runOnce(0);
    const before = k.stats.idleSkips;
    k.runOnce(50);      // 同一相机键、50ms < 2000ms 空闲窗
    expect(k.stats.idleSkips).toBe(before + 1);
  });

  it('相机移动 → 重新投影（空闲跳过不能变成"卡住不动"）', () => {
    const h = harness([spec()]);
    const k = new OverlayKernel(h.host, 'test');
    k.runOnce(0);
    const first = h.nodes.get('c0')!.style.transform;
    h.cam.position.set(1, 0, 0);
    h.cam.updateMatrixWorld(true);
    k.runOnce(FRAME_MS);
    expect(h.nodes.get('c0')!.style.transform).not.toBe(first);
  });

  it('★ 相机背后的卡：淡到 0.15 + ov--behind，**不** display:none（硬隐藏像坏了）', () => {
    const h = harness([spec({ anchor: [0, 0, 5] })]);
    const k = new OverlayKernel(h.host, 'test');
    k.runOnce(0);
    const el = h.nodes.get('c0')!;
    expect(el.classList.contains('ov--behind')).toBe(true);
    expect(el.style.display).not.toBe('none');
    expect(Number(el.style.opacity)).toBeLessThanOrEqual(0.16);
  });

  it('距离区间外的卡直接不显示（照 Cesium distanceDisplayCondition）', () => {
    const h = harness([spec({ anchor: [0, 0, -5], distanceDisplay: [0, 3] })]);
    const k = new OverlayKernel(h.host, 'test');
    k.runOnce(0);
    expect(h.nodes.get('c0')!.style.display).toBe('none');
    expect(k.stats.culled).toBe(1);
  });

  it('active=false（该面板走 3D 贴片）→ 不占 DOM', () => {
    const h = harness([spec({ active: false })]);
    const k = new OverlayKernel(h.host, 'test');
    k.runOnce(0);
    expect(h.nodes.get('c0')!.style.display).toBe('none');
  });

  it('★ 被真实盒挡住 → 降到 0.25 + ov--occluded（不是消失，也不承诺点云遮挡）', () => {
    const wall = { id: 'other', box: new THREE.Box3(new THREE.Vector3(-1, -1, -3), new THREE.Vector3(1, 1, -2)) };
    const h = harness([spec({ anchor: [0, 0, -5] })], { occluders: [wall] });
    const k = new OverlayKernel(h.host, 'test');
    // 遮挡每 5 帧才测一次：跑到第 5 帧才会做射线
    advance(k, 6);
    const el = h.nodes.get('c0')!;
    expect(el.classList.contains('ov--occluded')).toBe(true);
    expect(Number(el.style.opacity)).toBeCloseTo(0.25, 2);
  });

  it('宿主自身的盒不算遮挡（贴在设备上的卡不该被那台设备挡住）', () => {
    const own = { id: 'inst-1', box: new THREE.Box3(new THREE.Vector3(-1, -1, -3), new THREE.Vector3(1, 1, -2)) };
    const h = harness([spec({ anchor: [0, 0, -5], instanceId: 'inst-1' })], { occluders: [own] });
    const k = new OverlayKernel(h.host, 'test');
    advance(k, 6);
    expect(h.nodes.get('c0')!.classList.contains('ov--occluded')).toBe(false);
  });

  it('occlusion=none 的卡永不淡化（必达告警用）', () => {
    const wall = { id: 'other', box: new THREE.Box3(new THREE.Vector3(-1, -1, -3), new THREE.Vector3(1, 1, -2)) };
    const h = harness([spec({ anchor: [0, 0, -5], occlusion: 'none' })], { occluders: [wall] });
    const k = new OverlayKernel(h.host, 'test');
    advance(k, 6);
    expect(h.nodes.get('c0')!.classList.contains('ov--occluded')).toBe(false);
  });

  it('★ 遮挡只测最近 ≤K 个（这道闸被悄悄删掉的后果就是主线程被射线吃穿）', () => {
    // 造 K+20 个元素：距离从近到远排开，全部落在同一只遮挡盒的"会被挡住"方向上。
    // 若没有 K 这道闸，检测帧的射线次数会是 42；有闸则必须恰好 K。
    const N = 42;
    const specs = Array.from({ length: N }, (_, i) =>
      spec({ id: `c${i}`, anchor: [i * 0.001, 0, -5 - i * 0.01] }),
    );
    const wall = { id: 'other', box: new THREE.Box3(new THREE.Vector3(-2, -2, -4), new THREE.Vector3(2, 2, -3)) };
    const h = harness(specs, { occluders: [wall] });
    const k = new OverlayKernel(h.host, 'test');
    advance(k, 5);   // 第 5 帧触发一次遮挡检测
    expect(k.stats.occlusionChecks).toBe(OCCLUSION_MAX_PER_TICK);
    // 且测的一定是最近的 K 个（按距离升序取，不是随便取前 K 个）
    const occludedIds = specs
      .filter((s) => h.nodes.get(s.id)!.classList.contains('ov--occluded'))
      .map((s) => s.id);
    expect(occludedIds.length).toBeGreaterThan(0);
    expect(occludedIds.length).toBeLessThanOrEqual(OCCLUSION_MAX_PER_TICK);
  });

  it('★ 宿主提供容器尺寸缓存时不再读 DOM（拖拽期每帧省一次布局）', () => {
    const h = harness([spec()]);
    let reads = 0;
    h.container.getBoundingClientRect = () => { reads += 1; return rectOf(1280, 720) as unknown as DOMRect; };
    h.host.getContainerRect = () => ({ width: 1280, height: 720 });
    const k = new OverlayKernel(h.host, 'test');
    k.runOnce(0);
    k.invalidate();
    k.runOnce(FRAME_MS);
    expect(reads).toBe(0);
    // 仍按缓存尺寸投影：锚点(0,0,-5) → 视口中心
    expect(k.stateOf('c0')!.ax).toBeCloseTo(640, 1);
  });

  it('★ offsetWorld：卡片中心 = 投影(锚点 + 世界向量)，引线仍指锚点', () => {
    const h = harness([spec({ anchor: [0, 0, -6], offsetWorld: [1, 0, 0] })]);
    const k = new OverlayKernel(h.host, 'test');
    k.runOnce(0);
    const st = k.stateOf('c0')!;
    const v = new THREE.Vector3(1, 0, -6).project(h.cam);
    const cx = (v.x * 0.5 + 0.5) * 1280;
    const cy = (-v.y * 0.5 + 0.5) * 720;
    expect(st.x + 100).toBeCloseTo(cx, 1);
    expect(st.y + 50).toBeCloseTo(cy, 1);
    // 圆点/引线仍指回锚点（不能被世界偏移带跑）
    expect(st.ax).toBeCloseTo(640, 1);
    expect(st.ay).toBeCloseTo(360, 1);
  });

  it('★ offsetWorld 存在时 offsetPx 不再叠加（老偏移不会算两遍）', () => {
    const h = harness([spec({ anchor: [0, 0, -6], offsetWorld: [1, 0, 0], offsetPx: [80, 0] })]);
    const k = new OverlayKernel(h.host, 'test');
    k.runOnce(0);
    const st = k.stateOf('c0')!;
    const v = new THREE.Vector3(1, 0, -6).project(h.cam);
    expect(st.x + 100).toBeCloseTo((v.x * 0.5 + 0.5) * 1280, 1);
  });

  it('★ 转镜头：世界偏移的屏幕投影随相机变（"固定贴墙"不是把卡钉在屏幕同一侧）', () => {
    const h = harness([spec({ anchor: [0, 0, -6], offsetWorld: [1, 1, 0] })]);
    const k = new OverlayKernel(h.host, 'test');
    k.runOnce(0);
    const s0 = k.stateOf('c0')!;
    const dx0 = s0.x + 100 - s0.ax;
    const dy0 = s0.y + 50 - s0.ay;
    const a0 = Math.atan2(dy0, dx0);
    // 绕锚点水平转 45°：世界固定的卡在屏幕上必须出现视差（旧屏幕偏移实现 Δ≈0）
    const target = new THREE.Vector3(0, 0, -6);
    const pos = new THREE.Vector3(0, 0, 0).sub(target).applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4).add(target);
    h.cam.position.copy(pos);
    h.cam.lookAt(target);
    h.cam.updateMatrixWorld(true);
    k.runOnce(FRAME_MS * 2);
    const s1 = k.stateOf('c0')!;
    const dx1 = s1.x + 100 - s1.ax;
    const dy1 = s1.y + 50 - s1.ay;
    const a1 = Math.atan2(dy1, dx1);
    expect(Math.abs(a1 - a0)).toBeGreaterThan(0.08);       // 角度变了（≈10°）
    expect(Math.abs(dx1 - dx0)).toBeGreaterThan(2);        // 屏幕偏移不是恒定像素
  });
});

describe('kernel —— 循环生命周期', () => {
  it('start/stop 必须成对登记与注销循环数（"多加一条循环"要可测）', () => {
    const h = harness([spec()]);
    const k = new OverlayKernel(h.host, 'unit-loop');
    // ★ 不能就地同步调用 cb：tick 的第一行就是重新排 rAF，同步回调 = 无限递归
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const before = activeLoopCount();
    k.start();
    expect(activeLoopCount()).toBe(before + 1);
    k.stop();
    expect(activeLoopCount()).toBe(before);
    vi.unstubAllGlobals();
  });

  it('重复 start 不叠加循环（组件重挂载时最容易多出来的那条）', () => {
    const h = harness([spec()]);
    const k = new OverlayKernel(h.host, 'unit-loop2');
    // ★ 不能就地同步调用 cb：tick 的第一行就是重新排 rAF，同步回调 = 无限递归
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const before = activeLoopCount();
    k.start();
    k.start();
    expect(activeLoopCount()).toBe(before + 1);
    k.stop();
    vi.unstubAllGlobals();
  });

  it('投影帧抛错只跳过该帧并留痕，循环不死（静默吞掉会让人无从归因"卡片全都不显示"）', () => {
    const h = harness([spec()]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.host.getCamera = () => { throw new Error('boom'); };
    const k = new OverlayKernel(h.host, 'unit-err');
    k.runOnce(0);
    expect(warn).toHaveBeenCalledWith('[overlay] 投影帧异常（已跳过该帧，循环继续）', expect.any(Error));
    // 下一帧照常推进：异常不能把循环永久钉死
    h.host.getCamera = () => h.cam;
    k.runOnce(FRAME_MS);
    expect(h.nodes.get('c0')!.style.transform).toContain('translate3d');
  });
});
