/**
 * lodPrefetch.ts — 方案 C：LOD(lod-meta.json) 包预取 + HTTP 缓存预热（2026-10-13）
 * --------------------------------------------------------------------------------
 * 【为什么可靠（缓存可行性分析结论）】
 *   静态瓦片响应头已固化：`Cache-Control: public, max-age=86400, immutable`
 *   （vite/backend 静态层）⇒ 本模块用 fetch() 预热 HTTP 磁盘缓存即可，**无需
 *   Service Worker / Cache Storage**：引擎稍后用同一 URL 取瓦片时直接命中缓存，
 *   零网络往返。lod-meta.json 为 max-age=300 + etag（304 协商），体积 KB 级，无关紧要。
 *
 * 【取什么】
 *   lod-meta.json（filenames: `<node>_<lod>/meta.json`，lod 越大越粗，m16 同口径）
 *   → 每节点最粗层 `<dir>/meta.json`（KB 级）→ 该瓦片列出的全部 webp（大头）。
 *   只预取最粗层：这就是「点击后 ~1s 出剪影」所需的全部数据（m16 首帧预取同款）。
 *
 * 【节流护栏】
 *   · 每个URL 全局去重（模块级 Set，SPA 生命周期内最多预热一次）；
 *   · 并发窗口 3（分批串行推进），fetch priority:'low' 不与当前浏览争带宽；
 *   · 失败静默（预热失败不影响真实加载，引擎自会重新拉取）。
 */

const _prefetched = new Set<string>();

let _chain: Promise<void> = Promise.resolve();

/** 串行低优先级 fetch（避免与大图/模型加载抢带宽），失败静默 */
function queueFetch(url: string, budgetBytes: { left: number }): void {
  _chain = _chain.then(async () => {
    if (budgetBytes.left <= 0) return;
    try {
      // 命中磁盘缓存时几乎零成本；未命中则下载后入缓存（immutable）
      const resp = await fetch(url, { priority: 'low' } as RequestInit);
      if (resp.ok) {
        const buf = await resp.arrayBuffer();
        budgetBytes.left -= buf.byteLength;
      }
    } catch { /* 预热失败静默 */ }
  });
}

/** 从 lod-meta.json 提取「每节点最粗层」瓦片目录名（`<node>_<lod>`，lod 取最大） */
function coarsestTileDirs(meta: { filenames?: string[] }): string[] {
  const best = new Map<string, number>();
  for (const fn of meta.filenames ?? []) {
    const m = /^(\w+)_(\d+)\/meta\.json$/i.exec(fn);
    if (!m) continue;
    const node = m[1];
    const lod = parseInt(m[2], 10);
    if (!best.has(node) || lod > (best.get(node) as number)) best.set(node, lod);
  }
  return Array.from(best.entries()).map(([node, lod]) => `${node}_${lod}`);
}

/** 从瓦片 meta.json 提取全部纹理文件名（means/scales/quats/sh0/shN.files） */
function tileTextureFiles(tileMeta: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ['means', 'scales', 'quats', 'sh0', 'shN']) {
    const sec = tileMeta[key] as { files?: string[] } | undefined;
    if (sec && Array.isArray(sec.files)) out.push(...sec.files);
  }
  return out;
}

/**
 * 预热一个 LOD 包的「最粗层」到 HTTP 缓存。
 * @param metaUrl lod-meta.json 的绝对路径（如 /static-models/supersplat/8c77631c/lod-meta.json）
 * @param budget 预算上限（字节），默认 12MB（够 10+ 节点粗层；超出截断）
 */
export function prefetchLodPackage(metaUrl: string, budget = 12 * 1024 * 1024): void {
  if (!metaUrl || _prefetched.has(metaUrl)) return;
  _prefetched.add(metaUrl);
  const budgetBytes = { left: budget };

  void (async () => {
    try {
      const resp = await fetch(metaUrl, { priority: 'low' } as RequestInit);
      if (!resp.ok) return;
      const meta = (await resp.json()) as { filenames?: string[] };
      const dirs = coarsestTileDirs(meta);
      // 逐瓦片：先 meta（拿文件清单），再纹理（大头）
      for (const dir of dirs) {
        try {
          const tResp = await fetch(`${metaUrl.replace(/[^/]*$/, '')}${dir}/meta.json`, { priority: 'low' } as RequestInit);
          if (!tResp.ok) continue;
          const tileMeta = (await tResp.json()) as Record<string, unknown>;
          for (const f of tileTextureFiles(tileMeta)) {
            queueFetch(`${metaUrl.replace(/[^/]*$/, '')}${dir}/${f}`, budgetBytes);
          }
        } catch { /* 单瓦片失败不影响其余 */ }
      }
    } catch { /* 整包失败静默 */ }
  })();
}

/** 供排障：查看某包是否已预热过 */
export function isLodPrefetched(metaUrl: string): boolean {
  return _prefetched.has(metaUrl);
}
