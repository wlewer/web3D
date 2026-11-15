/* 无头测试：showcase 同 URL（无 locklod）加载单级 SOG，验证渐进式加载
   重点：webp 请求时间线（是否依次渐进请求）+ 加载阶段状态 */
const { chromium } = require('playwright');

const VIEWER = 'http://localhost:8000/app/supersplat-viewer26/index.html';
// 石头绿植园 8c77631c（showcase 用 /static-models 路径，单级 SOG 500万点）
const MODEL = '/static-models/supersplat/8c77631c/meta.json';

(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  const reqTimeline = [];
  const logs = [];

  page.on('console', m => {
    const txt = m.text().slice(0, 150);
    if (/Renderer|first-frame|ready|progressive|LOD|splat|budget|stream|error|loaded|frame/i.test(txt)) {
      logs.push(`[${m.type()}] ${txt}`);
    }
  });
  page.on('pageerror', e => logs.push('[pageerror] ' + e.message.slice(0, 200)));

  // 记录模型相关请求（webp/meta.json）及时间
  const t0 = Date.now();
  page.on('request', req => {
    const u = req.url();
    if (/\.(webp|json|ply)(\?|$)/i.test(u) && /static-models|supersplat/.test(u)) {
      const file = u.split('/').slice(-2).join('/');
      reqTimeline.push({ t: Date.now() - t0, file, action: 'REQ' });
    }
  });
  page.on('response', resp => {
    const u = resp.url();
    if (/\.webp(\?|$)/i.test(u)) {
      const file = u.split('/').slice(-2).join('/');
      reqTimeline.push({ t: Date.now() - t0, file, action: 'RESP ' + resp.status() });
    }
  });

  const url = `${VIEWER}?content=${encodeURIComponent(MODEL)}&noui=true&autoplay=true&webgl=1&budget=25`;
  console.log('>> 加载(无locklod):', url.slice(0, 100));
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(15000); // 等 15s 看加载过程

  console.log('\n===== webp 请求时间线（按时间） =====');
  reqTimeline.slice(0, 40).forEach(r => console.log(`  +${r.t}ms  ${r.action.padEnd(6)} ${r.file}`));

  console.log('\n===== 引擎日志 =====');
  logs.slice(0, 25).forEach(l => console.log('  ' + l));

  await browser.close();
})();
