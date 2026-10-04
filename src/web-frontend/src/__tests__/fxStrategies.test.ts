/**
 * 特效策略严格双射回归测试（2026-10-01）
 *
 * 【为什么这是最高优先级测试】
 * 策略的契约是「槽位 → 点下标」的**严格双射**。非双射 ⇒ 某些点永远轮不到 ⇒
 * **终态填不满**，直接违反项目红线「L4 必须全量原画质」。
 * 历史上已踩两次同型坑：① stripedIndex 曾非双射（已由 pointCloudSkeleton.test.ts 锁死）
 * ② 均匀填充 v1 用「域随进度变化」导致槽位重复/遗漏（自审发现并纠正为 v2 固定置换+游标）。
 * 本测试把**每个策略**的双射性钉死，含「块大小不整除总数」的边界档位。
 */
import { describe, it, expect } from 'vitest';
import {
  sequential, stripe, tile, block, ring, disc, wedge,
  registerStrategy, getStrategy, hasStrategy, resolveFxName, FX_DEFAULT,
} from '../components/3d/utils/skeleton/fxStrategies';

const emptyCtx = { count: 0 };

/** 断言用的最小 ctx 形状（策略只读这些字段；测试里刻意构造「缺字段」档位，故不用 FxContext 全量） */
type TestCtx = {
  count: number; positions?: Float32Array; center?: number[]; radius?: number;
  params?: Record<string, number>; bbox?: { min: number[]; max: number[] };
  time?: number; progress?: number;
};

/** 断言：slot∈[0,n) 的像恰好是 [0,n) 的一个排列（严格双射） */
function assertBijection(fn: (s: number, n: number, c: TestCtx) => number, n: number, ctx: TestCtx = emptyCtx) {
  const seen = new Uint8Array(n);
  for (let s = 0; s < n; s += 1) {
    const i = fn(s, n, ctx);
    expect(Number.isInteger(i), `n=${n} slot=${s} 返回非整数: ${i}`).toBe(true);
    expect(i, `n=${n} slot=${s} 越界: ${i}`).toBeGreaterThanOrEqual(0);
    expect(i, `n=${n} slot=${s} 越界: ${i}`).toBeLessThan(n);
    expect(seen[i], `n=${n} 下标 ${i} 被重复映射（非双射）`).toBe(0);
    seen[i] = 1;
  }
  for (let i = 0; i < n; i += 1) {
    expect(seen[i], `n=${n} 下标 ${i} 从未被映射到（非双射 ⇒ 终态缺该点）`).toBe(1);
  }
}

// 覆盖：极小、质数、条纹数边界、典型点云规模（含「块大小不整除总数」的关键档位）
const SIZES = [1, 2, 3, 7, 8, 15, 16, 17, 33, 97, 100, 1000, 4097];

describe('fxStrategies —— 严格双射（终态全量的唯一保证）', () => {
  it('sequential（恒等置换）严格双射', () => {
    for (const n of SIZES) assertBijection(sequential, n);
  });

  it('stripe（demo 口径）严格双射', () => {
    for (const n of SIZES) assertBijection(stripe, n);
  });

  it('tile 严格双射（含末块不满的边界档位）', () => {
    // 默认块 4096：n=1000 < 块、n=4097 末块仅 1 个点 —— 都是最容易写错的地方
    for (const n of SIZES) assertBijection(tile, n);
  });

  it('tile 自定义块大小时仍严格双射（block 不整除 n）', () => {
    for (const block of [2, 3, 7, 64, 512]) {
      for (const n of [5, 13, 100, 1000]) {
        assertBijection(tile, n, { count: n, params: { block } });
      }
    }
  });

  it('★ tile 的成片性质：同一块内的下标连续成簇（而非全局散布）', () => {
    // 取一个块（前 64 个槽位），其映射值应全部落在少数几个块区间内
    const n = 4096, block = 64;
    const idx = Array.from({ length: block }, (_, s) => tile(s, n, { count: n, params: { block } }));
    const spread = Math.max(...idx) - Math.min(...idx);
    // 成片 = 一个块的下标跨度 ≈ 块大小；若用 stripe 则跨度 ≈ 全量
    expect(spread, '首个块应成片（跨度≈块大小），不应铺满全量').toBeLessThan(n / 4);
  });
});

/**
 * ★ block（世界坐标矩形块 + 栅格序）—— 与上面 tile 的**本质区别**：
 *   tile 切数据顺序 slot；block 切**世界坐标**。所以 block 必须拿到 positions + bbox。
 *   下面的合成点云刻意让「数据顺序」与「空间位置」**完全反向**：
 *   下标小的点排在世界坐标最远处 ⇒ 若实现误用 slot 分块（tile 口径），
 *   前 N 个槽位映射到的点会横跨整个空间；正确实现则前 N 个槽位只落在**最靠前的那一块**。
 */
function makeGridCloud(nx: number, ny: number): { positions: Float32Array; bbox: { min: number[]; max: number[] } } {
  const n = nx * ny;
  const positions = new Float32Array(n * 3);
  let k = 0;
  // 按「行优先」把点写进数组，但**行号倒序** ⇒ 数据顺序与空间顺序反向
  for (let row = ny - 1; row >= 0; row -= 1) {
    for (let col = 0; col < nx; col += 1) {
      positions[k * 3] = col;          // u 轴：0..nx-1
      positions[k * 3 + 1] = 0;        // 法向（跨度最小 ⇒ 应被选为栅格面的法向）
      positions[k * 3 + 2] = row;      // v 轴：0..ny-1
      k += 1;
    }
  }
  return {
    positions,
    bbox: { min: [0, 0, 0], max: [nx - 1, 0, ny - 1] },
  };
}

describe('fxStrategies —— block（世界坐标分块，红线同样：严格双射）', () => {
  it('★ block 严格双射（含末块不满 / 块数不整除的边界档位）', () => {
    for (const n of [1, 2, 3, 7, 8, 15, 17, 33, 97, 1000, 4097]) {
      const { positions, bbox } = makeGridCloud(Math.max(1, Math.round(Math.sqrt(n))), n);
      assertBijection(block, positions.length / 3, { count: positions.length / 3, positions, bbox });
    }
  });

  it('★ block 自定义 bc / bs / br 时仍严格双射', () => {
    const { positions, bbox } = makeGridCloud(32, 20);
    const n = positions.length / 3;
    for (const bc of [1, 2, 5, 12, 64]) {
      for (const bs of [0, 0.5, 1]) {
        for (const br of [0, 1]) {
          assertBijection(block, n, { count: n, positions, bbox, params: { bc, bs, br } });
        }
      }
    }
  });

  it('★ block 真的按世界坐标推进：前 1/4 槽位只落在空间的一小片（不是数据序的一小片）', () => {
    const nx = 40, ny = 40;
    const { positions, bbox } = makeGridCloud(nx, ny);
    const n = positions.length / 3;
    const bc = 4;                                    // 4×4 = 16 块 ⇒ 前 1/4 = 前 4 块 = 第一行
    const head = Array.from({ length: n / 4 }, (_, s) => block(s, n, { count: n, positions, bbox, params: { bc, bs: 0.9 } }));
    // ★ 合成云里「数据序」= 行号倒序 ⇒ 若误用 slot 分块，前 1/4 会落在 u 全宽 + v 的**后**半段。
    //   正确实现（世界坐标分块）应让前 1/4 只占 **v 的第一行**（v 极小）、u 铺满全宽。
    const vs = head.map((i) => positions[3 * i + 2]);
    const us = head.map((i) => positions[3 * i]);
    expect(Math.max(...vs), '前 1/4 槽位不应跨到 v 的最大行（说明在按数据序推进）').toBeLessThan(ny / 2);
    expect(Math.max(...us) - Math.min(...us), '列方向应铺满（先行后列 ⇒ 第一行整行都亮）').toBeGreaterThan(nx * 0.8);
  });

  it('★ block 缺失 positions/bbox 时降级为 stripe（绝不返回 undefined / 越界）', () => {
    for (const n of [1, 5, 100]) {
      for (const ctx of [{ count: n }, { count: n, positions: new Float32Array(n * 3) }, { count: n, bbox: { min: [0, 0, 0], max: [1, 1, 1] } }]) {
        assertBijection(block, n, ctx);
      }
    }
  });

  it('★ block 的块内柔化开关 bs 生效（bs=0 块内按 i 递增 ⇒ 首块内是连续下标段）', () => {
    // ★ 判据设计教训（2026-10-02 第一版红）：不能只看「映射下标的最大/最小差」。
    //   bs=0 与 bs>0 都取自同一个 order 数组，**跨度必然相同**（都是首块那批点），
    //   唯一差别是**顺序**。所以判据必须查「块内下标序列是否单调递增」。
    const { positions, bbox } = makeGridCloud(40, 40);
    const n = positions.length / 3;
    const take = (bs: number) => Array.from({ length: 100 }, (_, s) => block(s, n, {
      count: n, positions, bbox, params: { bc: 4, bs },
    }));
    const hard = take(0);
    const soft = take(0.9);
    const nonDecreasing = (arr: number[]) => arr.every((v, i) => i === 0 || v >= arr[i - 1]);
    expect(nonDecreasing(hard), 'bs=0 ⇒ 块内按 i 递增（整块同帧跳、边界锐利）').toBe(true);
    expect(nonDecreasing(soft), 'bs>0 ⇒ 块内被条纹交错打散，不应再单调').toBe(false);
    // 且两者映射到的是**同一批点**（柔化只改顺序，不改「谁在这一块」）
    expect([...hard].sort((a, b) => a - b)).toEqual([...soft].sort((a, b) => a - b));
  });
});

describe('fxStrategies —— 注册表与回退', () => {
  it('内置策略均已注册', () => {
    expect(hasStrategy('sequential')).toBe(true);
    expect(hasStrategy('stripe')).toBe(true);
    expect(hasStrategy('tile')).toBe(true);
    expect(hasStrategy('block')).toBe(true);
    expect(hasStrategy('ring')).toBe(true);
    expect(hasStrategy('disc')).toBe(true);
    expect(hasStrategy('wedge')).toBe(true);
  });

  it('未注册名回退 stripe，绝不返回 undefined（防调用方崩）', () => {
    expect(getStrategy('__not_exist__')).toBe(stripe);
  });

  it('自定义策略可一行注册并接入（核心零改动）', () => {
    const mine = (slot: number, count: number) => (slot + 1) % count;   // 循环移位
    expect(registerStrategy('mine', mine)).toBe(true);
    expect(registerStrategy('mine', mine)).toBe(false);                 // 重复注册应被识别
    expect(getStrategy('mine')).toBe(mine);
    for (const n of SIZES) assertBijection(mine, n);
  });

  it('无 URL/无 localStorage 时回退默认（demo 口径 stripe）', () => {
    expect(resolveFxName(1)).toBe(FX_DEFAULT);
    expect(FX_DEFAULT).toBe('stripe');
  });
});

/**
 * ★ 极坐标族 ring / disc / wedge（2026-10-02）—— 与引擎栈 m23 同语义。
 *   判据一律用**独立几何量**（按真几何半径分环、取模后的角度），不复用策略的中间产物。
 */
function makeDisc(cx: number, cy: number, cz: number, radius: number, n: number, plane: 'xy' | 'xz') {
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) {
    // ★★ 必须打散「点下标 ↔ 半径」的耦合（2026-10-02 被阴性对照抓出来）：
    //   直接令 radius ∝ i 时，**纯数据序**策略（stripe/sequential）也会伪装成「由内向外」
    //   ⇒ 阴性对照失效、判据变成假绿温床。用互质乘子做一次置换把两者解耦。
    const j = (i * 2654435761) % n;                // 2654435761 为奇质数 ⇒ 与 n 互质（双射）
    const t = (j + 0.5) / n;
    const rr = Math.sqrt(t) * radius;              // √t ⇒ 面积均匀（点密度不偏半径）
    const th = i * 2.399963229728653;              // 黄金角螺旋（角度本身与半径无关）
    if (plane === 'xz') {
      positions[3 * i] = cx + rr * Math.cos(th);
      positions[3 * i + 1] = cy;
      positions[3 * i + 2] = cz + rr * Math.sin(th);
    } else {
      positions[3 * i] = cx + rr * Math.cos(th);
      positions[3 * i + 1] = cy + rr * Math.sin(th);
      positions[3 * i + 2] = cz;
    }
  }
  const bbox = plane === 'xz'
    ? { min: [cx - radius, cy, cz - radius], max: [cx + radius, cy, cz + radius] }
    : { min: [cx - radius, cy - radius, cz], max: [cx + radius, cy + radius, cz] };
  return { positions, bbox };
}

/** 按真几何半径分环，返回每环的平均**槽位**（槽位=显形先后） */
function meanSlotByRing(fn: (s: number, n: number, c: TestCtx) => number, count: number,
  ctx: TestCtx, radiusOf: (i: number) => number, ringR: number, nRings: number) {
  const sum = new Float64Array(nRings), cnt = new Int32Array(nRings);
  for (let slot = 0; slot < count; slot += 1) {
    const i = fn(slot, count, ctx);
    let k = Math.floor((radiusOf(i) / ringR) * nRings);
    if (!(k >= 0)) k = 0; else if (k >= nRings) k = nRings - 1;
    sum[k] += slot / count; cnt[k] += 1;
  }
  return Array.from(sum, (v, k) => (cnt[k] ? v / cnt[k] : NaN));
}
const strictlyIncreasing = (a: number[]) => a.every((v, i) => i === 0 || v > a[i - 1]);
const show = (a: number[]) => JSON.stringify(a.map((v) => +v.toFixed(3)));

describe('fxStrategies —— 极坐标族 ring / disc / wedge', () => {
  const N = 4096, R = 40;
  const { positions, bbox } = makeDisc(0, 0, 0, R, N, 'xz');
  const ctxBase: TestCtx = { count: N, positions, bbox, center: [0, 0, 0], radius: R, params: {} };
  const radiusOf = (i: number) => Math.hypot(positions[3 * i], positions[3 * i + 2]);

  it('★ 三策略严格双射（含参数档位 / 小规模边界）', () => {
    const paramSets: Record<string, number>[] = [
      {}, { wr: 1, ws: 1, wf: 0 }, { wd: 1, wf: 0 }, { ww: 1, wl: 1, wf: 0 },
    ];
    for (const n of [100, 961, 49]) {
      const c = makeDisc(0, 0, 0, R, n, 'xz');
      for (const fn of [ring, disc, wedge]) {
        for (const params of paramSets) {
          assertBijection(fn, n, { count: n, positions: c.positions, bbox: c.bbox, center: [0, 0, 0], radius: R, params });
        }
      }
    }
    for (const fn of [ring, disc, wedge]) assertBijection(fn, N, ctxBase);
  });

  it('★ ring / disc 由内向外（内环先显形、外环后显形 ⇒ 各环平均槽位严格递增）', () => {
    const mr = meanSlotByRing(ring, N, ctxBase, radiusOf, R, 6);
    const md = meanSlotByRing(disc, N, ctxBase, radiusOf, R, 8);
    expect(strictlyIncreasing(mr), `ring 各环平均槽位=${show(mr)}`).toBe(true);
    expect(strictlyIncreasing(md), `disc 各环平均槽位=${show(md)}`).toBe(true);
    // ★ 阴性对照：stripe 均匀铺开 ⇒ 各环平均槽位齐平（证明上面那条不是恒真）
    const ms = meanSlotByRing(stripe, N, ctxBase, radiusOf, R, 6);
    const spread = Math.max(...ms) - Math.min(...ms);
    expect(strictlyIncreasing(ms), `stripe 各环不应递增=${show(ms)}`).toBe(false);
    expect(spread, `stripe 各环极差应很小（齐平）=${spread.toFixed(3)}`).toBeLessThan(0.12);
  });

  it('★ ring 与 disc 语义可区分：同环内「槽位↔角度」相关（ring 高 / disc 低）', () => {
    const TAU = Math.PI * 2;
    const inRing: number[] = [];
    for (let i = 0; i < N; i += 1) if (radiusOf(i) / R < 1 / 6) inRing.push(i);
    const angW = (i: number) => {
      const a = Math.atan2(positions[3 * i + 2], positions[3 * i]);
      return a < 0 ? a + TAU : a;
    };
    // 先把「点下标 → 槽位」反过来查表（O(N)），别在循环里做线性查找
    const corrOf = (fn: (s: number, n: number, c: TestCtx) => number) => {
      const slotOf = new Int32Array(N).fill(-1);
      for (let s = 0; s < N; s += 1) slotOf[fn(s, N, ctxBase)] = s;
      const xs = inRing.map((i) => slotOf[i]);
      const ys = inRing.map((i) => angW(i));
      const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
      const my = ys.reduce((a, b) => a + b, 0) / ys.length;
      let p = 0, q = 0, r = 0;
      for (let k = 0; k < xs.length; k += 1) { const u = xs[k] - mx, v = ys[k] - my; p += u * v; q += u * u; r += v * v; }
      return p / Math.sqrt(q * r || 1);
    };
    const cRing = corrOf(ring), cDisc = corrOf(disc);
    expect(Math.abs(cRing), `ring 同环内相关=${cRing.toFixed(3)}`).toBeGreaterThan(0.6);
    expect(Math.abs(cDisc), `disc 同环内相关=${cDisc.toFixed(3)}`).toBeLessThan(0.3);
  });

  it('★★ 轴号回归：主平面 XZ + 中心非原点时圆环中心必须正确（防下标写死）', () => {
    // 中心 (100,0,50) —— 若实现把 center[1](y) 当 V 轴中心用，圆心会整个偏掉。
    const cx0 = 100, cz0 = 50;
    const c = makeDisc(cx0, 0, cz0, R, N, 'xz');
    const ctx: TestCtx = { count: N, positions: c.positions, bbox: c.bbox, center: [cx0, 0, cz0], radius: R, params: {} };
    const rad2 = (i: number) => Math.hypot(c.positions[3 * i] - cx0, c.positions[3 * i + 2] - cz0);
    const mr = meanSlotByRing(ring, N, ctx, rad2, R, 6);
    expect(strictlyIncreasing(mr), `XZ+非原点各环平均槽位=${show(mr)}`).toBe(true);
  });

  it('★ 缺 positions/center/radius 时降级 stripe（绝不返回 undefined / 越界）', () => {
    for (const n of [1, 5, 100]) {
      for (const fn of [ring, disc, wedge]) {
        for (const ctx of [{ count: n }, { count: n, positions: new Float32Array(n * 3) },
          { count: n, bbox: { min: [0, 0, 0], max: [1, 1, 1] } }]) {
          assertBijection(fn, n, ctx);
        }
      }
    }
  });
});
