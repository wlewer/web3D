/**
 * GPU 数据层单测（纯函数：解析 / 选层 / 选块）
 * ---------------------------------------------------------------------------
 * 拆模块的主要收益就在这里：这些逻辑以前埋在 HTML 里只能"跑一遍看结果"，
 * 现在可以逐条断言（含边界：相机后方、无档位、越界容量）。
 */
import { describe, expect, it } from 'vitest';
import {
  parseBundle, concatInto, pickLevelRatio, tileCenter, tileDiag, projectTile, planTiles,
  STRIDE_NO_SH, STRIDE_SH1, type TileSpec,
} from '../gpu/bundle';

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
    expect(d.col[3]).toBeCloseTo(1.0, 5); // alpha 0.5×2 → clamp 1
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
      bounds: null,
    });
    const dst = {
      pos: new Float32Array(8 * 4), col: new Float32Array(8 * 4),
      scl: new Float32Array(8 * 4), qtn: new Float32Array(8 * 4), sh1: new Float32Array(8 * 9),
    };
    const n1 = concatInto(dst, mk(5, 1), 0, 8);
    const n2 = concatInto(dst, mk(5, 2), n1, 8); // 只剩 3 个位置
    expect(n1).toBe(5);
    expect(n2).toBe(3);
    expect(dst.pos[5 * 4]).toBe(2); // 第 6 颗来自第二份数据
  });
});
