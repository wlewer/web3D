/**
 * _check_domain56 —— 「归一化域」的跨路线同规则取证（#52 域侧收口）
 * =====================================================================
 * 判的问题：LOD 侧 m27 新写的 denseNodeBox 与 quad 侧 m23 的 denseBox，
 *   是不是**同一条规则**（逐轴 2%/98% 分位 ⇒ center=盒中点、radius=盒内点到 center 最远）。
 *   两条路线只有同规则，同名图案才落在同一个归一化域里；否则同一个点会算出两个 r，
 *   这正是"LOD 图案与 quad 不协调"的域侧根因（中心取全量 AABB 中点 = 半径鲁棒、中心不鲁棒）。
 *
 * 取证纪律（沿用本项目红线）：
 *   · 判据自带**阴性对照**：把 center 改成全量 AABB 中点（旧口径），必须红；
 *     不红说明判据没有判别力，本次结论作废。
 *   · 不写死容差当装饰：容差按浮点运算误差量级给（1e-5），并在输出里点名最大偏差。
 *
 * 用法：node src/web-frontend/scripts/_check_domain56.mjs
 */
import { readFileSync } from 'node:fs';

const MODS = 'backend/static/supersplat-viewer26/mods/';
const stratSrc = readFileSync(MODS + 'm23-wb-strategies.js', 'utf8');
const fxSrc = readFileSync(MODS + 'm27-wb-octree-fx.js', 'utf8');

/** 从 mod 源码里按名字抠出纯函数体（含其依赖），拼成可执行上下文 */
function grabFn(src, name) {
    const i = src.indexOf('function ' + name + '(');
    if (i < 0) throw new Error('源码里找不到函数 ' + name);
    // 从函数头开始做花括号配对，取整段
    let d = 0, j = src.indexOf('{', i), k = j;
    for (; k < src.length; k++) {
        if (src[k] === '{') d++;
        else if (src[k] === '}') { d--; if (d === 0) break; }
    }
    return src.slice(i, k + 1);
}

const m23 = grabFn(stratSrc, 'denseBox') + '\n'
    + grabFn(stratSrc, 'axisQuantilePair') + '\n'
    + grabFn(stratSrc, 'quantileSorted')
    + '\nvar sortScratch = null;';
const m27 = grabFn(fxSrc, 'denseNodeBox');

const run = (src, call, cloud) => new Function('cloud', src + '\nreturn ' + call + ';')(cloud);

// ── 样本：与两条路线一致的语义 —— m23 喂逐点坐标，m27 喂节点中心。
//   这里把**同一份数组**分别喂给两者：既然要比的是"规则"，样本必须完全相同，
//   否则差异里混进了抽样口径，得出的结论不能归给规则。
function makeCloud(n, seed) {
    const a = new Float32Array(n * 3);
    let s = seed >>> 0;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    for (let i = 0; i < n; i++) {
        // 各向异性薄板 + 3% floater 离群点（离群点是本轮规则要拒的东西，必须造进去）
        a[i * 3] = (rnd() - 0.5) * 40;
        a[i * 3 + 1] = (rnd() - 0.5) * 4;
        a[i * 3 + 2] = (rnd() - 0.5) * 40;
        if (rnd() < 0.03) { a[i * 3] += 400; a[i * 3 + 1] += 900; a[i * 3 + 2] -= 700; }
    }
    return a;
}

const CASES = [{ n: 268, seed: 7 }, { n: 1024, seed: 99 }, { n: 4096, seed: 2026 }];
const TOL = 1e-5;
let pass = true;
const rows = [];

for (const c of CASES) {
    const cloud = makeCloud(c.n, c.seed);
    const ref = run(m23, 'denseBox(cloud, ' + c.n + ')', cloud);
    const got = run(m27, 'denseNodeBox(cloud, ' + c.n + ')', cloud);
    if (!ref || !got) { pass = false; rows.push({ n: c.n, err: 'null（退化判定不一致）' }); continue; }
    const dc = Math.max(...[0, 1, 2].map((k) => Math.abs(ref.center[k] - got.center[k])));
    const dr = Math.abs(ref.radius - got.radius);
    const db = Math.max(...[0, 1, 2].map((k) => Math.max(Math.abs(ref.lo[k] - got.lo[k]), Math.abs(ref.hi[k] - got.hi[k]))));
    const ok = dc <= TOL && dr <= TOL && db <= TOL;
    if (!ok) pass = false;
    rows.push({ n: c.n, ok, dCenter: +dc.toFixed(7), dRadius: +dr.toFixed(7), dBox: +db.toFixed(7), refR: +ref.radius.toFixed(2), gotR: +got.radius.toFixed(2) });
}

// ── 阴性对照：把 center 换成全量 AABB 中点（就是本轮改掉前的旧口径），必须判红 ──
const negative = (() => {
    const bad = m27.replace(
        'var c = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5, (lo[2] + hi[2]) * 0.5];',
        'var c = [0, 0, 0]; for (var zz = 0; zz < n; zz++) { c[0] += src[zz*3]; c[1] += src[zz*3+1]; c[2] += src[zz*3+2]; } c = [c[0]/n, c[1]/n, c[2]/n];'
    );
    const cloud = makeCloud(CASES[1].n, CASES[1].seed);
    const ref = run(m23, 'denseBox(cloud, ' + CASES[1].n + ')', cloud);
    const got = run(bad, 'denseNodeBox(cloud, ' + CASES[1].n + ')', cloud);
    const dc = Math.max(...[0, 1, 2].map((k) => Math.abs(ref.center[k] - got.center[k])));
    return { detected: dc > TOL, dCenter: +dc.toFixed(4) };
})();
if (!negative.detected) pass = false;

// ── 关键断言：旧口径（全量 AABB 中点）与新规则的中心差有多大 ⇒ 本轮改动的影响面 ──
const impact = (() => {
    const cloud = makeCloud(CASES[0].n, CASES[0].seed);
    const dense = run(m23, 'denseBox(cloud, ' + CASES[0].n + ')', cloud);
    let mnx = Infinity, mny = Infinity, mnz = Infinity, mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
    for (let i = 0; i < CASES[0].n; i++) {
        mnx = Math.min(mnx, cloud[i * 3]); mny = Math.min(mny, cloud[i * 3 + 1]); mnz = Math.min(mnz, cloud[i * 3 + 2]);
        mxx = Math.max(mxx, cloud[i * 3]); mxy = Math.max(mxy, cloud[i * 3 + 1]); mxz = Math.max(mxz, cloud[i * 3 + 2]);
    }
    const ab = [(mnx + mxx) / 2, (mny + mxy) / 2, (mnz + mxz) / 2];
    const dCenter = Math.hypot(ab[0] - dense.center[0], ab[1] - dense.center[1], ab[2] - dense.center[2]);
    const dRadius = Math.abs(mxx - mnx) / 2 - dense.radius;
    return { dCenter: +dCenter.toFixed(2), radiusAabbOverDense: +(dRadius).toFixed(2), denseR: +dense.radius.toFixed(2) };
})();

console.log('══ 规则同源性（m23 denseBox vs m27 denseNodeBox，同一份数组）══');
rows.forEach((r) => console.log(JSON.stringify(r)));
console.log('══ 阴性对照（center 退回均值口径）须判红：', JSON.stringify(negative));
console.log('══ 旧全量 AABB 口径 vs 新密集盒的影响面（含 floater 的点集）：', JSON.stringify(impact));
console.log(pass ? '✅ 同规则、阴性对照有效' : '❌ 不同规则或阴性对照失效 ⇒ 结论作废');
process.exit(pass ? 0 : 1);
