/* 抓取官方 superspl.at 案例页面的网络请求，分析真实加载逻辑 */
const { chromium } = require('playwright');

const URL = 'https://superspl.at/s?id=30269d18';
const WAIT = parseInt(process.argv[2] || '25000', 10);

(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  const requests = [];
  const keyLogs = [];

  page.on('console', m => {
    const txt = m.text().slice(0, 250);
    if (/Renderer|LOD|流式|webgl|webgpu|splat|budget|octree|sog|meta|ready|error|Error|stream/i.test(txt)) {
      keyLogs.push(`[${m.type()}] ${txt}`);
    }
  });
  page.on('pageerror', e => keyLogs.push('[pageerror] ' + e.message.slice(0, 200)));

  page.on('response', async (resp) => {
    const u = resp.url();
    // 记录所有 .json / .webp / .ply / .sog / .splat / .spz / .ksplat / .rad 请求
    if (/\.(json|webp|ply|sog|splat|spz|ksplat|rad|bin)(\?|$)/i.test(u)) {
      let ct = resp.headers()['content-type'] || '';
      let size = '';
      try {
        const b = await resp.headers();
        size = b['content-length'] || b['content-range'] || '';
      } catch (e) {}
      requests.push(`${resp.status()} ${ct} ${size} ${u.slice(0, 180)}`);
    }
  });

  console.log('>> 打开官方页面:', URL);
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => {
    keyLogs.push('goto: ' + e.message);
  });
  await page.waitForTimeout(WAIT);

  console.log('\n===== 模型资源请求（按类型） =====');
  const uniq = [...new Set(requests)];
  uniq.forEach(r => console.log(r));

  // 按文件类型分组统计
  const byExt = {};
  uniq.forEach(r => {
    const ext = (r.match(/\.(\w+)(\?|$)/) || [])[1] || '?';
    byExt[ext] = (byExt[ext] || 0) + 1;
  });
  console.log('\n===== 文件类型统计 =====');
  console.log(JSON.stringify(byExt));

  console.log('\n===== 关键引擎日志 =====');
  keyLogs.slice(0, 30).forEach(l => console.log(l));

  await browser.close();
})();
