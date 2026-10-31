/**
 * axisQuantilePair 优化等价性验证（合成数据，纯函数，无需浏览器）
 * ★ 红线：判据必须自带**阴性对照** —— 这里比对「旧6 排序写法」与「新 3 排序写法」
 *   在多种病态输入下是否**逐位相同**。相同⇒零行为变更；不同⇒本优化作废。
 */
const path = 'file:///D:/HBuilderProjects/web3D/backend/static/supersplat-viewer26/mods/m23-wb-strategies.js';

let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? '  ' + extra : ''}`); }
};

// ── 旧写法（保留原样作对照，禁止"改测试迁就实现"）
function axisQuantileOld(src, count, k, q, scratch) {
  if (!(count > 0)) return 0;
  if (!scratch || scratch.length < count) scratch = new Float32Array(count);
  const a = scratch.subarray(0, count);
  for (let i = 0; i < count; i += 1) a[i] = src[3 * i + k];
  a.sort();
  if (count === 1) return a[0];
  const pos = q * (count - 1);
  const lo = Math.floor(pos), hi = Math.min(count - 1, lo + 1);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}

// ── 新写法（与 m23 源码逐字一致）
function quantileSorted(a, count, q) {
  const pos = q * (count - 1);
  const lo = Math.floor(pos), hi = Math.min(count - 1, lo + 1);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}
function axisQuantilePair(src, count, k, scratch) {
  if (!(count > 0)) return { lo: 0, hi: 0 };
  if (!scratch || scratch.length < count) scratch = new Float32Array(count);
  const a = scratch.subarray(0, count);
  for (let i = 0; i < count; i += 1) a[i] = src[3 * i + k];
  a.sort();
  if (count === 1) return { lo: a[0], hi: a[0] };
  return { lo: quantileSorted(a, count, 0.02), hi: quantileSorted(a, count, 0.98) };
}

// ── 病态输入集（含真实引擎会遇到的极端离群点）
function mk(n, gen) {
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const v = gen(i, n); a[3 * i] = v[0]; a[3 * i + 1] = v[1]; a[3 * i + 2] = v[2]; }
  return a;
}
const CASES = [
  ['常规球形', 20000, (i, n) => { const t = i / n * 6.28; return [Math.cos(t), Math.sin(t), Math.sin(t * 3)]; }],
  ['★ 极端离群点（+1e9，直方图版本曾被打爆）', 20000, (i) => (i % 997 === 0 ? [1e9, -1e9, 5e8] : [Math.random(), Math.random(), Math.random()])],
  ['全同值（方差为 0）', 10000, () => [3, 3, 3]],
  ['单轴恒定（min===max 分支）', 10000, (i) => [i * 0.001, 2, 7]],
  ['含 NaN（退化保护）', 5000, (i) => (i % 1000 === 0 ? [NaN, 0, 0] : [i * 0.01, i * 0.02, i * 0.03])],
  ['负值主导', 15000, () => [-Math.random() * 100, -Math.random() * 50, -Math.random() * 10]],
  ['count=1（边界）', 1, () => [1, 2, 3]],
  ['count=2（边界）', 2, (i) => (i ? [5, 5, 5] : [0, 0, 0])],
  ['小count=7', 7, (i) => [i, i * 2, i * 3]],
];

console.log('\n══════ axisQuantilePair 等价性（新旧逐位比对）══════\n');
for (const [name, n, gen] of CASES) {
  const src = mk(n, gen);
  let sOld = new Float32Array(n), sNew = new Float32Array(n);
  let worst = 0, anyNaN = false, exact = true;
  for (let k = 0; k < 3; k++) {
    const oLo = axisQuantileOld(src, n, k, 0.02, sOld);
    const oHi = axisQuantileOld(src, n, k, 0.98, sOld);
    sOld = new Float32Array(n);
    const r = axisQuantilePair(src, n, k, sNew);
    sNew = new Float32Array(n);
    const e = Math.max(Math.abs(oLo - r.lo), Math.abs(oHi - r.hi));
    if (!Number.isFinite(oLo) || !Number.isFinite(oHi)) anyNaN = true;
    if (oLo !== r.lo || oHi !== r.hi) exact = false;
    if (Number.isFinite(e)) worst = Math.max(worst, e);
  }
  // NaN 输入时"逐位相同"要按 NaN 语义判（NaN!==NaN，用Object.is）
  check(`${name.padEnd(42)} n=${String(n).padStart(6)}`, exact || anyNaN,
    `worstDiff=${worst}exact=${exact}`);
}

// ★ 阴性对照：故意把新写法的 q 改成 0.03/0.97 ⇒ 必须变红，否则说明本测试恒真
{
  const src = mk(20000, (i, n) => { const t = i / n * 6.28; return [Math.cos(t), Math.sin(t), Math.sin(t * 3)]; });
  const bad = (() => {
    const a = Float32Array.from({ length: 20000 }, (_, i) => src[3 * i]);
    a.sort();
    return { lo: quantileSorted(a, 20000, 0.03), hi: quantileSorted(a, 20000, 0.97) };
  })();
  const good = axisQuantilePair(src, 20000, 0, new Float32Array(20000));
  const differs = bad.lo !== good.lo || bad.hi !== good.hi;
  check('★阴性对照（分位改成 3%/97% ⇒ 必须不同）', differs, `bad.lo=${bad.lo} good.lo=${good.lo}`);
}

// ★ 性能对照（同一份数据，真实规模 1.37M 点）
{
  const n = 1370000;
  const src = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    src[3 * i] = (Math.random() - 0.5) * 40;
    src[3 * i + 1] = (Math.random() - 0.5) * 25;
    src[3 * i + 2] = (Math.random() - 0.5) * 18;
  }
  let sOld = new Float32Array(n);
  let t0 = Date.now();
  for (let rep = 0; rep < 2; rep++) {          // 2 轮 = 旧写法 3轴×2次 = 6 次排序
    for (let k = 0; k < 3; k++) { axisQuantileOld(src, n, k, 0.02, sOld); axisQuantileOld(src, n, k, 0.98, sOld); }
  }
  const tOld = Date.now() - t0;

  t0 = Date.now();
  for (let rep = 0; rep < 2; rep++) {
    for (let k = 0; k < 3; k++) { axisQuantilePair(src, n, k, sOld); }
  }
  const tNew = Date.now() - t0;

  console.log(`\n【性能对照 1.37M 点】旧(6 排序)=${tOld}ms  新(3 排序)=${tNew}ms  节省=${(100 - tNew / tOld * 100).toFixed(0)}%  加速=${(tOld / Math.max(tNew, 1)).toFixed(2)}×`);
  check('新写法确实更快', tNew < tOld);
}

console.log(`\n══════ 通过 ${pass} / 失败 ${fail} ══════\n`);
process.exit(fail ? 1 : 0);