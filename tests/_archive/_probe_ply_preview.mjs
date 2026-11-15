// 复现：模型库预览 2026国庆-new.ply 卡 100% —— 搜索→打开预览弹窗→抓控制台/状态/截图
import { chromium } from 'playwright';
import fs from 'node:fs';

const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
const TOKEN = login?.data?.access_token;

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript((tk) => {
  localStorage.setItem('access_token', tk);
  localStorage.setItem('refresh_token', tk);
}, TOKEN);
const page = await ctx.newPage();
const errors = [];
const logs = [];
page.on('console', (m) => {
  const t = m.text();
  if (m.type() === 'error') errors.push(t.slice(0, 260));
  else if (/加载|骨架|渐进|接管|SogsSplat|超时|失败|layout|布局|整包|降级|ply/i.test(t)) logs.push(t.slice(0, 240));
});
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message.slice(0, 260)));

await page.goto('http://localhost:5173/admin/models', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(12000);

// 搜索"国庆 New"
await page.fill('input[placeholder*="搜索模型名称"]', '国庆 New');
await page.waitForTimeout(4000);

// 点行内模型名（打开预览）
const opened = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('tr')];
  for (const r of rows) {
    const t = r.textContent || '';
    if (t.includes('国庆') && t.includes('New')) {
      const cell = [...r.querySelectorAll('td')].find((td) => (td.textContent || '').includes('New'));
      (cell?.querySelector('[style*="cursor"]') || cell) ?.click();
      return true;
    }
  }
  return false;
});
console.log('[probe] 预览打开:', opened);
await page.waitForTimeout(2000);

let snapshot = '';
for (let i = 0; i < 30; i += 1) {
  await new Promise((r) => setTimeout(r, 5000));
  snapshot = await page.evaluate(() => {
    const modal = [...document.querySelectorAll('.ant-modal')].find((m) => (m.textContent || '').includes('3D模型预览'));
    return modal ? (modal.textContent || '').replace(/\s+/g, ' ').slice(0, 260) : '';
  });
  console.log(`[${(i + 1) * 5}s] ${snapshot.slice(0, 150)}`);
  if (i > 3 && !/%|加载/.test(snapshot)) break;
}
console.log('=== console.error:', errors.length, '===');
errors.slice(0, 6).forEach((e, i) => console.log(`[E${i}]`, e));
console.log('=== 关键日志（全量已存盘）===');
fs.writeFileSync('D:/HBuilderProjects/web3D/tests/_ply_logs.json', JSON.stringify({ logs, errors }, null, 1));
console.log('日志条数:', logs.length);
await browser.close();
console.log('[probe] done');
