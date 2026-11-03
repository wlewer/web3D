/**
 * VRLab · 帧时间分解探针（Stage 0 交付物，方案 §P0）
 * ---------------------------------------------------------------------------
 * 目标：把"帧时间去哪了"变成数字，而不是靠猜。观测点与方案 §P0 的六段一一对应：
 *   frame   —— rAF 间隔（p50 / p90 / p99）
 *   update  —— SparkRenderer.update 总耗时（LoD 遍历 + 投影/accumulate + 排序调度）
 *   gen     —— 投影/accumulate 段（≈ update − lod，派生值，明确标注为估算）
 *   read    —— GPU 深度回读（readbackDepth）
 *   sort    —— Worker 排序（sortWorker.call('sortSplats32'|'sortSplats16')）
 *   lod     —— LoD 树遍历（driveLod）
 *   fetch   —— 分页拉取（pager 队列长度 + 常驻页数）
 *   tiles   —— 实例级剔除结果（kept/total）
 *
 * ★ 只做只读包裹，不改任何 Spark 语义；restore() 可完全还原。
 * ★ 探针允许脏（private 字段要 as unknown as 强转），但**不得进入产品链路**。
 */

export interface VrFrameSample {
  /** 相对探针安装时刻的 ms */
  t: number;
  /** 本帧 rAF 间隔 ms */
  frame: number;
  /** 最近一次 SparkRenderer.update 总耗时 ms */
  update: number;
  /** 最近一次深度回读 ms（本帧未发生则沿用上次值） */
  read: number;
  /** 最近一次 Worker 排序 ms */
  sort: number;
  /** 最近一次完整 driveSort ms */
  sortAll: number;
  /** 最近一次 driveLod ms */
  lod: number;
  /** 累计排序次数 */
  sorts: number;
  /** 本帧参与的高斯数 */
  activeSplats: number;
  /** 当前预算上限 */
  maxSplats: number;
  /** 分页：待取队列长度 */
  chunksQueued: number;
  /** 分页：常驻页数 */
  pagesResident: number;
  /** 实例剔除：保留 / 总数 */
  keptTiles: number;
  totalTiles: number;
}

export interface VrSummary {
  version: string;
  sampleCount: number;
  durationMs: number;
  /** rAF 间隔分位（ms） */
  frame: { p50: number; p90: number; p99: number; fps: number };
  /** SparkRenderer.update 总耗时分位 */
  update: { p50: number; p90: number };
  /** 投影/accumulate 估算（update − lod，可能为负 ⇒ 置 0，属派生值非实测） */
  gen: { p50: number; estimated: true };
  read: { p50: number; p90: number };
  sort: { p50: number; p90: number };
  sortAll: { p50: number; p90: number };
  lod: { p50: number };
  /** 排序频率（次/秒，按采样窗口换算） */
  sortsPerSec: number;
  /** 排序带宽估算（MB/s）= activeSplats × 8B × 次数/s（回读4B + 回传4B） */
  sortBandwidthMBps: number;
  activeSplats: { last: number; max: number };
  maxSplats: number;
  chunksQueued: number;
  pagesResident: number;
  keptTiles: number;
  totalTiles: number;
  enableLod: boolean;
}

interface SparkInternals {
  driveSort?: () => Promise<void>;
  readbackDepth?: (args: unknown) => Promise<unknown>;
  driveLod?: (args: unknown) => void;
  update?: (args: unknown) => Promise<void>;
  /** ★ 真正每帧被 onBeforeRender 调用的才是它（`update()` 只是手动入口） */
  updateInternal?: (args: unknown) => Promise<void>;
  sortWorker?: { call: (name: string, args: unknown, opts?: unknown) => Promise<unknown> } | null;
  pager?: { fetchPriority?: unknown[]; pageToSplatsChunk?: unknown[] } | null;
  lastSortTime?: number;
  activeSplats?: number;
  maxSplats?: number;
  enableLod?: boolean;
}

export interface VrProbe {
  /** 每帧调用；返回当前帧样本 */
  tick(frameMs: number, tiles: { kept: number; total: number }): VrFrameSample;
  summary(): VrSummary;
  reset(): void;
  restore(): void;
  samples(): readonly VrFrameSample[];
}

export const VR_PROBE_VERSION = 'vrlab-probe/1.1';
const MAX_SAMPLES = 900; // ≈15s @60fps

/** 分位数（传入已排序数组；返回两位小数） */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return Math.round(sorted[i] * 100) / 100;
}

/**
 * 纯函数：样本 → 汇总（无 DOM / 无 performance 依赖，可在 Node 单测里锁死算法）。
 * ★ 抽成纯函数的原因：此前 summary 直接读全局 performance，无法单测；
 *   而"分位/频率/带宽"一旦算错，整套门禁数字都会骗人（方案 §6 的阴性对照纪律）。
 */
export function summarizeSamples(buf: readonly VrFrameSample[], enableLod = false): VrSummary {
  const tail = buf.slice(-300);
  const pick = (arr: number[]): number[] => arr.sort((a, b) => a - b);
  const frames = pick(tail.map((x) => x.frame));
  const updates = pick(tail.filter((x) => x.update > 0).map((x) => x.update));
  const lods = pick(tail.filter((x) => x.lod > 0).map((x) => x.lod));
  const reads = pick(tail.filter((x) => x.read > 0).map((x) => x.read));
  const sortsMs = pick(tail.filter((x) => x.sort > 0).map((x) => x.sort));
  const sortAllMs = pick(tail.filter((x) => x.sortAll > 0).map((x) => x.sortAll));

  const durationMs = buf.length > 1 ? buf[buf.length - 1].t - buf[0].t : 0;
  const sortDelta = buf.length > 1 ? buf[buf.length - 1].sorts - buf[0].sorts : 0;
  const sortsPerSec = durationMs > 0 ? Math.round((sortDelta / durationMs) * 1000 * 10) / 10 : 0;
  const last = buf[buf.length - 1];
  const activeNow = last?.activeSplats ?? 0;
  const activeMax = buf.reduce((m, x) => Math.max(m, x.activeSplats), 0);
  const p50Frame = percentile(frames, 0.5);
  const p50Update = percentile(updates, 0.5);
  const p50Lod = percentile(lods, 0.5);

  return {
    version: VR_PROBE_VERSION,
    sampleCount: buf.length,
    durationMs: Math.round(durationMs),
    frame: {
      p50: p50Frame,
      p90: percentile(frames, 0.9),
      p99: percentile(frames, 0.99),
      fps: p50Frame > 0 ? Math.round((1000 / p50Frame) * 10) / 10 : 0,
    },
    update: { p50: p50Update, p90: percentile(updates, 0.9) },
    gen: { p50: Math.max(0, Math.round((p50Update - p50Lod) * 100) / 100), estimated: true },
    read: { p50: percentile(reads, 0.5), p90: percentile(reads, 0.9) },
    sort: { p50: percentile(sortsMs, 0.5), p90: percentile(sortsMs, 0.9) },
    sortAll: { p50: percentile(sortAllMs, 0.5), p90: percentile(sortAllMs, 0.9) },
    lod: { p50: p50Lod },
    sortsPerSec,
    sortBandwidthMBps: Math.round(activeNow * 8 * sortsPerSec) / 1e6,
    activeSplats: { last: activeNow, max: activeMax },
    maxSplats: last?.maxSplats ?? 0,
    chunksQueued: last?.chunksQueued ?? 0,
    pagesResident: last?.pagesResident ?? 0,
    keptTiles: last?.keptTiles ?? 0,
    totalTiles: last?.totalTiles ?? 0,
    enableLod,
  };
}

export function installVrProbe(sparkUnknown: unknown): VrProbe {
  const s = sparkUnknown as SparkInternals;
  const t0 = performance.now();

  const buf: VrFrameSample[] = [];
  let update = 0;
  let read = 0;
  let sort = 0;
  let sortAll = 0;
  let lod = 0;
  let sorts = 0;
  let lastSortTime = s.lastSortTime ?? 0;
  let sortDepth = 0;
  let patchedWorker: SparkInternals['sortWorker'] | null = null;
  let restored = false;

  const origUpdate = typeof s.update === 'function' ? s.update.bind(s) : null;
  const origUpdateInternal = typeof s.updateInternal === 'function' ? s.updateInternal.bind(s) : null;
  const origDriveSort = typeof s.driveSort === 'function' ? s.driveSort.bind(s) : null;
  const origReadback = typeof s.readbackDepth === 'function' ? s.readbackDepth.bind(s) : null;
  const origDriveLod = typeof s.driveLod === 'function' ? s.driveLod.bind(s) : null;

  // ① 整帧 update：**必须包 updateInternal**——onBeforeRender 每帧调的是它，
  //    只包 `update()` 会得到恒为 0 的假数据（2026-10-30 e2e 实测踩过）。
  //    `update()` 再包一层；若它内部调 updateInternal，后完成的 update() 值会覆盖内层值，语义仍是"整帧总耗时"。
  if (origUpdateInternal) {
    s.updateInternal = async (args: unknown) => {
      const t = performance.now();
      try {
        return await origUpdateInternal(args);
      } finally {
        update = performance.now() - t;
      }
    };
  }
  if (origUpdate) {
    s.update = async (args: unknown) => {
      const t = performance.now();
      try {
        return await origUpdate(args);
      } finally {
        update = performance.now() - t;
      }
    };
  }

  // ② 深度回读
  if (origReadback) {
    s.readbackDepth = async (args: unknown) => {
      const t = performance.now();
      try {
        return await origReadback(args);
      } finally {
        read = performance.now() - t;
      }
    };
  }

  // ③ 整次排序（driveSort 会自递归：用 depth 保证只记最外层）
  if (origDriveSort) {
    s.driveSort = async () => {
      if (sortDepth++ > 0) {
        try {
          return await origDriveSort();
        } finally {
          sortDepth--;
        }
      }
      const t = performance.now();
      try {
        return await origDriveSort();
      } finally {
        sortAll = performance.now() - t;
        sortDepth--;
      }
    };
  }

  // ④ LoD 遍历
  if (origDriveLod) {
    s.driveLod = (args: unknown) => {
      const t = performance.now();
      try {
        return origDriveLod(args);
      } finally {
        lod = performance.now() - t;
      }
    };
  }

  /** ⑤ Worker 排序计时：sortWorker 是懒创建的，每帧探测一次即可 */
  const patchWorker = () => {
    const w = s.sortWorker;
    if (!w || w === patchedWorker || typeof w.call !== 'function') return;
    const origCall = w.call.bind(w);
    w.call = (name: string, args: unknown, opts?: unknown) => {
      const timed = name === 'sortSplats32' || name === 'sortSplats16';
      if (!timed) return origCall(name, args, opts);
      const t = performance.now();
      const p = origCall(name, args, opts);
      void p.finally(() => {
        sort = performance.now() - t;
      });
      return p;
    };
    patchedWorker = w;
  };

  const tick = (frameMs: number, tiles: { kept: number; total: number }): VrFrameSample => {
    patchWorker();
    const lt = s.lastSortTime ?? 0;
    if (lt !== lastSortTime) {
      lastSortTime = lt;
      sorts += 1;
    }
    const sample: VrFrameSample = {
      t: Math.round(performance.now() - t0),
      frame: Math.round(frameMs * 100) / 100,
      update: Math.round(update * 100) / 100,
      read: Math.round(read * 100) / 100,
      sort: Math.round(sort * 100) / 100,
      sortAll: Math.round(sortAll * 100) / 100,
      lod: Math.round(lod * 100) / 100,
      sorts,
      activeSplats: s.activeSplats ?? 0,
      maxSplats: s.maxSplats ?? 0,
      chunksQueued: s.pager?.fetchPriority?.length ?? 0,
      pagesResident: s.pager?.pageToSplatsChunk?.filter(Boolean).length ?? 0,
      keptTiles: tiles.kept,
      totalTiles: tiles.total,
    };
    buf.push(sample);
    if (buf.length > MAX_SAMPLES) buf.shift();
    return sample;
  };

  const summary = (): VrSummary => summarizeSamples(buf, !!s.enableLod);

  const reset = () => {
    buf.length = 0;
    update = read = sort = sortAll = lod = 0;
    sorts = 0;
  };

  const restore = () => {
    if (restored) return;
    restored = true;
    if (origUpdate) s.update = origUpdate;
    if (origUpdateInternal) s.updateInternal = origUpdateInternal;
    if (origReadback) s.readbackDepth = origReadback;
    if (origDriveSort) s.driveSort = origDriveSort;
    if (origDriveLod) s.driveLod = origDriveLod;
  };

  return { tick, summary, reset, restore, samples: () => buf };
}

/** 把探针挂到 window（验证脚本/控制台用；独立前缀，避免撞车项目已有的 __wb*） */
export function exposeVrProbe(probe: VrProbe, extra: Record<string, unknown> = {}): void {
  const w = window as unknown as Record<string, unknown>;
  w.__vrProbe = { probe, ...extra };
  w.__vrSummary = () => probe.summary();
  w.__vrReset = () => probe.reset();
}
