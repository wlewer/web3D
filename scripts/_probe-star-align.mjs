/**
 * _probe-star-align.mjs —— 「图案图标 ⇄ 模型镜头中心」是否真的对应（决定性取证）
 *
 * ── 用户之问 ───────────────────────────────────────────────────────────────
 *   点了五角星图标，画面上看不出五角星 ⇒ 是假图标？还是算法错？
 *
 * ── 本探针怎么答 ───────────────────────────────────────────────────────────
 *   1) 量**相机朝向**与世界 XY 法向(0,0,1)的夹角 —— shape:star/heart 目前只吃
 *      `p[3i]/p[3i+1]`（世界 X/Y），若相机不是沿 Z 看，图案在屏幕上就是**斜的/压扁的**。
 *   2) 把水位手动钉在一个固定值（m14.setProgress 的 manual 锁），截图，然后在
 *      **屏幕空间**里量「亮像素的半径-角度分布」的 **5 次谐波幅度 A5**：
 *        · 屏幕上真是五角星轮廓 ⇒ ρ(θ) 有 5 重对称 ⇒ A5 显著 > 0
 *        · 是斜的/压扁的/散点   ⇒ A5 ≈ 0
 *      再做阴性对照：random / radial 同水位 ⇒ A5 必须 ≈ 0（证明 A5 不是万能绿）。
 *
 * ★ 口径：只认截图（红线「观感必须近景截图验收」）。in-page getImageData 对 WebGL
 *   canvas 恒全 0（无 preserveDrawingBuffer）⇒ 必须走 page.screenshot 的合成结果。
 *
 * 用法：node scripts/_probe-star-align.mjs            （取最小体积卡片）
 *       MODEL_MB=20.4 node scripts/_probe-star-align.mjs
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '.workbuddy', 'tmp-probe', 'star');
mkdirSync(OUT, { recursive: true });
const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const WANT_MB = Number(process.env.MODEL_MB || 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (k, v) => console.log(`  ${k.padEnd(24)} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);

// ── 屏幕空间 5 重对称度：A5 = |Σ ρ̄(θ)·e^{-i5θ}| / Σ ρ̄(θ) ────────────────────
//   ρ̄(θ) = 每个角度扇区里亮像素到「亮像素质心」的平均距离。
//   真五角星轮廓 ⇒ ρ(θ) 随 θ 走 5 个波峰 ⇒ A5 显著；随机/径向 ⇒ A5≈0。
function starHarmonic(png, opts) {
  const { xMaxFrac = 0.70, dim = 26 } = opts || {};
  const { width: W, height: H, data } = png;
  const xMax = Math.floor(W * xMaxFrac);
  const lum = new Float32Array(W * H);
  let sum = 0, n = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < xMax; x++) {
      const i = (y * W + x) * 4;
      const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      lum[y * W + x] = l; sum += l; n++;
    }
  }
  const mean = sum / n;
  let v2 = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < xMax; x++) { const d = lum[y * W + x] - mean; v2 += d * d; }
  const std = Math.sqrt(v2 / n);
  const thr = Math.max(dim, mean + 1.0 * std);
  let cx = 0, cy = 0, cnt = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < xMax; x++) if (lum[y * W + x] > thr) { cx += x; cy += y; cnt++; }
  if (cnt < 60) return { A5: 0, bright: cnt, thr: +thr.toFixed(1), mean: +mean.toFixed(1), std: +std.toFixed(1), note: '亮点太少' };
  cx /= cnt; cy /= cnt;
  const BINS = 72, acc = new Float64Array(BINS), bn = new Float64Array(BINS);
  let rSum = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < xMax; x++) {
      if (lum[y * W + x] <= thr) continue;
      const dx = x - cx, dy = y - cy;
      const r = Math.hypot(dx, dy);
      let a = Math.atan2(dy, dx); if (a < 0) a += Math.PI * 2;
      const b = Math.min(BINS - 1, Math.floor(a / (Math.PI * 2) * BINS));
      acc[b] += r; bn[b] += 1; rSum += r;
    }
  }
  const rMean = rSum / cnt;
  let re = 0, im = 0, den = 0;
  for (let b = 0; b < BINS; b++) {
    if (!bn[b]) continue;
    const rho = acc[b] / bn[b];
    const th = (b + 0.5) / BINS * Math.PI * 2;
    re += rho * Math.cos(5 * th); im += rho * Math.sin(5 * th); den += rho;
  }
  const A5 = den > 0 ? Math.hypot(re, im) / den : 0;
  return {
    A5: +A5.toFixed(4), bright: cnt, thr: +thr.toFixed(1),
    mean: +mean.toFixed(1), std: +std.toFixed(1),
    center: [+cx.toFixed(0), +cy.toFixed(0)], rMean: +rMean.toFixed(1),
    size: [W, H],
  };
}

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: false });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror] ' + e.message));

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(4000);
  const picked = await page.evaluate((want) => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const mb = (t) => { const m = /([\d.]+)\s*MB/i.exec(t || ''); return m ? parseFloat(m[1]) : 1e9; };
    const list = cs.map((c, i) => ({ i, mb: mb(c.textContent), t: (c.textContent || '').replace(/\s+/g, ' ').slice(0, 40) }));
    const p = want > 0 ? (list.find((x) => Math.abs(x.mb - want) < 0.6) || list[0]) : list.sort((a, b) => a.mb - b.mb)[0];
    cs[p.i].click();
    return p;
  }, WANT_MB);
  say('选中模型', picked);
  await page.waitForSelector('iframe', { timeout: 90000 }).catch(() => {});

  const iframeEl = await page.$('iframe');
  const rect = await iframeEl.boundingBox();
  say('iframe rect', rect && { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) });

  let frame = null;
  for (let i = 0; i < 45; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    const ok = frame && await frame.evaluate(() => !!(window.__wbReveal && window.__wbReveal.state && window.__wbReveal.state().count > 0)).catch(() => false);
    if (ok) break;
    if (i % 6 === 5) await page.evaluate(() => { const c = document.querySelector('.showcase-card'); if (c) c.click(); });
    await sleep(2000);
  }
  if (!frame) throw new Error('iframe 未就绪');
  say('frame', frame.url().slice(-46));

  const reached = await frame.waitForFunction(() => window.__wbPhase && window.__wbPhase.phase === 'L4', { timeout: 240000 })
    .then(() => true).catch(() => false);
  say('到达 L4 终态', reached);
  await sleep(1500);

  // ── 诊断：相机朝向 vs 世界 XY 平面（shape:star/heart 的基准面）────────────
  const diag = await frame.evaluate(() => {
    function camBasis() {
      try {
        const gaf = window.getApplication;
        const app = gaf && gaf();
        const cams = (app && app.root && app.root.findComponents('camera')) || [];
        let cam = null;
        for (const c of cams) if (c.enabled !== false && c.entity && c.entity.enabled !== false) { cam = c; break; }
        if (!cam || !cam.entity || !cam.entity.getWorldTransform) return null;
        const wtm = cam.entity.getWorldTransform();
        if (!wtm || !wtm.data) return null;
        const d = wtm.data;
        const pos = cam.entity.getPosition();
        // PlayCanvas 列主序：右=X(0..2) 上=Y(4..6) 前=-Z(8..10)
        return {
          fwd: [-d[8], -d[9], -d[10]],
          right: [d[0], d[1], d[2]],
          up: [d[4], d[5], d[6]],
          pos: [pos.x, pos.y, pos.z],
          fov: cam.camera ? cam.camera.fov : null,
        };
      } catch (e) { return { err: String(e && e.message) }; }
    }
    const cb = camBasis();
    const st = window.__wbStrategiesState ? window.__wbStrategiesState() : null;
    const rv = window.__wbReveal ? window.__wbReveal.state() : null;
    let alignZ = null, deg = null;
    if (cb && cb.fwd) {
      const L = Math.hypot(cb.fwd[0], cb.fwd[1], cb.fwd[2]) || 1;
      alignZ = Math.abs(cb.fwd[2] / L);       // 1 = 正对 XY 平面（图案不压扁），0 = XY 平面完全侧对
      deg = Math.round(Math.acos(Math.min(1, alignZ)) * 180 / Math.PI);
    }
    return { cam: cb, alignZ, offAxisDeg: deg, count: rv && rv.count, center: st && st.center, radius: st && st.radius, strategy: st && st.strategy, skelK: window.__wbSkeleton ? window.__wbSkeleton.state().skelK : null };
  });
  say('count', diag.count);
  say('策略 / 中心', { strategy: diag.strategy, center: diag.center && diag.center.map((v) => +v.toFixed(2)), radius: diag.radius && +diag.radius.toFixed(2) });
  say('相机 fwd', diag.cam && diag.cam.fwd && diag.cam.fwd.map((v) => +v.toFixed(3)));
  say('相机 pos / fov', diag.cam && diag.cam.pos && diag.cam.pos.map((v) => +v.toFixed(2)));
  say('|fwd·Z| (1=正对XY)', diag.alignZ && +diag.alignZ.toFixed(3));
  say('XY 平面离轴角(°)', diag.offAxisDeg);

  // ── 固定水位截屏：A5 对比 ────────────────────────────────────────────────
  const clip = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  const LEVEL = Number(process.env.LEVEL || 0.12);
  const results = {};
  for (const key of ['shape:star', 'radial', 'random']) {
    const set = await frame.evaluate(({ k, lv }) => {
      const r = window.__wbStrategiesSetStrategy(k, { params: {} });
      const b = window.__wbOrderTexRebuild ? window.__wbOrderTexRebuild() : null;
      // 关掉 m15 时间轴的 tone 摆动 + 钉住水位 ⇒ 纯看 rank 的空间形状
      try { window.__wbSkeleton.setToneOverride(1); } catch (e) { }
      try { window.__wbReveal.setProgress(lv); } catch (e) { }
      return { r: r && r.ok, b: b && b.ok, prog: window.__wbReveal.state().revealK, manual: window.__wbReveal.state().manual };
    }, { k: key, lv: LEVEL });
    // 软渲染很慢：等若干帧让新纹理 + 新水位上屏
    await sleep(9000);
    const cur = await frame.evaluate(() => ({ manual: window.__wbReveal.state().manual, revealK: window.__wbReveal.state().revealK, phase: window.__wbPhase && window.__wbPhase.phase }));
    const buf = await page.screenshot({ clip, timeout: 120000 });
    const file = join(OUT, `${key.replace(':', '_')}_L${String(LEVEL).replace('.', '')}.png`);
    writeFileSync(file, buf);
    const png = PNG.sync.read(buf);
    const m = starHarmonic(png);
    results[key] = m;
    console.log(`\n  ── ${key} ──`);
    say('set/rebuild', set);
    say('水位', cur);
    say('A5', m.A5);
    say('亮点数', m.bright);
    say('亮像素质心/平均半径', { center: m.center, rMean: m.rMean, size: m.size });
    console.log('  截图: ' + file);
  }

  console.log('\n=== 结论 ===');
  console.log(`  shape:star A5 = ${results['shape:star'].A5}   radial A5 = ${results.radial.A5}   random A5 = ${results.random.A5}`);
  const starA5 = results['shape:star'].A5;
  const neg = Math.max(results.radial.A5, results.random.A5);
  console.log(neg > starA5 * 1.2
    ? '  ❌ 图案的 5 重对称不如对照策略 ⇒ 屏幕上根本不是五角星'
    : '  ✅ 图案 5 重对称显著高于对照（需人工看图确认形态）');
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
