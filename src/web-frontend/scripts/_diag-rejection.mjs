/** 受控实验：确认 unhandledrejection 事件的 reason 是否可读 + 复现用户报的两种 Error */
import { chromium } from 'playwright-core';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const seen = [];
  page.on('console', (m) => { if (m.type() === 'error') seen.push(`[pw:console.error] ${m.text().slice(0, 300)}`); });
  page.on('pageerror', (e) => seen.push(`[pw:pageerror] ${(e.stack || e.message || '').slice(0, 400)}`));

  await page.goto('http://127.0.0.1:5173/gallery', { waitUntil: 'domcontentloaded' }).catch(() => {});

  // 受控 1：正常 Error rejection —— 采集器能否读到 message/stack？
  const p1 = await page.evaluate(() => new Promise((res) => {
    const h = (e) => { window.removeEventListener('unhandledrejection', h); res({
      keys: Object.keys(e), hasReason: 'reason' in e,
      msg: e.reason && e.reason.message, stack: (e.reason && e.reason.stack || '').split('\n').slice(0, 4),
    }); };
    window.addEventListener('unhandledrejection', h);
    Promise.reject(new Error('PROBE_NORMAL_ERR'));
    setTimeout(() => res({ timeout: true }), 3000);
  }));
  console.log('受控1(Error rejection) =', JSON.stringify(p1, null, 2));

  // 受控 2：模拟用户报的两种 Error
  await page.evaluate(() => {
    Promise.reject(new Error('Worker terminate'));
    setTimeout(() => Promise.reject(new Error('No target')), 300);
  });
  await sleep(1500);
  const p2 = await page.evaluate(() => ({ done: true }));
  console.log('受控2 已注入', JSON.stringify(p2));

  console.log('\n── Playwright 侧捕获 ──');
  for (const s of seen) console.log(s);
} catch (e) {
  console.log('FATAL', e && e.stack);
} finally {
  await b.close().catch(() => {});
}
