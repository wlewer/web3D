/**
 * _verify-fx-shapes —— 15 个显形模板的「算法准确性 + 撞型度」离线取证
 * =====================================================================
 * 回答用户两个问题：
 *   ① 「这几个模板算法是否都准确」→ C 段：**规格对照 oracle**
 *      按各策略**文档化的数学定义**独立重写一份键函数（spec），与引擎实现逐点比
 *      较秩相关 ρ。ρ≈1 ⇒ 实现与数学定义一致（算法准确）；ρ 明显低 ⇒ 抄错/写错。
 *   ② 「有些看着很相似」→ D 段：**Jaccard 撞型矩阵**（20/40/60/80% 水位平均）
 *
 * ── 三个已踩过的坑（本版全部修掉）────────────────────────────────────────
 *  坑1（旧版 C 段整体废掉）：用「手搓目标点集 + 目标点显形秩百分位」判准确性，
 *     连错 3 次，每次都是**测试侧**目标构造/归一化错位（参考盒 vs 装配后盒差 1.1×；
 *     block 目标点到中心而非栅格第 0 块）⇒ 把「测试写错」报成「算法不准」。
 *     ⇒ 改为对照 oracle：不依赖目标点集，只依赖「spec 与实现是否同解」。
 *  坑2（B 段判据写反）：「每个格恰 2 个空间邻居」是错的——所有格都有 LUT 值，
 *     内格的 6 个空间邻居必然都有值 ⇒ 永远 ≠2。真判据是：曲线序 t−1 与 t 对应的
 *     两个**格**，必须在网格上曼哈顿距离 = 1（相邻才叫连续曲线）。
 *  坑3（E 段阴性对照失效）：在**各向同性**立方体上做「写死主平面为 XY」的变异，
 *     因为三轴等宽、blockAxes 选中 ZY，XY 与 ZY 在球对称点集上几乎同解
 *     ⇒ ρ=0.996 ⇒ 判据看起来没判别力（其实是**变异本身无效**）。
 *     ⇒ C/E 段改跑**两个点集**：各向同性立方体（中性）+ 各向异性薄板（x/z 宽、y 薄，
 *       法向必为 Y ⇒ 主平面 XZ），轴错只有在薄板上才暴露；E 段命中条件改为
 *       「任一点集上 ρ 掉下去」。
 *
 * 取证纪律（本项目红线）：
 *   · 每条判据自带**阴性对照**（故意写错 ⇒ 必红），缺一即假绿 → E 段
 *   · 判据阈值先看跑间 dispersion 再定，不凭手感
 *   · 红线：显形序必须严格双射（终态缺点 = 事故）→ A 段
 *
 * 用法：node scripts/_verify-fx-shapes.mjs
 * 依赖：vm 加载**真实引擎源码** m23-wb-strategies.js（零 mock）
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const M23 = path.resolve(HERE, '../../../backend/static/supersplat-viewer26/mods/m23-wb-strategies.js');

const src = fs.readFileSync(M23, 'utf8');
const win = {};
const sandbox = {
  console: { log() {}, warn() {}, error() {} },
  performance: { now: () => Date.now() },
  location: { search: '?wbfx=radial' },
  setInterval: () => 0,
  window: win,
  Math, Number, Array, Object, Float32Array, Float64Array, Int32Array, Uint32Array, Set, Infinity, isFinite
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'm23-wb-strategies.js' });

const reg = win.__wbStrategies;
const denseBox = win.__wbStrategiesDenseBox;
const blockAxes = win.__wbStrategiesBlockAxes;
if (!reg || !denseBox) {
  console.error('✗ 引擎码未暴露 __wbStrategies / __wbStrategiesDenseBox');
  process.exit(1);
}
const NAMES = Object.keys(reg);

// ── 1. 秩工具（自建，与引擎 buildRankFromKeys 同形：归一化 + 计数排序）─────
const B = 65536;
function rankOf(keys, n) {
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < n; i += 1) {
    let v = keys[i];
    if (!isFinite(v)) v = 0;
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  const sp = mx - mn;
  const norm = sp > 1e-9 ? new Float64Array(n) : null;
  if (norm) for (let i = 0; i < n; i += 1) norm[i] = (keys[i] - mn) / sp;
  const s = norm || keys;
  const cnt = new Uint32Array(B + 1);
  for (let i = 0; i < n; i += 1) { let q = (s[i] * B) | 0; if (q < 0) q = 0; else if (q >= B) q = B - 1; cnt[q + 1] += 1; }
  for (let q = 0; q < B; q += 1) cnt[q + 1] += cnt[q];
  const cur = new Uint32Array(B);
  for (let q = 0; q < B; q += 1) cur[q] = cnt[q];
  const rank = new Uint32Array(n);
  for (let i = 0; i < n; i += 1) {
    let q = (s[i] * B) | 0; if (q < 0) q = 0; else if (q >= B) q = B - 1;
    rank[i] = cur[q]++;
  }
  return rank;
}
function pearson(a, b, n) {
  let sa = 0, sb = 0;
  for (let i = 0; i < n; i += 1) { sa += a[i]; sb += b[i]; }
  const ma = sa / n, mb = sb / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i += 1) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return num / Math.sqrt(da * db || 1e-12);
}
function spearman(a, b, n) { return pearson(a, b, n); }

// ── 2. 两个点集 ────────────────────────────────────────────────────────────
let seed = 20261004;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
function cloud(n, extent) {
  const p = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) for (let k = 0; k < 3; k += 1) p[3 * i + k] = rnd() * 2 * extent[k] - extent[k];
  return p;
}
const DS = [
  { name: 'cube(各向同性)', ext: [1, 1, 1] },
  { name: 'slab(各向异性 x/z宽 y薄)', ext: [1, 0.28, 1] }
];
const DATASETS = DS.map((d) => {
  const n = d.ext[0] === 1 ? 120000 : 90000;
  const pts = cloud(n, d.ext);
  const box = denseBox(pts, n);
  const ctx = {
    positions: pts, center: box.center, radius: box.radius, count: n, time: 0,
    bbox: { min: box.lo, max: box.hi }, params: {}, noiseFreq: 12, hasPositions: true
  };
  const keys = {}, ranks = {}, bijective = {};
  for (const nm of NAMES) {
    const k = new Float64Array(n);
    for (let i = 0; i < n; i += 1) k[i] = reg[nm](i, ctx);
    const r = rankOf(k, n);
    const seen = new Uint8Array(n);
    let ok = true;
    for (let i = 0; i < n; i += 1) { if (seen[r[i]] || r[i] >= n) { ok = false; break; } seen[r[i]] = 1; }
    keys[nm] = k; ranks[nm] = r; bijective[nm] = ok;
  }
  return { ...d, n, pts, box, ctx, keys, ranks, bijective, AX: blockAxes(ctx.bbox) };
});

console.log('═══ FX 模板算法取证（真实引擎码，零 mock）═══');
for (const d of DATASETS) {
  console.log(`  点集 ${d.name.padEnd(26)} N=${d.n}  密集盒 radius=${d.box.radius.toFixed(3)}  主平面 u${d.AX.u}/v${d.AX.v}/法向${d.AX.n}`);
}
console.log('');

// ── 3. A 段：双射 + 结构度（红线 + 粗筛）──────────────────────────────────
// 结构度 = 1 − 块内方差/总方差（8³ 分块）。random≈0 = 无空间结构基线。
function structOf(D, keys) {
  const n = D.n, p = D.pts, lo = D.box.lo, hi = D.box.hi;
  const cell = (i) => {
    let c = 0;
    for (let k = 0; k < 3; k += 1) {
      let g = Math.floor((p[3 * i + k] - lo[k]) / ((hi[k] - lo[k]) / 8));
      if (!(g >= 0)) g = 0; else if (g > 7) g = 7;
      c = c * 8 + g;
    }
    return c;
  };
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < n; i += 1) { const v = keys[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
  const sp = (mx - mn) || 1;
  const sum = new Float64Array(512), sum2 = new Float64Array(512), tot = new Float64Array(512);
  let vAll = 0;
  for (let i = 0; i < n; i += 1) {
    const v = (keys[i] - mn) / sp, c = cell(i);
    sum[c] += v; sum2[c] += v * v; tot[c] += 1; vAll += (v - 0.5) * (v - 0.5);
  }
  let vIn = 0;
  for (let c = 0; c < 512; c += 1) {
    if (tot[c] < 2) continue;
    const m = sum[c] / tot[c];
    vIn += (sum2[c] / tot[c] - m * m) * tot[c];
  }
  return vAll > 0 ? 1 - vIn / vAll : 0;
}
console.log('【A】双射（终态不缺点）+ 空间结构度');
for (const D of DATASETS) {
  const parts = NAMES.map((nm) => {
    const v = structOf(D, D.keys[nm]);
    return { nm, v, ok: D.bijective[nm] };
  }).sort((a, b) => b.v - a.v);
  const allBio = parts.every((x) => x.ok);
  console.log(`  · ${D.name}：双射 ${parts.filter((x) => x.ok).length}/${NAMES.length} ${allBio ? '✅' : '❌'}`);
  console.log('     ' + parts.map((x) => `${x.nm}=${x.v.toFixed(3)}${x.ok ? '' : '(✗双射)'}`).join('  '));
}
console.log('');

// ── 4. B 段：hilbert LUT 反演 ─────────────────────────────────────────────
// 反演口径：hilbert 键 = LUT序 + [0,1) 抖动 ⇒ 只能反演（逐格心喂策略，键整部=曲线序）。
// 真判据：曲线序 t−1 与 t 的两个**格**必须网格曼哈顿距离 = 1（相邻才叫连续曲线）。
console.log('【B】hilbert 曲线 LUT 反演（相邻序对应的格必须空间相邻 ⇒ 真空间填充曲线）');
{
  const D = DATASETS[0], f = reg.hilbert, n = D.box.hi;
  const G = 16, M = G * G * G;
  const cpos = new Float32Array(3 * M);
  for (let gi = 0; gi < M; gi += 1) {
    const cx = (gi >> 8) & 15, cy = (gi >> 4) & 15, cz = gi & 15;
    cpos[3 * gi] = D.box.lo[0] + (cx + 0.5) / G * (n[0] - D.box.lo[0]);
    cpos[3 * gi + 1] = D.box.lo[1] + (cy + 0.5) / G * (n[1] - D.box.lo[1]);
    cpos[3 * gi + 2] = D.box.lo[2] + (cz + 0.5) / G * (n[2] - D.box.lo[2]);
  }
  const save = D.ctx.positions;
  D.ctx.positions = cpos;
  const k = new Float64Array(M);
  for (let gi = 0; gi < M; gi += 1) k[gi] = f(gi, D.ctx);
  D.ctx.positions = save;
  const lut = new Int32Array(M).fill(-1);
  for (let gi = 0; gi < M; gi += 1) {
    const o = Math.floor(k[gi]);
    if (o >= 0 && o < M) lut[gi] = o;
  }
  const uniq = new Set();
  for (let gi = 0; gi < M; gi += 1) if (lut[gi] >= 0) uniq.add(lut[gi]);
  const gridOf = new Int32Array(M).fill(-1);
  for (let gi = 0; gi < M; gi += 1) if (lut[gi] >= 0) gridOf[lut[gi]] = gi;
  let step1 = 0, breakAt = -1;
  for (let t = 1; t < M; t += 1) {
    const a = gridOf[t - 1], b = gridOf[t];
    if (a < 0 || b < 0) break;
    const d = Math.abs(((a >> 8) & 15) - ((b >> 8) & 15))
      + Math.abs(((a >> 4) & 15) - ((b >> 4) & 15))
      + Math.abs((a & 15) - (b & 15));
    if (d === 1) step1 += 1; else if (breakAt < 0) breakAt = t;
  }
  const ok = uniq.size === M && step1 === M - 1;
  console.log(`  ${ok ? '✅' : '❌'} 反演格=${M}  互异曲线序=${uniq.size}/${M}  相邻序=空间相邻的步数=${step1}/${M - 1}${breakAt >= 0 ? `  首个断链序=${breakAt}` : ''}`);
  console.log('');
}

// ── 5. C 段：规格对照 oracle（★ 算法是否准确）────────────────────────────
console.log('【C】规格对照 oracle：spec（按文档数学独立实现）vs 引擎实现 的秩相关 ρ');
function makeSpecs(D) {
  const ctx = D.ctx, AX = D.AX, TAU = Math.PI * 2;
  const polar = (i) => {
    const dx = D.pts[3 * i + AX.u] - ctx.center[AX.u];
    const dy = D.pts[3 * i + AX.v] - ctx.center[AX.v];
    let a = Math.atan2(dy, dx) / TAU; if (a < 0) a += 1;
    return { r: Math.hypot(dx, dy) / ctx.radius, a };
  };
  const clamp = (k, hiN) => Math.min(hiN - 1, Math.max(0, k));
  const wrap01 = (v) => v - Math.floor(v);
  return {
    'sequential': (i) => i / D.n,
    'radial': (i) => Math.hypot(D.pts[3 * i] - ctx.center[0], D.pts[3 * i + 1] - ctx.center[1], D.pts[3 * i + 2] - ctx.center[2]) / ctx.radius,
    'block': (i) => {
      const bb = ctx.bbox, spanU = bb.max[AX.u] - bb.min[AX.u], spanV = bb.max[AX.v] - bb.min[AX.v];
      const nU = 12, nV = Math.max(1, Math.round(12 * spanV / spanU));
      const cu = clamp(Math.floor((D.pts[3 * i + AX.u] - bb.min[AX.u]) / (spanU / nU)), nU);
      const cv = clamp(Math.floor((D.pts[3 * i + AX.v] - bb.min[AX.v]) / (spanV / nV)), nV);
      return (cv * nU + cu) / (nU * nV);
    },
    'ring': (i) => {
      const { r, a } = polar(i);
      return (clamp(Math.floor(r * 6), 6) * 12 + clamp(Math.floor(a * 12), 12)) / 72;
    },
    'disc': (i) => { const { r } = polar(i); return clamp(Math.floor(r * 8), 8) / 8; },
    'wedge': (i) => {
      const { r, a } = polar(i);
      return (clamp(Math.floor(wrap01(a) * 8), 8) * 2 + clamp(Math.floor(r * 2), 2)) / 16;
    },
    'spiral': (i) => { const { r, a } = polar(i); return Math.min(1, r + 0.35 * a); },
    'pinwheel': (i) => {
      const { r, a } = polar(i);
      return wrap01(a * 3 + r * 0.5) * 0.7 + r * 0.3;
    },
    'gyroid': (i) => {
      const bb = ctx.bbox, gk = 2.5, TAU2 = TAU;
      const x = TAU2 * gk * (D.pts[3 * i] - bb.min[0]) / (bb.max[0] - bb.min[0]);
      const y = TAU2 * gk * (D.pts[3 * i + 1] - bb.min[1]) / (bb.max[1] - bb.min[1]);
      const z = TAU2 * gk * (D.pts[3 * i + 2] - bb.min[2]) / (bb.max[2] - bb.min[2]);
      return Math.abs(Math.sin(x) * Math.cos(y) + Math.sin(y) * Math.cos(z) + Math.sin(z) * Math.cos(x));
    },
    'helix': (i) => {
      const { r, a } = polar(i);
      const h = (D.pts[3 * i + AX.n] - ctx.center[AX.n]) / ctx.radius;
      let best = 1;
      for (let s = 0; s < 2; s += 1) {
        let d2 = wrap01(a - h * 5 - s * 0.5);
        if (d2 > 0.5) d2 = 1 - d2;
        if (d2 < best) best = d2;
      }
      return best + Math.abs(r - 0.4) * 0.45 + r * 0.05;
    },
    'torus': (i) => {
      const { r } = polar(i);
      const hn = (D.pts[3 * i + AX.n] - ctx.center[AX.n]) / ctx.radius;
      const dr = r - 0.4;
      return Math.sqrt(dr * dr + hn * hn);
    },
    'shape:heart': (i) => {
      const nx = (D.pts[3 * i] - ctx.center[0]) / ctx.radius, ny = (D.pts[3 * i + 1] - ctx.center[1]) / ctx.radius;
      const a = nx * nx + ny * ny - 1;
      return Math.abs(a * a * a - nx * nx * ny * ny * ny);
    },
    // ↓ 2026-10-04 新增的 4 个正交族模板（spec 照上面策略注释里的公式独立写一遍）
    'shell': (i) => {
      const r = ctx.radius || 1;
      const d = Math.hypot(D.pts[3 * i] - ctx.center[0], D.pts[3 * i + 1] - ctx.center[1], D.pts[3 * i + 2] - ctx.center[2]) / r - 0.55;
      return d < 0 ? -d : d;
    },
    'shape:star': (i) => {
      const r = ctx.radius || 1;
      const nx = (D.pts[3 * i] - ctx.center[0]) / r, ny = (D.pts[3 * i + 1] - ctx.center[1]) / r;
      const th = Math.atan2(ny, nx), t = 5 * th * 0.25;
      const a = Math.abs(Math.cos(t)), b = Math.abs(Math.sin(t));
      const s = a ** 0.9 + b ** 0.9;              // n1=0.45, n2=n3=0.9
      const rad = Math.max(1e-6, Math.pow(s, -1 / 0.45));
      const e = (Math.hypot(nx, ny) - rad) / rad;
      return e < 0 ? -e : e;
    },
    'wave': (i) => {
      const bb = ctx.bbox, ax = blockAxes(bb), W = Math.PI * 2;
      const su = bb.max[ax.u] - bb.min[ax.u], sv = bb.max[ax.v] - bb.min[ax.v];
      const uu = (D.pts[3 * i + ax.u] - bb.min[ax.u]) / su, vv = (D.pts[3 * i + ax.v] - bb.min[ax.v]) / sv;
      const v = (Math.cos(W * 3 * uu) + Math.cos(W * 3 * vv)) * 0.5;
      return v < 0 ? -v : v;
    },
    'mobius': (i) => {
      const { r, a } = polar(i);
      const hn = (D.pts[3 * i + AX.n] - ctx.center[AX.n]) / ctx.radius;
      const dr = r - 0.5, band = hn - 0.35 * Math.sin(Math.PI * 2 * a);
      return Math.abs(dr) * 0.85 + Math.abs(band) * 0.6;
    }
  };
}
const SPEC = { 'random': null, 'hilbert': null, 'noise': null, ...makeSpecs(DATASETS[0]) };

/**
 * ★ 阈值必须**按键的基数分档**，不能一刀切 0.98。
 *   低基数策略（键只有几层，如 disc = floor(r·8)/8 共 8 层）的柔化抖动幅度是
 *   `wf × 层间距`（默认 wf=0.9）⇒ 同层点被彻底打乱 ⇒ 秩相关必然从 1.0 掉到 ~0.96。
 *   这是**设计意图（块内柔）不是公式偏差**；若一刀切 0.98 会把合法的柔化判成错。
 *   ⇒ 基数 ≤16 档用 0.90（仍能抓住所有变异：disc→radial 变异实测 0.773 / 0.966），
 *     基数 >16 档用 0.98（抖动只占 1/65536 桶，抓得住抄错）。
 */
const RHO_MIN_LO = 0.90, RHO_MIN_HI = 0.98;
function rhoMin(nm) { return cardOf(nm) <= 16 ? RHO_MIN_LO : RHO_MIN_HI; }
/** 键的有效层数：不同键值的**整数层**去重数（抖动不改层数） */
const CARD = {};
{
  const D = DATASETS[0];
  for (const nm of NAMES) {
    if (nm === 'random') { CARD[nm] = 1e6; continue; }
    // ★ 必须用**无抖动的参考键**去数层数：拿带柔化的实现键去数，抖动会把每层
    //   摊成 0.9×层距 → 1024 量化下 8 层能数出 ~900 个「层」，阈值档就选错。
    const sk = SPEC[nm] ? (() => { const a = new Float64Array(D.n); for (let i = 0; i < D.n; i += 1) a[i] = SPEC[nm](i); return a; })() : D.keys[nm];
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < D.n; i += 1) { const v = sk[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
    const sp = (mx - mn) || 1;
    const st = new Set();
    for (let i = 0; i < D.n; i += 1) st.add(Math.floor((sk[i] - mn) / sp * 1024));
    CARD[nm] = st.size;
  }
}
const cardOf = (nm) => CARD[nm];
const rhoTable = {};
let eOK = 0;            // 阴性对照命中数（E 段 ++）
let dup = [];           // 撞型对（D 段填）
const MUT = [];         // 阴性对照条目数（E 段 push）
let fail = [];          // 规格不一致项（C 段填）
for (const D of DATASETS) {
  const S = { ...makeSpecs(D) };
  const row = {};
  for (const nm of NAMES) {
    if (!S[nm]) { row[nm] = null; continue; }
    const sk = new Float64Array(D.n);
    for (let i = 0; i < D.n; i += 1) sk[i] = S[nm](i);
    row[nm] = spearman(rankOf(sk, D.n), D.ranks[nm], D.n);
  }
  rhoTable[D.name] = row;
  const line = NAMES.filter((x) => row[x] !== null)
    .map((x) => `${x}=${row[x].toFixed(4)}${row[x] >= rhoMin(x) ? '' : '(✗)'}`);
  console.log(`  · ${D.name}`);
  for (let i = 0; i < line.length; i += 4) console.log('     ' + line.slice(i, i + 4).join('  '));
}
console.log('  · 各策略键的层数（决定阈值档）：' + NAMES.map((x) => `${x}=${cardOf(x)}`).join(' '));
console.log('');
{
  // 汇总：任一点集上都没掉出阈值才算准
  fail = [];
  const worst = {};
  for (const nm of NAMES) {
    const vals = Object.values(rhoTable).map((t) => t[nm]).filter((v) => v !== null && v !== undefined);
    if (!vals.length) continue;
    worst[nm] = Math.min(...vals);
    if (worst[nm] < rhoMin(nm)) fail.push(`${nm}(最低ρ=${worst[nm].toFixed(4)} < ${rhoMin(nm)} @${Object.entries(rhoTable).find(([, t]) => t[nm] === worst[nm])[0]})`);
  }
  console.log(`  → 规格一致性：${Object.keys(worst).length - fail.length} 项通过${fail.length ? ` / ${fail.length} 不通过：${fail.join(', ')}` : ' / 0 不通过'}`);
}

// C2：noise 的独立判据 —— 空间平滑度（近邻 Δkey 必须远小于 random）
console.log('  [C2] noise 平滑度（同格近邻 |Δkey| 须 < random 的 0.5×）');
{
  const D = DATASETS[0], n = D.n;
  const grid = new Map();
  for (let i = 0; i < n; i += 1) {
    const key = `${Math.floor(D.pts[3 * i] / 0.05)},${Math.floor(D.pts[3 * i + 1] / 0.05)},${Math.floor(D.pts[3 * i + 2] / 0.05)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(i);
  }
  const avgOf = (nm) => {
    const k = D.keys[nm];
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < n; i += 1) { const v = k[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
    const sp = (mx - mn) || 1;
    let sum = 0, cnt = 0;
    for (const [, arr] of grid) {
      for (let a = 0; a < arr.length; a += 1) for (let b = a + 1; b < arr.length; b += 1) {
        sum += Math.abs((k[arr[a]] - mn) / sp - (k[arr[b]] - mn) / sp); cnt += 1;
      }
    }
    return cnt ? sum / cnt : NaN;
  };
  const dn = avgOf('noise'), dr = avgOf('random');
  console.log(`  ${dn < dr * 0.5 ? '✅' : '❌'} noise 近邻 Δ=${dn.toExponential(2)}  vs random Δ=${dr.toExponential(2)}`);
  console.log('');
}

// ── 6. D 段：撞型矩阵 ──────────────────────────────────────────────────────
console.log('【D】撞型矩阵：同一水位下两策略**显形点集**的 Jaccard（>0.60 视为撞型）');
{
  dup = [];
  const D = DATASETS[0], n = D.n, LEVELS = [0.2, 0.4, 0.6, 0.8];
  const jaccAt = (x, y) => {
    let sum = 0;
    for (const L of LEVELS) {
      const m = Math.max(1, Math.round(n * L));
      let inter = 0, uni = 0;
      for (let i = 0; i < n; i += 1) {
        const ax = D.ranks[x][i] < m, ay = D.ranks[y][i] < m;
        if (ax || ay) uni += 1;
        if (ax && ay) inter += 1;
      }
      sum += inter / (uni || 1);
    }
    return sum / LEVELS.length;
  };
  const pairs = [];
  for (let a = 0; a < NAMES.length; a += 1) for (let b = a + 1; b < NAMES.length; b += 1)
    pairs.push([NAMES[a], NAMES[b], jaccAt(NAMES[a], NAMES[b])]);
  pairs.sort((p, q) => q[2] - p[2]);
  console.log('  Top10 撞型：');
  for (const [x, y, j] of pairs.slice(0, 10)) console.log(`    ${j.toFixed(3)}  ${x} ≈ ${y}`);
  for (const p of pairs) if (p[2] > 0.60) dup.push(`${p[0]}≈${p[1]} ${p[2].toFixed(3)}`);
  console.log(`  → 撞型对（>0.60）共 ${dup.length} 组：${dup.join('  ')}`);
  console.log('');
}

// ── 6.5 E2：谁是「radial 的变体」？（直接答用户「有些看着很相似」）──────────
//   disc 的键 = floor(r·8)/8 —— 是 radial 键（r/R）的**阶梯量化** ⇒ 本质同族。
//   用 ρ(strategy, radial) 给 15 个模板按「径向单调度」排个序，一眼看穿谁在撞型。
console.log('【E2】径向单调度 ρ(策略, radial)：越接近 ±1 ⇒ 越等价于「由内向外」，必撞型');
{
  const D = DATASETS[0], rows = [];
  for (const nm of NAMES) rows.push([nm, spearman(D.ranks[nm], D.ranks.radial, D.n)]);
  rows.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  for (const [nm, r] of rows) {
    const tag = Math.abs(r) > 0.85 ? '★同族' : Math.abs(r) > 0.6 ? '·偏族' : '';
    console.log(`  ${nm.padEnd(13)} ρ=${r.toFixed(3)} ${tag}`);
  }
  console.log('');
}

// ── 7. E 段：阴性对照（证 C 段判据有判别力）──────────────────────────────
console.log('【E】阴性对照：把 spec 故意写错 ⇒ ρ 必须掉下去（否则 C 段是假绿）');
{
  const specOf = makeSpecs;
  MUT.push(
    { name: 'disc', desc: 'spec 用「三维欧氏距」当椭圆率（退化成 radial）', fn: (D, S) => S.radial },
    { name: 'wedge', desc: 'spec 写死主平面 XY（无视自动轴选择——历史上真踩过）', fn: (D, S) => {
      const TAU = Math.PI * 2, ctx = D.ctx;
      return (i) => {
        const dx = D.pts[3 * i] - ctx.center[0], dy = D.pts[3 * i + 1] - ctx.center[1];
        const r = Math.hypot(dx, dy) / ctx.radius;
        let a = Math.atan2(dy, dx) / TAU; if (a < 0) a += 1;
        const kw = Math.min(7, Math.floor(a * 8)), kl = Math.min(1, Math.floor(r * 2));
        return (kw * 2 + kl) / 16;
      };
    } },
    { name: 'torus', desc: 'spec 主环半径 0.4 → 0.8（写超出范围的值）', fn: (D, S) => (i) => {
      const AX = D.AX, ctx = D.ctx;
      const dx = D.pts[3 * i + AX.u] - ctx.center[AX.u], dy = D.pts[3 * i + AX.v] - ctx.center[AX.v];
      const r = Math.hypot(dx, dy) / ctx.radius;
      const hn = (D.pts[3 * i + AX.n] - ctx.center[AX.n]) / ctx.radius;
      const dr = r - 0.8;
      return Math.sqrt(dr * dr + hn * hn);
    } },
    { name: 'helix', desc: 'spec 双链改单链（相位差 0）', fn: (D, S) => (i) => {
      const AX = D.AX, ctx = D.ctx, TAU = Math.PI * 2;
      const dx = D.pts[3 * i + AX.u] - ctx.center[AX.u], dy = D.pts[3 * i + AX.v] - ctx.center[AX.v];
      const r = Math.hypot(dx, dy) / ctx.radius;
      let a = Math.atan2(dy, dx) / TAU; if (a < 0) a += 1;
      const h = (D.pts[3 * i + AX.n] - ctx.center[AX.n]) / ctx.radius;
      let d = (a - h * 5) - Math.floor(a - h * 5);
      if (d > 0.5) d = 1 - d;
      return d + Math.abs(r - 0.4) * 0.45 + r * 0.05;
    } },
    { name: 'shape:heart', desc: 'spec 用「到中心距离」代替 |SDF|（退化成 radial）', fn: (D, S) => S.radial }
  );
  for (const m of MUT) {
    const perDS = [];
    for (const D of DATASETS) {
      const S = specOf(D);
      const f = m.fn(D, S);
      const sk = new Float64Array(D.n);
      let bad = false;
      for (let i = 0; i < D.n; i += 1) { const v = f ? f(i) : (m.fn(D, S))(i); if (!isFinite(v)) bad = true; sk[i] = v; }
      perDS.push(spearman(rankOf(sk, D.n), D.ranks[m.name], D.n));
    }
    const hit = perDS.some((r) => r < rhoMin(m.name));
    if (hit) eOK += 1;
    console.log(`  ${hit ? '✅' : '❌'} ${m.name.padEnd(13)} ${perDS.map((r) => r.toFixed(4)).join(' / ')}  ${hit ? '（被判据抓出）' : '（★ 判据无判别力）'}`);
    console.log(`      ${m.desc}`);
  }
  console.log(`  → 阴性对照通过 ${eOK}/${MUT.length}`);
  console.log('');
}

// ── 9. 结论 ────────────────────────────────────────────────────────────────
const allBio = DATASETS.every((D) => NAMES.every((nm) => D.bijective[nm]));
console.log('═══ 结论 ═══');
console.log(`  双射（终态全量红线）：${allBio ? '✅ PASS' : '❌ FAIL'}`);
console.log(`  规格一致性：${fail.length === 0 ? '✅ 全部一致' : `❌ ${fail.join(', ')}`}`);
console.log(`  阴性对照：${eOK}/${MUT.length} ${eOK === MUT.length ? '✅' : '❌'}`);
console.log(`  撞型对（>0.60）：${dup.length} 组 → ${dup.join('  ')}`);
const hardFail = !allBio || fail.length > 0 || eOK < MUT.length;
console.log(hardFail ? '  ⇒ 硬判据 FAIL' : '  ⇒ 硬判据 PASS');
console.log('');
console.log('（引擎源码零 mock；用 managed node 运行）');
if (hardFail) process.exit(1);
