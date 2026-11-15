/**
 * GlobalModelCache - 全局模型缓存（跨组件实例 / 跨挂载共享）
 *
 * 功能：同一模型URL在不同组件间切换时，避免重复HTTP下载
 * - SPZ（SplatMesh）：直接复用GPU对象，通过SparkRenderer的add/remove安全切换
 * - GLB/PLY（Object3D）：暂不缓存完整Object3D（跨场景冲突），依赖各组件局部缓存
 *
 * ★ 2026-10-25 修订（「每次进编辑器都重新渲染画布」根因）：
 *   1) 本缓存必须在**组件卸载后继续存活**（此前 Base3DViewer 卸载即 dispose+delete
 *      ⇒ 离开编辑器再回来 = 重新下载 + 重新解码 + 重新上传）。卸载方只清引用，
 *      对象本体的释放统一交给本类的淘汰逻辑。
 *   2) 原实现是 FIFO 不是 LRU：`get()` 不刷新热度，淘汰的永远是"最早插入"而非
 *      "最久未用" ⇒ 常驻底模可能被反复误淘汰。现 `get()` 会搬到队尾。
 *   3) 容量 30 条不现实（单模型解码后数十 MB ~ 数百 MB），改为「条数 + 总点数」双预算。
 */
import { SplatMesh } from '@sparkjsdev/spark';

type CachedModel = SplatMesh;

/** 最多保留的模型条数（LRU） */
const MAX_ENTRIES = 8;
/** 全部缓存模型的总点数预算（超出即淘汰最久未用者）。≈24M 点 ≈ 数百 MB 显存/内存 量级 */
const MAX_TOTAL_SPLATS = 24_000_000;
/** 单模型点数无法探测时的保守估值，用于预算兜底 */
const FALLBACK_SPLATS = 2_000_000;

class GlobalModelCache {
  private cache = new Map<string, CachedModel>();

  /** 估算单模型点数（用于预算淘汰；探测不到则取保守值） */
  private estimateSplats(m: CachedModel | undefined): number {
    if (!m) return 0;
    const n = (m as any)?.numSplats ?? (m as any)?.packedSplats?.numSplats ?? (m as any)?.splats?.numSplats;
    return typeof n === 'number' && n > 0 ? n : FALLBACK_SPLATS;
  }

  private totalSplats(): number {
    let sum = 0;
    this.cache.forEach((m) => { sum += this.estimateSplats(m); });
    return sum;
  }

  /** 淘汰最久未用的一条（Map 首键 = 最久未用，因为 get/set 都会搬到队尾） */
  private evictOne(): void {
    const firstKey = this.cache.keys().next().value;
    if (!firstKey) return;
    const evicted = this.cache.get(firstKey);
    this.cache.delete(firstKey);
    try { (evicted as any)?.dispose?.(); } catch { /* ignore */ }
    if (import.meta.env?.DEV) console.log('🗑️ 全局模型缓存淘汰:', firstKey);
  }

  /**
   * 获取缓存（★ 命中即刷新 LRU 热度）
   */
  get(url: string): CachedModel | undefined {
    const model = this.cache.get(url);
    if (model) {
      // 搬到队尾 = 标记为最近使用
      this.cache.delete(url);
      this.cache.set(url, model);
    }
    return model;
  }

  /**
   * 存入缓存（LRU淘汰：条数 + 总点数 双预算）
   */
  set(url: string, model: CachedModel): void {
    if (this.cache.has(url)) this.cache.delete(url);   // 重设也走队尾
    while (this.cache.size >= MAX_ENTRIES) this.evictOne();
    while (this.cache.size > 0 && this.totalSplats() + this.estimateSplats(model) > MAX_TOTAL_SPLATS) this.evictOne();
    this.cache.set(url, model);
  }

  /**
   * 检查是否存在
   */
  has(url: string): boolean {
    return this.cache.has(url);
  }

  /**
   * ★ 按**对象引用**判定是否被缓存持有（URL 无关）。
   *   用途：组件卸载时判断当前上屏模型是否就是全局缓存里那一份 —— 是则不可 dispose
   *   （dispose 会把跨挂载复用的底模打死），只能摘出场景后留给本缓存。
   */
  hasValue(model: unknown): boolean {
    if (!model) return false;
    for (const m of this.cache.values()) if (m === model) return true;
    return false;
  }

  /**
   * 删除指定缓存
   */
  delete(url: string): boolean {
    return this.cache.delete(url);
  }

  /**
   * 清空所有缓存
   */
  clear(): void {
    this.cache.forEach((model) => {
      try { (model as any)?.dispose?.(); } catch { /* ignore */ }
    });
    this.cache.clear();
  }

  /**
   * 当前缓存数量
   */
  get size(): number {
    return this.cache.size;
  }
}

/** 全局单例 */
export const globalModelCache = new GlobalModelCache();

/**
 * ★ 缓存模型活体校验（2026-10-25）
 *
 * 背景：底模现在跨组件卸载存活于 `globalModelCache`（修复「每次进编辑器都重新加载」）。
 * 但缓存对象可能在别处被释放：LRU/点数预算淘汰会 `dispose()`、WebGL 上下文丢失会让
 * GPU 侧数据失效、`reload()` 也会主动清掉。**已释放的模型若照旧上屏 = 黑屏不可见**，
 * 比冷加载更糟且难以归因。
 *
 * 判据（宁可保守走冷加载，也不拿死对象上屏）：
 *   1) 对象自身带 `disposed` / `isDisposed` 标记 → 死
 *   2) 点数可探测且 ≤ 0 → 死
 *   3) 底层 packedSplats 纹理的 CPU 数据（`image.data` / `source.data`）为空 → 死
 * 探测不到（对象结构不透明）一律**放行**，避免把正常模型误判成失效而白白冷加载。
 *
 * ★ 放在本模块而非组件内：纯函数、无 React/Three 依赖，可直接单测。
 */
export function isCachedModelAlive(model: unknown): boolean {
  const m = model as any;
  if (!m) return false;
  try {
    if (m.disposed === true || m.isDisposed === true) return false;
    const n = m.numSplats ?? m.packedSplats?.numSplats ?? m.splats?.numSplats;
    if (typeof n === 'number' && n <= 0) return false;
    const tex = m.packedSplats?.texture ?? m.splats?.texture ?? m.texture;
    if (tex) {
      const data = tex?.image?.data ?? tex?.source?.data;
      // 明确存在却为空 = 数据被释放；字段不存在（结构不同）不判死
      if (data != null && (data as ArrayLike<number>).length === 0) return false;
    }
  } catch { /* 结构不透明 → 放行 */ }
  return true;
}
