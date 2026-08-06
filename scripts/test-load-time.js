/* 精确测量 showcase 同款 URL 加载单级 SOG 的各阶段耗时 */
const { chromium } = require('playwright');

const VIEWER = 'http://localhost:8000/app/supersplat-viewer26/index.html';
// 石头绿植园 8c77631c（showcase 用 /static-models 路径，500万点单级 SOG）
const MODEL = '/static-models/supersplat/8c77631c/meta.json';

(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  const t0 = Date.now();
  let totalBytes = 0;
  let downloads = []; // 记录每个 webp 下载时长
  const events = [];

  page.on('console', m => {
    const txt = m.text();
    if (/Renderer|first-frame|ready|loaded|progress|LOD|splat|budget|error|stream/i.test(txt)) {
      events.push({ t: Date.now() - t0, type: m.type(), msg: txt.slice(0, 120) });
    }
  });
  page.on('pageerror', e => events.push({ t: Date.now() - t0, type: 'pageerror', msg: e.message.slice(0, 150) }));

  // 记录 webp 下载开始/结束
  const reqStart = {};
  page.on('request', req => {
    const u = req.url();
    if (/\.webp(\?|$)/i.test(u)) reqStart[u] = Date.now() - t0;
  });
  page.on('response', resp => {
    const u = resp.url();
    if (/\.webp(\?|$)/i.test(u)) {
      const start = reqStart[u] ?? 0;
      const len = parseInt(resp.headers()['content-length'] || '0', 10);
      totalBytes += len;
      const file = u.split('/').pop();
      downloads.push({ file, start: start + 'ms', end: (Date.now() - t0) + 'ms', dur: (Date.now() - t0 - start) + 'ms', MB: (len/1024/1024).toFixed(1) });
    }
  });

  const url = `${VIEWER}?content=${encodeURIComponent(MODEL)}&noui=true&autoplay=true&webgl=1&budget=25`;
  console.log('>> 加载:', url.slice(0, 90));
  const loadStart = Date.now();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  const domReadyT = Date.now() - t0;
  console.log('  DOMContentLoaded: +' + domReadyT + 'ms');

  // 等 30s 观察
  await page.waitForTimeout(30000);
  const tEnd = Date.now() - t0;

  console.log('\n===== webp 下载明细 =====');
  downloads.forEach(d => console.log(`  ${d.file.padEnd(20)} start=+${d.start}  dur=${d.dur}  ${d.MB}MB`));
  console.log(`  webp 总下载: ${(totalBytes/1024/1024).toFixed(1)}MB`);

  console.log('\n===== 引擎事件时间线 =====');
  events.slice(0, 30).forEach(e => console.log(`  +${e.t}ms [${e.type}] ${e.msg}`));

  console.log('\n===== 总耗时 =====');
  console.log(`  页面加载到 30s 观察结束: ${tEnd}ms`);
  await browser.close();
})();
