/**
 * _probe-fx-visual.mjs —— 「选图案到底有没有观感差异」决定性实验
 *
 * 三个子问题（每问一个像素级对照）：
 *   A. 终态（L4, revealK=1）下，只换策略 + 重建 order 纹理、**不重播** ⇒ 画面变不变？
 *   B. 换策略时走正常链路（含 replay）⇒ 画面是否立刻变（用户能否感知"点了有反应"）？
 *   C. 重播走完之后，画面是否回到切换前的样子？（若回到原样 ⇒ 图案只影响过程，终态无差异）
 *
 * 关键口径（红线）：strategy 状态变了 ≠ 画面变了。本探针只认截图。
 *
 * 用法：node scripts/_probe-fx-visual.mjs
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '.workbuddy', 'tmp-probe');
const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (k, v) => console.log(`  ${k.padEnd(26)} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: false });
const page = await ctx.newPage();

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(4000);
  // ★ 选**体积最小**的卡片（大模型软渲染跑不到终态，测不出结论）
  const picked = await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const mb = (t) => { const m = /([\d.]+)\s*MB/i.exec(t || ''); return m ? parseFloat(m[1]) : 1e9; };
    const sorted = cs.map((c, i) => ({ i, mb: mb(c.textContent), t: (c.textContent || '').slice(0, 24) }))
      .sort((a, b) => a.mb - b.mb);
    const p = sorted[0];
    cs[p.i].click();
    return { mb: p.mb, t: p.t };
  });
  say('选中最小模型', picked);
  await page.waitForSelector('iframe', { timeout: 90000 }).catch(() => {});
  let frame = null;
  for (let i = 0; i < 30; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    if (frame && await frame.evaluate(() => !!(window.__wbReveal && window.__wbReveal.state().count > 0)).catch(() => false)) break;
    if (i % 5 === 4) await page.evaluate(() => { const c = document.querySelector('.showcase-card'); if (c) c.click(); });
    await sleep(2000);
  }
  if (!frame) throw new Error('iframe 未就绪');
  say('frame', frame.url().slice(-40));

  const reached = await frame.waitForFunction(() => window.__wbPhase && window.__wbPhase.phase === 'L4', { timeout: 180000 })
    .then(() => true).catch(() => false);
  say('到达 L4 终态', reached);
  await sleep(2000);

  const info = await frame.evaluate(() => ({
    count: window.__wbReveal ? window.__wbReveal.state().count : 0,
    order: window.__wbOrderTex ? window.__wbOrderTex.state() : null,
    strat: window.__wbStrategiesState ? window.__wbStrategiesState().strategy : '',
    phase: window.__wbPhase ? window.__wbPhase.phase : '',
  }));
  say('引擎状态', { count: info.count, phase: info.phase, strat: info.strat, order: info.order });

  const CLIP = { x: 150, y: 120, width: 800, height: 560 };
  const shot = async () => page.screenshot({ clip: CLIP, timeout: 60000 });

  console.log('\n=== [A] 终态下「只换策略+重建纹理，不重播」=== ');
  const A0 = await shot();
  const rA = await frame.evaluate(() => {
    const cur = window.__wbStrategiesState().strategy;
    const key = ['block', 'ring', 'spiral', 'gyroid'].find((k) => k !== cur) || 'block';
    const r = window.__wbStrategiesSetStrategy(key, { params: {} });
    const b = window.__wbOrderTexRebuild ? window.__wbOrderTexRebuild() : null;
    return { from: cur, to: key, r, b };
  });
  say('切换', { from: rA.from, to: rA.to, set: rA.r && rA.r.ok, rebuild: rA.b && rA.b.ok });
  await sleep(3500);
  const A1 = await shot();
  say('画面 A0 vs A1', A0.equals(A1) ? '❌ 完全相同（终态下图案对画面零影响）' : '✅ 有差异');
  writeFileSync(join(OUT, 'A0.png'), A0);
  writeFileSync(join(OUT, 'A1.png'), A1);

  console.log('\n=== [B] 走正常链路（含 replay）=== ');
  const B0 = await shot();
  await frame.evaluate(() => {
    const cur = window.__wbStrategiesState().strategy;
    const key = ['block', 'ring', 'spiral', 'gyroid'].find((k) => k !== cur) || 'block';
    window.__wbStrategiesSetStrategy(key, { params: {} });
    if (window.__wbOrderTexRebuild) window.__wbOrderTexRebuild();
    if (window.__wbSkeleton && typeof window.__wbSkeleton.replay === 'function') window.__wbSkeleton.replay();
  });
  await sleep(420);
  const B1 = await shot();
  const ph = await frame.evaluate(() => window.__wbPhase ? { phase: window.__wbPhase.phase, k: Math.round(window.__wbPhase.revealK * 100) / 100 } : null);
  say('切后即刻 phase', ph);
  say('画面 B0 vs B1', B0.equals(B1) ? '❌ 完全没变化（点了像没点）' : '✅ 立刻变（可感知）');
  writeFileSync(join(OUT, 'B0.png'), B0);
  writeFileSync(join(OUT, 'B1.png'), B1);

  console.log('\n=== [C] 重播收敛：等它长回去 === ');
  for (const w of [3000, 3000, 4000]) {
    await sleep(w);
    const p = await frame.evaluate(() => window.__wbPhase ? window.__wbPhase.phase : '');
    console.log(`   +${w}ms phase=${p}`);
  }
  const C1 = await shot();
  say('画面 A0(切换前) vs C1(重播后)', A0.equals(C1) ? '✅ 回到切换前（图案只影响过程）' : '⚠️ 与切换前不同（图案留下了观感差异）');
  writeFileSync(join(OUT, 'C1.png'), C1);
  const st2 = await frame.evaluate(() => ({ strat: window.__wbStrategiesState().strategy, ph: window.__wbPhase.phase }));
  say('最终', st2);
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
