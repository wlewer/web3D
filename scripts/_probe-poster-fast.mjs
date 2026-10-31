/**
 * _probe-poster-fast.mjs —— 「海报到底占多久」取证（**小模型**版）
 *
 * 为什么单独写一个：在 1.36M 点的大模型上跑，父页 `IframeProgressiveOverlay` 也在用
 * swiftshader 渲染同一批点 ⇒ **父页主线程被 rAF 占满** ⇒ 页内 setInterval/MutationObserver
 * 与 Node 侧 page.evaluate 全部排队⇒ 时间戳采不到（实测：first-frame 采到了，
 * poster:fading-start / poster:gone / send:restore-camera 一律 null，且 Node 轮询 700 次
 * 看着"海报一直在"，其实是被 evaluate 排队骗了）。
 * ⇒ 换**体积最小**的卡片，让父页主线程空出来，才量得准。
 *
 * 用法：node scripts/_probe-poster-fast.mjs
 */
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (k, v) => console.log(`  ${String(k).padEnd(28)} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();

await page.addInitScript(() => {
  window.__T = {};
  const M = (k) => { if (window.__T[k] === undefined) window.__T[k] = performance.now(); };
  window.__M = M;
  window.addEventListener('message', (e) => { if (typeof e.data === 'string') M('msg:' + e.data); });
  const rawPM = window.postMessage.bind(window);
  window.postMessage = function (m, ...rest) { if (m && m.type === 'restore-camera') M('send:restore-camera'); return rawPM(m, ...rest); };
  // ★ 轮询放在**微任务之后的独立 timer**，且每次只做一次 DOM 查询（不重）
  (function loop() {
    const p = document.querySelector('.sg-modal-poster');
    if (p) {
      M('poster:exists');
      if (p.classList.contains('sg-modal-poster--fading')) M('poster:fading-start');
    } else if (window.__T['poster:exists'] !== undefined) M('poster:gone');
    setTimeout(loop, 10);
  })();
});

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  // 选体积最小的卡片（卡片文本里带 MB）
  const picked = await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const parse = (t) => { const m = /([\d.]+)\s*(MB|KB)/i.exec(t || ''); if (!m) return 1e9; return parseFloat(m[1]) * (/KB/i.test(m[2]) ? 1 / 1024 : 1); };
    const sorted = cs.slice().sort((a, b) => parse(a.textContent) - parse(b.textContent));
    const p = sorted[0];
    if (!p) return null;
    window.__M('t:click');
    p.click();
    return { name: (p.textContent || '').slice(0, 40), mb: parse(p.textContent) };
  });
  say('选中小模型', picked);

  for (let i = 0; i < 120; i++) {
    const gone = await page.evaluate(() => !document.querySelector('.sg-modal-poster')).catch(() => false);
    if (gone) break;
    await sleep(400);
  }
  await sleep(500);
  const T = await page.evaluate(() => window.__T);
  const t0 = T['t:click'] ?? 0;
  const rel = (k) => (T[k] === undefined ? null : Math.round(T[k] - t0));
  say('点卡片', rel('t:click'));
  say('msg:viewer-loaded', rel('msg:viewer-loaded'));
  say('msg:viewer:first-frame', rel('msg:viewer:first-frame'));
  say('send:restore-camera', rel('send:restore-camera'));
  say('poster:exists', rel('poster:exists'));
  say('poster:fading-start', rel('poster:fading-start'));
  say('poster:gone', rel('poster:gone'));
  const ff = rel('msg:viewer:first-frame');
  const fad = rel('poster:fading-start');
  const gone = rel('poster:gone');
  say('★ first-frame → 淡出', ff !== null && fad !== null ? `${fad - ff}ms` : '未采到');
  say('★ first-frame → 海报消失', ff !== null && gone !== null ? `${gone - ff}ms` : '未采到');
  say('（旧口径对照）旧值 = 1800(流式 settle) + 500(淡出) = 2300ms', '');
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
