/**
 * _probe-commit.mjs —— revealPoster 里的 setState 到底「提交成功」还是「被吞掉」
 *
 * 【判别逻辑】revealPoster 同一次调用里连续做了三件事：
 *    setSpinnerVisible(false) / setPosterFading(true) / (240ms 后) setPosterVisible(false)
 * 三者在 React 18 里是**同一批更新** ⇒ 要么三个 DOM 全变，要么一个都不变。
 *   · spinner 藏了 且 poster 拿到 --fading ⇒ 提交成功，问题在别处；
 *   · spinner 还亮 且 poster 没有 --fading ⇒ **整批更新被吞**（典型：组件已卸载 /
 *     setState 打在别的实例上）⇒ 海报纸永远盖着，事件全被吃掉。
 *
 * 用法：node scripts/_probe-commit.mjs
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
page.on('console', (m) => {
  const t = m.text();
  if (/Showcase|revealPoster|海报纸|settle/i.test(t)) logs.push(`[${Date.now() % 100000}] ${t.slice(0, 160)}`);
});
page.on('pageerror', (e) => logs.push(`!! pageerror ${String(e).slice(0, 160)}`));

const snap = () => page.evaluate(() => {
  const p = document.querySelector('.sg-modal-poster');
  const sp = document.querySelector('.sg-modal-loading');
  return { posterAlive: !!p, posterClass: p ? p.className : null, spinnerAlive: !!sp, at: Math.round(performance.now()) };
}).catch((e) => ({ err: e.message.slice(0, 60) }));

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.showcase-card', { timeout: 60000 });
  await sleep(2000);
  const clicked = await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const parse = (t) => { const m = /([\d.]+)\s*(MB|KB)/i.exec(t || ''); if (!m) return 1e9; return parseFloat(m[1]) * (/KB/i.test(m[2]) ? 1 / 1024 : 1); };
    const p = cs.slice().sort((a, b) => parse(a.textContent) - parse(b.textContent))[0];
    if (!p) return null;
    p.click();
    return { name: (p.textContent || '').slice(0, 30), mb: parse(p.textContent) };
  });
  console.log('  点中卡片 =', JSON.stringify(clicked));

  const marks = [];
  for (const at of [3000, 6000, 12000, 20000]) {
    await sleep(at - (marks.length ? [3000, 6000, 12000, 20000][marks.length - 1] : 0));
    marks.push({ want: at, ...(await snap()) });
  }
  console.log('\n=== 关键时刻快照 ===');
  for (const m of marks) console.log(`  @${m.want}ms  posterAlive=${m.posterAlive}  class="${m.posterClass}"  spinner=${m.spinnerAlive}${m.err ? ' err=' + m.err : ''}`);

  console.log('\n=== Showcase 关键日志（时序）===');
  console.log(logs.length ? logs.map((l) => '  ' + l).join('\n') : '  （无）');

  const last = marks[marks.length - 1] || {};
  const committed = last.spinnerAlive === false && last.posterClass && /--fading/.test(last.posterClass);
  const dropped = last.spinnerAlive === true;
  console.log('\n=== 判定 ===');
  console.log(`  ${committed ? '✅ 提交成功：spinner 已藏 + poster 拿到 --fading' : ''}`);
  console.log(`  ${dropped ? '❌ 整批 setState 被吞（组件卸载/打到别的实例）⇒ 海报纸永盖着' : ''}`);
  if (!committed && !dropped) console.log('  ⚠️ 样本不足（最后时刻 spinner=' + last.spinnerAlive + '）');
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
