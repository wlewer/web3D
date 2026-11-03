/**
 * VRLab · 模型加载耗时打点（毫秒级，分阶段）
 * ---------------------------------------------------------------------------
 * 为什么必须单独做：帧内探针（vrProbe）只管"渲染每帧花在哪"，
 * **加载期（下载/解码/首帧）根本没有数据** —— 而"手机能不能用"的用户体感里，
 * 首帧时间和加载过程占了很大一半。缺这段数据，上线后只能靠猜。
 *
 * 打点口径（同一份事件结构，模型与瓦片共用）：
 *   downloadMs  —— 首次收到字节 → 最后一个字节（含网络等待）；无进度事件时按 0 记并标 null
 *   decodeMs    —— `await mesh.initialized` 的墙钟（Spark Worker 解码 + 上传）
 *   transformMs —— 朝向变换 + 包围盒计算
 *   firstFrameMs—— 加入场景 → 第一帧真实上屏（rAF 两拍，近似）
 *   totalMs     —— t0（开始请求）→ 首帧
 *
 * ★ 纯函数部分（summarizeLoads / formatLoad）可在 Node 单测里锁死，避免"打点算错"。
 */

export interface LoadEvent {
  /** 资产标识（URL 末段或 tiles:<name>） */
  model: string;
  /** 事件发生时刻（performance.now()） */
  at: number;
  /** 下载耗时（ms）；无进度信息时为 null */
  downloadMs: number | null;
  /** 解码 + GPU 上传（ms） */
  decodeMs: number | null;
  /** 朝向变换（ms） */
  transformMs: number;
  /** 包围盒计算（ms）：computeSplatBounds 是 O(N)，大模型上很贵，必须单独看 */
  boundsMs: number;
  /** 加场景 → 首帧上屏（ms） */
  firstFrameMs: number | null;
  /** 总耗时：开始请求 → 首帧（ms） */
  totalMs: number;
  /** 加载出的高斯总数 */
  splats: number;
  /** 瓦片模式下的块数（模型模式为 0） */
  tiles: number;
  /** 传输字节数（若可知） */
  bytes?: number;
  /** 来源 */
  kind: 'model' | 'tiles' | 'local';
}

export interface LoadSummary {
  count: number;
  last: LoadEvent | null;
  /** 总耗时分位（ms，保留 1 位小数） */
  total: { p50: number; p90: number; min: number; max: number };
  download: { p50: number; p90: number };
  decode: { p50: number; p90: number };
  firstFrame: { p50: number; p90: number };
  bounds: { p50: number; p90: number };
  /** 吞吐（KB/s，按最后一次的 bytes/totalMs 估算；bytes 未知则 0） */
  throughputKBps: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return round1(sorted[i]);
}

/** 汇总加载事件（只统计有效数字，null 不参与分位） */
export function summarizeLoads(events: readonly LoadEvent[]): LoadSummary {
  const totals = events.map((e) => e.totalMs).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  const dl = events.map((e) => e.downloadMs).filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  const dec = events.map((e) => e.decodeMs).filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  const ff = events.map((e) => e.firstFrameMs).filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  const bd = events.map((e) => e.boundsMs).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  const last = events.length ? events[events.length - 1] : null;
  return {
    count: events.length,
    last,
    total: {
      p50: percentile(totals, 0.5),
      p90: percentile(totals, 0.9),
      min: totals.length ? round1(totals[0]) : 0,
      max: totals.length ? round1(totals[totals.length - 1]) : 0,
    },
    download: { p50: percentile(dl, 0.5), p90: percentile(dl, 0.9) },
    decode: { p50: percentile(dec, 0.5), p90: percentile(dec, 0.9) },
    firstFrame: { p50: percentile(ff, 0.5), p90: percentile(ff, 0.9) },
    bounds: { p50: percentile(bd, 0.5), p90: percentile(bd, 0.9) },
    throughputKBps:
      last && last.bytes && last.totalMs > 0 ? Math.round((last.bytes / 1024 / last.totalMs) * 1000) : 0,
  };
}

/** HUD 一行文案：`1283ms（下载 420 · 解码 610 · 首帧 190）` */
export function formatLoad(e: LoadEvent | null | undefined): string {
  if (!e) return '—';
  const parts: string[] = [];
  if (typeof e.downloadMs === 'number') parts.push(`下载 ${round1(e.downloadMs)}`);
  if (typeof e.decodeMs === 'number') parts.push(`解码 ${round1(e.decodeMs)}`);
  if (Number.isFinite(e.transformMs) && e.transformMs >= 1) parts.push(`变换 ${round1(e.transformMs)}`);
  if (typeof e.firstFrameMs === 'number') parts.push(`首帧 ${round1(e.firstFrameMs)}`);
  return `${round1(e.totalMs)}ms${parts.length ? `（${parts.join(' · ')}）` : ''} · ${e.splats.toLocaleString()} 高斯${e.tiles ? ` · ${e.tiles} 瓦片` : ''}`;
}

/** 瀑布图分段（纯数据：宽度按"各段之和"的比例算，HUD 直接渲染） */
export interface LoadBar {
  key: 'dl' | 'dec' | 'bd' | 'ff' | 'other';
  label: string;
  ms: number;
  /** 0–100（占各段之和的百分比） */
  pct: number;
  /** 该段未测到（如瓦片没有下载进度事件） */
  unknown?: boolean;
}

/**
 * 把一条加载事件拆成瀑布条。
 * ★ 分母用"各段之和"而不是 totalMs：段间有未计入的空隙（finalize/取景），
 *   用 total 做分母会让所有条整体缩水，看起来像"没测全"。
 */
export function loadBars(e: LoadEvent | null | undefined): LoadBar[] {
  if (!e) return [];
  const raw: Array<{ key: LoadBar['key']; label: string; ms: number | null }> = [
    { key: 'dl', label: '下载', ms: e.downloadMs },
    { key: 'dec', label: '解码', ms: e.decodeMs },
    { key: 'bd', label: '包围盒', ms: e.boundsMs },
    { key: 'ff', label: '首帧', ms: e.firstFrameMs },
  ];
  const measured = raw.reduce((n, r) => n + (typeof r.ms === 'number' && r.ms > 0 ? r.ms : 0), 0);
  const rest = Math.max(0, Math.round(((e.totalMs || 0) - measured) * 10) / 10);
  const denom = measured + rest > 0 ? measured + rest : 1;
  const bars: LoadBar[] = raw.map((r) => {
    const ms = typeof r.ms === 'number' && Number.isFinite(r.ms) ? Math.round(r.ms * 10) / 10 : 0;
    return {
      key: r.key,
      label: r.label,
      ms,
      pct: ms > 0 ? Math.max(1, Math.round((ms / denom) * 1000) / 10) : 0,
      unknown: typeof r.ms !== 'number',
    };
  });
  if (rest > 1) {
    bars.push({
      key: 'other',
      label: '其余(取景/收尾)',
      ms: rest,
      pct: Math.max(1, Math.round((rest / denom) * 1000) / 10),
    });
  }
  return bars;
}

/** 明细文案（导出/详情面板用）：一行一条 */
export function formatLoadLine(e: LoadEvent): string {
  const f = (n: number | null | undefined) => (typeof n === 'number' ? round1(n).toString() : '—');
  return `${new Date(e.at).toLocaleTimeString()} ${e.kind.padEnd(5)} ${e.model} | total ${f(e.totalMs)}ms = dl ${f(e.downloadMs)} + dec ${f(e.decodeMs)} + tf ${f(e.transformMs)} + ff ${f(e.firstFrameMs)} | ${e.splats} 高斯${e.tiles ? ` / ${e.tiles} 瓦片` : ''}${e.bytes ? ` | ${(e.bytes / 1024 / 1024).toFixed(2)}MB` : ''}`;
}

