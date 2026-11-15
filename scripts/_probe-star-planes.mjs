/**
 * _probe-star-planes.mjs —— 五角星到底“像不像五角星”：世界 XY 平面 vs 屏幕平面
 *
 * ── 问题 ───────────────────────────────────────────────────────────────────
 *   用户点五角星图标，画面上看不出五角星。是假图标，还是算法/坐标系错了？
 *   → 查源码：`shape:star` 只吃 `p[3i] / p[3i+1]`（**世界 X/Y 平面**），
 *     完全没有投影到镜头平面。相机若不是沿 Z 看，星形在屏幕上就被压扁/斜切。
 *
 * ── 本探针（纯计算，不依赖渲染，软渲染下也秒出结论）────────────────────────
 *   页内取**真实点云**（gsplat resource.centers）+ **真实相机基向量**（world transform），
 *   用真实 ctx（center/radius/params）跑同一个策略函数，取显形序**前 12%** 的点集，
 *   分别在两个平面上量「5 重对称度」A5 = |Σρ̄(θ)e^{-i5θ}| / Σρ̄(θ)：
 *     · A5@世界XY  = 策略自己用的平面（应显著 > 0：证明**策略数学本身没错**）
 *     · A5@屏幕    = 观众真正看到的平面（这才是“像不像五角星”）
 *   再加 `shape:star` 的**屏幕平面版**（把点换成 (u,v)=(d·right, d·up) 再喂同一函数）
 *   作对照 —— 若它能把 A5@屏幕 从 ~0.1 抬到 ~0.9，则修复方向被坐实。
 *   阴性对照：`random` 同比例点集，A5@屏幕 必须 ≈ 0。
 *
 * 用法：node scripts/_probe-star-planes.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const WANT_MB = Number(process.env.MODEL_MB || 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (k, v) => console.log(`  ${k.padEnd(30)} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror] ' + e.message));

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(4000);
  const picked = await page.evaluate((want) => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const mb = (t) => { const m = /([\d.]+)\s*MB/i.exec(t || ''); return m ? parseFloat(m[1]) : 1e9; };
    const list = cs.map((c, i) => ({ i, mb: mb(c.textContent), t: (c.textContent || '').replace(/\s+/g, ' ').slice(0, 36) }));
    const p = want > 0 ? (list.find((x) => Math.abs(x.mb - want) < 0.6) || list[0]) : list.sort((a, b) => a.mb - b.mb)[0];
    cs[p.i].click();
    return p;
  }, WANT_MB);
  say('选中模型', picked);
  await page.waitForSelector('iframe', { timeout: 90000 }).catch(() => {});

  let frame = null;
  for (let i = 0; i < 40; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    const ok = frame && await frame.evaluate(() => !!(window.__wbReveal && window.__wbReveal.state().count > 0)).catch(() => false);
    if (ok) break;
    if (i % 6 === 5) await page.evaluate(() => { const c = document.querySelector('.showcase-card'); if (c) c.click(); });
    await sleep(2000);
  }
  if (!frame) throw new Error('iframe 未就绪');
  // 让相机稳定（等引擎把库机位应用完）
  await sleep(4000);

  const out = await frame.evaluate(({ frac }) => {
    // ── 工具 ─────────────────────────────────────────────────────────────
    const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
    function camBasis() {
      const gaf = window.getApplication;
      const app = gaf && gaf();
      const cams = (app && app.root && app.root.findComponents('camera')) || [];
      let cam = null;
      for (const c of cams) if (c.enabled !== false && c.entity && c.entity.enabled !== false) { cam = c; break; }
      if (!cam || !cam.entity || !cam.entity.getWorldTransform) return null;
      const d = cam.entity.getWorldTransform().data;
      const p = cam.entity.getPosition();
      const n = (v) => { const L = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / L, v[1] / L, v[2] / L]; };
      return {
        fwd: n([-d[8], -d[9], -d[10]]), right: n([d[0], d[1], d[2]]), up: n([d[4], d[5], d[6]]),
        pos: [p.x, p.y, p.z],
      };
    }
    // ★★ 第一版判据（A5 = 半径-角度分布的 5 次谐波）已作废：阴性对照 `random` 反而拿到
    //   最高分（A5@世界XY 0.35 > star 0.095）⇒ 它量的是**点云自身的轮廓**，不是图案。
    //   ⇒ 改用直接对应图案语义的指标：**选中点到「理想星形曲线」的平均相对偏差**
    //      fit = mean |ρ − r(θ)| / r(θ)，r(θ) = Gielis 超公式（与策略同式，m=5）。
    //      · 点集真落在星形轮廓上 ⇒ fit → 0
    //      · 点集是随机/落在别的平面 ⇒ fit 与「全部点」的基线同量级
    //   并给出 gain = 基线 / fit（越大越像五角星），以及紧贴比例 tight(fit<0.15)。
    function starR(th, m) {
      const t = m * th * 0.25;
      const a = Math.abs(Math.cos(t)), b = Math.abs(Math.sin(t));
      const ss = Math.pow(a, 0.9) + Math.pow(b, 0.9);
      return Math.pow(Math.max(ss, 1e-12), -1 / 0.45);
    }
    function starFit(pts, sel, m) {
      m = m || 5;
      let s = 0, tight = 0;
      for (const i of sel) {
        const x = pts[2 * i], y = pts[2 * i + 1];
        const rho = Math.hypot(x, y), th = Math.atan2(y, x);
        const rr = starR(th, m);
        const dev = Math.abs(rho - rr) / rr;
        s += dev; if (dev < 0.15) tight += 1;
      }
      return { meanDev: s / sel.length, tight: tight / sel.length };
    }
    function fmtFit(pts, sel, base) {
      const f = starFit(pts, sel, 5);
      return {
        fit: +f.meanDev.toFixed(4), tight: +f.tight.toFixed(3),
        gain: +(base / Math.max(f.meanDev, 1e-9)).toFixed(2),
      };
    }
    function allIdx(n) { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = i; return a; }
    // 取显形序前 frac 的点（按 rank 口径：键越小越早 ⇒ 取键的最小 frac 分位）
    function firstFrac(keys, count, frac) {
      const NB = 8192; let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < count; i++) { const v = keys[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
      const span = (mx - mn) || 1;
      const h = new Uint32Array(NB);
      for (let i = 0; i < count; i++) h[Math.min(NB - 1, Math.floor((keys[i] - mn) / span * NB))]++;
      const want = Math.floor(count * frac);
      let acc = 0, bin = 0;
      for (; bin < NB; bin++) { if (acc + h[bin] >= want) break; acc += h[bin]; }
      const thr = mn + (bin + 1) / NB * span;
      const sel = [];
      for (let i = 0; i < count; i++) if (keys[i] <= thr) sel.push(i);
      return sel;
    }

    // ── 真实点云 ─────────────────────────────────────────────────────────
    const gaf = window.getApplication;
    const app = gaf && gaf();
    const comp = (app && app.root && app.root.findComponents('gsplat') || [])[0];
    const c0 = comp && (comp.gsplat || comp);
    const res = c0 && (c0.resource || c0.gsplatData);
    const raw = res && res.centers;
    if (!raw) return { err: '取不到 resource.centers' };
    const st = window.__wbStrategiesState();
    const count = Math.min(rvCount(), Math.floor(raw.length / 3));
    function rvCount() { const s = window.__wbReveal && window.__wbReveal.state(); return s ? s.count : 0; }
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count * 3; i++) { const v = raw[i]; pos[i] = isFinite(v) ? clamp(v, -1e9, 1e9) : 0; }

    const cam = camBasis();
    const center = st.center || [0, 0, 0];
    const radius = st.radius > 0 ? st.radius : 1;
    const mkCtx = (positions) => ({
      positions, center, radius, count, time: 0,
      bbox: st.bbox, progress: 0, params: (st.params || {}), hasPositions: true, noiseFreq: st.noiseFreq,
    });

    const strat = window.__wbStrategies[window.__wbStrategiesState().strategy] || null;
    const star = window.__wbStrategies['shape:star'];
    const rnd = window.__wbStrategies['random'];

    // 屏幕平面点云：(u,v) = (d·right, d·up)，写回 index0/1 让同一策略公式直接吃
    const uvp = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const dx = pos[3 * i] - center[0], dy = pos[3 * i + 1] - center[1], dz = pos[3 * i + 2] - center[2];
      uvp[3 * i] = (dx * cam.right[0] + dy * cam.right[1] + dz * cam.right[2]) + center[0];
      uvp[3 * i + 1] = (dx * cam.up[0] + dy * cam.up[1] + dz * cam.up[2]) + center[1];
      uvp[3 * i + 2] = center[2];
    }
    // 世界 XY 平面坐标（策略当前实际用的）★ 必须减中心，否则与策略口径不一致
    const wxy = new Float32Array(count * 2);
    const sxy = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      wxy[2 * i] = (pos[3 * i] - center[0]) / radius;
      wxy[2 * i + 1] = (pos[3 * i + 1] - center[1]) / radius;
      sxy[2 * i] = (uvp[3 * i] - center[0]) / radius;
      sxy[2 * i + 1] = (uvp[3 * i + 1] - center[1]) / radius;
    }

    const keys = (fn, positions) => { const k = new Float32Array(count); const cx = mkCtx(positions); for (let i = 0; i < count; i++) k[i] = fn(i, cx); return k; };

    // 世界 XY 版（= 当前线上行为）
    const selCur = firstFrac(keys(star, pos), count, frac);
    // 屏幕平面版（候选修复）
    const selScr = firstFrac(keys(star, uvp), count, frac);
    // 阴性对照
    const selRnd = firstFrac(keys(rnd, pos), count, frac);

    // 相机朝向 vs 世界 XY 法向
    const alignZ = Math.abs(cam.fwd[2]);

    // 选中点集沿视线方向的深度散度（世界 XY 版：同一 (x,y) 的所有 z 都同键 ⇒ 深度散度大，
    // 屏幕上就会“沿视线拖尾”成 smeared 形状；屏幕版也应大，但形状是干净的星）
    const depthStd = (sel) => {
      let m = 0; for (const i of sel) m += pos[3 * i] * cam.fwd[0] + pos[3 * i + 1] * cam.fwd[1] + pos[3 * i + 2] * cam.fwd[2];
      m /= sel.length; let v = 0;
      for (const i of sel) { const d = (pos[3 * i] * cam.fwd[0] + pos[3 * i + 1] * cam.fwd[1] + pos[3 * i + 2] * cam.fwd[2]) - m; v += d * d; }
      return +(Math.sqrt(v / sel.length) / radius).toFixed(3);
    };

    // 基线：全部点在两个平面上到理想星形曲线的平均偏差（分母）
    const baseW = starFit(wxy, allIdx(count), 5).meanDev;
    const baseS = starFit(sxy, allIdx(count), 5).meanDev;

    return {
      count, radius: +radius.toFixed(3), center: center.map((v) => +v.toFixed(2)),
      strategy: st.strategy, params: st.params, inside: st.inside,
      cam, alignZ: +alignZ.toFixed(3), offAxisDeg: Math.round(Math.acos(Math.min(1, alignZ)) * 180 / Math.PI),
      frac,
      base: { worldXY: +baseW.toFixed(4), screen: +baseS.toFixed(4) },
      cur: { n: selCur.length, worldXY: fmtFit(wxy, selCur, baseW), screen: fmtFit(sxy, selCur, baseS), depthStd: depthStd(selCur) },
      screenFix: { n: selScr.length, worldXY: fmtFit(wxy, selScr, baseW), screen: fmtFit(sxy, selScr, baseS), depthStd: depthStd(selScr) },
      random: { n: selRnd.length, worldXY: fmtFit(wxy, selRnd, baseW), screen: fmtFit(sxy, selRnd, baseS), depthStd: depthStd(selRnd) },
    };
  }, { frac: Number(process.env.FRAC || 0.12) });

  if (out.err) { console.log('❌ ' + out.err); }
  else {
    say('count / radius', { count: out.count, radius: out.radius });
    say('中心(镜头注视点)', out.center);
    say('相机 fwd', out.cam && out.cam.fwd && out.cam.fwd.map((v) => +v.toFixed(3)));
    say('相机 pos', out.cam && out.cam.pos && out.cam.pos.map((v) => +v.toFixed(2)));
    say('|fwd·Z| (1=正对XY平面)', out.alignZ);
    say('XY 平面离轴角(°)', out.offAxisDeg);
    say('取样比例', out.frac);
    say('基线 fit（全部点）', out.base);
    console.log('\n  ── fit = 选中点到「理想星形曲线」的平均相对偏差（越小越像五角星）──');
    console.log('  gain = 基线/fit；gain≈1 表示和随机取样没区别（完全不像），gain 越大越像');
    const row = (n, o) => console.log(
      `  ${n.padEnd(14)} | 点数 ${String(o.n).padStart(7)} | fit@世界XY ${String(o.worldXY.fit).padStart(6)} gain ${String(o.worldXY.gain).padStart(7)} | fit@屏幕 ${String(o.screen.fit).padStart(6)} gain ${String(o.screen.gain).padStart(7)} | tight@屏幕 ${String(o.screen.tight).padStart(5)}`);
    row('现线上(star)', out.cur);
    row('屏幕版(候选)', out.screenFix);
    row('random(对照)', out.random);
    console.log('\n  读法：');
    console.log('   · 现线上(star) 在**屏幕**平面 gain 低 ⇒ 观众看到的不是星形（坐标系与镜头不对应）');
    console.log('   · random 两个平面 gain 都必须 ≈1（否则判据又假了）');
    console.log('   · 屏幕版若把 gain@屏幕 抬到很高 ⇒ 修复方向坐实');
  }
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
