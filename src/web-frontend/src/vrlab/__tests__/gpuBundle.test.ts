/**
 * GPU 数据层单测（纯函数：解析 / 选层 / 选块）
 * ---------------------------------------------------------------------------
 * 拆模块的主要收益就在这里：这些逻辑以前埋在 HTML 里只能"跑一遍看结果"，
 * 现在可以逐条断言（含边界：相机后方、无档位、越界容量）。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  parseBundle, concatInto, pickLevelRatio, tileCenter, tileDiag, projectTile, planTiles,
  STRIDE_NO_SH, STRIDE_SH1, isV3, parseBundleV3, planTilesCulled, frustumPlanes, bboxInFrustum, bboxScreenPx, type TileSpec,
} from '../gpu/bundle';
import { TileStreamer, twoPhaseRequests } from '../gpu/tileStreaming';
import { LevelHysteresis, ResidencyCache, pickLevelAdaptive } from '../gpu/bundle';

describe('gpu/bundle · 解析', () => {
  it('无 SH（stride 14）解析正确，sh1 为 null', () => {
    const buf = new ArrayBuffer(8 + 2 * STRIDE_NO_SH * 4);
    const u32 = new Uint32Array(buf, 0, 2);
    u32[0] = 2; u32[1] = STRIDE_NO_SH;
    const f = new Float32Array(buf, 8, 2 * STRIDE_NO_SH);
    // splat0: pos(1,2,3) scale(0.1,0.2,0.3) quat(0,0,0,1) color(0.5,0.6,0.7) alpha .5
    f.set([1, 2, 3, 0.1, 0.2, 0.3, 0, 0, 0, 1, 0.5, 0.6, 0.7, 0.5], 0);
    f.set([-1, -2, -3, 0.4, 0.5, 0.6, 0, 0, 0, 1, 0.1, 0.2, 0.3, 0.9], STRIDE_NO_SH);
    const d = parseBundle(buf);
    expect(d.count).toBe(2);
    expect(d.sh1).toBeNull();
    expect(Array.from(d.pos.subarray(0, 3))).toEqual([1, 2, 3]);
    expect(d.col[3]).toBeCloseTo(0.5, 5); // alpha 原样（生成器已做 sigmoid）
    expect(d.bounds?.min).toEqual([-1, -2, -3]);
    expect(d.bounds?.max).toEqual([1, 2, 3]);
  });

  it('含 SH1（stride 23）会把 9 个系数读进 sh1', () => {
    const buf = new ArrayBuffer(8 + STRIDE_SH1 * 4);
    const u32 = new Uint32Array(buf, 0, 2);
    u32[0] = 1; u32[1] = STRIDE_SH1;
    const f = new Float32Array(buf, 8, STRIDE_SH1);
    for (let k = 0; k < 14; k += 1) f[k] = k;
    for (let k = 0; k < 9; k += 1) f[14 + k] = 0.1 * (k + 1);
    const d = parseBundle(buf);
    expect(d.sh1).not.toBeNull();
    expect(d.sh1!.length).toBe(9);
    expect(d.sh1![0]).toBeCloseTo(0.1, 6);
    expect(d.sh1![8]).toBeCloseTo(0.9, 6);
  });
});

describe('gpu/bundle · 选层（SSE 近似）', () => {
  const levels = [{ ratio: 100, url: 'a' }, { ratio: 50, url: 'b' }, { ratio: 25, url: 'c' }];

  it('占比大 ⇒ 最高档；中等 ⇒ 中档；很小 ⇒ 最轻档', () => {
    expect(pickLevelRatio(500, 420, 140, levels)).toBe(100);
    expect(pickLevelRatio(200, 420, 140, levels)).toBe(50);
    expect(pickLevelRatio(50, 420, 140, levels)).toBe(25);
  });

  it('只有单档时永远返回该档', () => {
    expect(pickLevelRatio(10, 420, 140, [{ ratio: 100, url: 'a' }])).toBe(100);
  });

  it('档位乱序/缺 50% 时也能选到"次高档"', () => {
    const only2 = [{ ratio: 25, url: 'c' }, { ratio: 100, url: 'a' }];
    expect(pickLevelRatio(200, 420, 140, only2)).toBe(25); // 没有 50%，中档 = 25
    expect(pickLevelRatio(500, 420, 140, only2)).toBe(100);
  });

  it('空档位列表 ⇒ 回落 100（不崩）', () => {
    expect(pickLevelRatio(999, 420, 140, [])).toBe(100);
  });
});

describe('gpu/bundle · 选块（相机相关）', () => {
  const tile = (index: number, cx: number, cz: number): TileSpec => ({
    index,
    bbox: { min: [cx - 1, -1, cz - 1], max: [cx + 1, 1, cz + 1] },
    levels: [{ ratio: 100, url: `${index}-100` }, { ratio: 50, url: `${index}-50` }],
  });

  it('中心/对角线计算含 offset', () => {
    const t: TileSpec = { ...tile(0, 0, 0), offset: [5, 0, 0] };
    expect(tileCenter(t)).toEqual([5, 0, 0]);
    expect(tileDiag(t)).toBeCloseTo(Math.hypot(2, 2, 2), 5);
  });

  it('相机后方（depth<=0）被剔除', () => {
    const cam = { eye: [0, 0, 10], fwd: [0, 0, 1], focal: 500 }; // 朝向 +z，块在 -z 侧
    expect(projectTile(tile(0, 0, 0), cam)).toBeNull();
  });

  it('近处的块选高档、远处的块选低档', () => {
    const near = tile(0, 0, 0);
    const far = tile(1, 0, -60);
    const cam = { eye: [0, 0, 3], fwd: [0, 0, -1], focal: 500 };
    const plan = planTiles({ tiles: [near, far] }, cam, { lah: 420, lal: 140 });
    const byIdx = new Map(plan.map((p) => [p.tile.index, p.level.ratio]));
    expect(byIdx.get(0)).toBe(100);
    expect(byIdx.get(1)).toBe(50);
  });

  it('planTiles 会跳过相机后的块', () => {
    const behind = tile(2, 0, 30);
    const cam = { eye: [0, 0, 3], fwd: [0, 0, -1], focal: 500 };
    expect(planTiles({ tiles: [behind] }, cam, { lah: 420, lal: 140 })).toHaveLength(0);
  });
});

describe('gpu/bundle · 拼接', () => {
  it('concatInto 遵守容量上限并返回写入条数', () => {
    const mk = (n: number, base: number) => ({
      count: n,
      pos: new Float32Array(n * 4).fill(base),
      col: new Float32Array(n * 4),
      scl: new Float32Array(n * 4),
      qtn: new Float32Array(n * 4),
      sh1: null,
      shStride: 0,
      bounds: null,
    });
    const dst = {
      pos: new Float32Array(8 * 4), col: new Float32Array(8 * 4),
      scl: new Float32Array(8 * 4), qtn: new Float32Array(8 * 4), sh1: new Float32Array(8 * 9), shStride: 9,
    };
    const n1 = concatInto(dst, mk(5, 1), 0, 8);
    const n2 = concatInto(dst, mk(5, 2), n1, 8); // 只剩 3 个位置
    expect(n1).toBe(5);
    expect(n2).toBe(3);
    expect(dst.pos[5 * 4]).toBe(2); // 第 6 颗来自第二份数据
  });
});


describe('gpu/bundle · 地图式调度（视锥剔除 + 重要度 + 预算）', () => {
  // 手工构造一个"看向 -z"的透视投影×视图矩阵（与 three 的 mul 顺序一致：vp = P * V）
  const perspective = (fovy: number, aspect: number, near: number, far: number) => {
    const f = 1 / Math.tan(fovy / 2);
    return [
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, far / (near - far), -1,
      0, 0, (far * near) / (near - far), 0,
    ];
  };
  const m4mul = (a: number[], b: number[]) => {
    const o = new Array(16).fill(0);
    for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) {
      let v = 0;
      for (let k = 0; k < 4; k += 1) v += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = v;
    }
    return o;
  };
  // 相机在原点看向 -z
  const view = [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
  const vp = m4mul(perspective((75 * Math.PI) / 180, 1.5, 0.05, 200), view);

  it('视锥平面正确：前方可见、后方不可见、脚下（含相机）可见', () => {
    const planes = frustumPlanes(vp);
    expect(bboxInFrustum({ min: [-1, -1, -6], max: [1, 1, -4] }, planes)).toBe(true);   // 前方
    expect(bboxInFrustum({ min: [-1, -1, 4], max: [1, 1, 6] }, planes)).toBe(false);     // 后方
    expect(bboxInFrustum({ min: [-1, -1, -0.5], max: [1, 1, 0.5] }, planes)).toBe(true); // 含相机
  });

  it('屏幕像素：近处比远处大；含相机时返回 Infinity（由调度层保留）', () => {
    const near = bboxScreenPx({ min: [-1, -1, -3], max: [1, 1, -1] }, vp, 1000, 640);
    const far = bboxScreenPx({ min: [-1, -1, -60], max: [1, 1, -58] }, vp, 1000, 640);
    expect(near).toBeGreaterThan(far);
    expect(Number.isFinite(bboxScreenPx({ min: [-1, -1, -0.5], max: [1, 1, 0.5] }, vp, 1000, 640))).toBe(false);
  });

  it('调度会剔除后方块、按重要度排序、并受块数/高斯预算约束', () => {
    const mk = (i: number, cz: number): TileSpec => ({
      index: i,
      bbox: { min: [-1, -1, cz - 1], max: [1, 1, cz + 1] },
      levels: [{ ratio: 100, url: 'a', count: 1000 }, { ratio: 50, url: 'b', count: 500 }],
    });
    const tiles = [mk(0, -3), mk(1, -30), mk(2, +5)];
    const plan = planTilesCulled({ tiles }, { viewProj: vp, w: 1000, h: 640 }, { lah: 200, lal: 60, maxTiles: 8, maxSplats: 100000 });
    expect(plan.map((p) => p.tile.index)).not.toContain(2);      // 后方被剔除
    expect(plan[0].tile.index).toBe(0);                          // 近的排前面
    expect(plan[0].level.ratio).toBe(100);                       // 近的选高档

    const capped = planTilesCulled({ tiles }, { viewProj: vp, w: 1000, h: 640 }, { lah: 200, lal: 60, maxTiles: 1, maxSplats: 100000 });
    expect(capped).toHaveLength(1);
    const budget = planTilesCulled({ tiles }, { viewProj: vp, w: 1000, h: 640 }, { lah: 200, lal: 60, maxTiles: 8, maxSplats: 600 });
    expect(budget.length).toBeLessThanOrEqual(1);                 // 预算只够 1 块
  });

  it('资产总量翻倍不影响选中块数（核心主张）', () => {
    const mk = (i: number, cz: number): TileSpec => ({
      index: i, bbox: { min: [-1, -1, cz - 1], max: [1, 1, cz + 1] },
      levels: [{ ratio: 100, url: 'a', count: 1000 }],
    });
    const small = Array.from({ length: 10 }, (_, i) => mk(i, -2 - i * 3));
    const big = [...small, ...Array.from({ length: 200 }, (_, i) => mk(100 + i, -200 - i * 3))];
    const a = planTilesCulled({ tiles: small }, { viewProj: vp, w: 1000, h: 640 }, { lah: 200, lal: 60, maxTiles: 8, maxSplats: 1e6 });
    const b = planTilesCulled({ tiles: big }, { viewProj: vp, w: 1000, h: 640 }, { lah: 200, lal: 60, maxTiles: 8, maxSplats: 1e6 });
    expect(b.length).toBe(a.length);
    expect(b.every((x) => x.px <= a[0].px)).toBe(true);
  });
});


describe('gpu/bundle · v3 量化格式（33B/高斯）', () => {
  /** 造一个最小 v3 buffer：1 颗 */
  const makeV3 = () => {
    const rec = 33; // pos6 + scale6 + quat8 + rgb3 + alpha1 + sh9
    const bbox = { min: [0, -5, 0], max: [5, 0, 10] };
    const buf = Buffer.alloc(40 + rec);
    buf.write('VGS3', 0, 'ascii');
    buf.writeUInt32LE(1, 4);
    buf.writeUInt32LE(23, 8);
    buf.writeUInt32LE(1, 12);
    buf.writeFloatLE(bbox.min[0], 16); buf.writeFloatLE(bbox.min[1], 20); buf.writeFloatLE(bbox.min[2], 24);
    buf.writeFloatLE(bbox.max[0], 28); buf.writeFloatLE(bbox.max[1], 32); buf.writeFloatLE(bbox.max[2], 36);
    let o = 40;
    // 位置：按 bbox 量化（目标世界坐标 1.5, -2.5, 3.5）
    const qp = (v: number, mn: number, mx: number) => Math.round(((v - mn) / (mx - mn)) * 65534 - 32767);
    buf.writeInt16LE(qp(1.5, bbox.min[0], bbox.max[0]), o);
    buf.writeInt16LE(qp(-2.5, bbox.min[1], bbox.max[1]), o + 2);
    buf.writeInt16LE(qp(3.5, bbox.min[2], bbox.max[2]), o + 4);
    o += 6;
    for (const v of [0.1, 0.05, 0.02]) { // scale：log ∈ [-12,0]
      buf.writeInt16LE(Math.round((Math.log(v) + 12) * (32767 / 12)), o); o += 2;
    }
    const q = [0.1, 0.2, 0.3, Math.sqrt(1 - 0.01 - 0.04 - 0.09)];
    for (const v of q) { buf.writeInt16LE(Math.round(v * 32767), o); o += 2; }
    buf.writeUInt8(230, o); buf.writeUInt8(120, o + 1); buf.writeUInt8(60, o + 2); buf.writeUInt8(128, o + 3); o += 4;
    for (let k = 0; k < 9; k += 1) buf.writeInt8(Math.round(0.02 * 254), o + k);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
  };

  it('能识别 v3 魔数并按 33B 记录解码（位置按 bbox 反量化）', () => {
    const ab = makeV3();
    expect(isV3(ab)).toBe(true);
    const d = parseBundleV3(ab);
    expect(d.count).toBe(1);
    expect(d.pos[0]).toBeCloseTo(1.5, 2);
    expect(d.pos[1]).toBeCloseTo(-2.5, 2);
    expect(d.pos[2]).toBeCloseTo(3.5, 2);
    expect(d.scl[0]).toBeCloseTo(0.1, 2);
    expect(d.scl[2]).toBeCloseTo(0.02, 3);
    expect(d.col[0]).toBeCloseTo(230 / 255, 3);
    expect(d.col[3]).toBeCloseTo(128 / 255, 3);
    expect(d.sh1![0]).toBeCloseTo(0.02, 2);
    expect(d.shStride).toBe(9);
    // 四元数应被归一化
    const ql = Math.hypot(d.qtn[0], d.qtn[1], d.qtn[2], d.qtn[3]);
    expect(ql).toBeCloseTo(1, 3);
  });

  it('parseBundle 会自动分派到 v3 解码', () => {
    const d = parseBundle(makeV3());
    expect(d.count).toBe(1);
    expect(d.pos[0]).toBeCloseTo(1.5, 3); // 位置是 i16 量化，容差放宽
  });
});


describe('gpu/tileStreaming · 流式加载（先粗后精 + 并发 + 取消）', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('两阶段请求：coarse 取最轻档，refine 只在目标档更精细时生成', () => {
    const plan = [
      { tile: { index: 0, levels: [{ ratio: 25, url: 'a25' }, { ratio: 100, url: 'a100' }] }, level: { ratio: 100, url: 'a100' }, px: 500 },
      { tile: { index: 1, levels: [{ ratio: 25, url: 'b25' }, { ratio: 100, url: 'b100' }] }, level: { ratio: 25, url: 'b25' }, px: 100 },
    ];
    const { coarse, refine } = twoPhaseRequests(plan, (u) => '/t/' + u);
    expect(coarse.map((r) => r.url)).toEqual(['/t/a25', '/t/b25']);
    expect(refine.map((r) => r.url)).toEqual(['/t/a100']); // 第二块目标档就是最轻档，不需要 refine
    expect(coarse[0].priority).toBe(500); // 优先级=屏幕像素
  });

  it('按优先级顺序加载，且并发数受限', async () => {
    const started: string[] = [];
    let active = 0;
    let maxActive = 0;
    const fetchImpl = (async (url: string) => {
      started.push(url);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Response;
    }) as unknown as typeof fetch;

    const loaded: string[] = [];
    const st = new TileStreamer({
      concurrency: 2,
      decode: () => ({}),
      onTile: (k) => loaded.push(k),
      fetchImpl,
    });
    st.setPlan([
      { key: 'low', url: 'low', priority: 1 },
      { key: 'high', url: 'high', priority: 9 },
      { key: 'mid', url: 'mid', priority: 5 },
    ]);
    await new Promise((r) => setTimeout(r, 60));
    expect(started[0]).toBe('high');       // 最高优先级先发
    expect(maxActive).toBeLessThanOrEqual(2); // 并发受限
    expect(loaded.length).toBe(3);
  });

  it('计划变更会取消不再需要的在飞请求', async () => {
    const aborted: string[] = [];
    const fetchImpl = ((url: string, init?: { signal?: AbortSignal }) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => { aborted.push(url); rej(Object.assign(new Error('abort'), { name: 'AbortError' })); });
    })) as unknown as typeof fetch;

    const st = new TileStreamer({ concurrency: 2, decode: () => ({}), onTile: () => {}, fetchImpl });
    st.setPlan([{ key: 'a', url: 'a', priority: 2 }, { key: 'b', url: 'b', priority: 1 }]);
    await flush();
    st.setPlan([{ key: 'c', url: 'c', priority: 1 }]); // a/b 不再需要
    await flush();
    expect(aborted.sort()).toEqual(['a', 'b']);
  });

  it('已完成的块不会被重复请求', async () => {
    let calls = 0;
    const fetchImpl = (async () => { calls += 1; return { ok: true, arrayBuffer: async () => new ArrayBuffer(4) } as unknown as Response; }) as unknown as typeof fetch;
    const st = new TileStreamer({ concurrency: 4, decode: () => ({}), onTile: () => {}, fetchImpl });
    st.setPlan([{ key: 'x', url: 'x', priority: 1 }]);
    await new Promise((r) => setTimeout(r, 20));
    st.setPlan([{ key: 'x', url: 'x', priority: 1 }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(1);
    expect(st.has('x')).toBe(true);
  });

  it('统计：loaded / bytes / firstTileMs 记录正确', async () => {
    const fetchImpl = (async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(100) }) as unknown as Response) as unknown as typeof fetch;
    const st = new TileStreamer({ concurrency: 1, decode: () => ({}), onTile: () => {}, fetchImpl });
    st.resetClock();
    st.setPlan([{ key: 'z', url: 'z', priority: 1 }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(st.stats.loaded).toBe(1);
    expect(st.stats.bytes).toBe(100);
    expect(st.stats.firstTileMs).not.toBeNull();
    void vi;
  });
});


describe('gpu/bundle · 档位滞后（防抖）', () => {
  const levels = [{ ratio: 100, url: 'a' }, { ratio: 50, url: 'b' }, { ratio: 25, url: 'c' }];

  it('阈值附近小幅波动不会换档（这正是地图里"糊一下又清一下"的来源）', () => {
    const hy = new LevelHysteresis(0.2);
    expect(hy.decide(1, 420, 420, 140, levels)).toBe(100);   // 初次：达标升 100%
    expect(hy.decide(1, 380, 420, 140, levels)).toBe(100);   // 略低于阈值：保持（滞后 20%）
    expect(hy.decide(1, 400, 420, 140, levels)).toBe(100);   // 回升：仍保持
    expect(hy.decide(1, 300, 420, 140, levels)).toBe(50);    // 明确低出余量：降档
  });

  it('降档后要明显超出才升回（避免来回抖）', () => {
    const hy = new LevelHysteresis(0.2);
    hy.decide(2, 100, 420, 140, levels);                     // 25%
    expect(hy.decide(2, 180, 420, 140, levels)).toBe(50);    // 越过 140×1.2 才升到 50%
    expect(hy.decide(2, 460, 420, 140, levels)).toBe(50);    // 480<504(=420×1.2)：仍保持 50%
    expect(hy.decide(2, 520, 420, 140, levels)).toBe(100);   // 越过 420×1.2 才升到 100%
    expect(hy.decide(2, 430, 420, 140, levels)).toBe(100);   // 未低于 420×0.8：保持
  });

  it('无滞后（h=0）在阈值附近会频繁换档（对照）', () => {
    const hy = new LevelHysteresis(0);
    const seq = [425, 415, 425, 415, 425].map((px) => hy.decide(3, px, 420, 140, levels));
    const switches = seq.filter((v, i) => i > 0 && v !== seq[i - 1]).length;
    expect(switches).toBeGreaterThanOrEqual(2);
  });
});

describe('gpu/bundle · 常驻预算（LRU）', () => {
  it('超预算时淘汰最久未用的块', () => {
    const rc = new ResidencyCache();
    rc.touch('a', 40);
    rc.touch('b', 40);
    rc.touch('c', 40);
    rc.touch('a', 40);           // a 变成"最近用过"
    const evicted = rc.evictToBudget(100);
    expect(evicted).toEqual(['b']); // 淘汰最久未用的 b
    expect(rc.totalBytes()).toBe(80);
    expect(rc.count()).toBe(2);
  });

  it('未超预算时不淘汰', () => {
    const rc = new ResidencyCache();
    rc.touch('x', 10);
    expect(rc.evictToBudget(100)).toEqual([]);
    expect(rc.count()).toBe(1);
  });
});


describe('gpu/bundle · N 档自适应选层', () => {
  const four = [{ ratio: 100, url: 'a' }, { ratio: 50, url: 'b' }, { ratio: 25, url: 'c' }, { ratio: 12, url: 'd' }];

  it('像素越大档位越精细（4 档全部可用）', () => {
    expect(pickLevelAdaptive(900, four, 420)).toBe(100);  // 900 ≥ 420
    expect(pickLevelAdaptive(420, four, 420)).toBe(100);  // 恰好在边界
    expect(pickLevelAdaptive(250, four, 420)).toBe(50);   // 理想 59.5 → 不超过者取 50
    expect(pickLevelAdaptive(120, four, 420)).toBe(25);   // 理想 28.6 → 取 25
    expect(pickLevelAdaptive(40, four, 420)).toBe(12);    // 理想 9.5 → 取最粗 12
  });

  it('3 档金字塔仍按旧行为工作（向后兼容）', () => {
    const three = [{ ratio: 100, url: 'a' }, { ratio: 50, url: 'b' }, { ratio: 25, url: 'c' }];
    expect(pickLevelAdaptive(500, three, 420)).toBe(100);
    expect(pickLevelAdaptive(200, three, 420)).toBe(25); // 理想 47.6 → 不超过者取 25
  });

  it('自适应滞后：小幅波动不换档，明显越过才换', () => {
    const hy = new LevelHysteresis(0.2);
    expect(hy.decideAdaptive(1, 420, four, 420)).toBe(100); // 初次：达标 100%
    expect(hy.decideAdaptive(1, 380, four, 420)).toBe(100); // 380 > 420/1.2=350 ⇒ 保持 100
    expect(hy.decideAdaptive(1, 250, four, 420)).toBe(50);  // 250 ≤ 350 ⇒ 降到 50
    expect(hy.decideAdaptive(1, 260, four, 420)).toBe(50);  // 小波动 ⇒ 保持 50
    expect(hy.decideAdaptive(1, 520, four, 420)).toBe(100); // 520 ≥ 210×1.2 ⇒ 升回 100
  });
});
