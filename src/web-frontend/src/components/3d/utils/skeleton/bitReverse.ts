/**
 * ★ bit-reversal 置换与「渐现写入序」纯函数
 *   （2026-09-26 从 pointCloudSkeleton.ts 拆出，纯函数无依赖 → 可独立单测）
 *
 * 为什么单独成模块：这两个序是整个渐进管线的「显示调度地基」，且**纯函数**
 * （无 THREE / 无 DOM / 无模块状态）——可独立单测、可独立论证正确性与性能。
 * 消费者：pointCloudSkeleton（骨架 reveal 调度）、loadSogs（打包写入序）。
 */

/**
 * ★ bit-reversal 置换（2026-09-25「处处均匀加密」升级的地基）：
 * perm[j] = j 的 B 位位反转（≥skCount 记 -1）。对 Morton 空间序数据，该序的任意前缀
 * 在空间上均匀铺满全场——按它调度骨架 reveal，填充过程从「空间扫掠锋面（半密半疏）」
 * 变成「全模型同步均匀变密」。解码仍按文件序（缓存友好），只改显示调度。
 */
export function buildBitReversePerm(skCount: number): Int32Array {
  const bits = Math.max(1, 32 - Math.clz32(Math.max(1, skCount - 1)));
  const perm = new Int32Array(1 << bits);
  for (let j = 0; j < perm.length; j += 1) {
    let x = j;
    let r = 0;
    for (let b = 0; b < bits; b += 1) {
      r = (r << 1) | (x & 1);
      x >>>= 1;
    }
    perm[j] = r < skCount ? r : -1;
  }
  return perm;
}

/**
 * ★ 条纹交错序（2026-09-27「全模型同步均匀变密」的显示调度，O(1) 内存版位反转）：
 * 把 [0,n) 等分为 stripes 段，第 k 次显示 = 段 (k mod stripes) 的第 floor(k/stripes) 个点。
 * 任意进度 p 的已显示集合 = 每段前 p×n/stripes 个点的并集 → 文件序数据（空间连续）也能
 * 全模型同步加密，消除「空间扫掠锋面 / 半密半疏」（用户 2026-09-27 截图实证的块状填充）。
 *
 * ★★ 双射修复（2026-09-29，幽灵间隔根因）：旧实现 `j = s×ceil(n/stripes) + floor(k/stripes)`
 *   在 stripes ∤ n 时**不是双射**——注释里「floor(k/stripes) < L_s ⟺ k < n」的证明搞反了
 *   约束方向：真实约束是 k < n 反过来限制 q。以 n=206232、stripes=256（base=806）为例：
 *   段 s 最后一行 q=805 的 k = s+206080，当 s ≥ 152 时 k ≥ n ⇒ 该槽位**永不被访问**
 *   （结构上 104 个洞；剪影/边缘通道会偶然补掉一部分，cat 实测剩 62 个）。
 *   后果：填充泵 `revealed` 永远差 62 追不上 `parsed` ⇒ 泵永不终止（每帧全量扫描烧 CPU，
 *   FPS 9~20 的来源）+ `waitFillDone` 每次烧满 8s 超时 ⇒ L3→纹理层的 4~8s 幽灵间隔，
 *   即用户持续反馈的「无缝衔接没实现」的真根因。
 *   修法 = 段长取「该段在 [0,n) 内实际拥有的 k 数」L_s = ceil((n−s)/stripes)，
 *   段偏移 = 前缀和 ⇒ 段划分 [0,n) 不重不漏，严格双射；段内均匀推进的观感性质不变。
 *   （offsets 按 n 缓存，O(1) 查询；泵每加载调数十万次，不能每次 O(stripes) 求和。）
 *
 * 对比 buildBitReversePerm：无需 2^B 大数组（76M 点要 536MB），无需跳过 -1 槽位。
 */
export const REVEAL_STRIPES = 256;

const stripedOffsetCache = new Map<string, Int32Array>();

function stripedOffsets(n: number, stripes: number): Int32Array {
  const key = `${n}:${stripes}`;
  let off = stripedOffsetCache.get(key);
  if (!off) {
    off = new Int32Array(stripes + 1);
    let acc = 0;
    for (let u = 0; u < stripes; u += 1) {
      off[u] = acc;
      acc += Math.ceil(Math.max(0, n - u) / stripes);
    }
    off[stripes] = acc;
    if (stripedOffsetCache.size > 8) stripedOffsetCache.clear();   // 换模型即弃，防膨胀
    stripedOffsetCache.set(key, off);
  }
  return off;
}

export function stripedIndex(k: number, n: number, stripes: number = REVEAL_STRIPES): number {
  if (n <= 0) return 0;
  if (k >= n) k = n - 1;                 // 调用方约定 k<n；钳位兜底（越界k映射段内末位）
  if (k < 0) k = 0;
  const s = k % stripes;
  const q = (k - s) / stripes;
  const off = stripedOffsets(n, stripes);
  return off[s] + q;                     // q < L_s（k<n 保证）⇒ j < off[s+1] ≤ n ✓
}

/**
 * ★★ 渐现写入序（2026-09-26 v2 定稿，可单测纯函数）：输入 Morton 位反转序（空间均匀），
 * 输出「中位尺寸桶最先、向两端扩散；桶内保持 Morton 均匀」的最终序。
 *
 * 演进史（两轮浏览器中段截图实测定案）：
 *   v0 纯 Morton 均匀序：疏密混合场景出漂浮大 blob——沙发/墙面=少数大高斯拼的表面，
 *      抽走一半邻居后剩余即大色斑（其域沙发 73.3万 splats 满屏碎片实测）；
 *   v1 尺寸升序（小先大后）：修了 blob，但小颗粒区（树叶/地板纹）独占前 2/3 进度，
 *      主体大颗粒表面最后才来——「点数涨、画面不变」= 用户实测的 80 多万还缺失；
 *   v2 中位扩散（当前）：任意进度 p 的已到集合 = 中位 ± p×32 桶 × 全空间均匀 →
 *      主体表面早期就有代表点（面感先立住），细节与极端大块随进度补齐，两头都不缺。
 *
 * 不变量（单测锁死，pointCloudSkeleton.test.ts）：
 *   I1 双射：输出是 0..n-1 的排列，writeSlot 无重无漏；
 *   I2 桶序单调：沿输出序的桶秩（SIZE_BUCKET_ORDER 位次）非降；
 *   I3 桶内保序：同桶内点的相对次序与输入（Morton 序）一致；
 *   I4 恒等：全部同桶时输出 = 输入；
 *   I5 中位最先：首点 = 中位桶 32；前 1/8 桶号距中位 ≤4；最小桶 0 殿后。
 */
/**
 * ★ 渐现桶间顺序（v2，2026-09-26）：中位尺寸桶 32 最先，向 63/0 两端交替扩散。
 * v1「纯尺寸升序（小先大后）」被中段截图实测否决：小颗粒区（树叶/地板纹）独占前 2/3
 * 进度，主体大颗粒表面（沙发/地毯）最后才出现——「点数涨、画面不变」= 用户实测的
 * 80 多万还缺失。中位交错下任意进度 p 的已到集合 = 中位 ± p×32 桶 × 桶内 Morton
 * 均匀 → 主体表面早期就有代表点（面感先立住），细节与极端大块随进度补齐。
 */
export const SIZE_BUCKET_ORDER: Readonly<Uint8Array> = (() => {
  const o = new Uint8Array(64);
  o[0] = 32;
  for (let d = 1; d <= 31; d += 1) { o[2 * d - 1] = 32 + d; o[2 * d] = 32 - d; }
  o[63] = 0;
  return o;
})();

export function orderSlotsBySize(mortonOrdered: Uint32Array, sizeBkt: Uint8Array): Uint32Array {
  const n = mortonOrdered.length;
  const cnt = new Uint32Array(65);
  for (let i = 0; i < n; i += 1) cnt[sizeBkt[mortonOrdered[i]] + 1] += 1;
  // 按桶序（中位扩散）重排各桶的 slot 区段起点
  const fill = new Uint32Array(64);
  let acc = 0;
  for (let k = 0; k < 64; k += 1) {
    const b = SIZE_BUCKET_ORDER[k];
    fill[b] = acc;
    acc += cnt[b + 1];
  }
  const out = new Uint32Array(n);
  for (let i = 0; i < n; i += 1) {
    const p = mortonOrdered[i];
    out[fill[sizeBkt[p]]] = p;
    fill[sizeBkt[p]] += 1;
  }
  return out;
}

/** log-体积 → 64 桶（可单测纯函数）：按 [min,max] 均匀分桶；全同值时 span 兜底为 1 */
export function buildSizeBuckets(logVols: Float32Array): Uint8Array {
  let lgMin = Infinity;
  let lgMax = -Infinity;
  for (let i = 0; i < logVols.length; i += 1) {
    if (logVols[i] < lgMin) lgMin = logVols[i];
    if (logVols[i] > lgMax) lgMax = logVols[i];
  }
  const span = lgMax - lgMin || 1;
  const bkt = new Uint8Array(logVols.length);
  for (let i = 0; i < logVols.length; i += 1) {
    bkt[i] = Math.min(63, Math.floor(((logVols[i] - lgMin) / span) * 64));
  }
  return bkt;
}

/**
 * ★★ 渐现写入序不变量卫兵（2026-09-26 安全机制第一道）：管线任何改动若破坏不变量，
 * 加载日志立即红字报警（不抛异常——渲染继续，但问题当场暴露而非「排查很久」）。
 * O(n) 一趟，600 万点 ~20ms。第二道 = e2e 视觉冒烟（scripts/verify-progressive.mjs）。
 */
export function assertWriteSlotInvariants(
  writeSlot: Uint32Array,
  sizeBkt: Uint8Array | null,
  label: string,
): void {
  const n = writeSlot.length;
  const seen = new Uint8Array(n);
  let dup = 0;
  let oob = 0;
  for (let i = 0; i < n; i += 1) {
    const s = writeSlot[i];
    if (s >= n) oob += 1;
    else if (seen[s]) dup += 1;
    else seen[s] = 1;
  }
  let nonMono = 0;
  if (sizeBkt) {
    // ⚠ writeSlot 是「点→槽」逆置换；沿槽检查单调必须先反演成「槽→点」
    //   （首版卫兵搞反方向，误报 179 万条非单调——冒烟脚本当天抓出，见其价值）
    //   v2 桶序是「中位扩散」而非全升序 → 单调性按桶秩（SIZE_BUCKET_ORDER 中的位次）检查
    const rank = new Uint8Array(64);
    for (let k = 0; k < 64; k += 1) rank[SIZE_BUCKET_ORDER[k]] = k;
    const slotPoint = new Uint32Array(n);
    for (let i = 0; i < n; i += 1) slotPoint[writeSlot[i]] = i;
    let prev = -1;
    for (let s = 0; s < n; s += 1) {
      const r = rank[sizeBkt[slotPoint[s]]];
      if (r < prev) nonMono += 1;
      else prev = r;
    }
  }
  if (dup || oob || nonMono) {
    console.error(
      `⚠️ [${label}] 写入序不变量被破坏！双射冲突 ${dup}、越界 ${oob}、桶序非单调 ${nonMono}（n=${n}）——` +
        `最近改动了 orderSlotsBySize / buildSizeBuckets / Morton 排序？见本文件不变量注释`,
    );
  }
}
