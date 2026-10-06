/**
 * L1-L4 可插拔特效策略层（2026-10-01）
 *
 * 方案全文：docs/04-开发文档/L1-L4可插拔特效架构设计方案-v1.0.md（§三 架构 / §九 现状代码锚点）
 *
 * ── 契约（冻结后不再改）──────────────────────────────────────────────
 * 策略 = (slot, count, ctx) => 该槽位对应的点下标
 *
 * · 必须是 **[0, count) 上的严格双射**（每点恰好出现一次）。
 *   这是「终态全量」的**唯一保证**——非双射会导致某些点永远轮不到（历史踩过：
 *   stripedIndex 曾非双射，已由单测锁死；v1 用「域随进度变化」也踩过同型坑）。
 * · 只决定**「何时出现」**，绝不决定「最终是什么」——L4 终态恒为全量原画质（项目红线）。
 * · 必须是**纯函数**：无副作用、不依赖渲染状态、可单测、可回放。
 * · 形如 `k => k` 的恒等置换 = 旧「顺序前缀」行为 ⇒ 任何策略默认可回退。
 *
 * ── 为什么契约是「槽位→下标」而不是「下标→权重」────────────────────────
 * 形状类特效（花/龙/兔/爱心）的自然形式是「下标→距离值」，但要拿它来放行就得**排序**
 * （O(N log N)，800 万点约秒级）。而「槽位→下标」是**闭式置换**，零排序开销，
 * 运行时只需沿游标取值。形状类在 P3 用「距离分桶（O(N)）+ 桶内条纹」转成置换接入，
 * 避免全排序——这是性能设计决策，不是妥协。
 */
import { stripedIndex } from './bitReverse';

/**
 * 策略执行上下文（核心提供，策略只读；用不到的字段允许为空以省算力）
 *
 * ★ 字段集合是**方案 §3.2 冻结的契约**（2026-10-02 P1-3 与引擎栈 m23 的 makeCtx 逐字段对齐，
 * 两边同名的字段必须**同义**：center/radius/bbox 同源于同一个密集盒，`params` 来自同名的
 * `?wbfxp=`，`progress` 是 [0,1] 的填充进度）。新增字段必须**两栈同时加**，否则「一份策略
 * 两栈通用」（§9.1）就会退化成「两份策略」。
 */
export interface FxContext {
  count: number;
  /** 3N 位置数组；形状类策略需要，纯序号类可忽略 */
  positions?: Float32Array;
  /** 密集盒中心 [x,y,z]；径向/形状类以此为原点 */
  center?: number[];
  /** 密集盒对角半径（归一化用） */
  radius?: number;
  /** ?wbfxp= 解析出的数值参数 */
  params?: Record<string, number>;
  /** 密集盒 { min, max }（各为 [x,y,z]；与 center/radius **同源**） */
  bbox?: { min: number[]; max: number[] };
  /** 装配时刻的秒级时间戳（时间相关策略用；纯键序策略可忽略） */
  time?: number;
  /** [0,1] 填充进度（调用方每次 reveal 更新 ⇒ 时间相关策略可据此做渐变） */
  progress?: number;
  /**
   * ★★ 2026-10-05 新增（与引擎栈 m23 的 `ctx.frame` **同名同义**）：**镜头平面（屏幕系）**。
   *
   * 【为什么必须有】`shape:star` / `shape:heart` 这类「画一个看得出来的形状」的策略，若按
   *   世界轴（如 X/Y）取坐标，在相机不沿该轴看时会被压扁/斜切 ⇒ 观众屏幕上根本看不出形状。
   *   取证：`scripts/_probe-star-planes.mjs`（真实点云 + 真实相机）——旧口径
   *   `fit@世界XY gain 13.9` 而 `fit@屏幕 gain **1.17**`（≈随机）；相机与世界 XY 离轴 48°。
   *   ⇒ 形状类必须在**屏幕系**里算，并给一个「图案半径」= `ss × 注视距离` 才不会 5 个角全出视野。
   *
   * 【两栈口径】引擎栈（m23）能取到 PlayCanvas 相机 ⇒ 填本字段；**桌面栈（本文件所在的
   *   showcase 桌面播放器）不接管引擎相机 ⇒ 恒不填** ⇒ 形状类策略走世界 XY 回退分支。
   *   同一份策略函数因此仍**两栈通用**（回退分支就是老口径，逐字不变）。
   */
  frame?: {
    /** 镜头右轴（单位向量） */
    right: number[];
    /** 镜头上轴（单位向量） */
    up: number[];
    /** 镜头前向（单位向量，诊断用） */
    fwd: number[];
    /** 图案中心（镜头注视点） */
    center: number[];
    /** 相机到中心的距离（形状尺度的基准：`ss × dist`） */
    dist: number;
  };
}

/** 策略签名：槽位 → 点下标（严格双射） */
export type FxStrategy = (slot: number, count: number, ctx: FxContext) => number;

const registry = new Map<string, FxStrategy>();

/** 注册策略（外部一行接入，不碰核心）。同名覆盖并返回 false，便于发现重复注册。 */
export function registerStrategy(name: string, fn: FxStrategy): boolean {
  const had = registry.has(name);
  registry.set(name, fn);
  return !had;
}

/** 取策略；未注册则回退 `stripe`（demo 口径），绝不返回 undefined 以免调用方崩。 */
export function getStrategy(name: string): FxStrategy {
  return registry.get(name) || stripe;
}

export function hasStrategy(name: string): boolean {
  return registry.has(name);
}

/** 已注册名称（调试面板用） */
export function listStrategies(): string[] {
  return [...registry.keys()].sort();
}

// ─── 内置策略 ────────────────────────────────────────────────────────

/**
 * 文件序（旧行为）。恒等置换 ⇒ 一定是双射；作为唯一「绝对安全」的回退基线。
 * SOG 行主序下表现为「一块块亮」（数据序泄漏），仅用于对照/回退。
 */
export const sequential: FxStrategy = (slot) => slot;

/**
 * 条纹交错（**demo 口径 / 默认**）：任意进度下每个空间条纹的密度都相同
 * ⇒ 整片均匀铺开，不暴露文件顺序。
 */
export const stripe: FxStrategy = (slot, count) => stripedIndex(slot, count);

/**
 * 分块（瓦片）：按固定块大小整块推进 ⇒ **成片点亮**，区域感/动态感强。
 * 观感上会看到块边界（数据的空间连贯性被显式呈现）——这是**刻意的效果**，
 * 若要柔和请用 `noise`（P3）。块大小可用 ?wbfxp=block= 覆盖（默认 4096）。
 *
 * ★★ 别把它当成 `block`（世界坐标分块）的参考实现：本策略切的是**数据顺序（slot）**。
 *   它在 SOG 上看着像块，纯粹因为 SOG 行主序带来了空间局部性（**巧合，不是设计**）。
 *   SPZ/PLY 是文件序 ⇒ 同一段代码会退化成随机噪点。需要真正的空间块请用 `block`。
 */
export const tile: FxStrategy = (slot, count, ctx) => {
  const block = Math.max(1, Math.floor(ctx?.params?.block ?? 4096));
  const b = Math.floor(slot / block);            // 外层按块推进 ⇒ 成片点亮
  const start = b * block;
  const size = Math.min(block, count - start);   // 最后一块可能不满（双射必须按实际尺寸算）
  if (size <= 0) return count - 1;               // 越界保护（理论上不可达，防御式）
  const r = slot - start;
  // 块内再条纹交错一次 ⇒ 单块内部也均匀，避免「块内还是硬边推进」
  return start + stripedIndex(r, size);
};

/**
 * 块内软化序：乘性互质置换（O(1) 闭式）。**模块级**，`block` 与极坐标族（ring/disc/wedge）共用。
 *
 * ★ 为什么**不能**直接用 stripedIndex（2026-10-02 单测实锤）：
 *   `stripedIndex(k, n, stripes=REVEAL_STRIPES)` 在 `n <= stripes` 时
 *   走的是 `s=k, q=0 ⇒ 返回 stripedOffsets(n, stripes)[k]`，
 *   而该数组在 stripes > n 时**非降且大量重复** ⇒ 软边策略退化成近似恒等
 *   ⇒ 「块内柔化」在**小块上静默失效**（单测实测 bs=0 与 bs=0.9 结果完全相同）。
 *   而块越小越常见（块数调大 / 模型很小），正好是最需要柔化的地方。
 *   乘性置换 `j = (r·P) mod size` 与 size 恒互质（双射的充要条件），
 *   不依赖任何外部条纹参数，且必然打破单调。
 */
function spreadInBlock(r: number, size: number): number {
  if (size <= 2) return r;
  // 步长取「大质数 % size」并保证与 size 互质（互质 ⇔ 乘性置换是双射）
  let step = 2654435761 % size;              // Knuth 常量：奇质数，与 size<2^31 必然互质
  if (step <= 0) step = 1;
  while (gcd(step, size) !== 1) step = (step + 1) % size || 1;
  return (r * step) % size;
}
function gcd(a: number, b: number): number {
  let x = a, y = b;
  while (y) { const t = x % y; x = y; y = t; }
  return x;
}

/**
 * 世界坐标**矩形块 + 栅格序**整块点亮（2026-10-02，与引擎栈 m23 `block` 同语义）
 *
 * ── 它是什么观感 ────────────────────────────────────────────────────────
 *   把点云按**世界坐标**切成 nx × nz 个矩形块，按「先行后列」的栅格序**整块**推进：
 *   显形边界在画面里始终是**规整的阶梯状矩形**（模型旋转时也不变形），
 *   观感像「瓦片一块块被加载 / 城市街区逐排亮起」。
 *
 * ── 与 `tile` 的区别（★ 唯一的理由就是分块依据不同）────────────────────
 *   `tile` 切**数据顺序 slot**；`block` 切**世界坐标**。前者只在数据本身空间有序时才像块。
 *
 * ── ★ 本栈签名是「槽位 → 下标」（反向），与引擎栈「下标 → 键」不同 ──────────
 *   所以这里必须**一次性建块索引**（O(N) 计数排序，与引擎栈 buildRankFromKeys 同算法），
 *   再用游标沿槽位走。缓存在闭包里，同一 ctx 只建一次（纯函数要求见文件头：不依赖渲染状态）。
 *
 * ── 参数（走 ctx.params = `?wbfxp=`，与引擎栈同名同义）─────────────────────
 *   bc = 长边块数（默认 12；另一轴按 bbox 长宽比推算 ⇒ 单元格近似正方形）
 *   bs = 块内柔化系数 0~1（默认 0.9；设 0 ⇒ 整块同帧跳、边界极锐）
 *   br = 栅格方向：1=先行后列（默认）、0=先列后行
 */
export const block: FxStrategy = (() => {
  /** 块索引缓存。★ blockStart 用 Int32Array —— 它是 `Int32Array.slice` 的产物（见 build） */
  let cache: {
    pos: Float32Array | undefined; count: number; bc: number; bs: number; br: number;
    order: Uint32Array; blockStart: Int32Array;
  } | null = null;

  /** 主平面：bbox 里**跨度最小**的轴作法向，其余两轴当栅格面。u 取长边、v 取短边 */
  function axesOf(box: { min: number[]; max: number[] }) {
    const ex = box.max[0] - box.min[0];
    const ey = box.max[1] - box.min[1];
    const ez = box.max[2] - box.min[2];
    if (ex <= ey && ex <= ez) return { u: 2, v: 1 };
    if (ey <= ex && ey <= ez) return { u: 0, v: 2 };
    return { u: 0, v: 1 };
  }

  function build(pos: Float32Array, count: number, box: { min: number[]; max: number[] },
    bc: number, br: number) {
    const ax = axesOf(box);
    const loU = box.min[ax.u], loV = box.min[ax.v];
    const spanU = box.max[ax.u] - loU, spanV = box.max[ax.v] - loV;
    const ratio = spanV / spanU;
    const nU = bc, nV = Math.max(1, Math.round(bc * ratio));
    const total = nU * nV;
    const cellOf = new Int32Array(count);
    const counts = new Int32Array(total + 1);
    for (let i = 0; i < count; i += 1) {
      let cu = Math.floor((pos[3 * i + ax.u] - loU) / (spanU / nU));
      let cv = Math.floor((pos[3 * i + ax.v] - loV) / (spanV / nV));
      if (!(cu >= 0)) cu = 0; else if (cu >= nU) cu = nU - 1;
      if (!(cv >= 0)) cv = 0; else if (cv >= nV) cv = nV - 1;
      const cell = br >= 0.5 ? (cv * nU + cu) : (cu * nV + cv);
      cellOf[i] = cell;
      counts[cell + 1] += 1;
    }
    for (let c = 0; c < total; c += 1) counts[c + 1] += counts[c];
    const blockStart = counts.slice(0, total + 1);
    const cursor = counts.slice(0, total);
    const order = new Uint32Array(count);
    for (let i = 0; i < count; i += 1) order[cursor[cellOf[i]]++] = i;   // 块内按 i 递增 = 稳定
    return { order, blockStart };
  }

  /**
   * 块内软化序：乘性互质置换（O(1) 闭式）。
   *
   * ★ 为什么**不能**直接用 stripedIndex（2026-10-02 单测实锤）：
   *   `stripedIndex(k, n, stripes=REVEAL_STRIPES)` 在 `n <= stripes` 时
   *   走的是 `s=k, q=0 ⇒ 返回 stripedOffsets(n, stripes)[k]`，
   *   而该数组在 stripes > n 时**非降且大量重复** ⇒ 软边策略退化成近似恒等
   *   ⇒ 「块内柔化」在**小块上静默失效**（单测实测 bs=0 与 bs=0.9 结果完全相同）。
   *   而块越小越常见（块数调大 / 模型很小），正好是最需要柔化的地方。
   *   乘性置换 `j = (r·P) mod size` 与 size 恒互质（双射的充要条件），
   *   不依赖任何外部条纹参数，且必然打破单调。
   */
  return (slot, count, ctx) => {
    const pos = ctx?.positions;
    const box = ctx?.bbox;
    if (!pos || !box || count <= 0) return stripe(slot, count, ctx);   // 降级：绝不返回 undefined
    // ★ 退化点集守卫（引擎栈 m23 同款，2026-10-02 单测实锤 n=1 崩在这）：
    //   全跨度为 0 ⇒ ratio=0/0=NaN ⇒ nV/total=NaN ⇒ blockStart 长度为 0 ⇒ 二分定位读到 undefined。
    //   ★ 只查**栅格面两轴**的跨度，**不能**三轴全查：地面/平面点云（如 XZ 平面的城市模型）
    //     法向跨度合法地为 0，全查会把它误判成退化 ⇒ 静默降级 stripe ⇒ 块状特效静默消失
    //     （这正是 2026-10-02 首次单测红在 40×40 合成云上的原因：spanW=0 被误杀）。
    const ax = axesOf(box);
    const spanU = box.max[ax.u] - box.min[ax.u], spanV = box.max[ax.v] - box.min[ax.v];
    if (!(spanU > 0) || !(spanV > 0)) return stripe(slot, count, ctx);
    const bc = Math.max(1, Math.min(512, Math.round(ctx?.params?.bc ?? 12)));
    const bs = Math.max(0, Math.min(1, ctx?.params?.bs ?? 0.9));
    const br = ctx?.params?.br ?? 1;
    if (!cache || cache.pos !== pos || cache.count !== count
      || cache.bc !== bc || cache.bs !== bs || cache.br !== br) {
      cache = { pos, count, bc, bs, br, ...build(pos, count, box, bc, br) };
    }
    const c = cache;                       // 局部收窄：避免后续每处都判 null
    if (slot >= count || slot < 0) return count - 1;
    // ★ 块内按「槽位落在哪个块」反查：blockStart 单调 ⇒ 二分定位所属块
    const bs2 = c.blockStart;
    if (bs2.length < 2) return stripe(slot, count, ctx);        // 防御：块表为空
    let lo = 0, hi = bs2.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bs2[mid] <= slot) lo = mid; else hi = mid - 1;
    }
    const start = bs2[lo], size = bs2[lo + 1] - start;
    if (size <= 0) return c.order[slot];
    // ★ bs=0 ⇒ 块内按 i 递增（整块同帧跳、边界锐利）；bs>0 ⇒ 块内乘性置换（柔化）
    const r = slot - start;
    return c.order[bs > 0 ? start + spreadInBlock(r, size) : start + r];
  };
})();

// ─── 极坐标族：ring / disc / wedge（与引擎栈 m23 同语义，2026-10-02）─────────
//   三者共用同一套「主平面内极坐标」设施，**几何口径与 m23 严格同源**
//   （同一 axesOf、同一 center/radius、同一 r/angle 归一化），
//   避免「切到别的形状画面就抖一下」这类分不清是 bug 还是预期的现象反复出现。
//   本栈签名是「槽位 → 下标」（反向）⇒ 同样要一次性 O(N) 计数排序建索引。
/** 主平面（与 m23 blockAxes 同口径：法向 = 跨度最小轴，u = 长边） */
function axesOf2(box: { min: number[]; max: number[] }) {
  const ex = box.max[0] - box.min[0], ey = box.max[1] - box.min[1], ez = box.max[2] - box.min[2];
  if (ex <= ey && ex <= ez) return { u: 2, v: 1, n: 0 };
  if (ey <= ex && ey <= ez) return { u: 0, v: 2, n: 1 };
  return { u: 0, v: 1, n: 2 };
}
/**
 * 极坐标索引构建：把每个点映射成 (环, 扇区) 后按列/行主序出键。
 * @param order 'ring'（环主序：环内分扇区）| 'disc'（整环同时亮）| 'wedge'（扇区主序）
 */
function buildPolar(
  pos: Float32Array, count: number, box: { min: number[]; max: number[] },
  c: number[], radius: number, params: Record<string, number> | undefined, order: 'ring' | 'disc' | 'wedge' | 'spiral' | 'pinwheel',
) {
  const ax = axesOf2(box);
  const pnum = (k: string, d: number, lo: number, hi: number) => {
    const v = params?.[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) return d;
    return Math.max(lo, Math.min(hi, v));
  };
  const nr = Math.max(1, Math.round(pnum('wr', 6, 1, 256)));       // 环数（ring/disc 口径统一）
  const na = Math.max(1, Math.round(pnum('ws', 12, 1, 256)));      // 每环扇区（ring）
  const nd = Math.max(1, Math.round(pnum('wd', 8, 1, 256)));       // 环数（disc）
  const nw = Math.max(1, Math.round(pnum('ww', 8, 1, 256)));       // 扇区数（wedge）
  const nl = Math.max(1, Math.round(pnum('wl', 2, 1, 64)));        // 扇区内径向层（wedge）
  const sk = pnum('sk', 0.35, 0.02, 1.5);                          // spiral：每整圈半径推进量
  const ar = Math.max(1, Math.round(pnum('ar', 3, 1, 24)));        // pinwheel：旋臂数
  const sw = pnum('sw', 0.5, 0, 2);                                // pinwheel：臂的缠绕量
  const rot = pnum('wr0', 0, 0, 1);
  const soft = pnum('wf', 0.9, 0, 1);
  const buckets = Math.max(16, Math.round(pnum('sb', 512, 16, 4096)));  // 连续曲线族的桶数
  const nA = order === 'spiral' || order === 'pinwheel' ? buckets : order === 'ring' ? nr : order === 'disc' ? nd : nw;
  const nB = nA === buckets ? 1 : order === 'ring' ? na : order === 'disc' ? 1 : nl;
  const total = nA * nB;
  const cellOf = new Int32Array(count);
  const counts = new Int32Array(total + 1);
  const rMax = radius > 0 ? radius : 1;
    for (let i = 0; i < count; i += 1) {
      // ★ 半径只用**平面内**距离（法向只影响极小修正），与 m23 polarOf 同口径。
      // ★★ 必须按**轴号**取中心分量（`c[ax.u]`），**不能**写死 `c[0]/c[1]`：
      //   主平面为 XZ 时（俯视地面场景，`ax={u:0,v:2}` —— 港大那类）V 轴是 z，
      //   写死下标会把 y 当 z 用 ⇒ 圆心整体偏移，同心环/扇形中心跑到模型外。
      const du = pos[3 * i + ax.u] - c[ax.u], dv = pos[3 * i + ax.v] - c[ax.v];
      const r = Math.sqrt(du * du + dv * dv) / rMax;
    let a = Math.atan2(dv, du) / (Math.PI * 2);
    if (a < 0) a += 1;
    if (order === 'wedge') { a -= rot; a -= Math.floor(a); }
    const clampI = (k: number, n: number) => (k < 0 ? 0 : k >= n ? n - 1 : k);
    let idx: number;
    if (order === 'ring') {
      const kr = clampI(Math.floor(r * nr), nr);
      const ka = clampI(Math.floor(a * na), na);
      idx = kr * na + ka;                                        // 环主序
    } else if (order === 'disc') {
      const kr = clampI(Math.floor(r * nd), nd);
      idx = kr;                                                  // 整环同时亮
    } else if (order === 'spiral') {
      // 阿基米德螺线 r + sk·a（与引擎 m23 同式）；超出的尾部并入最外桶
      const v = Math.min(1, r + sk * a);
      idx = clampI(Math.floor(v * buckets), buckets);
    } else if (order === 'pinwheel') {
      // 旋臂 frac(a·ar + r·sw) 主键 ×0.7 + r×0.3（与引擎 m23 同式）
      let arm = a * ar + r * sw; arm -= Math.floor(arm);
      const v = Math.min(1, arm * 0.7 + r * 0.3);
      idx = clampI(Math.floor(v * buckets), buckets);
    } else {
      const kw = clampI(Math.floor(a * nw), nw);
      const kl = clampI(Math.floor(r * nl), nl);
      idx = kw * nl + kl;                                        // 扇区主序（转动感）
    }
    cellOf[i] = idx;
    counts[idx + 1] += 1;
  }
  for (let k = 0; k < total; k += 1) counts[k + 1] += counts[k];
  const blockStart = counts.slice(0, total + 1);
  const cursor = counts.slice(0, total);
  const ord = new Uint32Array(count);
  for (let i = 0; i < count; i += 1) ord[cursor[cellOf[i]]++] = i;
  return { order: ord, blockStart, soft, total };
}
/** 三个策略共用的实现工厂：只差 order 口径 */
function polarStrategy(order: 'ring' | 'disc' | 'wedge' | 'spiral' | 'pinwheel'): FxStrategy {
  let cache: {
    pos: Float32Array | undefined; count: number; sig: string;
    order: Uint32Array; blockStart: Int32Array; soft: number; total: number;
  } | null = null;
return (slot, count, ctx) => {
  const pos = ctx?.positions, box = ctx?.bbox, c = ctx?.center, radius = ctx?.radius;
  // ★ 显式 typeof 守卫：TS 收不住 `!(radius > 0)`（它不排除 undefined）
  if (!pos || !box || !c || typeof radius !== 'number' || !(radius > 0) || count <= 0) {
    return stripe(slot, count, ctx);
  }
  const rMax = radius;                                   // 收窄：上面已排除 undefined/非正
  const span = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
  // ★ 守卫：只查**栅格面两轴**跨度（法向跨度合法可为 0，贴地平面点云全查会误杀）
  const ax = axesOf2(box);
  if (!(span[ax.u] > 0) || !(span[ax.v] > 0)) return stripe(slot, count, ctx);
  const p = ctx?.params || {};
  const sig = `${order}|${JSON.stringify(p)}|${c.map((v) => v.toFixed(6)).join(',')}|${rMax.toFixed(6)}`;
  if (!cache || cache.pos !== pos || cache.count !== count || cache.sig !== sig) {
    cache = { pos, count, sig, ...buildPolar(pos, count, box, c, rMax, p, order) };
  }
    const cc = cache;
    if (slot >= count || slot < 0) return count - 1;
    const bs2 = cc.blockStart;
    if (bs2.length < 2) return stripe(slot, count, ctx);
    let lo = 0, hi = bs2.length - 2;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bs2[mid] <= slot) lo = mid; else hi = mid - 1; }
    const start = bs2[lo], size = bs2[lo + 1] - start;
    if (size <= 0) return cc.order[slot];
    const r = slot - start;
    return cc.order[cc.soft > 0 ? start + spreadInBlock(r, size) : start + r];
  };
}
/**
 * ring —— 同心环（环内分扇区，块状往外推）
 * 参数：`?wbfxp=wr=6` 环数 / `ws=12` 每环扇区数 / `wf=0.9` 环内柔化
 */
export const ring = polarStrategy('ring');
/**
 * disc —— 磁盘（整环同时亮 ⇒ 雷达波纹一圈圈往外扫）
 * 参数：`?wbfxp=wd=8` 环数 / `wf=0.9` 环间柔化
 */
export const disc = polarStrategy('disc');
/**
 * wedge —— 扇形扫描（绕中心转一圈，扇区逐个推进）
 * 参数：`?wbfxp=ww=8` 扇区数 / `wl=2` 扇区内径向分层 / `wf=0.9` 扇区内柔化
 */
export const wedge = polarStrategy('wedge');
/**
 * spiral —— 阿基米德螺线（与引擎 m23 同式：r + sk·θ）
 * 参数：`?wbfxp=sk=0.35` 每整圈半径推进量
 */
export const spiral = polarStrategy('spiral');
/**
 * pinwheel —— 旋臂（与引擎 m23 同式：frac(a·ar + r·sw) 主键）
 * 参数：`?wbfxp=ar=3` 臂数 / `sw=0.5` 缠绕量
 */
export const pinwheel = polarStrategy('pinwheel');
registerStrategy('ring', ring);
registerStrategy('disc', disc);
registerStrategy('wedge', wedge);
registerStrategy('spiral', spiral);
registerStrategy('pinwheel', pinwheel);

// ── 3D 数学模板族（2026-10-04 晚，与引擎 m23 同式同源）───────────────────────
//   来源：three.js GeometryUtils.hilbert3D（MIT）/ Inigo Quilez 3D SDF 目录 /
//   Schwarz Gyroid 标准式（TPMS）。桌面栈签名是反向（slot→点下标），
//   故用「键 → 计数排序秩 → rankToIdx」工厂，与引擎的 rankBySplat 互为镜像。
function hash01(i: number, seed: number): number {
  let h = (i ^ seed) >>> 0;
  h = Math.imul(h, 0x27d4eb2d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  return (h ^ (h >>> 13)) / 4294967296;
}

/** 键序策略工厂：keyOf(i, ctx, pos) 返回「越小越先显形」的键；计数排序构造 rankToIdx。 */
function keyRankStrategy(
  keyOf: (i: number, ctx: FxContext, pos: Float32Array) => number,
  sigOf?: (ctx: FxContext) => string,
): FxStrategy {
  let cache: { pos: Float32Array | undefined; count: number; sig: string; rankToIdx: Uint32Array } | null = null;
  return (slot, count, ctx) => {
    const pos = ctx?.positions;
    if (!pos || count <= 0) return stripe(slot, count, ctx);
    const sig = sigOf ? sigOf(ctx) : '';
    if (!cache || cache.pos !== pos || cache.count !== count || cache.sig !== sig) {
      const B = 4096;
      const keys = new Float32Array(count);
      let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < count; i += 1) {
        let k = keyOf(i, ctx, pos);
        if (!Number.isFinite(k)) k = 0;
        keys[i] = k;
        if (k < mn) mn = k;
        if (k > mx) mx = k;
      }
      const counts = new Int32Array(B + 1);
      const scale = mx > mn ? B / (mx - mn) : 0;
      const bucket = new Int32Array(count);
      for (let i = 0; i < count; i += 1) {
        let b = ((keys[i] - mn) * scale) | 0;
        if (!(b >= 0)) b = 0; else if (b >= B) b = B - 1;
        bucket[i] = b;
        counts[b + 1] += 1;
      }
      for (let b = 0; b < B; b += 1) counts[b + 1] += counts[b];
      const rankToIdx = new Uint32Array(count);
      const cursor = counts.slice(0, B);
      for (let i = 0; i < count; i += 1) rankToIdx[cursor[bucket[i]]++] = i;
      cache = { pos, count, sig, rankToIdx };
    }
    if (slot < 0 || slot >= count) return count - 1;
    return cache.rankToIdx[slot];
  };
}

/** three.js hilbert3D（MIT，examples/jsm/utils/GeometryUtils.js）的纯数组版；
 *  已用「4096 格全覆盖 + 相邻步长恒为一格」断言独立验证。 */
function hilbert3DGen(cx: number, cy: number, cz: number, size: number, it: number,
  v0 = 0, v1 = 1, v2 = 2, v3 = 3, v4 = 4, v5 = 5, v6 = 6, v7 = 7): number[][] {
  const half = size / 2;
  const s = [
    [cx - half, cy + half, cz - half], [cx - half, cy + half, cz + half],
    [cx - half, cy - half, cz + half], [cx - half, cy - half, cz - half],
    [cx + half, cy - half, cz - half], [cx + half, cy - half, cz + half],
    [cx + half, cy + half, cz + half], [cx + half, cy + half, cz - half],
  ];
  const vec = [s[v0], s[v1], s[v2], s[v3], s[v4], s[v5], s[v6], s[v7]];
  if (--it >= 0) {
    return [
      ...hilbert3DGen(vec[0][0], vec[0][1], vec[0][2], half, it, v0, v3, v4, v7, v6, v5, v2, v1),
      ...hilbert3DGen(vec[1][0], vec[1][1], vec[1][2], half, it, v0, v7, v6, v1, v2, v5, v4, v3),
      ...hilbert3DGen(vec[2][0], vec[2][1], vec[2][2], half, it, v0, v7, v6, v1, v2, v5, v4, v3),
      ...hilbert3DGen(vec[3][0], vec[3][1], vec[3][2], half, it, v2, v3, v0, v1, v6, v7, v4, v5),
      ...hilbert3DGen(vec[4][0], vec[4][1], vec[4][2], half, it, v2, v3, v0, v1, v6, v7, v4, v5),
      ...hilbert3DGen(vec[5][0], vec[5][1], vec[5][2], half, it, v4, v3, v2, v5, v6, v1, v0, v7),
      ...hilbert3DGen(vec[6][0], vec[6][1], vec[6][2], half, it, v4, v3, v2, v5, v6, v1, v0, v7),
      ...hilbert3DGen(vec[7][0], vec[7][1], vec[7][2], half, it, v6, v5, v2, v1, v0, v3, v4, v7),
    ];
  }
  return vec;
}
let hilbertLUT: Int32Array | null = null;
function getHilbertLUT(): Int32Array {
  if (hilbertLUT) return hilbertLUT;
  const pts = hilbert3DGen(8, 8, 8, 16, 3);   // 4096 点，坐标 ∈ 奇数 [-7,23]
  const lut = new Int32Array(4096);
  for (let i = 0; i < pts.length; i += 1) {
    const cx = (pts[i][0] + 7) >> 1, cy = (pts[i][1] + 7) >> 1, cz = (pts[i][2] + 7) >> 1;
    lut[(cx << 8) | (cy << 4) | cz] = i;
  }
  hilbertLUT = lut;
  return lut;
}

/** 三维希尔伯特曲线扫描（`?wbfxp=` 无额外参数） */
export const hilbert = keyRankStrategy((i, ctx, pos) => {
  const bb = ctx?.bbox;
  if (!bb) return hash01(i, 0x9e3779b9);
  const sx = bb.max[0] - bb.min[0], sy = bb.max[1] - bb.min[1], sz = bb.max[2] - bb.min[2];
  if (!(sx > 0) || !(sy > 0) || !(sz > 0)) return hash01(i, 0x9e3779b9);
  const cx = Math.min(15, Math.max(0, Math.floor((pos[3 * i] - bb.min[0]) / sx * 16)));
  const cy = Math.min(15, Math.max(0, Math.floor((pos[3 * i + 1] - bb.min[1]) / sy * 16)));
  const cz = Math.min(15, Math.max(0, Math.floor((pos[3 * i + 2] - bb.min[2]) / sz * 16)));
  return getHilbertLUT()[(cx << 8) | (cy << 4) | cz] + hash01(i, 0x9e3779b9);
});

/** 施瓦茨 Gyroid 极小曲面（`?wbfxp=gk=` 周期数 0.5~8） */
export const gyroid = keyRankStrategy((i, ctx, pos) => {
  const bb = ctx?.bbox;
  if (!bb) return hash01(i, 0x9e3779b9);
  const sx = bb.max[0] - bb.min[0], sy = bb.max[1] - bb.min[1], sz = bb.max[2] - bb.min[2];
  if (!(sx > 0) || !(sy > 0) || !(sz > 0)) return hash01(i, 0x9e3779b9);
  const gk = typeof ctx.params?.gk === 'number' ? Math.max(0.5, Math.min(8, ctx.params.gk)) : 2.5;
  const TAU = Math.PI * 2;
  const x = TAU * gk * (pos[3 * i] - bb.min[0]) / sx;
  const y = TAU * gk * (pos[3 * i + 1] - bb.min[1]) / sy;
  const z = TAU * gk * (pos[3 * i + 2] - bb.min[2]) / sz;
  return Math.abs(Math.sin(x) * Math.cos(y) + Math.sin(y) * Math.cos(z) + Math.sin(z) * Math.cos(x));
});

/** 双螺旋 DNA（`?wbfxp=ht=` 圈数 1~20） */
export const helix = keyRankStrategy((i, ctx, pos) => {
  const bb = ctx?.bbox, c = ctx?.center;
  const radius = ctx?.radius;
  if (!bb || !c || typeof radius !== 'number' || !(radius > 0)) return hash01(i, 0x9e3779b9);
  const ax = axesOf2(bb);
  const ht = typeof ctx.params?.ht === 'number' ? Math.max(1, Math.min(20, ctx.params.ht)) : 5;
  const h = (pos[3 * i + ax.n] - c[ax.n]) / radius;
  const du = pos[3 * i + ax.u] - c[ax.u], dv = pos[3 * i + ax.v] - c[ax.v];
  let a = Math.atan2(dv, du) / (Math.PI * 2);
  if (a < 0) a += 1;
  let best = 1;
  for (let s = 0; s < 2; s += 1) {
    const ph = a - h * ht - s * 0.5;
    let d = ph - Math.floor(ph);
    if (d > 0.5) d = 1 - d;
    if (d < best) best = d;
  }
  const pr = Math.sqrt(du * du + dv * dv) / radius;
  return best * 1.0 + Math.abs(pr - 0.4) * 0.45 + pr * 0.05;   // ★ 链相位主导（与引擎 m23 同步定稿）
});

/** 环面脊线（Inigo Quilez sdTorus 骨架，`?wbfxp=tr=` 主环半径 0.1~0.8） */
export const torus = keyRankStrategy((i, ctx, pos) => {
  const bb = ctx?.bbox, c = ctx?.center;
  const radius = ctx?.radius;
  if (!bb || !c || typeof radius !== 'number' || !(radius > 0)) return hash01(i, 0x9e3779b9);
  const ax = axesOf2(bb);
  const tr = typeof ctx.params?.tr === 'number' ? Math.max(0.1, Math.min(0.8, ctx.params.tr)) : 0.4;
  const hn = (pos[3 * i + ax.n] - c[ax.n]) / radius;
  const du = pos[3 * i + ax.u] - c[ax.u], dv = pos[3 * i + ax.v] - c[ax.v];
  const pr = Math.sqrt(du * du + dv * dv) / radius;
  const dr = pr - tr;
  return Math.sqrt(dr * dr + hn * hn);
});

/**
 * 球面壳层（**空腔球壳**先现，再向内外长满；`?wbfxp=sr=` 壳半径 0.05~0.95）
 * 与 radial 的正相反：这里是一圈壳先结出来 ⇒ 与引擎 m23 `shell` 同式。
 */
export const shell = keyRankStrategy((i, ctx, pos) => {
  const c = ctx?.center, radius = ctx?.radius;
  if (!c || typeof radius !== 'number' || !(radius > 0)) return hash01(i, 0x9e3779b9);
  const sr = typeof ctx.params?.sr === 'number' ? Math.max(0.05, Math.min(0.95, ctx.params.sr)) : 0.55;
  const d = Math.hypot(pos[3 * i] - c[0], pos[3 * i + 1] - c[1], pos[3 * i + 2] - c[2]) / radius - sr;
  return d < 0 ? -d : d;
});

/** Gielis 超公式（n1=0.45, n2=n3=0.9，m 角数）半径 r(θ)，与引擎 m23 `superStar` 同式 */
function superStarR(px: number, py: number, m: number): number {
  const th = Math.atan2(py, px);
  const t = m * th * 0.25;
  const a = Math.abs(Math.cos(t)), b = Math.abs(Math.sin(t));
  const s = a ** 0.9 + b ** 0.9;
  return Math.max(1e-6, Math.pow(s, -1 / 0.45));
}

/**
 * shape:star —— 五角星轮廓先被"描"出来，再向内外填；`?wbfxp=st=` 角数 3~12
 * 与 shape:heart（SDF 描边族）同族但轮廓是**另一条解析曲线**。
 */
export const starShape = keyRankStrategy((i, ctx, pos) => {
  const c = ctx?.center, radius = ctx?.radius;
  if (!c || typeof radius !== 'number' || !(radius > 0)) return hash01(i, 0x9e3779b9);
  const m = typeof ctx.params?.st === 'number' ? Math.max(3, Math.min(12, Math.round(ctx.params.st))) : 5;
  const nx = (pos[3 * i] - c[0]) / radius, ny = (pos[3 * i + 1] - c[1]) / radius;
  const rad = superStarR(nx, ny, m);
  const e = (Math.hypot(nx, ny) - rad) / rad;
  return e < 0 ? -e : e;
});

/**
 * wave —— 主平面内两正交行波的**驻波节线**先出现（`?wbfxp=wk=` 周期数 0.5~16）
 * 观感：先浮出一张规则交错节线网格，再由节线向波腹填满（棋盘条纹，与 gyroid 的迷宫曲面不同）。
 */
export const wave = keyRankStrategy((i, ctx, pos) => {
  const bb = ctx?.bbox;
  if (!bb) return hash01(i, 0x9e3779b9);
  const ax = axesOf2(bb);
  const su = bb.max[ax.u] - bb.min[ax.u], sv = bb.max[ax.v] - bb.min[ax.v];
  if (!(su > 0) || !(sv > 0)) return hash01(i, 0x9e3779b9);
  const kw = typeof ctx.params?.wk === 'number' ? Math.max(0.5, Math.min(16, ctx.params.wk)) : 3;
  const uu = (pos[3 * i + ax.u] - bb.min[ax.u]) / su;
  const vv = (pos[3 * i + ax.v] - bb.min[ax.v]) / sv;
  const v = (Math.cos(Math.PI * 2 * kw * uu) + Math.cos(Math.PI * 2 * kw * vv)) * 0.5;
  return v < 0 ? -v : v;
});

/**
 * mobius —— 半扭结窄带先显形（`?wbfxp=mr=` 主环半径 / `mt=` 半扭结圈数 1~6）
 * 带面：主平面内半径≈mr 的一圈，法向高度随相位做 sin 摆动（绕一圈翻转 mt 个半周）。
 */
export const mobius = keyRankStrategy((i, ctx, pos) => {
  const bb = ctx?.bbox, c = ctx?.center, radius = ctx?.radius;
  if (!bb || !c || typeof radius !== 'number' || !(radius > 0)) return hash01(i, 0x9e3779b9);
  const ax = axesOf2(bb);
  const mr = typeof ctx.params?.mr === 'number' ? Math.max(0.1, Math.min(0.9, ctx.params.mr)) : 0.5;
  const tw = typeof ctx.params?.mt === 'number' ? Math.max(1, Math.min(6, Math.round(ctx.params.mt))) : 2;
  const du = pos[3 * i + ax.u] - c[ax.u], dv = pos[3 * i + ax.v] - c[ax.v];
  const pr = Math.sqrt(du * du + dv * dv) / radius;
  let a = Math.atan2(dv, du) / (Math.PI * 2);
  if (a < 0) a += 1;
  const hn = (pos[3 * i + ax.n] - c[ax.n]) / radius;
  const dr = pr - mr;
  const band = hn - 0.35 * Math.sin(Math.PI * tw * a);
  return Math.abs(dr) * 0.85 + Math.abs(band) * 0.6;
});

registerStrategy('hilbert', hilbert);
registerStrategy('gyroid', gyroid);
registerStrategy('helix', helix);
registerStrategy('torus', torus);
registerStrategy('shell', shell);
registerStrategy('shape:star', starShape);
registerStrategy('wave', wave);
registerStrategy('mobius', mobius);
registerStrategy('sequential', sequential);
registerStrategy('stripe', stripe);
registerStrategy('tile', tile);
registerStrategy('block', block);
registerStrategy('ring', ring);
registerStrategy('disc', disc);
registerStrategy('wedge', wedge);
registerStrategy('spiral', spiral);
registerStrategy('pinwheel', pinwheel);

/** 默认策略名（demo 口径） */
export const FX_DEFAULT = 'stripe';

/**
 * 解析当前策略名：URL `?wbfx=` > localStorage `wb:fx` > 默认。
 * 非浏览器环境（SSR/测试）返回默认，不抛错。
 */
export function resolveFxName(layer: 1 | 2 = 1): string {
  try {
    const key = layer === 2 ? 'wbfx2' : 'wbfx';
    const q = new URLSearchParams(location.search).get(key);
    if (q && hasStrategy(q)) return q;
    const ls = localStorage.getItem('wb:fx');
    if (ls && hasStrategy(ls)) return ls;
  } catch { /* ignore */ }
  return FX_DEFAULT;
}
