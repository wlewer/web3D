/**
 * _verify-fx-shape-screen.mjs —— 验收：图案图标 ⇄ 模型镜头中心 **真的对应**（屏幕系）
 *
 * ── 验的是什么 ─────────────────────────────────────────────────────────────
 *   用户之问：「点五角星图标，模型里看不出五角星，是假图标还是算法错？」
 *   根因：`shape:star/heart` 只吃世界 X/Y（`p[3i]/p[3i+1]`），**从未投影到镜头平面**；
 *         相机与世界 XY 平面离轴 48° ⇒ 屏幕上被压扁 + 斜切；且星半径按「密集盒半径」
 *         归一化 ⇒ 实测 2.1× 半屏高，5 个角全在视野外。
 *   修法：ctx.frame（镜头基向量 right/up + 注视点 + 注视距离）⇒ 屏幕系画星、尺度 = ss×距离。
 *
 * ── 判据（★ 每条都带阴性对照；★ 真调**真身**策略函数 + **真身 ctx**）──────────────
 *   指标 `fit = mean |ρ − r(θ)| / r(θ)`（选中点集到理想星形曲线的平均相对偏差；
 *   尺度无关，与策略同式），`gain = 全体基线 / fit`（gain≈1 ⇒ 与随机取样无差别 = 看不出星）。
 *   C1  state().frame === true              有相机 ⇒ 屏幕系生效（否则整条修复没上电）
 *   C2  屏幕系 fit@屏幕 gain ≥ 5            ★ 主判据：屏幕上确实是五角星
 *   C3  屏幕系 fit@世界XY gain ≤ 2           ★ 反向对照：它**不该**是世界 XY 平面上的星
 *   C4  回退档( frame:null ) fit@世界XY gain ≥ 5  策略数学本身没错（旧口径自洽）
 *   C5  回退档( frame:null ) fit@屏幕 gain ≤ 1.6  ★ 阴性对照：旧口径在屏幕上不像星
 *   C6  random 两平面 gain ≤ 1.3            ★ 判据自身的可信度（否则判据是假的）
 *   C7  knobs['shape:star'] 含旋钮 ss       接线：屏幕尺度可调
 *   C8  星半径/半屏高 ≤ 1.1（fov 可用时）   整颗星落进视野（旧口径是 2.1）
 *
 * 用法：node scripts/_verify-fx-shape-screen.mjs        （CARD_IDX=1 可选）
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const CARD_IDX = Number(process.env.CARD_IDX ?? 1);
const FRAC = Number(process.env.FRAC || 0.12);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? '   ' + detail : ''}`);
  if (ok) pass += 1; else fail += 1;
};

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror] ' + e.message));

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { try { localStorage.setItem('wb:mode', '1'); } catch { } });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(3500);
  await page.evaluate((i) => { document.querySelectorAll('.showcase-card')[i].click(); }, CARD_IDX);

  let frame = null;
  for (let i = 0; i < 60; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    const ok = frame && await frame.evaluate(() => !!(window.__wbStrategiesProbeCtx && window.__wbStrategiesProbeCtx())).catch(() => false);
    if (ok) break;
    await sleep(2000);
  }
  if (!frame) throw new Error('iframe/策略 ctx 未就绪');
  await sleep(3000);   // 等相机稳定

  const out = await frame.evaluate(({ frac }) => {
    const ctxLive = window.__wbStrategiesProbeCtx();
    const st = window.__wbStrategiesState();
    if (!ctxLive) return { err: 'no-ctx' };
    const count = ctxLive.count, P = ctxLive.positions;
    const cam = (() => {
      try {
        const app = (window.getApplication || (() => null))();
        const cams = (app && app.root && app.root.findComponents('camera')) || [];
        let c = null;
        for (const x of cams) if (x.enabled !== false && x.entity && x.entity.enabled !== false) { c = x; break; }
        return c && c.camera ? { fov: c.camera.fov, hfov: c.camera.horizontalFov } : null;
      } catch (e) { return null; }
    })();

    // 理想星形径向函数（与 superStar 内 rr 同式，m=5）
    function starR(th, m) {
      const t = m * th * 0.25;
      const a = Math.abs(Math.cos(t)), b = Math.abs(Math.sin(t));
      return Math.pow(Math.max(Math.pow(a, 0.9) + Math.pow(b, 0.9), 1e-12), -1 / 0.45);
    }
    function fitOf(pts2d, sel, m) {
      let s = 0, tight = 0;
      for (const i of sel) {
        const x = pts2d[2 * i], y = pts2d[2 * i + 1];
        const rho = Math.hypot(x, y), th = Math.atan2(y, x);
        const rr = starR(th, m);
        const dev = Math.abs(rho - rr) / rr;
        s += dev; if (dev < 0.15) tight += 1;
      }
      return { fit: s / sel.length, tight: tight / sel.length };
    }
    function firstFrac(keys, n, f) {
      const NB = 8192; let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < n; i++) { const v = keys[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
      const span = (mx - mn) || 1; const h = new Uint32Array(NB);
      for (let i = 0; i < n; i++) h[Math.min(NB - 1, Math.floor((keys[i] - mn) / span * NB))]++;
      const want = Math.floor(n * f); let acc = 0, bin = 0;
      for (; bin < NB; bin++) { if (acc + h[bin] >= want) break; acc += h[bin]; }
      const thr = mn + (bin + 1) / NB * span; const sel = [];
      for (let i = 0; i < n; i++) if (keys[i] <= thr) sel.push(i);
      return sel;
    }
    const keysOf = (fn, c) => { const k = new Float32Array(count); for (let i = 0; i < count; i++) k[i] = fn(i, c); return k; };
    const all = new Array(count); for (let i = 0; i < count; i++) all[i] = i;

    // 两个测量平面（★ 都相对 ctx 自己的 center；fit 与尺度无关，故不归一化也对）
    const wxy = new Float32Array(count * 2), sxy = new Float32Array(count * 2);
    const fr = ctxLive.frame;
    for (let i = 0; i < count; i++) {
      const dx = P[3 * i] - ctxLive.center[0], dy = P[3 * i + 1] - ctxLive.center[1], dz = P[3 * i + 2] - ctxLive.center[2];
      wxy[2 * i] = dx; wxy[2 * i + 1] = dy;
      if (fr) {
        sxy[2 * i] = dx * fr.right[0] + dy * fr.right[1] + dz * fr.right[2];
        sxy[2 * i + 1] = dx * fr.up[0] + dy * fr.up[1] + dz * fr.up[2];
      }
    }
    const baseW = fitOf(wxy, all, 5).fit, baseS = fitOf(sxy, all, 5).fit;
    const M = (fn, c, keyPlane) => {
      const sel = firstFrac(keysOf(fn, c), count, frac);
      const fw = fitOf(wxy, sel, 5), fs = fitOf(sxy, sel, 5);
      return {
        n: sel.length,
        worldXY: { fit: +fw.fit.toFixed(4), gain: +(baseW / Math.max(fw.fit, 1e-9)).toFixed(2), tight: +fw.tight.toFixed(3) },
        screen: { fit: +fs.fit.toFixed(4), gain: +(baseS / Math.max(fs.fit, 1e-9)).toFixed(2), tight: +fs.tight.toFixed(3) },
        plane: keyPlane,
      };
    };
    const star = window.__wbStrategies['shape:star'];
    const rnd = window.__wbStrategies['random'];
    const heart = window.__wbStrategies['shape:heart'];
    const fallback = Object.assign({}, ctxLive, { frame: null });

    const ssKnob = (() => {
      try {
        const k = (window.__wbStrategiesKnobs() || {})['shape:star'];
        return k ? Object.keys(k) : [];
      } catch (e) { return []; }
    })();

    return {
      count, radius: +ctxLive.radius.toFixed(3), center: ctxLive.center.map((v) => +v.toFixed(2)),
      frame: !!fr, frameDist: fr ? +fr.dist.toFixed(3) : 0, cam,
      base: { worldXY: +baseW.toFixed(4), screen: +baseS.toFixed(4) },
      A: M(star, ctxLive, 'screen'),                 // 修复后（屏幕系）
      B: M(star, fallback, 'worldXY'),               // 阴性对照（旧口径）
      C: M(rnd, ctxLive, '—'),                       // 判据可信度对照
      D: M(heart, ctxLive, 'screen'),                // 同族第二个模板
      ssKnob, params: st.params, frameErr: st.frameErr,
    };
  }, { frac: FRAC });

  if (out.err) throw new Error(out.err);

  console.log(`\n  模型：card#${CARD_IDX}  count=${out.count}  密集盒半径=${out.radius}  注视点=${JSON.stringify(out.center)}`);
  console.log(`  ctx.frame = ${out.frame}  注视距离 dist = ${out.frameDist}  cam = ${JSON.stringify(out.cam)}  frameErr=${out.frameErr || '—'}`);
  console.log(`  基线 fit：世界XY ${out.base.worldXY} / 屏幕 ${out.base.screen}`);
  const row = (n, o) => console.log(
    `  ${n.padEnd(22)} | fit@世界XY ${String(o.worldXY.fit).padStart(7)} gain ${String(o.worldXY.gain).padStart(7)} tight ${String(o.worldXY.tight).padStart(5)}` +
    ` | fit@屏幕 ${String(o.screen.fit).padStart(7)} gain ${String(o.screen.gain).padStart(7)} tight ${String(o.screen.tight).padStart(5)}`);
  console.log('\n  ── 指标（gain≈1 = 与随机取样无差别 = 看不出星）──');
  row('A 修复后 shape:star', out.A);
  row('B 旧口径( frame=null )', out.B);
  row('C random（对照）', out.C);
  row('D shape:heart(屏幕系)', out.D);
  console.log(`\n  shape:star 旋钮 = ${JSON.stringify(out.ssKnob)}`);

  const ss = (() => {
    const sc = 0.55 * out.frameDist;         // 默认 SHAPE_SIZE × dist
    const fov = out.cam && out.cam.fov ? out.cam.fov : null;
    if (!fov) return null;
    const rad = fov * Math.PI / 180;
    return { scale: +sc.toFixed(3), halfH: +(out.frameDist * Math.tan(rad / 2)).toFixed(3), ratio: +(0.55 / Math.tan(rad / 2)).toFixed(3) };
  })();

  console.log('\n=== 判据 ===');
  check('C1 ctx.frame 已生效（有相机 ⇒ 屏幕系上电）', out.frame === true, `frame=${out.frame} err=${out.frameErr || '—'}`);
  check('C2 屏幕系：屏幕上 fit gain ≥ 5（是五角星）', out.A.screen.gain >= 5, `gain=${out.A.screen.gain} tight=${out.A.screen.tight}`);
  check('C3 屏幕系：世界 XY 平面 gain ≤ 2（不该在那里成星）', out.A.worldXY.gain <= 2, `gain=${out.A.worldXY.gain}`);
  check('C4 旧口径：世界 XY gain ≥ 5（策略数学本身没错）', out.B.worldXY.gain >= 5, `gain=${out.B.worldXY.gain} tight=${out.B.worldXY.tight}`);
  check('C5 阴性对照：旧口径在**屏幕**上 gain ≤ 1.6（观众看不出星）', out.B.screen.gain <= 1.6, `gain=${out.B.screen.gain}`);
  check('C6 判据可信：random 两平面 gain ≤ 1.3', out.C.worldXY.gain <= 1.3 && out.C.screen.gain <= 1.3, `世界XY ${out.C.worldXY.gain} / 屏幕 ${out.C.screen.gain}`);
  check('C7 shape:star 有屏幕尺度旋钮 ss', out.ssKnob.indexOf('ss') >= 0, JSON.stringify(out.ssKnob));
  check('D 同族 shape:heart 屏幕系同样成立', out.D.screen.gain >= 5, `gain=${out.D.screen.gain} tight=${out.D.screen.tight}`);
  if (ss) check('C8 整颗星落进视野（星半径/半屏高 ≤ 1.1）', ss.ratio <= 1.1, `ratio=${ss.ratio} scale=${ss.scale} halfH=${ss.halfH}`);

  console.log(`\n  ${pass} 通过 / ${fail} 失败`);
  process.exitCode = fail ? 1 : 0;
} catch (e) {
  console.error('验收异常：', e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
