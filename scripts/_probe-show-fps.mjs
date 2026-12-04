// 8s 演出期帧间隔 A/B：序纹理后台构建（默认） vs 完全关闭（__wbOrderTexOn=false）
// 用法：SCENE=雅鹿展台 node scripts/_probe-show-fps.mjs            # 默认（构建与演出并发）
//       SCENE=雅鹿展台 ORDERTEX=0 node scripts/_probe-show-fps.mjs  # 无构建基线
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const OFF = process.env.ORDERTEX === '0';
const TAG = process.env.TAG || (OFF ? 'off' : 'on');
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
await ctx.addInitScript((off) => {
  try {
    localStorage.setItem('wb:fxdur', '8');
    if (off) window.__wbOrderTexOn = false;   // m22 总开关（脚本执行前生效）
  } catch (e) { }
}, OFF);
const p = await ctx.newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
// 等入口满态（海报撤下前就绪即可）
for (let i = 0; i < 120; i++) {
  await p.waitForTimeout(250);
  const s = await f.evaluate(() => { try { const oc = window.__wbOctreeFx?.state?.(); const sk = window.__wbSkeleton?.state?.(); const st = (oc && oc.phase) ? oc : sk; return st ? st.phase : ''; } catch (e) { return ''; } }).catch(() => '');
  if (s === 'L4') break;
}

// 等海报撤下（与真实用户看到模型的状态一致；序纹理也是这一刻开始构建）
for (let i = 0; i < 80; i++) {
  const ps = await p.evaluate(() => {
    const el = document.querySelector('.sg-modal-poster');
    if (!el) return { present: false };
    const cs = getComputedStyle(el);
    return { present: true, op: +Number(cs.opacity).toFixed(3), disp: cs.display };
  }).catch(() => ({ present: true, op: 1 }));
  if (!ps.present || ps.op <= 0.02 || ps.disp === 'none') break;
  await p.waitForTimeout(250);
}
await f.evaluate(() => {
  window.__wbFps = { n: 0, t0: 0, last: 0, maxGap: 0, gaps: [] };
  const loop = (t) => {
    const m = window.__wbFps;
    if (!m.t0) m.t0 = t;
    if (m.last) { const g = t - m.last; if (g > m.maxGap) m.maxGap = g; m.gaps.push(g); }
    m.last = t; m.n += 1;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
});
const fired = await f.evaluate(() => {
  try {
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    if (oc && oc.count > 0) { window.__wbOctreeFx.auto(); return 'lod'; }
    return window.__wbSkeleton.replay() ? 'quad' : 'none';
  } catch (e) { return 'err'; }
});
await p.waitForTimeout(11000);
const m = await f.evaluate(() => {
  const m = window.__wbFps;
  const gaps = m.gaps.slice().sort((a, b) => a - b);
  const pct = (q) => gaps.length ? +gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * q))].toFixed(1) : -1;
  const span = m.last - m.t0;
  return {
    frames: m.n, spanSec: +(span / 1000).toFixed(2),
    fps: +(m.n / (span / 1000)).toFixed(1),
    maxGap: +m.maxGap.toFixed(1),
    p95: pct(0.95), p50: pct(0.5),
    over100ms: gaps.filter((g) => g > 100).length,
    over500ms: gaps.filter((g) => g > 500).length
  };
}).catch(() => null);
const ot = await f.evaluate(() => { try { return window.__wbOrderTex ? window.__wbOrderTex.state() : null; } catch (e) { return null; } });
console.log('RESULT', TAG, JSON.stringify({ fired, m, orderTex: ot && { ready: ot.ready, building: undefined, count: ot.count } }));
console.log('SUMMARY', TAG, 'fps=' + (m ? m.fps : 'n/a'), 'maxGap=' + (m ? m.maxGap : 'n/a'), 'p95=' + (m ? m.p95 : 'n/a'), '>100ms=' + (m ? m.over100ms : 'n/a'));
await b.close();
process.exit(m ? 0 : 1);
