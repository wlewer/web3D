/**
 * _probe-l1-timeline.mjs —— 「点卡片 → 海报 → L1 图案 → L4」到底把时间花在哪
 *
 * ── 用户之问 ───────────────────────────────────────────────────────────────
 *   “海报到 L1 显示图案这段最长 10 来秒、最少也要 5 秒，太久等待了。
 *    做图案渲染就是不让人在加载过程里干等。”
 *
 * ── 本探针 ─────────────────────────────────────────────────────────────────
 *   从「点卡片」开始打时间戳，逐 150ms 采样 iframe 内的四层状态，并把父页/引擎的
 *   关键 console 行也盖时间戳 ⇒ 得到一张**可归因**的时间轴：
 *     点卡片 → 首帧 → 海报移除 → 时间轴标定(L1) → hold 是否释放/走哪条路径 → L2 → L4
 *   并在结束时打印各段耗时。**只测量、不修改**。
 *
 * 用法：MODEL_MB=20.4 node scripts/_probe-l1-timeline.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const WANT_MB = Number(process.env.MODEL_MB || 0);
const MAX_MS = Number(process.env.MAX_MS || 120000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();

let T0 = 0;
const logs = [];
const stamp = (src, text) => logs.push({ dt: Date.now() - T0, src, text: String(text).slice(0, 120) });
const hook = (target, tag) => {
  target.on('console', (m) => {
    const t = m.text();
    if (/引擎相机广播开关|\[wb:path\]/.test(t)) return;          // 噪音：路径诊断/相机订阅
    if (/Showcase|wb:|first-frame|viewer:|ab:/.test(t)) stamp(tag, t);
  });
  target.on('pageerror', (e) => stamp(tag, 'PAGEERROR ' + e.message));
};
hook(page, 'parent');
page.on('frameattached', () => { });

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(4000);

  const cards = await page.evaluate(() => [...document.querySelectorAll('.showcase-card')]
    .map((c, i) => ({ i, t: (c.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 44), html: (c.className || '').slice(0, 40) })));
  console.log('  卡片清单：');
  for (const c of cards) console.log(`    #${c.i} ${c.t}`);
  const picked = await page.evaluate((want) => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const mb = (t) => { const m = /([\d.]+)\s*MB/i.exec(t || ''); return m ? parseFloat(m[1]) : 1e9; };
    const list = cs.map((c, i) => ({ i, mb: mb(c.textContent), t: (c.textContent || '').replace(/\s+/g, ' ').slice(0, 36) }));
    const p = want >= 0 ? list[want] : (want < -1 ? list[0] : list.sort((a, b) => a.mb - b.mb)[0]);
    return { i: p.i, mb: p.mb, t: p.t };
  }, Number(process.env.CARD_IDX ?? -2));

  T0 = Date.now();
  await page.evaluate((i) => { document.querySelectorAll('.showcase-card')[i].click(); }, picked.i);
  stamp('probe', `点卡片 #${picked.i} ${picked.t} (${picked.mb}MB)`);
  console.log(`  选中模型 = ${JSON.stringify(picked)}`);

  // 引擎 frame 出现后挂 console 钩子
  let frame = null, hooked = false;
  const samples = [];
  const marks = {};
  const mark = (k, extra) => { if (marks[k] === undefined) { marks[k] = Date.now() - T0; if (extra) console.log(`   ★ ${k} @ ${marks[k]}ms  ${extra}`); } };

  while (Date.now() - T0 < MAX_MS) {
    if (!frame) {
      const f = page.frames().find((x) => /supersplat-viewer26/.test(x.url()));
      if (f) { frame = f; hook(frame, 'engine'); hooked = true; console.log(`  ★ 引擎 frame 出现 @ ${Date.now() - T0}ms`); }
    }
    if (frame) {
      const s = await frame.evaluate(() => {
        try {
          const sk = window.__wbSkeleton;
          const st = sk && sk.state ? sk.state() : null;
          const rv = window.__wbReveal && window.__wbReveal.state ? window.__wbReveal.state() : null;
          const ad = window.__wbAdaptive;
          return {
            count: st ? st.count : 0, ready: !!(st && st.ready), done: !!(st && st.done),
            phase: st ? st.phase : '', el: st ? st.el : 0, l1Ms: st ? st.l1Ms : 0, spanMs: st ? st.spanMs : 0,
            revealK: rv ? rv.revealK : 0, rvCount: rv ? rv.count : 0, manual: rv ? rv.manual : null,
            holdReleased: sk && sk.holdReleased ? sk.holdReleased() : null,
            grew: ad && ad.everGrew ? ad.everGrew() : null,
            strat: window.__wbStrategiesState ? window.__wbStrategiesState().strategy : '',
          };
        } catch (e) { return { err: String(e && e.message) }; }
      }).catch(() => null);
      if (s && !s.err) {
        const dt = Date.now() - T0;
        samples.push({ dt, ...s });
        if (s.count > 0) mark('时间轴标定(count>0)', `count=${s.count} l1=${s.l1Ms} span=${s.spanMs}`);
        if (s.ready) mark('ready');
        if (s.phase === 'L1') mark('进入L1');
        if (s.phase === 'L2') mark('进入L2(el>l1)');
        if (s.phase === 'L4' || s.done) mark('到达L4');
        if (s.holdReleased) mark('hold已释放');
        if (s.phase === 'L4' || s.done) break;
      }
    }
    await sleep(150);
  }

  const last = samples[samples.length - 1] || {};
  console.log('\n=== 关键节点（相对「点卡片」的毫秒）===');
  for (const k of ['时间轴标定(count>0)', '进入L1', 'ready', 'hold已释放', '进入L2(el>l1)', '到达L4']) {
    console.log(`  ${k.padEnd(22)} ${marks[k] === undefined ? '—（未观察到）' : marks[k] + 'ms'}`);
  }
  console.log('\n=== 末态 ===');
  console.log('  ' + JSON.stringify(last));
  console.log('  everGrew(流式?)= ' + last.grew + '  holdReleased= ' + last.holdReleased + '  phase=' + last.phase);

  // 按 L1 停留时长归因：hold 期间 el 是否恒 0
  const inL1 = samples.filter((s) => s.phase === 'L1');
  if (inL1.length) {
    const first = inL1[0].dt, lastL1 = inL1[inL1.length - 1].dt;
    const elGrew = inL1[inL1.length - 1].el > inL1[0].el + 1;
    console.log(`\n  L1 停留 = ${lastL1 - first}ms（${inL1.length} 个采样）；其间 el ${elGrew ? '有增长' : '恒 0 ⇒ 被 hold 钉住'}`);
    console.log(`  count 在 L1 期间：${inL1[0].count} → ${inL1[inL1.length - 1].count}（${last.grew ? '流式增长中 ⇒ dataSettled 永不成立' : '恒定'}）`);
  }

  console.log('\n=== 父页/引擎 console（带时间戳，只留关键行）===');
  for (const l of logs.slice(0, 60)) console.log(`  +${String(l.dt).padStart(6)}ms [${l.src}] ${l.text}`);
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
