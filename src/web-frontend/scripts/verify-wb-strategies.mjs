/**
 * ★ P3 策略层「真实坐标行为」离线审计（2026-10-02）
 *
 * ── 它补什么缺口 ────────────────────────────────────────────────────────────
 * verify-wb-ordertex.mjs 的 D 段判据是**像素级**的：只能证明「画面上看起来 radial 更贴中心」。
 * 而「看起来」会被黑底 / alpha 饱和 / 覆盖饱和效应污染（本项目判据纪律反复踩过），
 * 且**像素判据判不出的那类坏**最危险：策略悄悄退化成纯随机 ⇒ 画面「正常但特效没了」，
 * 肉眼根本发现不了。
 * ⇒ 本脚本绕开渲染，直接在**真实坐标**上审策略的数学定义：
 *     · 在页面里 `new Function(...)` **原样 eval 引擎真文件 m23-wb-strategies.js**，
 *       作用域里的 `getApplication` 就是**页面真函数** ⇒ m23 走它自己的
 *       `acquirePositions()` ⇒ 拿到的 center/radius 与 GPU 那边**同源**；
 *     · 把「空间语义」变成可断言的数字（分层几何剖面 monoGap）。
 *
 * ── 为什么 monoGap 是**有判别力**的判据（不是恒真）────────────────────────────
 *   monoGap = 按显形序切 10 层后，**末层平均几何距离 − 首层平均几何距离**。
 *   · radial 的键就是 `|p-center|/radius` ⇒ 首层必然贴中心（≈0.05R）、末层必然最外（≈0.95R）
 *     ⇒ monoGap ≈ 0.85。**这是数学定义推出来的预期，不是事后凑的阈值。**
 *   · 纯随机键 ⇒ 每层均值都 ≈ 全局均值（≈0.75R）⇒ monoGap ≈ 0。
 *     ⇒ **同一条「gap>0.3」判据作用在 random 上必然判否** ⇒ 天然阴性对照，
 *       不需要额外造坏样本（2026-10-02 反假绿纪律）。
 *   · noise 承诺「柔和随机、无中心偏好」⇒ monoGap 贴近 random（|gap|<0.15）。
 *   · shape:heart 承诺「先画轮廓」⇒ 换成**与键无关的独立几何量**
 *     「点到心形轮廓的最短距离」，monoGap 同样要 >0.3 且单调。
 *
 * ── ★ 为什么审计全在页面里算、只回传小聚合量（踩过的坑）───────────────────────
 *   第一版把 `resource.centers`（2.1MB / base64 后 2.83MB）从 `page.evaluate` 传回 Node：
 *   · 第一次漏写 `btoa()` ⇒ 二进制字符按 base64 解码 ⇒ 解出 0 字节；
 *   · 补上 btoa 后仍只拿到 ~21KB —— **大字符串在 evaluate 回传时被截断**
 *     （当时差点误判成「centers 拿不到 ⇒ 降级 random」，若没交叉验证就会得出「radial 无特效」的假结论）。
 *   ⇒ 正解：把计算放页面内，只回传十来个数字 + 一张 100×100 的 base64 热图。
 *
 * 用法：node scripts/verify-wb-strategies.mjs
 *   可覆盖：BASE=...  CONTENT=/static-models/xxx.spz
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let pw;
try {
  pw = require(process.env.PLAYWRIGHT_CORE
    || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
} catch {
  console.error('✗ 未找到 playwright-core：设 PLAYWRIGHT_CORE=<路径>/playwright-core');
  process.exit(2);
}

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const CONTENT = process.env.CONTENT || '/static-models/butterfly.spz';
/** ★ 引擎真文件（离线 eval 的对象必须是它，不是复刻副本） */
const M23 = resolve(HERE, '../../../backend/static/supersplat-viewer26/mods/m23-wb-strategies.js');
const ART = resolve(HERE, '../test-artifacts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fail += 1;
};
const log = (s) => console.log(s);

/**
 * ★ 页面内审计：原样 eval m23 + 真实 centers + 分层几何剖面。
 *   只回传小聚合量（大字符串在 evaluate 回传会被截断 —— 见文件头坑记录）。
 */
function inPageAudit(srcText, searches) {
  const diags = [];
  const ranks = {};                     // 留在页面里：供后面算两两相关（不跨进程传）
  window.__wbSrcText = srcText;          // 供判定 4（守卫阴性对照）在同一页面里复用
  function warn() {
    return { log() {}, warn(m) { diags.push(String(m).slice(0, 180)); }, error() {} };
  }
  try {
    const gaf = (typeof getApplication === 'function') ? getApplication : window.getApplication;
    const app = gaf && gaf();
    const comps = app && app.root ? app.root.findComponents('gsplat') : [];
    const comp = comps && comps[0];
    if (!comp) return { err: 'no-gsplat' };
    const c = comp.gsplat || comp;
    const res = c.resource || c.gsplatData;
    const raw = res && res.centers;
    if (!raw || !raw.length) return { err: 'no-centers' };
    const count = res.numSplats || (raw.length / 3);

    // ★ 与引擎同式的 logit → 世界尺度（vendor:35988 calcAabb；|v|>30 视为退化归零）
    const deLogit = (v) => {
      const a = Math.abs(v);
      if (!(a <= 30)) return 0;
      return (v < 0 ? -1 : 1) * (Math.exp(a) - 1);
    };
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count * 3; i += 1) pos[i] = deLogit(raw[i]);

    // ── 心形轮廓采样（与 m23 sdfHeart2D 同式）：栅格扫符号变化 ⇒ 取格心当轮廓点 ──
    const sdf = (x, y) => { const a = x * x + y * y - 1; return a * a * a - x * x * y * y * y; };
    const outline = (() => {
      const span = 1.5, n = 150, step = (2 * span) / n, pts = [];
      const at = (ix, iy) => sdf(-span + ix * step, -span + iy * step);
      for (let iy = 0; iy < n; iy += 1) {
        for (let ix = 0; ix < n; ix += 1) {
          const s0 = at(ix, iy);
          if (s0 === 0) continue;
          if (s0 * at(ix + 1, iy) < 0 || s0 * at(ix, iy + 1) < 0) {
            pts.push([-span + (ix + 0.5) * step, -span + (iy + 0.5) * step]);
          }
        }
      }
      return pts;
    })();
    const distToHeart = (nx, ny) => {
      let best = Infinity;
      for (let k = 0; k < outline.length; k += 1) {
        const dx = nx - outline[k][0], dy = ny - outline[k][1];
        const d = dx * dx + dy * dy;
        if (d < best) best = d;
        if (best <= 1e-8) break;
      }
      return Math.sqrt(best);
    };

    // ── 逐策略：全新作用域 eval 一份 m23（`__wbOrderTexGen` 是单例，换策略必须换实例）──
    // ★★ 性能坑（2026-10-02 实测卡死 8 分钟）：几何量 d3/dh **必须提到策略循环之外**只算一次。
    //   放进循环里 ⇒ 8 个策略算 8 遍；每遍 distToHeart 又是 count × ~880 个轮廓点
    //   ⇒ 177132 × 880 × 8 ≈ 12.5 亿次运算，页面内跑十几分钟都出不来。
    //   顺带把心形轮廓采样从 n=220 降到 n=150（点数仍足够刻画形状，运算量减半）。
    const layers = 10;
    const d3 = new Float64Array(count);
    const dh = new Float64Array(count);
    let GEO = null;
    {
      // ★ 用 m23 自己导出的纯函数 __wbStrategiesDenseBox 算 center/radius，
      //   而**不是** __wbStrategiesState().center —— 后者只在 generate() 里赋值，
      //   注册阶段读出来是 null（第一版踩过：判据直接报「拿不到 center」）。
      const win = {};
      // eslint-disable-next-line no-new-func
      new Function('window', 'location', 'console', 'getApplication', srcText)(
        win, { search: '' }, warn(), gaf);
      const dense = win.__wbStrategiesDenseBox;
      if (typeof dense !== 'function') return { err: '__wbStrategiesDenseBox 未暴露' };
      const box = dense(pos, count);
      if (!box) return { err: 'denseBox 返回 null（点集退化）' };
      GEO = {
        center: box.center, radius: box.radius, inside: box.inside,
        // ★ min/max 也要存：blockAxisProfile 靠它选主平面（法向 = 跨度最小轴）
        min: [box.lo[0], box.lo[1], box.lo[2]], max: [box.hi[0], box.hi[1], box.hi[2]],
      };
      const c = box.center, r = box.radius || 1;
      for (let i = 0; i < count; i += 1) {
        const dx = pos[3 * i] - c[0], dy = pos[3 * i + 1] - c[1], dz = pos[3 * i + 2] - c[2];
        d3[i] = Math.sqrt(dx * dx + dy * dy + dz * dz) / r;
        dh[i] = distToHeart((pos[3 * i] - c[0]) / r, (pos[3 * i + 1] - c[1]) / r);
      }
    }
    const profile = (rank, geom) => {
      const sum = new Float64Array(layers), cnt = new Int32Array(layers);
      for (let i = 0; i < count; i += 1) {
        const b = Math.min(layers - 1, ((rank[i] * layers) / count) | 0);
        sum[b] += geom[i]; cnt[b] += 1;
      }
      const mean = [];
      for (let b = 0; b < layers; b += 1) mean.push(cnt[b] > 0 ? +(sum[b] / cnt[b]).toFixed(4) : null);
      let mono = true;
      for (let b = 1; b < layers; b += 1) if (!(mean[b] > mean[b - 1])) mono = false;
      return { mean, first: mean[0], last: mean[layers - 1], mono, gap: +(mean[layers - 1] - mean[0]).toFixed(4) };
    };

    /**
     * ★ block 专属判据的**独立几何量**：按 bbox 跨度最小的轴取法向，其余两轴当栅格面，
     *   逐点算「归一化列号 / 行号」，再按显形序分层看均值。
     *   ⚠ 这里**故意不读策略的 blockCells / 不调 blockAxes** —— 用最朴素的
     *   「跨度最小轴 = 法向」重算一遍，避免「用实现自己的中间量验实现自己」的恒真陷阱。
     */
    function blockAxisProfile(rank, n) {
      // 只扫一遍算 3 轴 min/max（后续分层用增量，避免每个策略重扫 3n）
      const mn = GEO.min, mx = GEO.max;
      const span = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
      let nrm = 0;
      if (span[1] < span[nrm]) nrm = 1;
      if (span[2] < span[nrm]) nrm = 2;
      const rest = [0, 1, 2].filter((k) => k !== nrm);
      const u = span[rest[0]] >= span[rest[1]] ? rest[0] : rest[1];
      const v = u === rest[0] ? rest[1] : rest[0];
      const L = 10;
      const su = new Float64Array(L), sv = new Float64Array(L), cn = new Int32Array(L);
      const iu = span[u] || 1, iv = span[v] || 1;
      for (let i = 0; i < n; i += 1) {
        const b = Math.min(L - 1, ((rank[i] * L) / n) | 0);
        su[b] += (pos[3 * i + u] - mn[u]) / iu;
        sv[b] += (pos[3 * i + v] - mn[v]) / iv;
        cn[b] += 1;
      }
      const mu = [], mv = [];
      for (let b = 0; b < L; b += 1) { mu.push(cn[b] ? su[b] / cn[b] : null); mv.push(cn[b] ? sv[b] / cn[b] : null); }
      const stat = (arr) => {
        let mono = true;
        for (let b = 1; b < L; b += 1) if (!(arr[b] > arr[b - 1])) mono = false;
        return { mean: arr.map((x) => (x === null ? null : +x.toFixed(4))), mono, first: arr[0], last: arr[L - 1] };
      };
      return { nrm, u, v, col: stat(mu), row: stat(mv) };
    }

    /**
     * ★ 极坐标族（ring/disc/wedge）的**真实坐标**剖面：
     *   按主平面内的真几何半径分 6 环，看每环的**平均显形序**。
     *   ring / disc ⇒ 严格递增（由内向外）；wedge ⇒ 不递增（绕圈扫）；
     *   random ⇒ 齐平（阴性对照）。
     *   ★ 与 _check-inject 的同名判据同一口径（真几何量，不用策略中间产物）。
     */
    function polarRingProfile(rank, n, nRings) {
      const mn = GEO.min, mx = GEO.max;
      const span = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
      let nrm = 0;
      if (span[1] < span[nrm]) nrm = 1;
      if (span[2] < span[nrm]) nrm = 2;
      const rest = [0, 1, 2].filter((k) => k !== nrm);
      const u = span[rest[0]] >= span[rest[1]] ? rest[0] : rest[1];
      const v = u === rest[0] ? rest[1] : rest[0];
      const c = GEO.center, rU = GEO.radius || 1;
      const s = new Float64Array(nRings), cn2 = new Int32Array(nRings);
      for (let i = 0; i < n; i += 1) {
        const du = pos[3 * i + u] - c[u], dv = pos[3 * i + v] - c[v];
        const rr = Math.sqrt(du * du + dv * dv) / rU;
        let k = Math.floor(rr * nRings);
        if (!(k >= 0)) k = 0; else if (k >= nRings) k = nRings - 1;
        s[k] += rank[i] / n; cn2[k] += 1;
      }
      const m = [];
      for (let k = 0; k < nRings; k += 1) m.push(cn2[k] ? +(s[k] / cn2[k]).toFixed(4) : null);
      let inci = true;
      for (let k = 1; k < nRings; k += 1) if (!(m[k] > m[k - 1])) inci = false;
      return { mean: m, inc: inci, first: m[0], last: m[nRings - 1] };
    }

    const profiles = {};
    for (const search of searches) {
      const win = {};
      // eslint-disable-next-line no-new-func
      new Function('window', 'location', 'console', 'getApplication', srcText)(
        win, { search }, warn(), gaf);
      const gen = win.__wbOrderTexGen;
      if (typeof gen !== 'function') { profiles[search] = { err: '__wbOrderTexGen 未注册' }; continue; }
      const t0 = performance.now();
      let rank = null;
      try { rank = gen(count); } catch (e) { warn().warn('gen threw ' + e.message); }
      const st = win.__wbStrategiesState ? win.__wbStrategiesState() : null;
      if (!rank || !st) { profiles[search] = { err: 'generate 返回 null（已降级）', diag: diags.slice() }; continue; }
      ranks[search] = rank;

      // 双射校验（红线：非双射 = 永远有点不显示）
      const seen = new Uint8Array(count);
      let bij = true;
      for (let i = 0; i < count; i += 1) {
        const r = rank[i];
        if (r < 0 || r >= count || seen[r] !== 0) { bij = false; break; }
        seen[r] = 1;
      }
      profiles[search] = {
        strategy: st.strategy, secondary: st.secondary, ms: Math.round(performance.now() - t0),
        bijective: bij, count, center: st.center, radius: st.radius, inside: st.inside,
        noiseFreq: st.noiseFreq, params: st.params,
        // ★★ 列/行坐标剖面：世界坐标归一化，**独立于策略实现**重算一遍
        //   判「真的按世界坐标分块栅格序」，而不是「碰巧也分块」。
        //   ⚠ 行主序 raster = 行×列数 + 列 ⇒ 列均值与行均值**都**应随显形序单调不减。
        //   ★ 全部策略都算：random 的「非单调」是 block 单调判据的**阴性对照真值来源**。
        col: blockAxisProfile(rank, count),
        // ★ 极坐标族剖面（真实坐标）：按主平面内真几何半径分 6 环的平均显形序
        ring: polarRingProfile(rank, count, 6),
        d3: profile(rank, d3), heart: profile(rank, dh),
      };
    }

    // ── 两两相关（不跨进程传 rank，页面内算）──
    const keys = Object.keys(ranks);
    const corr = {};
    for (let i = 0; i < keys.length; i += 1) {
      for (let j = i + 1; j < keys.length; j += 1) {
        const a = ranks[keys[i]], b = ranks[keys[j]];
        let sa = 0, sb = 0;
        for (let k = 0; k < count; k += 1) { sa += a[k]; sb += b[k]; }
        const ma = sa / count, mb = sb / count;
        let num = 0, da = 0, db = 0;
        for (let k = 0; k < count; k += 1) {
          const x = a[k] - ma, y = b[k] - mb;
          num += x * y; da += x * x; db += y * y;
        }
        corr[`${keys[i]} | ${keys[j]}`] = +(num / Math.sqrt(da * db || 1)).toFixed(3);
      }
    }

    // ── heart 键位热图（100×100，Uint8 base64：小体积，绕开大字符串截断）──
    const G = 100, span = 1.5, grid = new Float64Array(G * G), gcnt = new Int32Array(G * G);
    const hr = ranks[searches.find((s) => /shape:heart/.test(s))];
    if (hr) {
      const c = GEO.center, r = GEO.radius || 1;
      for (let i = 0; i < count; i += 1) {
        const nx = (pos[3 * i] - c[0]) / r, ny = (pos[3 * i + 1] - c[1]) / r;
        const gx = Math.floor(((nx + span) / (2 * span)) * G), gy = Math.floor(((ny + span) / (2 * span)) * G);
        if (gx < 0 || gy < 0 || gx >= G || gy >= G) continue;
        grid[gy * G + gx] += hr[i] / count; gcnt[gy * G + gx] += 1;
      }
      const buf = new Uint8Array(G * G);
      let filled = 0;
      for (let k = 0; k < G * G; k += 1) {
        buf[k] = gcnt[k] > 0 ? Math.min(255, (grid[k] / gcnt[k]) * 255) | 0 : 255;   // 255 = 空
        if (gcnt[k] > 0) filled += 1;
      }
      let b64 = '';
      for (let o = 0; o < buf.length; o += 4096) {
        b64 += btoa(String.fromCharCode.apply(null, buf.subarray(o, Math.min(o + 4096, buf.length))));
      }
      profiles.heartMap = { G, filled, b64 };
    }
    return { profiles, corr, count, diags, geo: GEO };
  } catch (e) {
    return { err: String(e && e.message).slice(0, 200) };
  }
}

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
let res = null;
let guard = {};
try {
  await mkdir(ART, { recursive: true });
  const url = `${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(CONTENT)}&noanim=1`;
  { // ★ 预热页：软件渲染下「首个页面全黑」是环境假象，先丢弃一页吃掉
    const w = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await w.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await sleep(9000); await w.close();
  }
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const srcText = readFileSync(M23, 'utf8');
  const searches = [
    '?wbfx=random', '?wbfx=sequential', '?wbfx=radial', '?wbfx=noise',
    '?wbfx=shape:heart', '?wbfx=heart',                    // §3.4 容错别名
    '?wbfx=block',                                         // 世界坐标矩形块 + 栅格序
    '?wbfx=block&wbfxp=bc=6',                              // 粗块
    '?wbfx=block&wbfxp=bs=0',                              // 硬边（块内同帧跳）
    '?wbfx=ring',                                          // 同心环（环内分扇区）
    '?wbfx=disc',                                          // 磁盘（整环同时亮）
    '?wbfx=wedge',                                         // 扇形扫描（绕圈）
    '?wbfx=noise&wbfx2=radial&wbfxw=0.5',                  // §3.5 双层键合成
    '?wbfx=noise&wbfxn=3',                                 // 退化频率（对照）
  ];
  // ★ 把 Node 端的审计函数整体搬进页面执行（只回传小聚合量 —— 见文件头大字符串截断坑）
  const audit = new Function('args', `return (${inPageAudit.toString()})(args.srcText, args.searches);`);
  for (let i = 0; i < 90; i += 1) {
    res = await page.evaluate(audit, { srcText, searches }).catch((e) => ({ err: String(e && e.message).slice(0, 200) }));
    if (res && res.profiles) break;
    await sleep(1000);
  }
  // ★ 判定 4 的守卫阴性对照必须在**页面还开着**的时候做（大批量键在页面里构造最省事）
  guard = await page.evaluate(() => {
    try {
      const gaf = (typeof getApplication === 'function') ? getApplication : window.getApplication;
      const win = {};
      new Function('window', 'location', 'console', 'getApplication', window.__wbSrcText)(
        win, { search: '?wbfx=random' }, { log() {}, warn() {}, error() {} }, gaf);
      const build = win.__wbStrategiesBuildRank;
      if (typeof build !== 'function') return { exposed: false };
      const n = 4096;
      const flat = new Float32Array(n).fill(0.5);                    // 全平键 ⇒ 桶内必撞号
      const degen = new Float32Array(n);                             // 大量重复键
      for (let i = 0; i < n; i += 1) degen[i] = (i % 1000) / 1000;
      const good = new Float32Array(n);                              // 严格单调 ⇒ 必双射
      for (let i = 0; i < n; i += 1) good[i] = i / n;
      const r = build(good, n);
      const seen = new Uint8Array(n);
      let bij = true;
      for (let i = 0; i < n; i += 1) {
        if (r[i] < 0 || r[i] >= n || seen[r[i]] !== 0) { bij = false; break; }
        seen[r[i]] = 1;
      }
      // ★★ 判据设计教训（2026-10-02 第一版红）：**不能**拿「全平键 / 大量重复键」当阴性对照。
      //   计数排序里同桶内用游标递增**分配不同名次** ⇒ 全平键照样构造出严格双射，
      //   返回 null 才是 bug。这是**设计行为**，我原先把它当「守卫该抓的坏」⇒ 判红假红。
      //   守卫真正该抓的是**长度不足 / null 输入**这类结构性非法。
      return {
        exposed: true,
        flatBijective: (() => { const q = build(flat, n); if (!q) return false;
          const s2 = new Uint8Array(n); for (let i = 0; i < n; i += 1) { if (s2[q[i]]) return false; s2[q[i]] = 1; } return true; })(),
        degenBijective: (() => { const q = build(degen, n); if (!q) return false;
          const s2 = new Uint8Array(n); for (let i = 0; i < n; i += 1) { if (s2[q[i]]) return false; s2[q[i]] = 1; } return true; })(),
        nullOnShort: build(good, n + 8) === null,
        nullOnNull: build(null, n) === null,
        goodBijective: bij,
      };
    } catch (e) { return { err: String(e && e.message).slice(0, 160) }; }
  }).catch((e) => ({ err: String(e && e.message).slice(0, 160) }));
  await page.close();
} catch (e) {
  log(`FATAL(阶段①) ${e && e.stack}`);
  fail += 1;
} finally {
  await browser.close().catch(() => {});
}

if (!res || !res.profiles) {
  console.error(`✗ 审计没拿到数据：${JSON.stringify(res).slice(0, 300)}`);
  process.exit(1);
}

const P = res.profiles;
const COUNT = res.count;
/** ★ 查表键名在页面里是 `${searchA} | ${searchB}`，顺序由 searches 声明序决定 ⇒ 双向查 */
const corrOf = (a, b) => (res.corr[`${a} | ${b}`] !== undefined ? res.corr[`${a} | ${b}`] : res.corr[`${b} | ${a}`]);
log('════ 阶段①/②：页面内原样 eval m23 + 真实 resource.centers ════');
log(`  模型 = ${CONTENT}  count=${COUNT}`);
log(`  诊断日志：${JSON.stringify(res.diags.slice(0, 4))}`);

// ── 判定 0：数据可信度（★ 这条是防「静默降级成 random 却以为在测 radial」的关键闸门）──
log('\n════ 判定 0：数据可信度（位置真的取到了，没静默降级）════');
{
  // ★ 只检查「策略条目」：heartMap 是热图元数据，不是策略（第一版把它当策略判 non-bijective 假红）
  const bad = Object.keys(P).filter((k) => k !== 'heartMap' && (P[k].err || !P[k].bijective));
  check('★ 每个策略都拿到逐点位置并产出双射置换（没走「降级 random」的静默回退）',
    bad.length === 0, bad.length ? `异常：${bad.map((k) => k + '=' + (P[k].err || 'non-bijective')).join('; ')}` : `已验 ${Object.keys(P).length - 1} 个策略`);
  const rad = P['?wbfx=radial'];
  check('★ radial 的 center/radius 由 m23 自己从 centers 算出来（非默认 0/1）',
    !!(res.geo && res.geo.center && Math.abs(res.geo.center[0]) + Math.abs(res.geo.center[1]) + Math.abs(res.geo.center[2]) > 1e-6 && res.geo.radius > 0),
    res.geo ? `center=${JSON.stringify(res.geo.center.map((v) => +v.toFixed(3)))} radius=${res.geo.radius.toFixed(3)} 密集盒内=${res.geo.inside}/${COUNT}` : '');
  check('★ m23 自己算出的 center/radius 与策略运行时的 state 一致（口径没跑偏）',
    !!(rad && res.geo && rad.center && Math.abs(rad.center[0] - res.geo.center[0]) < 1e-6
      && Math.abs(rad.radius - res.geo.radius) < 1e-6),
    rad ? `strategy center=${JSON.stringify(rad.center.map((v) => +v.toFixed(3)))} radius=${rad.radius.toFixed(3)}` : '');
}

// ── 判定 1：radial / noise / random 的空间语义 ──────────────────────────────
log('\n════ 判定 1：radial 的「中心→外扩」语义（几何量 = 归一化 3D 距离，与键无关）════');
const pr = P['?wbfx=radial'], pn = P['?wbfx=noise'], ps = P['?wbfx=random'], ph = P['?wbfx=shape:heart'];
log(`  radial  分层均值 = ${JSON.stringify(pr.d3.mean)}`);
log(`  random  分层均值 = ${JSON.stringify(ps.d3.mean)}`);
log(`  noise   分层均值 = ${JSON.stringify(pn.d3.mean)}`);
check('★ radial 分层剖面**严格单调递增**（显形序 = 由内向外，一圈圈扩）', pr.d3.mono, JSON.stringify(pr.d3.mean));
check('★ radial 首末跨度 monoGap > 0.3（首层贴中心、末层在最外 ⇒ 语义真的落地）',
  pr.d3.gap > 0.3, `gap=${pr.d3.gap}（首=${pr.d3.first} 末=${pr.d3.last}）`);
// ★★ 阴性对照（反假绿）：同一条判据必须**在 random 上判否**，否则「gap>0.3」只是恒真断言
check('★ 阴性对照：同一条「monoGap>0.3」判据作用在 random 上**必须判否**（证明判据有判别力）',
  ps.d3.gap < 0.15, `random gap=${ps.d3.gap}（首=${ps.d3.first} 末=${ps.d3.last}）`);
check('★ 阴性对照 2：noise 同样是「无中心偏好」（gap 明显小于 radial 的判据阈值）',
  Math.abs(pn.d3.gap) < 0.15, `noise gap=${pn.d3.gap}（radial=${pr.d3.gap}）`);
check('★ noise 无中心偏好的**强度**在 random 的尺度上（既非中心先、也非边缘先）',
  Math.abs(pn.d3.gap) < Math.abs(ps.d3.gap) + 0.15 && Math.abs(pn.d3.gap) < pr.d3.gap * 0.5,
  `noise=${pn.d3.gap} vs random=${ps.d3.gap} vs radial=${pr.d3.gap}`);
const cSeq = corrOf('?wbfx=sequential', '?wbfx=random');
log(`  sequential ↔ random 显形序相关 = ${cSeq}`);
check('★ sequential 与 random 不相关（文件序没被当成空间序）',
  typeof cSeq === 'number' && Math.abs(cSeq) < 0.3, `corr=${cSeq}`);

// ── 判定 2：shape:heart 的独立几何语义 ─────────────────────────────────────
log('\n════ 判定 2：shape:heart（几何量 = 到心形轮廓的**最短距离**，不复用键 |SDF|）════');
log(`  heart 分层均值 = ${JSON.stringify(ph.heart.mean)}`);
check('★ heart 分层剖面严格单调（轮廓先被「画」出来，再向内填 / 向外扩）', ph.heart.mono, JSON.stringify(ph.heart.mean));
check('★ heart 首末跨度 monoGap > 0.3（独立几何量 ⇒ 排除了「只是把键重说一遍」）',
  ph.heart.gap > 0.3, `gap=${ph.heart.gap}（首=${ph.heart.first} 末=${ph.heart.last}）`);
check('★ 阴性对照：heart 的 gap 明显大于 random（否则「心形」= 纯随机）',
  ph.heart.gap > ps.d3.gap + 0.3, `heart=${ph.heart.gap} vs random=${ps.d3.gap}`);
check('alias ?wbfx=heart 正确落到 shape:heart（§3.4 容错）',
  P['?wbfx=heart'] && P['?wbfx=heart'].strategy === 'shape:heart', P['?wbfx=heart'] ? P['?wbfx=heart'].strategy : '');
check('双层键合成 ?wbfx=noise&wbfx2=radial 实际生效（secondary=radial）',
  P['?wbfx=noise&wbfx2=radial&wbfxw=0.5'] && P['?wbfx=noise&wbfx2=radial&wbfxw=0.5'].secondary === 'radial',
  P['?wbfx=noise&wbfx2=radial&wbfxw=0.5'] ? P['?wbfx=noise&wbfx2=radial&wbfxw=0.5'].secondary : '');

// ── 判定 2b：block 的世界坐标分块语义（2026-10-02 新增）──────────────────
log('\n════ 判定 2b：block 的「世界坐标矩形块 + 栅格序」语义 ════');
{
  const bk = P['?wbfx=block'];
  const bHard = P['?wbfx=block&wbfxp=bs=0'];
  const bCoarse = P['?wbfx=block&wbfxp=bc=6'];
  check('★ block 策略已注册并生效', !!(bk && bk.strategy === 'block'), bk ? bk.strategy : JSON.stringify(bk && bk.err));
    if (bk && bk.col) {
      log(`  法向轴=n${bk.col.nrm} 列轴=u${bk.col.u} 行轴=v${bk.col.v}`);
      log(`  行均值序列 = ${JSON.stringify(bk.col.row.mean)}`);
      log(`  列均值序列 = ${JSON.stringify(bk.col.col.mean)}`);
      // ★★ 行主序下**列均值本来就不该单调**（一整层横扫满行 ⇒ 均值恒 ≈0.5，在 0.5 附近抖动
      //   是正确表现）。真正该单调的是**行**。第一版判据写成「列单调」⇒ 假红，已修正。
      check('★ block 行坐标随显形序单调递增（栅格逐行推进 = 参考效果的阶梯边界）',
        bk.col.row.mono, JSON.stringify(bk.col.row.mean));
      check('★ block 行坐标跨度 > 0.5（首层几乎全在第一行、末层几乎全在最后一行）',
        bk.col.row.last - bk.col.row.first > 0.5,
        `行首=${bk.col.row.first} 末=${bk.col.row.last}`);
      check('★ block 列均值**非单调**且贴近 0.5（行主序的必然结果 ⇒ 每层横扫整行）',
        !bk.col.col.mono && Math.abs(bk.col.col.first - 0.5) < 0.15, JSON.stringify(bk.col.col.mean));
      // ★★ 阴性对照（反假绿）：random 无空间序 ⇒ 行均值必然非单调。
      //    若 random 也判「行单调」，说明 mono 判据本身恒真。
      check('★ 阴性对照：block 的行单调性不是恒真 —— random 无空间序，行均值非单调',
        bk.col.row.mono && ps.col && ps.col.row.mono === false,
        `random 行单调=${ps.col && ps.col.row.mono}（行均值 ${JSON.stringify(ps.col && ps.col.row.mean)}）`);
      if (bHard && bHard.col) {
        // ★ 判据设计教训（2026-10-02 第一版红）：不能比「全局 rank 相关系数」——
        //   蝴蝶 177k 点摊到 ~100 块 ⇒ 每块 ~1700 点，块内随机 vs 顺序在全局相关上几乎无差
        //   （实测 corr=1.0）。bs 的真实差异是**块内次序**，只能在块内尺度上量。
        log(`  硬边(bs=0) 行均值 = ${JSON.stringify(bHard.col.row.mean)}`);
        check('★ bs=0（硬边）仍双射且行单调（只是块内不再柔化）',
          bHard.bijective === true && bHard.col.row.mono, JSON.stringify(bHard.col.row.mean));
        check('★ bs 只改块内次序、不改块边界（两种 bs 的行剖面一致）',
          bHard.col.row.mean.every((v, i) => Math.abs(v - bk.col.row.mean[i]) < 0.02),
          `硬边=${JSON.stringify(bHard.col.row.mean)} 默认=${JSON.stringify(bk.col.row.mean)}`);
      }
      if (bCoarse && bCoarse.col) {
        log(`  粗块(bc=6) 行均值 = ${JSON.stringify(bCoarse.col.row.mean)}`);
        // ★ 判据不能用「严格单调」：薄片模型（蝴蝶 z 跨度 0.32）+ 粗块 ⇒ 每行点数差异极大，
        //   某一行点数少时该层均值会被邻行拉回，出现非单调回落（实测第 5→6 层 0.507→0.502）。
        //   那是**几何/密度事实**，不是分块语义错。正确判据 = 首末跨度够大（栅格确实在扫）
        //   + 层间不出现「整体反向」。
        const cm = bCoarse.col.row;
        const rev = cm.last < cm.first;
        const swings = cm.mean.filter((v) => v !== null).length;
        check('★ bc=6（粗块）栅格仍在推进（首末跨度 > 0.5 且方向不反）',
          cm.last - cm.first > 0.5 && !rev,
          `首=${cm.first} 末=${cm.last} 序列=${JSON.stringify(cm.mean)}（${swings} 层；薄片模型下允许局部回落）`);
        check('★ bc=6 与默认 bc=12 的分层剖面**不同**（块数参数真的生效了，不是摆设）',
          bCoarse.col.row.mean.some((v, i) => Math.abs(v - bk.col.row.mean[i]) > 0.02),
          `bc6=${JSON.stringify(bCoarse.col.row.mean)} bc12=${JSON.stringify(bk.col.row.mean)}`);
      }
    }
}

// ── 判定 2c：极坐标族 ring / disc / wedge 的**真实坐标**语义（2026-10-02 新增）──
log('\n════ 判定 2c：极坐标族 ring / disc / wedge（按真几何半径分 6 环的平均显形序）════');
{
  const pg = (k) => P[k] && P[k].ring;
  const rR = pg('?wbfx=ring'), rD = pg('?wbfx=disc'), rW = pg('?wbfx=wedge'), rN = pg('?wbfx=random');
  log(`  ring  = ${JSON.stringify(rR && rR.mean)}`);
  log(`  disc  = ${JSON.stringify(rD && rD.mean)}`);
  log(`  wedge = ${JSON.stringify(rW && rW.mean)}`);
  log(`  random= ${JSON.stringify(rN && rN.mean)}`);
  check('★ ring 在真实坐标上由内向外（内环平均显形序最小 ⇒ 严格递增）', !!(rR && rR.inc));
  check('★ disc 在真实坐标上由内向外（整环一圈圈往外扫 ⇒ 严格递增）', !!(rD && rD.inc));
  check('★ wedge 与 ring/disc 语义相反（绕圈扫 ⇒ 半径剖面**不**递增）', !!(rW && rW.inc === false));
  check('★ 阴性对照：random 半径剖面不递增（证明「递增」判据判得出坏）',
    !!(rN && rN.inc === false), JSON.stringify(rN && rN.mean));
  check('★ ring/disc 的首末跨度显著为正（内环≈0、外环≈1 ⇒ 「由内向外」真的拉满）',
    !!(rR && rD && (rR.last - rR.first) > 0.5 && (rD.last - rD.first) > 0.5),
    `ring ${rR && rR.first}→${rR && rR.last}；disc ${rD && rD.first}→${rD && rD.last}`);
  check('★ 三策略两两不同（ring ≠ disc ≠ wedge 的真实坐标剖面互不相同）',
    !!(rR && rD && rW
      && JSON.stringify(rR.mean) !== JSON.stringify(rD.mean)
      && JSON.stringify(rD.mean) !== JSON.stringify(rW.mean)),
    'ring/disc/wedge 剖面已两两对比');
}

// ── 判定 3：两两不相关（换策略 = 真换图案）─────────────────────────────────
log('\n════ 判定 3：策略两两显形序相关性（低相关 = 图案真换了）════');
// ★ 查表键名在页面里是 `${searchA} | ${searchB}`，searches 的**声明顺序**决定谁在前。
//   这里用文件级的 corrOf（双向查），别写死单一方向（第一版写死 ⇒ 5 项 undefined 假红）。
for (const [k, v] of Object.entries(res.corr)) {
  if (/\|\s*\?wbfx=sequential/.test(k) || /sequential \|/.test(k)) continue;
  log(`  ${k} corr = ${v}`);
}
for (const [a, b, thr] of [['?wbfx=radial', '?wbfx=random', 0.3], ['?wbfx=noise', '?wbfx=random', 0.3],
  ['?wbfx=shape:heart', '?wbfx=random', 0.3], ['?wbfx=radial', '?wbfx=noise', 0.3],
  ['?wbfx=block', '?wbfx=random', 0.3], ['?wbfx=block', '?wbfx=radial', 0.3],
  ['?wbfx=block', '?wbfx=noise', 0.3],
  ['?wbfx=ring', '?wbfx=random', 0.3], ['?wbfx=disc', '?wbfx=random', 0.3],
  ['?wbfx=wedge', '?wbfx=random', 0.3]]) {
  const v = corrOf(a, b);
  check(`★ ${a.slice(6)} ↔ ${b.slice(6)} 显形序不相关（|corr| < ${thr} ⇒ 两套图案真不同）`,
    typeof v === 'number' && Math.abs(v) < thr, `corr=${v}`);
}
// ★★ heart ↔ radial **故意不用「不相关」判据**（2026-10-02 实测 corr=-0.992 后查证）：
//   这是**几何的必然**，不是 bug —— 蝴蝶是薄片模型（z 跨度 0.32 vs y 1.91），
//   心形隐式曲线内部 S<0、离中心越近 |S| 越大，而 radial 距离越小 ⇒ 两者天然反向共线。
//   合成扁平点云上实测 corr=-0.72（真实模型 -0.99）⇒ 「不相关」判据在此几何下永假。
//   观感等价的正确判据是**键的排序结构不同**（心形轮廓处 |SDF|≈0 ⇒ 那是「先画轮廓」，
//   radial 是「先中心」）—— 由判定 1/2 的 monoGap 分别钉住，不在此重复。
{
  const v = corrOf('?wbfx=shape:heart', '?wbfx=radial');
  const gh = P['?wbfx=shape:heart'], gr = P['?wbfx=radial'];
  check('★ heart ↔ radial 虽在薄片几何上强共线，但**排序结构确实不同**（观感等价判据）',
    !!(gh && gr && gh.heart.mono && gr.heart.mono === false && gh.d3.gap < gr.d3.gap),
    `corr=${v}（薄片几何必然）| heart 的 heart-gap=${gh && gh.heart.gap} vs radial 的 d3-gap=${gr && gr.d3.gap}`);
}

// ★★ 同族/同向的成对策略**不能用「不相关」判据**（2026-10-02 实测后订正）：
//   · ring ↔ wedge corr=0.47 —— 两者都是极坐标、共享角度分量（一个环主序、一个扇区主序）
//     ⇒ 中等相关是**几何必然**，不是「图案没换」。
//   · ring ↔ block corr=-0.32 —— 两者都是「由一端扫到另一端」的整体推进，弱负相关同样必然。
//   这与 shape:heart ↔ radial（薄片几何上 corr=-0.99）是同一类问题。
//   ⇒ 正确判据是**剖面结构**（半径剖面是否递增 / 分块剖面是否单调），不是相关系数：
//     ring=环主序(半径递增) vs wedge=扇区主序(半径不递增) vs block=栅格扫(半径不递增)。
{
  const rr = P['?wbfx=ring'], ww = P['?wbfx=wedge'], bb = P['?wbfx=block'];
  log(`\n  （结构判据）ring.inc=${rr && rr.ring.inc}  wedge.inc=${ww && ww.ring.inc}  block.inc=${bb && bb.ring.inc}`);
  check('★ ring 与 wedge 结构可区分（同族但方向相反：ring 半径递增 / wedge 不递增）',
    !!(rr && ww && rr.ring.inc === true && ww.ring.inc === false),
    `ring=${JSON.stringify(rr && rr.ring.mean)} wedge=${JSON.stringify(ww && ww.ring.mean)}`);
  check('★ ring 与 block 结构可区分（ring 半径递增 / block 栅格扫不递增 ⇒ 不同族）',
    !!(rr && bb && rr.ring.inc === true && bb.ring.inc === false),
    `block=${JSON.stringify(bb && bb.ring.mean)}`);
}

// ── 判定 4：红线守卫本身能被触发（阴性对照）──────────────────────────────────
log('\n════ 判定 4：双射守卫本身有判别力（喂退化键 ⇒ buildRankFromKeys 必须返 null）════');
{
  // ★ guard 是**页面还开着时**在 try 块里跑出来的（大批量键在页面里构造最省事；页面关了就取不到了）
  check('__wbStrategiesBuildRank 可被静态守卫调用（暴露面在）', !!guard.exposed, JSON.stringify(guard));
  // ★ 同平键 / 重复键**仍必须产出双射**（计数排序 + 桶内游标 ⇒ 构造性互异）：
  //   这是「终态全量」红线的最后一道保险 —— 键重复不等于点重复。
  check('★ 全平键（0.5）仍产出严格双射（桶内游标分配不同名次 ⇒ 一个点都不漏）',
    guard.flatBijective === true, String(guard.flatBijective));
  check('★ 大量重复键（1000 值 × 4 次）同样产出严格双射', guard.degenBijective === true, String(guard.degenBijective));
  // ★ 真正该被拒的是**结构性非法输入**（长度不足 / null）
  check('★ 阴性对照：键数组长度 < count ⇒ 守卫返回 null（让 m22 降级，绝不硬启用）',
    guard.nullOnShort === true, String(guard.nullOnShort));
  check('★ 阴性对照 2：键数组为 null ⇒ 守卫返回 null', guard.nullOnNull === true, String(guard.nullOnNull));
  check('阳性对照：严格单调键 ⇒ 守卫返回双射 rank', guard.goodBijective === true, String(guard.goodBijective));
}

// ── 判定 5：heart 键位热图（定性证据，PNG 可肉眼核）─────────────────────────
log('\n════ 判定 5：shape:heart 键位热图（定性证据）════');
{
  const m = P.heartMap;
  if (!m) check('heart 热图', false, '未产出');
  else {
    const buf = Buffer.from(m.b64, 'base64');
    const G = m.G;
    let filled = 0;
    for (let k = 0; k < G * G; k += 1) if (buf[k] !== 255) filled += 1;
    check('heart 热图有足够覆盖（非空格 > 200 ⇒ 键在整块 XY 平面上都有定义）', m.filled > 200,
      `非空格=${m.filled}/${G * G}`);
    try {
      const { PNG } = await import('pngjs');
      const png = new PNG({ width: G, height: G });
      for (let k = 0; k < G * G; k += 1) {
        const v = buf[k] / 255, o = k * 4;
        if (buf[k] === 255) { png.data[o] = 10; png.data[o + 1] = 10; png.data[o + 2] = 14; }
        else { png.data[o] = (v * 255) | 0; png.data[o + 1] = 30; png.data[o + 2] = ((1 - v) * 255) | 0; }
        png.data[o + 3] = 255;
      }
      const p = resolve(ART, 'wb-heart-keymap.png');
      await writeFile(p, PNG.sync.write(png));
      log(`  已出帧 ${p}（${G}×${G}，红=晚显形 / 蓝=早显形，近黑=空）`);
    } catch (e) {
      log(`  （跳过 PNG：pngjs 不可用 — ${String(e && e.message).slice(0, 80)}）`);
    }
  }
}

log(`\n${fail === 0 ? '✅ P3 策略层真实坐标行为审计全部通过' : `❌ ${fail} 项未通过`}`);
process.exit(fail === 0 ? 0 : 1);
