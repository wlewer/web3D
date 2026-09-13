/**
 * 模型选择抽屉「双列海报网格」验证（一次性诊断脚本）
 *
 * 用户诉求（2026-09-13）：「更换模型列表最好两列比较好，现在这种看着太浪费空间」。
 * 断言：抽屉打开后 .sc-picker__grid 存在、计算样式为 2 列、卡片带缩略图与格式徽标。
 *
 * 用法：node scripts/verify-model-picker-grid.mjs
 */
import { chromium } from 'playwright-core';

const API = 'http://localhost:8000';
const APP = 'http://localhost:5173';

const login = await fetch(`${API}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
const token = login.data.access_token;
const userInfo = JSON.stringify({ id: login.data.user.id, username: 'admin', role: 'admin' });

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await page.goto(`${APP}/admin/login`, { waitUntil: 'domcontentloaded' });
await page.evaluate(([t, u]) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('user_info', u);
}, [token, userInfo]);
await page.goto(`${APP}/admin/scene-composer`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(16000);

// 打开「更换底模」抽屉（左栏底模标题行的图标按钮 / 右栏「更换底模」链接）
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('更换底模'));
  btn?.click();
});
await page.waitForTimeout(3500);

// 等模型列表加载完成（最多 25s）
for (let i = 0; i < 25; i++) {
  const n = await page.evaluate(() => document.querySelectorAll('.sc-picker__card').length);
  if (n > 0) break;
  await page.waitForTimeout(1000);
}

const report = await page.evaluate(() => {
  const grid = document.querySelector('.sc-picker__grid');
  const cards = [...document.querySelectorAll('.sc-picker__card')];
  const cs = grid ? getComputedStyle(grid) : null;
  const first = cards[0];
  return {
    抽屉已打开: !!document.querySelector('.ant-drawer-open'),
    网格存在: !!grid,
    列数: cs?.gridTemplateColumns ?? null,
    卡片数: cards.length,
    首卡名称: first?.querySelector('.sc-picker__name')?.textContent ?? null,
    首卡徽标: first?.querySelector('.sc-picker__badge')?.textContent ?? null,
    首卡有图: !!first?.querySelector('.sc-picker__thumb img'),
    缩略图高度: first?.querySelector('.sc-picker__thumb')?.getBoundingClientRect().height ?? null,
  };
});
console.log('=== 模型选择抽屉 ===');
console.log(JSON.stringify(report, null, 1));

await browser.close();
console.log('DONE');
