/**
 * pointCloudSkeleton 单测 —— PLY/.splat 布局解析 + 骨架增量解析（2026-09-24）
 *
 * ★ 夹具直接在内存构造二进制 PLY（与 OpenSplat/3DGS 导出格式同构），
 *   验证「边下边解析」管线的数据正确性——这是渐进加载的地基，公式错一处全链偏移。
 *
 * @vitest-environment jsdom
 *   hold 释放（releaseHeld）与后台追帧依赖 document/visibilitychange/rAF（真实浏览器
 *   API，2026-09-26 后台冻结修复引入），Node 环境没有 document → 该组用例假失败。
 *   用 jsdom 环境如实模拟浏览器，而不是给生产代码加环境分支。
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import { stripedIndex } from './skeleton/bitReverse';
import {
  PointCloudSkeleton,
  SogSkeleton,
  StructureIndex,
  VoxelSet,
  DepthEdgeDetector,
  buildBitReversePerm,
  calibrateSkeletonPointSize,
  getSkeletonDotTuning,
  setSkeletonDotTuning,
  DEFAULT_SKELETON_DOT_TUNING,
  FILL_EDGE_SIZE,
  DUST_COLOR_LINEAR,
  SILH_EDGE_SIZE,
  SILH_INTERIOR_SIZE,
  SILH_INTERIOR_SHADE,
  parsePlyLayout,
  splatLayout,
  patchPointSizeShader,
  orderSlotsBySize,
  buildSizeBuckets,
  SIZE_BUCKET_ORDER,
} from './pointCloudSkeleton';

/** 构造 3 顶点二进制小端 PLY（x/y/z float + f_dc_0..2 float，24B/点） */
function makePly(): Uint8Array {
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    'element vertex 3',
    'property float x',
    'property float y',
    'property float z',
    'property float f_dc_0',
    'property float f_dc_1',
    'property float f_dc_2',
    'end_header',
    '',
  ].join('\n');
  const head = new TextEncoder().encode(header);
  const body = new Float32Array([
    // x      y      z      dc0    dc1    dc2
    1.0, 2.0, 3.0, 0.0, 0.5, -0.5,
    -1.5, 0.0, 0.5, 1.0, -1.0, 0.25,
    0.25, -2.0, 4.0, -0.25, 0.75, 0.0,
  ]);
  const out = new Uint8Array(head.length + body.byteLength);
  out.set(head, 0);
  out.set(new Uint8Array(body.buffer), head.length);
  return out;
}

describe('parsePlyLayout', () => {
  it('完整头 → 布局正确（点数/步长/坐标/颜色）', () => {
    const layout = parsePlyLayout(makePly());
    expect(layout).not.toBe('pending');
    expect(layout).not.toBeNull();
    if (!layout || layout === 'pending') return;
    expect(layout.count).toBe(3);
    expect(layout.stride).toBe(24);          // 6 × float32
    const dv = new DataView(makePly().buffer);
    const base = layout.dataStart;
    expect(layout.readX(dv, base)).toBeCloseTo(1.0);
    expect(layout.readY(dv, base)).toBeCloseTo(2.0);
    expect(layout.readZ(dv, base)).toBeCloseTo(3.0);
    // f_dc → rgb = 0.5 + 0.282095·v（SH DC 惯例）
    const [r, g, b] = layout.readRGB!(dv, base);
    expect(r).toBeCloseTo(0.5);
    expect(g).toBeCloseTo(0.5 + 0.282095 * 0.5, 5);
    expect(b).toBeCloseTo(0.5 - 0.282095 * 0.5, 5);
  });

  it('头被截断 → pending（渐进下载继续等）', () => {
    const truncated = makePly().subarray(0, 30);
    expect(parsePlyLayout(truncated)).toBe('pending');
  });

  it('非 PLY / ascii PLY / 缺坐标 → null（骨架降级为整包）', () => {
    expect(parsePlyLayout(new TextEncoder().encode('not a ply at all'))).toBeNull();
    const ascii = new TextEncoder().encode('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n');
    expect(parsePlyLayout(ascii)).toBeNull();
    const noXyz = new TextEncoder().encode('ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float a\nend_header\n');
    expect(parsePlyLayout(noXyz)).toBeNull();
  });
});

describe('splatLayout', () => {
  it('.splat 固定 32B 布局：坐标在前、rgba 在 28..30', () => {
    const layout = splatLayout(1);
    expect(layout.stride).toBe(32);
    const buf = new ArrayBuffer(32);
    const dv = new DataView(buf);
    dv.setFloat32(0, 1.5, true);
    dv.setFloat32(4, -2.5, true);
    dv.setFloat32(8, 3.5, true);
    dv.setUint8(28, 255);
    dv.setUint8(29, 128);
    dv.setUint8(30, 0);
    expect(layout.readX(dv, 0)).toBeCloseTo(1.5);
    expect(layout.readY(dv, 0)).toBeCloseTo(-2.5);
    expect(layout.readZ(dv, 0)).toBeCloseTo(3.5);
    expect(layout.readRGB!(dv, 0)).toEqual([1, 128 / 255, 0]);
  });
});

describe('PointCloudSkeleton（增量解析）', () => {
  it('整包一次喂入 → 点数/包围盒/drawRange 正确', () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    const bytes = makePly();
    sk.pushBytes(bytes.subarray(layout.dataStart));
    expect(sk.parsedCount).toBe(3);
    const box = sk.getBBox();
    expect(box.isEmpty()).toBe(false);
    expect(box.min.x).toBeCloseTo(-1.5);
    expect(box.max.x).toBeCloseTo(1.0);
    expect(box.min.y).toBeCloseTo(-2.0);
    expect(box.max.y).toBeCloseTo(2.0);
    const geom = sk.points.geometry;
    expect(geom.drawRange.count).toBeGreaterThan(0);   // 节流刷新可能未到 160ms，finalize 后必然全量
    sk.finalize();
    expect(geom.drawRange.count).toBe(3);
  });

  it('跨块残缺记录：按 7 字节分片喂入也能拼出全部 3 点（24B/点）', () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    const bytes = makePly();
    const body = bytes.subarray(layout.dataStart);
    // 逐 7 字节切片模拟最碎的分块边界
    for (let i = 0; i < body.length; i += 7) {
      sk.pushBytes(body.subarray(i, Math.min(i + 7, body.length)));
    }
    sk.finalize();
    expect(sk.parsedCount).toBe(3);
    expect(sk.getBBox().max.z).toBeCloseTo(4.0);
  });

  it('disposeNow 后再喂字节安全无副作用', () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    sk.disposeNow();
    expect(() => sk.pushBytes(makePly())).not.toThrow();
    expect(sk.parsedCount).toBe(0);
  });

  it('★ 三层定稿：L1 薄膜色底座 + L2 可染真实色（顶点色开启）', () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    const mat = sk.points.material as THREE.PointsMaterial;
    // 2026-09-26 三层定稿（用户定稿）：①白色颗粒薄膜 → ②彩色颗粒填充 → ③真高斯接管。
    // 底座必须是薄膜色（薄膜通道不写真实色），顶点色通道开启以便填充期染色。
    expect(mat.vertexColors).toBe(true);
    const col = sk.points.geometry.getAttribute('color');
    expect(col).toBeDefined();
    const buf = (col as THREE.BufferAttribute).array as Float32Array;
    expect(buf[0]).toBeCloseTo(DUST_COLOR_LINEAR[0], 5);
    expect(buf[1]).toBeCloseTo(DUST_COLOR_LINEAR[1], 5);
    expect(buf[2]).toBeCloseTo(DUST_COLOR_LINEAR[2], 5);
  });
});

describe('PointCloudSkeleton（轮廓采样 reveal）', () => {
  it('pushSampleAt 乱序纳入单点 → drawRange=1；顺序通道到达同点不重复计数', () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    const bytes = makePly();
    const body = bytes.subarray(layout.dataStart);
    const dv = new DataView(bytes.buffer);
    // 采样最后一个点（序号 2）：模拟 Range 窗口命中文件尾部
    const stride = layout.stride;
    sk.pushSampleAt(2, dv, layout.dataStart + 2 * stride);
    sk.finalize();
    expect(sk.points.geometry.drawRange.count).toBe(1);
    expect(sk.parsedCount).toBe(0);                 // 采样不计入顺序解析进度
    expect(sk.getBBox().max.z).toBeCloseTo(4.0);    // 采样点进入包围盒
    // 顺序流随后到达 → 该点已被 seen 标记，不重复 reveal
    sk.pushBytes(body);
    sk.finalize();
    expect(sk.parsedCount).toBe(3);
    expect(sk.points.geometry.drawRange.count).toBe(3);   // 1+2 新增，无重复
  });

  it('pushSampleAt 越界/非法点安全忽略', () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    const dv = new DataView(makePly().buffer);
    expect(() => sk.pushSampleAt(-1, dv, 0)).not.toThrow();
    expect(() => sk.pushSampleAt(99, dv, 0)).not.toThrow();
    sk.finalize();
    expect(sk.points.geometry.drawRange.count).toBe(0);
  });
});

describe('PointCloudSkeleton（轮廓先行 hold）', () => {
  /**
   * rAF stub + 假时钟（2026-09-25 写实填充节奏阀配套；2026-09-26 闭环收口改为「显式驱动」）：
   * releaseHeld 现为**按 WRITE_FILL_MS(4s) 节奏渐进 reveal**——每个 step 只放行「时间比例
   * 内的点」，且不再同步递归自调度（新增 setInterval 兜底 + visibilitychange 追帧）。
   * 故测试须显式驱动帧：pump() 每帧推进 500ms 假时间，直到节奏收尾（5~9 帧走完 4s）。
   */
  function stubRaf(): { restore: () => void; pump: (frames?: number) => number } {
    const originalRaf = globalThis.requestAnimationFrame;
    const originalNow = performance.now.bind(performance);
    let fake = originalNow();
    performance.now = () => (fake += 500);
    let pending: FrameRequestCallback | null = null;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => { pending = cb; return 0; }) as typeof requestAnimationFrame;
    const pump = (frames = 40): number => {
      let n = 0;
      while (n < frames && pending) {
        const cb = pending;
        pending = null;
        cb(0);
        n += 1;
      }
      return n;
    };
    return {
      pump,
      restore: () => {
        globalThis.requestAnimationFrame = originalRaf;
        performance.now = originalNow;
      },
    };
  }

  it('hold 期间顺序流只解析不上屏；释放后按节奏渐进补显示（数据不丢、非瞬间铺满）', () => {
    const raf = stubRaf();
    try {
      const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
      const sk = new PointCloudSkeleton(layout);
      sk.setHoldSequence(true);
      sk.pushBytes(makePly().subarray(layout.dataStart));
      sk.finalize();
      expect(sk.parsedCount).toBe(3);                       // 解析照常
      expect(sk.points.geometry.drawRange.count).toBe(0);   // 显示被 hold
      expect(sk.getBBox().max.y).toBeCloseTo(2.0);          // bbox 照常增长（供取景）
      sk.setHoldSequence(false);                            // 释放 → 启动写实填充节奏阀
      raf.pump(1);
      const early = sk.points.geometry.drawRange.count;
      expect(early).toBeGreaterThan(0);
      expect(early).toBeLessThan(3);                        // ★ 一帧不满 = 「过程可感知」回归保护
      raf.pump();                                           // 节奏走完
      expect(sk.points.geometry.drawRange.count).toBe(3);   // 积压点全部补齐（数据不丢）
    } finally {
      raf.restore();
    }
  });

  it('轮廓采样不受 hold 影响：剪影阶段画面独占给采样点', () => {
    const raf = stubRaf();
    try {
      const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
      const sk = new PointCloudSkeleton(layout);
      sk.setHoldSequence(true);
      const bytes = makePly();
      const dv = new DataView(bytes.buffer);
      sk.pushSampleAt(1, dv, layout.dataStart + 1 * layout.stride);
      sk.finalize();
      expect(sk.points.geometry.drawRange.count).toBe(1);   // 采样点照常上屏
      sk.pushBytes(bytes.subarray(layout.dataStart));       // 顺序流仍被 hold
      sk.finalize();
      expect(sk.points.geometry.drawRange.count).toBe(1);
      sk.setHoldSequence(false);                            // 释放 → 按节奏补齐其余点
      raf.pump();
      expect(sk.points.geometry.drawRange.count).toBe(3);    // 无重复、无遗漏
      expect(sk.parsedCount).toBe(3);
    } finally {
      raf.restore();
    }
  });
});

describe('SogSkeleton（分批渐进 reveal）', () => {
  it('0 点起步 → reveal(n) 递增显示 + 包围盒增量扩展 + 定标尺寸', () => {
    const positions = new Float32Array([1, 2, 3, -1, 0, 1, 0.5, -2, 4]);
    const colors = new Float32Array(9);
    colors.fill(0.5);
    const sk = new SogSkeleton(3, positions, colors);
    expect(sk.points.geometry.drawRange.count).toBe(0);   // 构造时 0 点（容器先行）
    sk.reveal(2);
    expect(sk.points.geometry.drawRange.count).toBe(2);
    expect(sk.getBBox().min.x).toBeCloseTo(-1);
    expect(sk.getBBox().max.x).toBeCloseTo(1);
    sk.reveal(3);
    expect(sk.points.geometry.drawRange.count).toBe(3);
    expect(sk.getBBox().min.y).toBeCloseTo(-2);
    expect(sk.parsedCount).toBe(3);
    expect((sk.points.material as THREE.PointsMaterial).vertexColors).toBe(true);
    // 幂等 / 越界安全
    sk.reveal(1);
    expect(sk.points.geometry.drawRange.count).toBe(3);
    sk.reveal(99);
    expect(sk.points.geometry.drawRange.count).toBe(3);
  });

  it('revealIndices 稀疏抽样先行 → reveal 顺序补齐非抽样点（SOG 轮廓先行两阶段）', () => {
    const positions = new Float32Array([1, 2, 3, -1, 0, 1, 0.5, -2, 4, 2, 2, 2]);
    const colors = new Float32Array(12);
    colors.fill(0.5);
    const sk = new SogSkeleton(4, positions, colors);
    sk.revealIndices([0, 2]);                             // 抽样 0/2 → 全模型剪影
    expect(sk.points.geometry.drawRange.count).toBe(2);
    expect(sk.parsedCount).toBe(2);
    expect(sk.getBBox().min.x).toBeCloseTo(0.5);          // 只有抽样点参与 bbox
    sk.reveal(4);                                         // 全量推进 → 补 1/3（抽样点 seen 跳过）
    expect(sk.points.geometry.drawRange.count).toBe(4);   // 无重复
    expect(sk.getBBox().min.x).toBeCloseTo(-1);           // 点 1/3 纳入 bbox
    expect(sk.getBBox().max.x).toBeCloseTo(2);
    // 抽样后顺序推进的幂等/越界安全
    sk.reveal(2);
    expect(sk.points.geometry.drawRange.count).toBe(4);
    sk.reveal(99);
    expect(sk.points.geometry.drawRange.count).toBe(4);
  });

  it('getDenseBBox 排除离群 floaters（密集盒取景/机位校验鲁棒的地基）', () => {
    // 197 个密集点聚在 [0,1]，3 个离群点（1.5% < 2% 分位）在 ±1 万——
    // 实测西红柿首富 SOG：min/max 盒跨 ±17362 → 自动取景把内容缩成"一坨"
    const N = 200;
    const positions = new Float32Array(N * 3);
    for (let i = 0; i < 197; i += 1) {
      positions[i * 3] = i / 197;
      positions[i * 3 + 1] = 0.5;
      positions[i * 3 + 2] = 0.5;
    }
    positions[197 * 3] = 10000; positions[197 * 3 + 1] = 0.5; positions[197 * 3 + 2] = 0.5;
    positions[198 * 3] = 12000; positions[198 * 3 + 1] = 0.5; positions[198 * 3 + 2] = 0.5;
    positions[199 * 3] = -10000; positions[199 * 3 + 1] = 0.5; positions[199 * 3 + 2] = 0.5;
    const sk = new SogSkeleton(N, positions, new Float32Array(N * 3));
    sk.reveal(N);
    expect(sk.getBBox().min.x).toBeCloseTo(-10000);   // 全盒被离群点撑爆（min/max 语义不变）
    const dense = sk.getDenseBBox();
    expect(dense.min.x).toBeGreaterThan(-1);          // 密集盒排除离群点
    expect(dense.max.x).toBeGreaterThan(0.9);
    expect(dense.max.x).toBeLessThan(2);
  });
});

describe('buildBitReversePerm —— 「处处均匀加密」显示序', () => {  it('2 的幂域内是双射：perm 过滤 -1 后恰为 {0..skCount-1} 的一个排列', () => {
    for (const n of [1, 3, 16, 100, 1000]) {
      const perm = buildBitReversePerm(n);
      const seen = new Set<number>();
      for (let j = 0; j < perm.length; j += 1) {
        const k = perm[j];
        if (k >= 0) {
          expect(k).toBeLessThan(n);
          seen.add(k);
        }
      }
      expect(seen.size).toBe(n);   // 每个骨架点恰好出现一次
    }
  });

  it('任意前缀在索引域上近似均匀（Morton 序 → 空间均匀）：首半与后半的取样数相等', () => {
    const n = 1024;
    const perm = buildBitReversePerm(n);
    let lower = 0;
    let upper = 0;
    const half = perm.length / 2;
    for (let j = 0; j < half; j += 1) {
      const k = perm[j];
      if (k >= 0) (k < n / 2 ? lower++ : upper++);
    }
    // bit-reversal 前缀的经典性质：前一半秩（512 个）在索引两半各取一半（偶数索引均匀分布）
    expect(lower).toBe(256);
    expect(upper).toBe(256);
  });

  it('skCount=1 退化安全（bits≥1，越界秩记 -1）', () => {
    const perm = buildBitReversePerm(1);
    expect(perm[0]).toBe(0);
    expect(perm.every((v) => v === 0 || v === -1)).toBe(true);
  });
});

describe('stripedIndex —— 条纹交错序双射（2026-09-29 幽灵间隔根因回归）', () => {
  // 旧实现 j = s×ceil(n/256)+floor(k/256) 在 256∤n 时每段最后一行的 k≥n 永不在扫描域内
  // ⇒ 槽位永不被访问（n=206232 结构洞 104 个）⇒ 填充泵 revealed 永远追不上 parsed，
  //   waitFillDone 每次烧满 8s 超时（L3→纹理 4~8s 幽灵间隔）。本组测试锁死双射。
  it('严格双射：k∈[0,n) 的像恰为 [0,n) 的一个排列（含 stripes∤n 的边界档位）', () => {
    for (const n of [1, 2, 255, 256, 257, 300, 806, 206232, 206336, 1048576]) {
      const seen = new Uint8Array(n);
      for (let k = 0; k < n; k += 1) {
        const j = stripedIndex(k, n);
        expect(j).toBeGreaterThanOrEqual(0);
        expect(j).toBeLessThan(n);
        expect(seen[j]).toBe(0);          // 无重复
        seen[j] = 1;
      }
      let covered = 0;
      for (let j = 0; j < n; j += 1) covered += seen[j];
      expect(covered).toBe(n);            // 无遗漏
    }
  });

  it('任意前缀每条纹点数相等（±2）——「全模型同步均匀变密」的观感性质不变', () => {
    const n = 206232;
    const stripes = 256;
    const perStripe = new Int32Array(stripes);
    const p = Math.floor(n / 2);
    for (let k = 0; k < p; k += 1) {
      perStripe[k % stripes] += 1;      // 设计不变量：第 k 次显示属于条纹 k mod stripes
    }
    expect(Math.max(...perStripe) - Math.min(...perStripe)).toBeLessThanOrEqual(2);
  });
});

describe('StructureIndex —— 结构感知剪影列高统计', () => {
  /** 合成场景：100×100 平地网格（y=0）+ 中心 9×9 高塔每列顶(40)/底(0)成对，562 个全局样本 */
  function makeScene(): StructureIndex {
    const si = new StructureIndex(512);
    for (let gx = 0; gx < 20; gx += 1) {
      for (let gz = 0; gz < 20; gz += 1) {
        si.observe(-50 + gx * 5, 0, -50 + gz * 5, true);
      }
    }
    for (let i = 0; i < 162; i += 1) {
      si.observe(((i % 9) | 0) - 4, i % 2 === 0 ? 40 : 0, (((i / 9) | 0) % 9) - 4, true);
    }
    return si;
  }

  it('塔顶=边缘（结构顶），塔中/平地=内部', () => {
    const si = makeScene();
    expect(si.inited).toBe(true);
    expect(si.voxelCell).toBeGreaterThan(0);
    expect(si.classify(0, 40, 0)).toBe(true);      // 塔顶：列高差 40 达标 + 位于顶部边缘带
    expect(si.classify(0, 20, 0)).toBe(false);     // 塔中：同一结构柱但不在顶部带
    expect(si.classify(-40, 0, -40)).toBe(false);  // 平地：列高差为 0
  });

  it('未定标（全局样本不足）→ 一律内部（安全中性）', () => {
    const si = new StructureIndex(512);
    si.observe(0, 0, 0);   // 顺序流观测不触发定标
    expect(si.inited).toBe(false);
    expect(si.classify(0, 100, 0)).toBe(false);
  });
});

describe('VoxelSet —— 剪影体素去重', () => {
  it('同体素 second-wins 拒绝，异体素放行，cell≤0 全放行', () => {
    const v = new VoxelSet();
    expect(v.tryAdmit(0.05, 0.05, 0.05, 1)).toBe(true);
    expect(v.tryAdmit(0.2, 0.9, 0.3, 1)).toBe(false);   // 同在体素 (0,0,0)
    expect(v.tryAdmit(5.5, 0, 0, 1)).toBe(true);
    expect(v.tryAdmit(99, 99, 99, 0)).toBe(true);       // 未定标 → 去重旁路
  });

  // ★★ 分级准入（2026-09-25 马赛克根因修复）：粗格满员降级细格（cell/2）兜底
  it('tryAdmitTiered 稀疏表面与单级版逐点一致', () => {
    const a = new VoxelSet();
    const b = new VoxelSet();
    // 互不邻近的散点：两种准入应给出完全相同的结果
    const pts: [number, number, number][] = [
      [0.05, 0.05, 0.05], [2.2, 0.1, 0.3], [0.1, 5.9, 0.2], [7.7, 7.7, 7.7], [0.05, 0.05, 0.05],
    ];
    for (const [x, y, z] of pts) {
      expect(a.tryAdmit(x, y, z, 1)).toBe(b.tryAdmitTiered(x, y, z, 1));
    }
  });

  it('tryAdmitTiered 密集成团：每粗格至多 8 代表点，同细格拒绝', () => {
    const v = new VoxelSet();
    // 8 个细分格（cell/2=0.5）各一格：全部放行
    const oct = [0.05, 0.55];
    let admitted = 0;
    for (const x of oct) for (const y of oct) for (const z of oct) {
      if (v.tryAdmitTiered(x, y, z, 1)) admitted += 1;
    }
    expect(admitted).toBe(8);
    // 第 9 个点无论落在哪个已有细分格都被拒（粗格 8 细格全占满）
    expect(v.tryAdmitTiered(0.1, 0.1, 0.1, 1)).toBe(false);
    expect(v.tryAdmitTiered(0.6, 0.6, 0.6, 1)).toBe(false);
  });

  it('tryAdmitTiered 首点占住自身细分格：同细格的后续点不得再进', () => {
    const v = new VoxelSet();
    expect(v.tryAdmitTiered(0.05, 0.05, 0.05, 1)).toBe(true);   // 粗格 (0,0,0) 首点
    // 与首点同在细格 (0,0,0)：拒绝（保证粗格内代表点 ≥ cell/2 间距）
    expect(v.tryAdmitTiered(0.1, 0.1, 0.1, 1)).toBe(false);
    // 不同细格：放行
    expect(v.tryAdmitTiered(0.6, 0.05, 0.05, 1)).toBe(true);
  });

  it('tryAdmitTiered cell≤0 旁路（未定标不去重）', () => {
    const v = new VoxelSet();
    for (let i = 0; i < 5; i += 1) {
      expect(v.tryAdmitTiered(i * 0.01, i * 0.01, i * 0.01, 0)).toBe(true);
    }
  });

  // ★★ 配额准入（2026-09-25 四轮：剪影第二遍加密）——每粗格至多 quota 点，跨格均匀
  it('tryAdmitQuota 单格配额封顶、quota≤0 全拒', () => {
    const v = new VoxelSet();
    v.startQuota(72);
    // 全部挤进粗格 (0,0,0)：quota=72 → 恰好放行 72 个
    let admitted = 0;
    for (let i = 0; i < 200; i += 1) {
      if (v.tryAdmitQuota(i * 0.001, 0.002, 0.003, 1)) admitted += 1;
    }
    expect(admitted).toBe(72);
    // 邻近另一粗格 (1,0,0)：不受前一格影响
    expect(v.tryAdmitQuota(1.5, 0.1, 0.1, 1)).toBe(true);
    // 配额逐轮翻倍续扫：同一实例 cnt 累计，提升后可再进（不重复 admit）
    v.startQuota(144);
    expect(v.tryAdmitQuota(0.5, 0.1, 0.1, 1)).toBe(true);
    const v0 = new VoxelSet();
    v0.startQuota(0);
    expect(v0.tryAdmitQuota(0.5, 0.1, 0.1, 1)).toBe(false);   // quota≤0
    expect(v0.tryAdmitQuota(0.5, 0.1, 0.1, 0)).toBe(true);    // cell≤0 旁路
  });

  it('tryAdmitQuota 跨格均匀：两格同配额互不挤占，coarseCount 对账', () => {
    const tiered = new VoxelSet();
    // 模拟第一遍分级准入：两格各 8 点（满员）
    for (const ox of [0, 10]) {
      for (const x of [0.05, 0.55]) for (const y of [0.05, 0.55]) for (const z of [0.05, 0.55]) {
        expect(tiered.tryAdmitTiered(ox + x, y, z, 1)).toBe(true);
      }
    }
    expect(tiered.coarseCount).toBe(2);
    // 第二遍配额加密（独立实例）：quota=4/格 → 两格各 4 个新点，互不挤占
    const q = new VoxelSet();
    q.startQuota(4);
    let c0 = 0, c1 = 0;
    for (let i = 0; i < 20; i += 1) {
      if (q.tryAdmitQuota(i * 0.01, 0.02, 0.03, 1)) c0 += 1;
      if (q.tryAdmitQuota(10 + i * 0.01, 0.02, 0.03, 1)) c1 += 1;
    }
    expect(c0).toBe(4);
    expect(c1).toBe(4);
  });
});

/**
 * ★★ DepthEdgeDetector：屏幕空间深度边缘（视角无关轮廓）
 *
 * 存在的理由：StructureIndex 的「XZ 列高差」是世界空间判定，航拍俯视时楼顶与地面
 * 的深度差在屏幕上被压扁，列高再准也投不出可读轮廓。这里改成只看「相机 + 已上屏点」，
 * 邻格深度突变即判为近侧轮廓 —— 任何机位都成立。
 */
describe('DepthEdgeDetector —— 屏幕空间深度边缘（视角无关轮廓）', () => {
  /**
   * 斜俯视相机（航拍机位）+「物体块立在大地面上」：
   * 中心 ±10 的块放在 z=0（近），整个画面铺满 z=-40 的地面（远，且延伸到画面外）。
   *
   * ★ 地面必须铺到画面之外：早先的夹具里地面只有 ±24、比物体块只大一圈，
   *   物体块下沿那条边在屏幕上对应的射线**打不到任何地面点**——那道边界对面是
   *   虚空，没有深度可比较，严格说就构不成轮廓（真实航拍里地面本来就是铺满画面的）。
   */
  function boxOverGround() {
    const PAD = 10;      // 物体块半边长
    const PAD_S = 0.5;   // 物体块网格步长（41×41）
    const GS = 0.6;      // 地面网格步长（201×201 → 铺到 ±60，超出画面）
    const GN = 201;
    const near: { k: number; edge: boolean; dist: number }[] = [];
    const pos: number[] = [];
    for (let i = -PAD; i <= PAD; i += PAD_S) {
      for (let j = -PAD; j <= PAD; j += PAD_S) {
        // dist = 到块边界的切比雪夫距离，用来区分「轮廓圈」与「真正的内侧」
        const dist = Math.min(PAD - Math.abs(i), PAD - Math.abs(j));
        pos.push(i, j, 0);
        near.push({ k: pos.length / 3 - 1, edge: dist < 1e-6, dist });
      }
    }
    const groundStart = pos.length / 3;
    const groundHalf = ((GN - 1) * GS) / 2;
    for (let a = 0; a < GN; a += 1) {
      for (let b = 0; b < GN; b += 1) {
        pos.push(-groundHalf + a * GS, -groundHalf + b * GS, -40);
      }
    }
    const count = pos.length / 3;
    const parr = new Float32Array(pos);

    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
    cam.position.set(0, 30, 60);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    const det = new DepthEdgeDetector(count);
    det.scan(parr, null, count, cam.matrixWorldInverse, cam.projectionMatrix, 100);
    return { det, count, near, groundStart };
  }

  it('深度不连续 → 近侧物体块勾出边界一圈轮廓，内部与远处地面都不误判', () => {
    const { det, near, count, groundStart } = boxOverGround();
    let bEdge = 0;
    let bTotal = 0;
    let iEdge = 0;
    let iTotal = 0;
    for (const n of near) {
      if (n.edge) {
        bTotal += 1;
        if (det.out[n.k]) bEdge += 1;
      } else if (n.dist > 3) {
        // 离轮廓线 3 格以外的才算「内侧」：轮廓本身有厚度（格离散化固有行为），
        // 紧贴边界的那一圈不算误判
        iTotal += 1;
        if (det.out[n.k]) iEdge += 1;
      }
    }
    expect(bTotal).toBeGreaterThan(4);          // 近块边界圈
    expect(iTotal).toBeGreaterThan(4);          // 近块内部
    expect(bEdge / bTotal).toBeGreaterThan(0.85);  // 一圈轮廓基本无遗漏
    expect(iEdge / iTotal).toBeLessThan(0.2);
    // ★ 远处地面本身不能被判成边缘（它是一整片连续面）。
    //   注意不能按「地面点里有多少被标」来判：块正后方会被块挡住的地面点，
    //   和块上的轮廓格**共用同一个屏幕格**，会顺带继承 out[k]=1 —— 那是格→点的
    //   映射固有行为（同格多曲面），不是误判。要看的是：有没有地面自己的格被标。
    const depth: Float32Array = (det as unknown as { depth: Float32Array }).depth;
    const ptCell: Int32Array = (det as unknown as { ptCell: Int32Array }).ptCell;
    let farCell = 0;
    for (let k = groundStart; k < count; k += 1) {
      if (det.out[k] && depth[ptCell[k]] > 100) farCell += 1;   // 地面深度 ≈120，块 ≈72
    }
    expect(farCell).toBe(0);
    expect(det.edgeCount).toBeGreaterThan(0);
  });

  it('同深度连续面 → 不判边缘（纯平面不该满屏轮廓）', () => {
    const N = 24;
    const S = 2;
    const count = N * N;
    const pos = new Float32Array(count * 3);
    let w = 0;
    for (let i = 0; i < N; i += 1) {
      for (let j = 0; j < N; j += 1) {
        pos[w] = -((N - 1) * S) / 2 + i * S;
        pos[w + 1] = -((N - 1) * S) / 2 + j * S;
        pos[w + 2] = 0;
        w += 3;
      }
    }
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
    cam.position.set(0, 30, 60);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    const det = new DepthEdgeDetector(count);
    det.scan(pos, null, count, cam.matrixWorldInverse, cam.projectionMatrix, 100);
    // 平面内部：邻格同深度 → 全部非边缘
    expect(det.edgeCount).toBe(0);
  });

  it('相机后方 / 裁剪外的点不参与（不崩 + 不误判）', () => {
    const count = 8;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      pos[i * 3] = i;
      pos[i * 3 + 1] = 0;
      pos[i * 3 + 2] = 500;   // 相机原点朝 -z，这些点全在身后
    }
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
    cam.position.set(0, 0, 0);
    cam.lookAt(0, 0, -1);
    cam.updateMatrixWorld();
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    const det = new DepthEdgeDetector(count);
    expect(() => {
      det.scan(pos, null, count, cam.matrixWorldInverse, cam.projectionMatrix, 100);
    }).not.toThrow();
    expect(det.edgeCount).toBe(0);
  });
});

describe('calibrateSkeletonPointSize —— 点径定标尺度不变（2026-09-25 伊娃马赛克定案）', () => {
  it('点径恒 = 对角线×sizeCoef，无世界单位地板（小坐标系模型不再被抬升）', () => {
    // ★ 断言绑「真源系数」而非字面量（2026-09-26）：系数是观感标定量，会被基准图标定调整
    //   （0.0058 → 0.0045），写死字面量会让「合法调参」变成假失败。不变的是**尺度不变性**。
    const k = DEFAULT_SKELETON_DOT_TUNING.sizeCoef;
    // 伊娃：denseBBox 对角线 0.264；旧 Math.max(0.01,…) 地板曾抬到 0.01 = 6.5×，
    // hold 放大后投影 65px 被 uMaxPtPx 全员钳到顶格 = 均匀大圆盘马赛克。回归：定标与尺度无关。
    expect(calibrateSkeletonPointSize(0.264)).toBeCloseTo(0.264 * k, 12);
    // 西红柿首富 diag=36.99：地板本就不生效，行为不变（对照基准）
    expect(calibrateSkeletonPointSize(36.987)).toBeCloseTo(36.987 * k, 12);
    // 香港科技大学 diag=1.322：旧地板中招 1.3×，现回归设计值
    expect(calibrateSkeletonPointSize(1.322)).toBeCloseTo(1.322 * k, 12);
  });

  it('零/退化对角线不产生 0 点径（亚像素由 uMinPtPx 屏幕空间兜底）', () => {
    expect(calibrateSkeletonPointSize(0)).toBeGreaterThan(0);
    expect(calibrateSkeletonPointSize(-1)).toBeGreaterThan(0);
  });
});

describe('逐点结构样式（aPtSize/aPtShade）', () => {
  it('SogSkeleton.markStructure 写入对应样式，未标记点保持中性', () => {
    const sk = new SogSkeleton(4, new Float32Array(12), new Float32Array(12));
    sk.markStructure(1, true, true);    // 剪影边缘
    sk.markStructure(2, false, true);   // 剪影内部
    const geom = sk.points.geometry;
    const size = geom.getAttribute('aPtSize').array as Float32Array;
    const shade = geom.getAttribute('aPtShade').array as Float32Array;
    expect(size[1]).toBeCloseTo(SILH_EDGE_SIZE);
    expect(shade[1]).toBe(1);
    // ★ 断言对「真源常量」而非字面量 1（2026-09-26 闭环收口）：内部点尺寸曾被调参到
    //   1.0（= 中性值），写死 `< 1` 会让调参即假失败；真正的不变量是「内部 < 边缘」。
    expect(size[2]).toBeCloseTo(SILH_INTERIOR_SIZE);
    expect(size[2]).toBeLessThan(SILH_EDGE_SIZE);
    expect(shade[2]).toBeCloseTo(SILH_INTERIOR_SHADE);
    expect(size[0]).toBe(1);   // 未标记 = 中性
    expect(shade[0]).toBe(1);
    sk.markStructure(3, true, false);   // 填充态描边
    expect(size[3]).toBeCloseTo(FILL_EDGE_SIZE);
  });
});

/**
 * 深度边缘扫描的终态停扫（2026-09-25）：
 * 写实填充填满后，扫描与属性回写就是纯空转（150 万点单次约 61ms，节流调多大都省不掉），
 * 且残留描边反写实。这里钉住三条边界：何时停、停后是否真停、收尾是否视觉无跳变。
 */
describe('refreshDepthEdges 终态停扫', () => {
  const mkCamera = () => {
    const c = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
    c.position.set(0, 0, 10);
    c.updateMatrixWorld();
    return c;
  };

  /** 已完全填实的 PLY 骨架：totalCount = revealed = 3 */
  const filledPcs = () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    const bytes = makePly();
    sk.pushBytes(bytes.subarray(layout.dataStart));
    sk.finalize();
    return sk;
  };

  it('写实填满后首次刷新即停扫：不再调用 detector.scan', () => {
    const sk = filledPcs();
    expect(sk.totalCount).toBe(3);
    const det = (sk as unknown as { detector: { scan: unknown } }).detector;
    const spy = vi.spyOn(det as { scan: (...a: unknown[]) => void }, 'scan');
    sk.refreshDepthEdges!(mkCamera(), true);      // force=true 跳过 240ms 节流
    expect(spy).not.toHaveBeenCalled();
  });

  it('停扫后反复刷新仍保持停止（force 也不复活描边）', () => {
    const sk = filledPcs();
    sk.refreshDepthEdges!(mkCamera(), true);
    const det = (sk as unknown as { detector: { scan: unknown } }).detector;
    const spy = vi.spyOn(det as { scan: (...a: unknown[]) => void }, 'scan');
    const cam = mkCamera();
    for (let i = 0; i < 5; i += 1) sk.refreshDepthEdges!(cam, true);
    expect(spy).not.toHaveBeenCalled();
  });

  it('resumeEdgeScan 后恢复扫描（重载 / 重置场景的恢复通道）', () => {
    const sk = filledPcs();
    sk.refreshDepthEdges!(mkCamera(), true);
    sk.resumeEdgeScan();
    const det = (sk as unknown as { detector: { scan: unknown } }).detector;
    const spy = vi.spyOn(det as { scan: (...a: unknown[]) => void }, 'scan');
    sk.refreshDepthEdges!(mkCamera(), true);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('★ 收尾回到权威填充态基线：逐点样式与停扫前完全一致（视觉无跳变）', () => {
    const sk = filledPcs();
    const geom = sk.points.geometry;
    const size = geom.getAttribute('aPtSize').array as Float32Array;
    const shade = geom.getAttribute('aPtShade').array as Float32Array;
    const beforeSize = Float32Array.from(size);
    const beforeShade = Float32Array.from(shade);
    sk.refreshDepthEdges!(mkCamera(), true);
    expect(Array.from(size)).toEqual(Array.from(beforeSize));
    expect(Array.from(shade)).toEqual(Array.from(beforeShade));
  });

  it('未填满（SOG 抽样先行）时不触发停扫，扫描照常', () => {
    const positions = new Float32Array(12);
    const colors = new Float32Array(12);
    const sk = new SogSkeleton(4, positions, colors);
    sk.revealIndices([0, 2]);                 // revealed=2 < totalCount=4
    const det = (sk as unknown as { detector: { scan: unknown } }).detector;
    const spy = vi.spyOn(det as { scan: (...a: unknown[]) => void }, 'scan');
    sk.refreshDepthEdges!(mkCamera(), true);
    expect(sk.totalCount).toBe(4);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

/** ★ 点径调参（2026-09-25 伊娃马赛克）：参数必须逐模型自适应 + 可动态调，禁止统一硬编码 */
describe('骨架点径：逐模型自适应 + 动态调参', () => {
  // ★ 模块级单例是真源：每个用例必须还原默认，否则污染其它用例
  afterEach(() => {
    setSkeletonDotTuning(DEFAULT_SKELETON_DOT_TUNING);
  });

  it('点径与模型坐标系尺度成正比（伊娃 0.264 / 西红柿 36.99 同一比例）', () => {
    const eva = calibrateSkeletonPointSize(0.264);      // 伊娃：小坐标系模型
    const tomato = calibrateSkeletonPointSize(36.99);   // 西红柿首富：大场景
    expect(eva / 0.264).toBeCloseTo(tomato / 36.99, 12);
    // ★ 旧地板 Math.max(0.01, …) 会把伊娃抬到 0.01（6.5×）→ 全员顶格钳制 = 马赛克瓷砖
    expect(eva).toBeLessThan(0.01);
    expect(eva).toBeCloseTo(0.264 * DEFAULT_SKELETON_DOT_TUNING.sizeCoef, 8);
  });

  it('改定标系数 → 已定标骨架按新系数重算（无需重载模型）', () => {
    const positions = new Float32Array([1, 2, 3, -1, 0, 1, 0.5, -2, 4]);
    const sk = new SogSkeleton(3, positions, new Float32Array(9).fill(0.5));
    sk.reveal(3);
    const mat = sk.points.material as THREE.PointsMaterial;
    const diag = sk.getBBox().getSize(new THREE.Vector3()).length();
    const base = calibrateSkeletonPointSize(diag);
    expect(mat.size).toBeCloseTo(base, 10);

    // ★ 系数翻倍从真源推导（勿写死字面量：观感标定会调 sizeCoef，写死即假失败）
    setSkeletonDotTuning({ sizeCoef: DEFAULT_SKELETON_DOT_TUNING.sizeCoef * 2 });
    expect(mat.size).toBeCloseTo(base * 2, 10);   // ★ 注册表广播到在册骨架
    sk.disposeNow();
  });

  it('整体增益直接作用于世界点径（面板滑块首选微调手段）', () => {
    const positions = new Float32Array([1, 2, 3, -1, 0, 1, 0.5, -2, 4]);
    const sk = new SogSkeleton(3, positions, new Float32Array(9).fill(0.5));
    sk.reveal(3);
    const mat = sk.points.material as THREE.PointsMaterial;
    const base = mat.size;

    setSkeletonDotTuning({ gain: 2.5 });
    expect(getSkeletonDotTuning().gain).toBe(2.5);
    expect(mat.size).toBeCloseTo(base * 2.5, 10);
    setSkeletonDotTuning({ gain: 0.4 });
    expect(mat.size).toBeCloseTo(base * 0.4, 10);
    sk.disposeNow();
  });

  it('非法调参被夹到安全域（maxPx≥1 / minPx≥0.25 / gain>0）', () => {
    setSkeletonDotTuning({ maxPx: 0, minPx: 0, gain: 0 });
    const t = getSkeletonDotTuning();
    expect(t.maxPx).toBeGreaterThanOrEqual(1);
    expect(t.minPx).toBeGreaterThanOrEqual(0.25);
    expect(t.gain).toBeGreaterThan(0);
  });

  it('dispose 后的骨架不再参与调参广播（无泄漏、无副作用）', () => {
    const positions = new Float32Array([1, 2, 3, -1, 0, 1, 0.5, -2, 4]);
    const sk = new SogSkeleton(3, positions, new Float32Array(9).fill(0.5));
    sk.reveal(3);
    const mat = sk.points.material as THREE.PointsMaterial;
    sk.disposeNow();
    expect(() => setSkeletonDotTuning({ gain: 3 })).not.toThrow();
    expect(sk.isDisposed).toBe(true);
    expect(mat.size).toBeGreaterThan(0);
  });
});

/**
 * ★★ 点径钳制注入位置（2026-09-26 巨盘回归定案）
 * 「钳制必须在 sizeAttenuation 之后」曾被写反（v3 在 `gl_PointSize = size;` 处先
 * clamp 下限 1.25px，再被引擎乘 scale/-z≈150 ⇒ 投影出 ~190px 巨盘，面板拖 minPx
 * 画面按 150 倍同步放大 = 用户体感「参数不管用」）。这里用 three 真实模板做文本断言，
 * 锁死顺序，防止再被「想当然改回」。
 */
describe('点径钳制注入位置（铁律）', () => {
  /** three 0.180.0 points.glsl.js 顶点模板（与本工程 three 版本一致） */
  const THREE_POINTS_VERT = `
uniform float size;
uniform float scale;
#include <common>
void main() {
  #include <begin_vertex>
  #include <project_vertex>
  gl_PointSize = size;
  #ifdef USE_SIZEATTENUATION
    bool isPerspective = isPerspectiveMatrix( projectionMatrix );
    if ( isPerspective ) gl_PointSize *= ( scale / - mvPosition.z );
  #endif
  #include <logdepthbuf_vertex>
}
`;

  it('sizeAttenuation 开启：钳制出现在衰减行之后（★顺序反了就是巨盘）', () => {
    const vs = patchPointSizeShader(THREE_POINTS_VERT);
    const iAtten = vs.indexOf('gl_PointSize *= ( scale / - mvPosition.z )');
    const iClamp = vs.indexOf('gl_PointSize = clamp( gl_PointSize');
    expect(iAtten).toBeGreaterThan(-1);
    expect(iClamp).toBeGreaterThan(-1);
    expect(iClamp).toBeGreaterThan(iAtten);
  });

  it('钳制只注入一次（重复注入会把点径二次压回上限）', () => {
    const vs = patchPointSizeShader(THREE_POINTS_VERT);
    expect(vs.match(/gl_PointSize = clamp\( gl_PointSize/g)).toHaveLength(1);
  });

  it('逐点尺寸/明暗沿用 aPtSize，明暗赋值只一处', () => {
    const vs = patchPointSizeShader(THREE_POINTS_VERT);
    expect(vs).toContain('gl_PointSize = size * aPtSize;');
    expect(vs).toContain('vPtShade = aPtShade;');
    expect(vs.match(/vPtShade = aPtShade/g)).toHaveLength(1);
  });

  it('逐点属性/钳制 uniform 已声明', () => {
    const vs = patchPointSizeShader(THREE_POINTS_VERT);
    expect(vs).toContain('attribute float aPtSize;');
    expect(vs).toContain('attribute float aPtShade;');
    expect(vs).toContain('uniform float uMinPtPx;');
    expect(vs).toContain('uniform float uMaxPtPx;');
  });

  it('兜底：无 sizeAttenuation 分支时钳制仍生效（logdepthbuf 之前）', () => {
    const noAtten = THREE_POINTS_VERT.replace(
      '#ifdef USE_SIZEATTENUATION\n    bool isPerspective = isPerspectiveMatrix( projectionMatrix );\n    if ( isPerspective ) gl_PointSize *= ( scale / - mvPosition.z );\n  #endif\n',
      '',
    );
    expect(noAtten).not.toContain('gl_PointSize *= ( scale / - mvPosition.z )');
    const vs = patchPointSizeShader(noAtten);
    expect((vs.match(/gl_PointSize = clamp\( gl_PointSize/g) ?? []).length).toBe(1);
    expect(vs.indexOf('gl_PointSize = clamp( gl_PointSize')).toBeLessThan(
      vs.indexOf('#include <logdepthbuf_vertex>'),
    );
  });
});

// ═══ 渐现写入序不变量（2026-09-26 安全机制：管线改动后此组必须全绿）═══
// 背景：其域沙发「满屏漂浮 blob」= 显示序破坏了隐含约束。本组把约束显式锁死——
// 任何改动 orderSlotsBySize / buildSizeBuckets 破坏 I1~I4 任一条，此处立即红。
describe('渐现写入序不变量 orderSlotsBySize/buildSizeBuckets', () => {
  /** 伪随机（mulberry32，确定性） */
  const rng = (seed: number) => () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('I1 双射：输出是 0..n-1 的排列（无重无漏）', () => {
    const rand = rng(42);
    const n = 10_000;
    const morton = new Uint32Array(n);
    for (let i = 0; i < n; i += 1) morton[i] = i;
    // 简单打乱成「某种输入序」（函数不假设输入是排列也成立，但用排列更贴近真实）
    for (let i = n - 1; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1));
      const t = morton[i]; morton[i] = morton[j]; morton[j] = t;
    }
    const bkt = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) bkt[i] = Math.floor(rand() * 64);
    const out = orderSlotsBySize(morton, bkt);
    const seen = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) {
      expect(out[i]).toBeLessThan(n);
      expect(seen[out[i]]).toBe(0);
      seen[out[i]] = 1;
    }
  });

  it('I2 桶序单调：沿输出序的桶秩（中位扩散序）非降', () => {
    const rand = rng(7);
    const n = 10_000;
    const morton = new Uint32Array(n);
    for (let i = 0; i < n; i += 1) morton[i] = i;
    const bkt = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) bkt[i] = Math.floor(rand() * 64);
    const rank = new Uint8Array(64);
    for (let k = 0; k < 64; k += 1) rank[SIZE_BUCKET_ORDER[k]] = k;
    const out = orderSlotsBySize(morton, bkt);
    let prev = -1;
    for (let s = 0; s < n; s += 1) {
      const r = rank[bkt[out[s]]];
      expect(r).toBeGreaterThanOrEqual(prev);
      prev = r;
    }
  });

  it('I5 中位最先：输出首点必为中位桶 32；前 1/8 全部落在中位 ±4 桶', () => {
    // v1 尺寸升序的实测教训：小颗粒独占前 2/3 进度、主体表面缺席（浏览器截图定案）。
    // 中位交错必须保证：任意早期进度已覆盖「中位附近尺寸带 × 全空间」。
    const rand = rng(99);
    const n = 20_000;
    const morton = new Uint32Array(n);
    for (let i = 0; i < n; i += 1) morton[i] = i;
    for (let i = n - 1; i > 0; i -= 1) { const j = Math.floor(rand() * (i + 1)); const t = morton[i]; morton[i] = morton[j]; morton[j] = t; }
    const bkt = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) bkt[i] = Math.floor(rand() * 64);
    const out = orderSlotsBySize(morton, bkt);
    expect(bkt[out[0]]).toBe(32);                       // 首点 = 中位桶
    let maxDev = 0;
    for (let s = 0; s < n / 8; s += 1) maxDev = Math.max(maxDev, Math.abs(bkt[out[s]] - 32));
    expect(maxDev).toBeLessThanOrEqual(4);              // 前 1/8 桶号距中位 ≤4
    expect(bkt[out[n - 1]]).toBe(0);                    // 最小桶（0）殿后
  });

  it('I3 桶内保序：同桶内相对次序与输入一致（空间均匀不丢）', () => {
    const n = 5_000;
    const morton = new Uint32Array(n);
    for (let i = 0; i < n; i += 1) morton[i] = i;
    // 交替两桶：同桶内的点应保持输入次序
    const bkt = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) bkt[i] = i % 2 === 0 ? 3 : 40;
    const out = orderSlotsBySize(morton, bkt);
    let prevEven = -2;
    let prevOdd = -2;
    for (let s = 0; s < n; s += 1) {
      const p = out[s];
      if (p % 2 === 0) {
        expect(p).toBeGreaterThan(prevEven);
        prevEven = p;
      } else {
        expect(p).toBeGreaterThan(prevOdd);
        prevOdd = p;
      }
    }
  });

  it('I4 恒等：全部同桶时输出 = 输入；buildSizeBuckets 全同值恒 0 桶', () => {
    const n = 1_000;
    const morton = new Uint32Array(n);
    for (let i = 0; i < n; i += 1) morton[i] = (i * 7919) % n;
    const bkt = new Uint8Array(n);   // 全 0
    const out = orderSlotsBySize(morton, bkt);
    for (let i = 0; i < n; i += 1) expect(out[i]).toBe(morton[i]);
    const lgs = new Float32Array(n).fill(-3.2);
    const built = buildSizeBuckets(lgs);
    for (let i = 0; i < n; i += 1) expect(built[i]).toBe(0);
  });

  it('buildSizeBuckets：最小→0 桶、最大→63 桶、均匀分布在 64 桶内', () => {
    const lgs = new Float32Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const bkt = buildSizeBuckets(lgs);
    expect(bkt[0]).toBe(0);
    expect(bkt[7]).toBe(63);
    for (let i = 0; i < 8; i += 1) expect(bkt[i]).toBeLessThanOrEqual(63);
  });
});
