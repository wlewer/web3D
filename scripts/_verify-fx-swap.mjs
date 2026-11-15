/**
 * _verify-fx-swap.mjs —— 「切图案必须立刻可感」（跳过 L1 骨架空窗）取证
 *
 * ── 背景（2026-10-05 用户报「选图案没效果」）────────────────────────────────
 *   实测（_probe-fx-visual.mjs）：
 *     · 终态 revealK=1 下只换策略 + 重建 order 纹理、不重播 ⇒ **画面像素完全相同**；
 *     · 走正常链路（含 replay）画面立刻变；但 replay 把 ready/_released 全退位 ⇒
 *       下一帧重新标定、t0 归零 ⇒ 相位从 L1 骨架期起步 ⇒ 画面先是一段稀疏骨架
 *       （用户实测「点一下要干等 1~3 秒才看到点云」）⇒ 观感 ≈ "选了没效果"。
 *   修复：m15.replay({fromL2:true}) 从 L2 填充起点起播（相位仍只有一个真源=时间轴，
 *         终态仍填到 L4 ⇒ 画质红线安全），m24 切图案时传入。
 *
 * ── 判据纪律（红线）──────────────────────────────────────────────────────
 *   · **必须带阴性对照**：把 fromL2 摘掉（无参 replay）⇒ 断言必红，否则是假绿。
 *   · 判"立刻可感"锚相位真源（`__wbPhase.phase`），不锚截图字节（软渲染一帧≈1s，
 *     截图对比在这个环境里不可靠）。
 *
 * 用法：node scripts/_verify-fx-swap.mjs
 */
import { chromium } from 'playwright';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let nOK = 0; const fail = [];
function check(name, ok, detail) {
  if (ok) nOK++; else fail.push(name);
  console.log(`  ${ok ? '✅' : '❌'}${name}${detail ? ' — ' + detail : ''}`);
}

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: false });
const page = await ctx.newPage();

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(4000);
  // 小模型（软渲染跑得动，能等到终态）
  await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const mb = (t) => { const m = /([\d.]+)\s*MB/i.exec(t || ''); return m ? parseFloat(m[1]) : 1e9; };
    let best = { i: 0, mb: 1e9 };
    cs.forEach((c, i) => { const v = mb(c.textContent); if (v < best.mb) best = { i, mb: v }; });
    cs[best.i].click();
  });
  await page.waitForSelector('iframe', { timeout: 90000 }).catch(() => {});
  let frame = null;
  for (let i = 0; i < 30; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    if (frame && await frame.evaluate(() => !!(window.__wbReveal && window.__wbReveal.state().count > 0)).catch(() => false)) break;
    if (i % 5 === 4) await page.evaluate(() => { const c = document.querySelector('.showcase-card'); if (c) c.click(); });
    await sleep(2000);
  }
  if (!frame) throw new Error('iframe 未就绪');
  const reached = await frame.waitForFunction(() => window.__wbPhase && window.__wbPhase.phase === 'L4', { timeout: 180000 })
    .then(() => true).catch(() => false);
  check('F0 到达 L4 终态（画质红线前提）', reached);

  const phase = () => frame.evaluate(() => window.__wbPhase && window.__wbPhase.phase);
  const strat = () => frame.evaluate(() => window.__wbStrategiesState && window.__wbStrategiesState().strategy);

  // 打开 pop
  const btn = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const b = f.contentDocument.querySelector('#wb-fx-panel #wb-fx-btn');
    if (!b) return null;
    const r = b.getBoundingClientRect(); const fr = f.getBoundingClientRect();
    return { x: Math.round(fr.left + r.left + r.width / 2), y: Math.round(fr.top + r.top + r.height / 2) };
  });
  if (btn) { await page.mouse.click(btn.x, btn.y); await sleep(600); }

  const pickBtn = async () => page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const cur = window.__wbStrategiesState().strategy;
    const b = [...f.contentDocument.querySelectorAll('#wb-fx-pop button[data-fx]')].find((x) => x.dataset.fx !== cur);
    if (!b) return null;
    const r = b.getBoundingClientRect(); const fr = f.getBoundingClientRect();
    return { key: b.dataset.fx, x: Math.round(fr.left + r.left + r.width / 2), y: Math.round(fr.top + r.top + r.height / 2) };
  });

  console.log('\n=== [F1] 切图案 ⇒ 立刻进入 L2（跳过骨架空窗）===');
  let t = await pickBtn();
  if (t) {
    const before = await strat();
    await page.mouse.click(t.x, t.y);
    await sleep(350);                       // ★ 只给 350ms：骨架期（原行为）此时必然还是 L1
    const p1 = await phase();
    check('F1 切图案后 350ms 内相位 = L2（不是 L1 骨架空窗）', p1 === 'L2', `相位=${p1}（切前策略=${before} → ${t.key}）`);
  } else check('F1 切图案后 350ms 内相位 = L2', false, '找不到按钮');

  console.log('\n=== [F2] 仍要走到终态（画质红线：终态全量原画质）===');
  const back = await frame.waitForFunction(() => window.__wbPhase && window.__wbPhase.phase === 'L4', { timeout: 120000 })
    .then(() => true).catch(() => false);
  const st2 = await strat();
  check('F2 切完仍能回到 L4', back, `最终策略=${st2} 相位=${await phase()}`);

  console.log('\n=== [F3] 阴性对照：摘掉 fromL2（无参 replay）⇒ F1 必须变红 ===');
  await frame.evaluate(() => {
    const sk = window.__wbSkeleton;
    if (sk && typeof sk.replay === 'function') {
      const orig = sk.replay;
      // ★ 退回旧行为：不传参数 ⇒ 走 ready/t0 全退位 ⇒ 相位必然从 L1 起步
      window.__wbSkeleton.replay = function () { return orig.call(this); };
    }
  });
  t = await pickBtn();
  if (t) {
    await page.mouse.click(t.x, t.y);
    await sleep(350);
    const p3 = await phase();
    check('F3 阴性对照：旧行为下 350ms 仍是 L1（证明 F1 不是恒真）', p3 === 'L1', `相位=${p3}`);
  } else check('F3 阴性对照', false, '找不到按钮');
} catch (e) {
  console.error('探针异常：', e.message);
  fail.push('探针异常:' + e.message);
} finally {
  await browser.close();
}

console.log('\n' + '─'.repeat(64));
if (fail.length) {
  console.log(`❌ ${fail.length} 项未通过 / 共 ${nOK + fail.length}：`);
  for (const f of fail) console.log('   - ' + f);
  process.exit(1);
}
console.log(`✅ 全部通过：${nOK}/${nOK}（切图案立刻进 L2、终态仍到 L4、阴性对照证明判据有效）`);
