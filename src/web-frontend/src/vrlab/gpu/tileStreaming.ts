/**
 * VRLab · GPU 路径的瓦片流式加载器
 * ---------------------------------------------------------------------------
 * 地图式体验的两个必需机制：
 *   1) **先粗后精**：先按最粗档（25%）把可视块铺满 ⇒ 首屏快；再按重要度逐块升级到目标档
 *   2) **并发 + 取消**：限制并发（默认 4），计划变化时取消不再需要的请求（AbortController）
 *
 * 设计：本模块只负责"取字节 + 解码 + 统计"，不碰 GPU；GPU 上传由调用方在 `onTile` 里做。
 * 这样可以直接单测（用注入的 fetch 假实现）。
 */

export interface StreamingStats {
  /** 已完成请求数 */
  loaded: number;
  /** 取消数 */
  aborted: number;
  /** 累计字节 */
  bytes: number;
  /** 当前在飞请求数 */
  inFlight: number;
  /** 首字节时间（ms，自 start 起） */
  firstByteMs: number | null;
  /** 首块就绪时间（ms） */
  firstTileMs: number | null;
}

export interface TileRequest {
  /** 唯一键（通常就是 URL） */
  key: string;
  url: string;
  /** 优先级：越大越先加载（通常用屏幕像素） */
  priority: number;
}

export interface StreamerOptions {
  concurrency?: number;
  /** 解码函数（例如 parseBundle） */
  decode: (ab: ArrayBuffer) => unknown;
  /** 每块加载完成回调 */
  onTile: (key: string, data: unknown, bytes: number) => void;
  /** 可注入的 fetch（测试用） */
  fetchImpl?: typeof fetch;
}

export class TileStreamer {
  private opts: Required<Omit<StreamerOptions, 'fetchImpl'>> & { fetchImpl: typeof fetch };
  private queue: TileRequest[] = [];
  private inflight = new Map<string, AbortController>();
  private done = new Set<string>();
  private t0 = performance.now();
  stats: StreamingStats = { loaded: 0, aborted: 0, bytes: 0, inFlight: 0, firstByteMs: null, firstTileMs: null };

  constructor(opts: StreamerOptions) {
    this.opts = {
      concurrency: opts.concurrency ?? 4,
      decode: opts.decode,
      onTile: opts.onTile,
      fetchImpl: opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a)),
    };
  }

  /** 设定新的加载计划（已完成的跳过；不在新计划里的请求被取消） */
  setPlan(reqs: TileRequest[]): void {
    const want = new Set(reqs.map((r) => r.key));
    // 取消不再需要的在飞请求
    for (const [key, ctrl] of this.inflight) {
      if (!want.has(key)) {
        ctrl.abort();
        this.inflight.delete(key);
        this.stats.aborted += 1;
      }
    }
    // 队列：按优先级降序，过滤已完成/在飞
    this.queue = reqs
      .filter((r) => !this.done.has(r.key) && !this.inflight.has(r.key))
      .sort((a, b) => b.priority - a.priority);
    this.pump();
  }

  /** 重置统计（新一轮计划时可选调用） */
  resetClock(): void {
    this.t0 = performance.now();
    this.stats.firstByteMs = null;
    this.stats.firstTileMs = null;
  }

  has(key: string): boolean {
    return this.done.has(key);
  }

  private pump(): void {
    while (this.inflight.size < this.opts.concurrency && this.queue.length) {
      const req = this.queue.shift() as TileRequest;
      const ctrl = new AbortController();
      this.inflight.set(req.key, ctrl);
      this.stats.inFlight = this.inflight.size;
      void this.load(req, ctrl.signal);
    }
  }

  private async load(req: TileRequest, signal: AbortSignal): Promise<void> {
    try {
      const res = await this.opts.fetchImpl(req.url, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (this.stats.firstByteMs == null) this.stats.firstByteMs = Math.round(performance.now() - this.t0);
      const ab = await res.arrayBuffer();
      const data = this.opts.decode(ab);
      this.done.add(req.key);
      this.stats.loaded += 1;
      this.stats.bytes += ab.byteLength;
      if (this.stats.firstTileMs == null) this.stats.firstTileMs = Math.round(performance.now() - this.t0);
      this.opts.onTile(req.key, data, ab.byteLength);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') this.stats.aborted += 1;
    } finally {
      this.inflight.delete(req.key);
      this.stats.inFlight = this.inflight.size;
      this.pump();
    }
  }
}

/**
 * 生成"先粗后精"的两阶段请求：
 *   阶段一（coarse）：每块取**最轻档**，让首屏立刻有内容
 *   阶段二（refine）：每块升到目标档（仅当目标档比最轻档更精细时）
 * 返回按阶段分组的请求，调用方先 setPlan(coarse) → 完成后 setPlan(coarse+refine)。
 */
export function twoPhaseRequests(
  plan: Array<{ tile: { index: number; levels: Array<{ ratio: number; url: string }> }; level: { ratio: number; url: string }; px: number }>,
  resolveUrl: (rel: string) => string,
): { coarse: TileRequest[]; refine: TileRequest[] } {
  const coarse: TileRequest[] = [];
  const refine: TileRequest[] = [];
  for (const p of plan) {
    const levels = [...p.tile.levels].sort((a, b) => a.ratio - b.ratio);
    const lightest = levels[0];
    if (!lightest) continue;
    coarse.push({ key: resolveUrl(lightest.url), url: resolveUrl(lightest.url), priority: p.px });
    if (p.level.ratio > lightest.ratio) {
      refine.push({ key: resolveUrl(p.level.url), url: resolveUrl(p.level.url), priority: p.px });
    }
  }
  return { coarse, refine };
}
