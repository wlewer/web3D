/**
 * VRLab · 模型库数据层（复用官网公开模型接口，不新造 API）
 * ---------------------------------------------------------------------------
 * 数据源：`GET /api/v1/models/public?page=N&page_size=100`（与 /app/supersplat 的模型库同源）
 * 目的：实验台能"换模型测"，而不是写死一个 butterfly。
 *
 * ★ 关键约束（Spark 2.2 能吃哪些格式，2026-10-30 核实）：
 *   ✅ .ply / .spz / .splat / .ksplat / .rad
 *   ✅ SOG：解包目录 `meta.json`（PcSogs，Spark 内建 `tryPcSogs` 支持）
 *   ❌ Streamed SOG 的 `lod-meta.json`（那是 PlayCanvas 引擎的空间树格式，Spark 不读）
 *   ⇒ 列表里给每项标 `loadable` 与 `reason`，**不允许"点了没反应"**（3DGS 静默失败的老坑）。
 */

export type ModelSource = 'builtin' | 'library';

import { parseModelTransform, type ModelTransform } from './transform';

export interface VrModelItem {
  /** 唯一键（内置用 url） */
  key: string;
  /** 名称 */
  label: string;
  /** 交给 Spark 的 URL */
  url: string;
  /** 缩略图（可能为空） */
  thumb?: string;
  /** 格式标签（用于筛选/展示） */
  format: string;
  /** 字节数（可能为空） */
  bytes?: number;
  /** 是否有 LoD 流式产物（仅提示，不一定能被 Spark 用） */
  hasLod?: boolean;
  /**
   * DB 里的 camera_params 原串（4 种历史形状混存；由 `camera.ts` 用生产解析器还原）。
   * ★ 点模型时必须带上它，否则会出现"整个模型缩成一小块 / 镜头怼进点云"（项目历史实锤）。
   */
  cameraParams?: string;
  /**
   * 朝向变换（DB `metadata_json.renderConfig.modelTransform`）。
   * ★ 不套会出现"模型倒立/翻转"；而且库里的 camera_params 是在**套过该变换的显示空间**里保存的，
   *   所以必须先套变换、再套相机。
   */
  modelTransform?: ModelTransform;
  source: ModelSource;
  /** 是否可被本实验台加载 */
  loadable: boolean;
  /** 不可加载的原因（loadable=false 时必填） */
  reason?: string;
}

/** 内置兜底：无后端也能测（仓库里真实存在的小资产） */
export const BUILTIN_MODELS: VrModelItem[] = [
  {
    key: 'builtin:butterfly',
    label: '蝴蝶（内置 SPZ）',
    url: '/models/butterfly-ai.spz',
    format: 'spz',
    bytes: 2_082_778,
    source: 'builtin',
    loadable: true,
  },
  {
    key: 'builtin:robot-head',
    label: '机器人头（内置 SPZ）',
    url: '/models/robot-head.spz',
    format: 'spz',
    bytes: 1_153_152,
    source: 'builtin',
    loadable: true,
  },
  {
    key: 'builtin:opensplat',
    label: 'OpenSplat 样例（内置 PLY·2.5k）',
    url: '/models/opensplat/final_opensplat_84755ded_498_1.ply',
    format: 'ply',
    bytes: 636_953,
    source: 'builtin',
    loadable: true,
  },
];

/** URL → 格式 + 可加载性判定（纯函数，可单测） */
export function classifyUrl(url: string): { format: string; loadable: boolean; reason?: string } {
  const u = (url || '').split('?')[0].toLowerCase();
  // ★ 顺序敏感：`lod-meta.json` 必须以 `meta.json` 之前判定，否则会被误判成普通 SOG 包
  if (/\/lod-meta\.json$/.test(u)) {
    // PlayCanvas Streamed SOG 空间树：Spark 不认（方案 §14.4 的分叉点）
    return { format: 'lod-meta', loadable: false, reason: 'Streamed SOG 空间树，Spark 不读（见方案 §14.4）' };
  }
  // 普通 SOG 包索引 `.../converted/<name>/meta.json`：**Spark 2.2 的 WASM 解码器不认**
  // （实测：传 pcsogs ⇒ `Invalid file type: pcsogs`；不传 ⇒ `Unknown file type`）
  // ⇒ 判不可加载，但在 toModelItem 里会**自动回退到该记录的 .sog 打包文件**（那条能用）。
  if (/\/meta\.json$/.test(u) || /\.meta\.json$/.test(u)) {
    return {
      format: 'pcsogs',
      loadable: false,
      reason: 'PcSogs 解包目录（meta.json）：Spark 2.2 解码器不支持，会自动回退到同记录的 .sog 打包版',
    };
  }
  if (/\.sog$/.test(u)) return { format: 'pcsogszip', loadable: true };
  if (/\.spz$/.test(u)) return { format: 'spz', loadable: true };
  if (/\.ply$/.test(u)) return { format: 'ply', loadable: true };
  if (/\.splat$/.test(u)) return { format: 'splat', loadable: true };
  if (/\.ksplat$/.test(u)) return { format: 'ksplat', loadable: true };
  if (/\.rad$/.test(u)) return { format: 'rad', loadable: true };
  return { format: 'unknown', loadable: false, reason: '扩展名不认识，Spark 无法加载' };
}

/** 后端模型记录 → 实验台条目（选出 Spark 能吃的那个 URL） */
export interface RawPublicModel {
  id: string;
  name?: string;
  display_name?: string | null;
  model_url?: string;
  stream_url?: string;
  model_url_fallback?: string;
  thumbnail_url?: string;
  format?: string;
  file_size?: number;
  has_lod?: boolean;
  /** 模型保存的镜头参数（可能是 JSON 串，也可能是无引号的 JS 字面量脏数据） */
  camera_params?: string | null;
  /** 模型元信息（字符串或对象；其中 renderConfig.modelTransform 是朝向变换） */
  metadata_json?: unknown;
}

export function toModelItem(m: RawPublicModel): VrModelItem {
  // 优先级：model_url（通常已是解包 meta.json / ply）→ stream_url → fallback
  const candidates = [m.model_url, m.stream_url, m.model_url_fallback].filter(Boolean) as string[];
  const firstOk = candidates.map((u) => ({ u, c: classifyUrl(u) })).find((x) => x.c.loadable);
  const chosen = firstOk ?? (candidates.length ? { u: candidates[0], c: classifyUrl(candidates[0]) } : null);
  return {
    key: `lib:${m.id}`,
    label: m.display_name || m.name || m.id.slice(0, 8),
    url: chosen?.u ?? '',
    thumb: m.thumbnail_url,
    format: chosen?.c.format ?? (m.format || 'unknown'),
    bytes: m.file_size,
    hasLod: !!m.has_lod,
    cameraParams: typeof m.camera_params === 'string' && m.camera_params.trim() ? m.camera_params : undefined,
    // ★ 朝向变换：库里记录的 renderConfig.modelTransform（不套会出现"模型倒立/翻转"）
    modelTransform: parseModelTransform(m.metadata_json) ?? undefined,
    source: 'library',
    loadable: !!chosen?.c.loadable,
    reason: chosen?.c.loadable ? undefined : (chosen?.c.reason ?? '无可用 URL'),
  };
}

interface FetchOpts {
  pageSize?: number;
  maxPages?: number;
  signal?: AbortSignal;
}

/** 拉取全部公开模型（分页；后端 page_size 上限 100，传更大返回 422） */
export async function fetchLibraryModels(opts: FetchOpts = {}): Promise<VrModelItem[]> {
  const pageSize = Math.min(100, opts.pageSize ?? 100);
  const maxPages = opts.maxPages ?? 6;
  const out: VrModelItem[] = [];
  let page = 1;
  let total = Infinity;
  while (out.length < total && page <= maxPages) {
    const resp = await fetch(`/api/v1/models/public?page=${page}&page_size=${pageSize}`, {
      signal: opts.signal,
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) throw new Error(`模型库接口 HTTP ${resp.status}`);
    const data = (await resp.json()) as { total?: number; data?: RawPublicModel[] };
    total = data.total ?? 0;
    const batch = Array.isArray(data.data) ? data.data : [];
    if (batch.length === 0) break;
    for (const m of batch) out.push(toModelItem(m));
    page += 1;
  }
  return out;
}

/** 列表排序：可加载优先 → 有缩略图优先 → 体积小优先（实验台先跑小模型更快） */
export function sortForLab(items: VrModelItem[]): VrModelItem[] {
  return [...items].sort((a, b) => {
    if (a.loadable !== b.loadable) return a.loadable ? -1 : 1;
    if (!!a.thumb !== !!b.thumb) return a.thumb ? -1 : 1;
    return (a.bytes ?? Number.MAX_SAFE_INTEGER) - (b.bytes ?? Number.MAX_SAFE_INTEGER);
  });
}

/** 关键字过滤（名称 + 格式，大小写不敏感） */
export function filterModels(items: VrModelItem[], q: string): VrModelItem[] {
  const k = q.trim().toLowerCase();
  if (!k) return items;
  return items.filter((m) => m.label.toLowerCase().includes(k) || m.format.includes(k));
}

export function formatBytes(n?: number): string {
  if (!n || n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
