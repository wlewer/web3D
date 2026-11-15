/**
 * _probe-revealcall.mjs —— 为什么 revealPoster() 没被调用（海报一直盖着）
 *
 * 前置事实（_probe-poster-fast.mjs 实测）：
 *   poster:exists=57ms ⇒ 埋点有效；但 poster:fading-start / poster:gone 恒 null，
 *   轮询 48s 海报也没消失；send:restore-camera=null（该消息只在 revealPoster 里推）
 *   ⇒ 结论：**revealPoster() 根本没被执行**（不是"执行了但淡出没生效"）。
 *
 * 本探针只做一件事：把父页所有相关 console + pageerror 抓下来，看断点落在哪。
 *
 * 用法：node scripts/_probe-revealcall.mjs
 */
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const logs = [];
const errs = [];
page.on('console', (m) => {
  const t = m.text();
  if (/Showcase|poster|reveal|first-frame|restore-camera|camProxy|overlay/i.test(t)) logs.push(`[${m.type()}] ${t.slice(0, 220)}`);
});
page.on('pageerror', (e) => errs.push(`${String(e).slice(0, 120)} || ${(e.stack || '').split('\n').slice(0, 4).join(' <- ')}`));
page.on('requestfailed', (r) => { /* 略 */ });

await page.addInitScript(() => {
  // ★ 必须用花括号包住（无花括号时 `; window.__msgs.push` 不受 if 约束，且上一次运行里
  //   它抛的 TypeError 混进 pageerror，差点被误判成应用错误——差点冤枉 revealPoster）
  window.addEventListener('message', (e) => {
    if (typeof e.data === 'string') { window.__msgs = window.__msgs || []; window.__msgs.push(e.data); }
  });
});

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const parse = (t) => { const m = /([\d.]+)\s*(MB|KB)/i.exec(t || ''); if (!m) return 1e9; return parseFloat(m[1]) * (/KB/i.test(m[2]) ? 1 / 1024 : 1); };
    const p = cs.slice().sort((a, b) => parse(a.textContent) - parse(b.textContent))[0];
    if (p) p.click();
  });
  await sleep(20000);

  const dom = await page.evaluate(() => {
    const p = document.querySelector('.sg-modal-poster');
    return {
      posterAlive: !!p,
      posterClass: p ? p.className : null,
      spinnerAlive: !!document.querySelector('.sg-modal-spinner, [class*="spinner"]'),
      msgs: (window.__msgs || []).slice(0, 12),
      modalAlive: !!document.querySelector('.sg-modal, [class*="sg-modal"]'),
    };
  });
  console.log('\n=== 父页 DOM / 消息 ===');
  console.log('  posterAlive   =', dom.posterAlive);
  console.log('  posterClass   =', dom.posterClass);
  console.log('  modalAlive    =', dom.modalAlive);
  console.log('  spinnerAlive  =', dom.spinnerAlive);
  console.log('  msgs          =', JSON.stringify(dom.msgs));

  console.log('\n=== 父页 console（筛 node/reveal/post）===');
  const rel = logs.slice(-40);
  console.log(rel.length ? rel.map((l) => '  ' + l).join('\n') : '  （无）');
  console.log('\n=== pageerror ===');
  console.log(errs.length ? errs.map((e) => '  ' + e).join('\n') : '  （无）');
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
