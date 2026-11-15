/**
 * VRLab 单测（Stage 0/1/2 的"不靠浏览器"的部分）
 * ---------------------------------------------------------------------------
 * 为什么必须有：沙箱里跑不了 Playwright（chrome spawn EPERM），所以
 * **参数语义 + 剔除数学**这两块必须能在 Node 里被锁死，否则改动只能靠肉眼。
 * e2e（scripts/verify-vr-lab.mjs）负责浏览器侧，两者互补、不重复。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  BASELINE_BUDGET,
  BUDGET_PRESETS,
  SPARK_QUALITY,
  TIER_TO_PROFILE,
  budgetForTier,
  cullPadFor,
  mergeSortMs,
  parsePose,
  parseVrLabConfig,
  sparkVrOptions,
  toVrLabUrl,
} from '../deviceBudget';
import { createTileCuller, computeSplatBounds, isUsableBox } from '../tileCulling';
import { percentile, summarizeSamples, type VrFrameSample } from '../vrProbe';

describe('deviceBudget · 预算单一真源', () => {
  it('预设必须单调递减（桌面 > 高端手机 > 中端 > 低端）', () => {
    const order = ['desktop', 'mobileHigh', 'mobileMid', 'mobileLow'];
    const counts = order.map((k) => BUDGET_PRESETS[k].lodSplatCount);
    for (let i = 1; i < counts.length; i += 1) {
      expect(counts[i]).toBeLessThan(counts[i - 1]);
    }
    // 移动端预算必须落在 PlayCanvas 生产值（1M/2M）同量级：0.3M–2.5M
    for (const k of order.slice(1)) {
      expect(BUDGET_PRESETS[k].lodSplatCount).toBeGreaterThanOrEqual(300_000);
      expect(BUDGET_PRESETS[k].lodSplatCount).toBeLessThanOrEqual(2_500_000);
    }
  });

  it('基线档必须"全关"：无 LoD、无锥形加权、无节流', () => {
    expect(BASELINE_BUDGET.minSortIntervalMs).toBe(0);
    expect(BASELINE_BUDGET.coneFov0).toBe(0);
    expect(BASELINE_BUDGET.coneFov).toBe(0);
    expect(BASELINE_BUDGET.lodRenderScale).toBe(1);
  });

  it('?vr=0 是唯一全局熔断：旋钮一律回基线，不允许"半开"', () => {
    const cfg = parseVrLabConfig('?vr=0&budget=0.2&sortMs=100&cull=1&lod=1&cone0=60');
    expect(cfg.vr).toBe(false);
    expect(cfg.enableLod).toBe(false);
    expect(cfg.culling).toBe(false);
    expect(cfg.budget.lodSplatCount).toBe(BASELINE_BUDGET.lodSplatCount);
    expect(cfg.budget.minSortIntervalMs).toBe(0);
    expect(cfg.budget.coneFov0).toBe(0);
  });

  it('默认档（vr=1）开剔除/节流，但**默认不建 LoD 树**（实测降质，需显式 lod=1）', () => {
    const cfg = parseVrLabConfig('?preset=mobileMid');
    expect(cfg.vr).toBe(true);
    expect(cfg.culling).toBe(true);
    expect(cfg.budget.profile).toBe('mobileMid');
    expect(cfg.budget.minSortIntervalMs).toBeGreaterThan(0);
    expect(cfg.budget.coneFov0).toBeGreaterThan(0);
    // ★ 2026-10-30 实测：Spark runtime LoD 会让 SSIM 从 0.987 掉到 ~0.64 ⇒ 默认关
    expect(cfg.enableLod).toBe(false);
    // 显式开启（并按资产验证）时才建树
    expect(parseVrLabConfig('?lod=1').enableLod).toBe(true);
    expect(parseVrLabConfig('?lod=1&lodq=1').lodQuality).toBe(true);
    expect(parseVrLabConfig('?lodq=1').lodQuality).toBe(false); // 未开 lod 时 lodq 不生效
  });

  it('budget 以"百万"为单位解析，且能被显式覆盖', () => {
    expect(parseVrLabConfig('?budget=1.2&preset=desktop').budget.lodSplatCount).toBe(1_200_000);
    expect(parseVrLabConfig('?budget=0.8&preset=desktop').budget.lodSplatCount).toBe(800_000);
    // 非法值回落预设，不得变 NaN
    const fallback = parseVrLabConfig('?budget=abc&preset=mobileLow');
    expect(fallback.budget.lodSplatCount).toBe(BUDGET_PRESETS.mobileLow.lodSplatCount);
  });

  it('grid 夹紧到 1..5（防手滑开 100 实例把机器打死）', () => {
    expect(parseVrLabConfig('?grid=3').grid).toBe(3);
    expect(parseVrLabConfig('?grid=0').grid).toBe(1);
    expect(parseVrLabConfig('?grid=99').grid).toBe(5);
  });

  it('默认模型非空且走 /models 代理路径', () => {
    const cfg = parseVrLabConfig('');
    expect(cfg.model.startsWith('/models/')).toBe(true);
    expect(parseVrLabConfig('?model=/models/x.spz').model).toBe('/models/x.spz');
  });

  it('对照 URL 保留模型与格阵，只翻 vr 开关', () => {
    const url = toVrLabUrl({ model: '/models/a.spz', grid: 3 }, false);
    expect(url).toContain('/vr-lab?');
    expect(url).toContain('vr=0');
    expect(url).toContain('grid=3');
    expect(toVrLabUrl({ model: '/models/a.spz', grid: 1 }, true)).not.toContain('grid=');
  });
});

describe('tileCulling · 实例级视锥剔除', () => {
  // 单位立方体盒（位置由 object.matrixWorld 决定，盒子本身居中在原点）
  const makeBox = () => new THREE.Box3().setFromCenterAndSize(
    new THREE.Vector3(),
    new THREE.Vector3(1, 1, 1),
  );

  function sceneWithOffscreen() {
    const front = new THREE.Object3D();
    front.position.set(0, 0, 0);
    const behind = new THREE.Object3D();
    behind.position.set(0, 0, 40); // 相机朝 -Z，obj 在 +40z 即背后
    const side = new THREE.Object3D();
    side.position.set(100, 0, 0);
    for (const o of [front, behind, side]) {
      o.updateMatrixWorld(true);
      o.matrixAutoUpdate = false;
    }
    return { front, behind, side };
  }

  function camera() {
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100);
    cam.position.set(0, 0, 10);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    return cam;
  }

  it('视锥内保留、背后与侧向剔除', () => {
    const { front, behind, side } = sceneWithOffscreen();
    const culler = createTileCuller({ pad: 0 });
    culler.add(front, makeBox());
    culler.add(behind, makeBox());
    culler.add(side, makeBox());
    const stats = culler.cull(camera());
    expect(stats.total).toBe(3);
    expect(stats.kept).toBe(1);
    expect(front.visible).toBe(true);
    expect(behind.visible).toBe(false);
    expect(side.visible).toBe(false);
  });

  it('pad 必须能把"贴边"的实例救回来（防接缝缺一条）', () => {
    // 机位 (0,0,10) 朝 -Z，fov 50°、aspect 16:9。
    // 实测边界：1×1×1 块中心 x=9.4 时视锥判定为外；pad=1.0 外扩成 3×3×3 后判定为内。
    const edge = new THREE.Object3D();
    edge.position.set(9.4, 0, 0);
    edge.updateMatrixWorld(true);
    edge.matrixAutoUpdate = false;

    const noPad = createTileCuller({ pad: 0 });
    noPad.add(edge, makeBox());
    const cam = camera();
    noPad.cull(cam);
    expect(edge.visible, '无 pad 时应判为视锥外').toBe(false);

    const withPad = createTileCuller({ pad: 1.0 });
    withPad.add(edge, makeBox());
    withPad.cull(cam);
    expect(edge.visible, 'pad 外扩后应被保留（否则瓦片会缺一条边）').toBe(true);
    expect(withPad.lastStats().kept).toBeGreaterThanOrEqual(noPad.lastStats().kept);
  });

  it('maxDistance 生效：远于阈值的实例被剔除', () => {
    const far = new THREE.Object3D();
    far.position.set(0, 0, -80);
    far.updateMatrixWorld(true);
    far.matrixAutoUpdate = false;
    const near = createTileCuller({ pad: 0, maxDistance: 50 });
    near.add(far, makeBox());
    const cam = camera();
    cam.updateMatrixWorld(true);
    const stats = near.cull(cam);
    expect(stats.kept).toBe(0);
    expect(far.visible).toBe(false);
  });

  it('remove/clear 后 total 归零（防内存泄漏）', () => {
    const o = new THREE.Object3D();
    o.updateMatrixWorld(true);
    const culler = createTileCuller({ pad: 0 });
    culler.add(o, makeBox());
    expect(culler.size()).toBe(1);
    culler.remove(o);
    expect(culler.size()).toBe(0);
    culler.add(o, makeBox());
    culler.clear();
    expect(culler.size()).toBe(0);
  });

  it('模型自身位移必须被计入（matrixWorld 参与剔除）', () => {
    const o = new THREE.Object3D();
    o.position.set(0, 0, 0);
    o.updateMatrixWorld(true);
    const culler = createTileCuller({ pad: 0 });
    culler.add(o, makeBox());
    const cam = camera();
    expect(culler.cull(cam).kept).toBe(1);
    o.position.set(0, 0, 60); // 移到相机背后
    o.updateMatrixWorld(true);
    expect(culler.cull(cam).kept).toBe(0);
  });
});

// ===========================================================================
// 预算映射唯一性（方案 §12.1：参数只允许来自 deviceBudget）
// ===========================================================================
describe('deviceBudget · 预算映射唯一真源', () => {
  it('设备档 → 预设：high/medium/low 必须都能映射到已存在预设', () => {
    for (const tier of ['high', 'medium', 'low'] as const) {
      const profile = TIER_TO_PROFILE[tier];
      expect(BUDGET_PRESETS[profile], `${tier} → ${profile} 预设缺失`).toBeTruthy();
    }
    // 档位越高预算越大（防止映射表写反）
    const b = ['high', 'medium', 'low'].map((t) => budgetForTier(t as 'high').lodSplatCount);
    expect(b[0]).toBeGreaterThan(b[1]);
    expect(b[1]).toBeGreaterThan(b[2]);
  });

  it('budgetForTier 返回副本（调用方改不脏预设表）', () => {
    const a = budgetForTier('high');
    a.lodSplatCount = 1;
    expect(budgetForTier('high').lodSplatCount).not.toBe(1);
  });

  it('sparkVrOptions(null) 必须是空对象（默认关 = 不覆盖 Spark 默认值）', () => {
    expect(sparkVrOptions(null)).toEqual({});
  });

  it('sparkVrOptions 在未开 LoD 时不得包含 lodSplatCount（防"假预算"）', () => {
    const opts = sparkVrOptions({
      budget: budgetForTier('medium'),
      enableLod: false,
    });
    expect(opts.enableLod).toBe(false);
    expect('lodSplatCount' in opts).toBe(false);
    expect('maxPagedSplats' in opts).toBe(false);
    // 但排序节流仍应生效（这是与 LoD 解耦的降本项）
    expect(typeof opts.minSortIntervalMs).toBe('number');
  });

  it('sparkVrOptions 在开 LoD 时包含全部 LoD 预算键', () => {
    const opts = sparkVrOptions({ budget: budgetForTier('medium'), enableLod: true });
    for (const k of ['enableLod', 'lodSplatCount', 'lodSplatScale', 'lodRenderScale', 'maxPagedSplats']) {
      expect(k in opts, `缺少 ${k}`).toBe(true);
    }
  });

  it('parsePose：合法 6 数解析，非法/缺省返回 null', () => {
    expect(parsePose('1,2,3,0,0,0')).toEqual({ position: [1, 2, 3], target: [0, 0, 0] });
    expect(parsePose(null)).toBeNull();
    expect(parsePose('1,2,3')).toBeNull();
    expect(parsePose('a,b,c,d,e,f')).toBeNull();
    expect(parsePose('1,2,3,4,5,NaN')).toBeNull();
  });

  it('固定机位必须强制关闭自动环绕（否则两档不是同一帧，画质门禁无效）', () => {
    const cfg = parseVrLabConfig('?pose=1,2,3,0,0,0&orbit=1');
    expect(cfg.autoOrbit).toBe(false);
    expect(cfg.pose).toEqual({ position: [1, 2, 3], target: [0, 0, 0] });
  });
});

// ===========================================================================
// 剔除安全边界（2026-10-30 e2e 实测教训：空盒误剔 ⇒ 画面静默消失）
// ===========================================================================
/** 与实例级剔除组同款机位：位置 (0,0,10) 朝 -Z，fov 50°、aspect 16:9 */
function makeTestCamera(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 100);
  cam.position.set(0, 0, 10);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  return cam;
}

describe('tileCulling · 安全边界（fail-open / 世界盒 / 包围盒计算）', () => {
  const fakeSource = (points: Array<[number, number, number, number]>) => ({
    forEachSplat: (cb: (i: number, c: THREE.Vector3, s: THREE.Vector3, q: THREE.Quaternion, o: number, col: THREE.Color) => void) => {
      points.forEach(([x, y, z, scale], i) => {
        cb(
          i,
          new THREE.Vector3(x, y, z),
          new THREE.Vector3(scale, scale, scale),
          new THREE.Quaternion(),
          1,
          new THREE.Color(1, 1, 1),
        );
      });
    },
  });

  it('isUsableBox 必须拒绝空盒/NaN（否则会被当成"视锥外"）', () => {
    expect(isUsableBox(new THREE.Box3())).toBe(false); // 默认 Box3 是 +Inf/-Inf
    expect(isUsableBox(new THREE.Box3(new THREE.Vector3(NaN, 0, 0), new THREE.Vector3(1, 1, 1)))).toBe(false);
    expect(isUsableBox(new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)))).toBe(true);
  });

  it('computeSplatBounds 必须把高斯半径算进去（否则边缘溢出一圈）', () => {
    const box = computeSplatBounds(fakeSource([[0, 0, 0, 2]]));
    expect(box).not.toBeNull();
    expect(box!.min.x).toBeCloseTo(-2, 5);
    expect(box!.max.x).toBeCloseTo(2, 5);
    // 只算中心时退化为点
    const centers = computeSplatBounds(fakeSource([[0, 0, 0, 2]]), false);
    expect(centers!.min.x).toBeCloseTo(0, 5);
    expect(centers!.max.x).toBeCloseTo(0, 5);
  });

  it('computeSplatBounds 在数据为空/缺失时返回 null（调用方据此 fail-open）', () => {
    expect(computeSplatBounds(null)).toBeNull();
    expect(computeSplatBounds(undefined)).toBeNull();
    expect(computeSplatBounds(fakeSource([]))).toBeNull();
  });

  it('包围盒未知的实例必须 fail-open 保留可见，并计入 unknown', () => {
    const cam = makeTestCamera();
    const obj = new THREE.Object3D();
    obj.position.set(0, 0, 60); // 即便在背后
    obj.updateMatrixWorld(true);
    const culler = createTileCuller({ pad: 0 });
    culler.add(obj, null, 'local');
    const st = culler.cull(cam);
    expect(obj.visible).toBe(true);
    expect(st.kept).toBe(1);
    expect(st.unknown).toBe(1);
  });

  it('world 空间的盒子不得再次乘 matrixWorld（否则整体位移会翻倍）', () => {
    const cam = makeTestCamera();
    const obj = new THREE.Object3D();
    obj.position.set(9.4, 0, 0); // 真实位置
    obj.updateMatrixWorld(true);
    const worldBox = new THREE.Box3().setFromCenterAndSize(
      new THREE.Vector3(9.4, 0, 0), // 已是世界坐标
      new THREE.Vector3(1, 1, 1),
    );
    const culler = createTileCuller({ pad: 0 });
    culler.add(obj, worldBox, 'world');
    expect(culler.cull(cam).kept).toBe(0); // 与 local 语义一致：确实在视锥外
  });
});

// ===========================================================================
// 探针汇总算法（纯函数；算错 ⇒ 所有门禁数字都骗人）
// ===========================================================================
function makeSamples(n: number, opts: { frame: number; update: number; lod: number; active: number; sortsEvery: number }): VrFrameSample[] {
  const out: VrFrameSample[] = [];
  let sorts = 0;
  for (let i = 0; i < n; i += 1) {
    if (i > 0 && i % opts.sortsEvery === 0) sorts += 1;
    out.push({
      t: i * opts.frame,
      frame: opts.frame,
      update: opts.update,
      read: 0.5,
      sort: 2,
      sortAll: 3,
      lod: opts.lod,
      sorts,
      activeSplats: opts.active,
      maxSplats: opts.active,
      chunksQueued: 0,
      pagesResident: 0,
      keptTiles: 1,
      totalTiles: 1,
    });
  }
  return out;
}

describe('vrProbe · 汇总算法', () => {
  it('percentile 对已排序数组取分位，空数组返回 0（不得 NaN）', () => {
    const arr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(arr, 0.5)).toBe(5);
    expect(percentile(arr, 0.9)).toBe(9);
    expect(percentile([], 0.5)).toBe(0);
  });

  it('空样本必须返回零值而不是 NaN', () => {
    const s = summarizeSamples([]);
    expect(s.sampleCount).toBe(0);
    expect(Number.isNaN(s.frame.p50)).toBe(false);
    expect(Number.isNaN(s.sortsPerSec)).toBe(false);
    expect(s.sortsPerSec).toBe(0);
  });

  it('排序频率/带宽按窗口换算正确（100 帧 @16.6ms，每 2 帧排一次）', () => {
    const buf = makeSamples(100, { frame: 16.6, update: 8, lod: 1.5, active: 1_000_000, sortsEvery: 2 });
    const s = summarizeSamples(buf);
    const durationS = (buf[buf.length - 1].t - buf[0].t) / 1000;
    const expected = Math.round((buf[buf.length - 1].sorts / durationS) * 10) / 10;
    expect(s.sortsPerSec).toBeCloseTo(expected, 1);
    // 带宽 = active × 8B × 次数/s（MB/s）
    expect(s.sortBandwidthMBps).toBeCloseTo((1_000_000 * 8 * s.sortsPerSec) / 1e6, 1);
    expect(s.sortBandwidthMBps).toBeGreaterThan(100); // 量级自检：百万高斯必然百 MB/s 级
  });

  it('gen 是派生值（update − lod），且不得为负', () => {
    const s = summarizeSamples(makeSamples(60, { frame: 16, update: 8, lod: 3, active: 100, sortsEvery: 4 }));
    expect(s.gen.p50).toBeCloseTo(5, 1);
    expect(s.gen.estimated).toBe(true);
    const s2 = summarizeSamples(makeSamples(60, { frame: 16, update: 1, lod: 3, active: 100, sortsEvery: 4 }));
    expect(s2.gen.p50).toBe(0);
  });

  it('enableLod 透传（用于判定"预算是否真的开"）', () => {
    expect(summarizeSamples([], true).enableLod).toBe(true);
    expect(summarizeSamples([], false).enableLod).toBe(false);
  });
});

// ===========================================================================
// 运行期热改：外扩必须在**剔除时**才算，否则 setPad 只是改了个没人读的变量
// ===========================================================================
describe('tileCulling · setPad 运行期热改', () => {
  it('setPad 立刻改变剔除结果（无需重建条目）', () => {
    const box = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1));
    const obj = new THREE.Object3D();
    obj.position.set(10, 0, 0); // 经验上在视锥外（pad=0 时必剔）
    obj.updateMatrixWorld(true);
    obj.matrixAutoUpdate = false;

    const culler = createTileCuller({ padRatio: 0, padMin: 0 });
    culler.add(obj, box, 'local'); // local ⇒ 剔除时乘 matrixWorld（含 position 10）
    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    cam.position.set(0, 0, 5);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    const before = culler.cull(cam);
    expect(before.kept).toBe(0);

    // 热改外扩（比例 = 2 × 对角线）⇒ 同一个条目应被保留
    culler.setPad(10, 0); // 10 × 对角线 ≈ 17 ⇒ 盒子横向覆盖视锥
    const after = culler.cull(cam);
    expect(after.kept).toBe(1);
    expect(culler.getPad().ratio).toBe(10);
  });

  it('setMaxDistance 也即时生效（0 = 不限）', () => {
    const box = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(0, 0, -2), new THREE.Vector3(0.5, 0.5, 0.5));
    const obj = new THREE.Object3D();
    obj.updateMatrixWorld(true);
    obj.matrixAutoUpdate = false;
    const culler = createTileCuller({ padRatio: 0, padMin: 0 });
    culler.add(obj, box, 'world');
    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    cam.position.set(0, 0, 0);
    cam.lookAt(0, 0, -1);
    cam.updateMatrixWorld(true);
    expect(culler.cull(cam).kept).toBe(1);

    culler.setMaxDistance(0.5); // 实例距相机 2m > 0.5m ⇒ 剔除
    expect(culler.cull(cam).kept).toBe(0);
    expect(culler.getPad().maxDistance).toBe(0.5);
  });
});

// ===========================================================================
// 审查支撑：把"只能有一处"的规则钉死（方案 §12.1 / 本次审查项 A、C、D）
// ===========================================================================
describe('deviceBudget · 唯一算法（外扩 / 节流合并 / 画质参数）', () => {
  it('cullPadFor：2% 对角线，且有 1mm 下限（不随盒子大小抖动到 0）', () => {
    expect(cullPadFor(10)).toBeCloseTo(0.2, 6);
    expect(cullPadFor(1)).toBeCloseTo(0.02, 6);
    expect(cullPadFor(0)).toBeCloseTo(0.001, 6); // 下限
    expect(cullPadFor(0.01)).toBeCloseTo(0.001, 6);
  });

  it('cullPadFor 单调不减（大盒子不会比小盒子外扩更少）', () => {
    const a = cullPadFor(1);
    const b = cullPadFor(5);
    const c = cullPadFor(50);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });

  it('mergeSortMs：用户显式 sortMs 是下限，档位只能更省不能抹掉它', () => {
    // 用户 ?sortMs=33，Governor 回 L0（0ms）时不得把 33 抹成 0
    expect(mergeSortMs(33, 0)).toBe(33);
    // 档位要求更省（66ms）时取档位
    expect(mergeSortMs(33, 66)).toBe(66);
    // 用户没设（0）时完全听档位
    expect(mergeSortMs(0, 50)).toBe(50);
  });

  it('SPARK_QUALITY 必须与生产定稿值一致（√5 / 0.008 / 0.12）', () => {
    expect(SPARK_QUALITY.maxStdDev).toBeCloseTo(Math.sqrt(5), 6);
    expect(SPARK_QUALITY.minAlpha).toBe(0.008);
    expect(SPARK_QUALITY.blurAmount).toBe(0.12);
  });
});



