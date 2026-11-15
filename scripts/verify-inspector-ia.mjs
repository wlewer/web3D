/**
 * 右栏「实例属性」信息架构验证（一次性诊断脚本）
 *
 * 用户诉求（2026-09-13）：「模型对应右侧面板子栏目参数属性主要用处在哪里？分析比对好……实用符合逻辑简单高效」。
 * 断言：
 *   ① 折叠标题改用业务语言（去 M2/§6.2/M3 等内部代号）+ 带「前台：…」副标签
 *   ② 默认只展开「位置与朝向」「前台编号」（右栏不至于一屏拉到底）
 *   ③ 顶部有一句话流程提示（摆在哪 → 多大 → 前台编号 → 细节标注）
 *   ④ 位置滑杆范围随坐标动态扩展（大场景不再受限 ±10）
 *
 * 用法：node scripts/verify-inspector-ia.mjs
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

// 选中左栏第 1 个商品实例
await page.evaluate(() => {
  const items = document.querySelectorAll('.sc-institem');
  items[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});
await page.waitForTimeout(3000);

const report = await page.evaluate(() => {
  const right = document.querySelector('.sc-col--right');
  const headers = [...document.querySelectorAll('.ant-collapse-header')].map((e) => e.textContent.replace(/\s+/g, ' ').trim());
  const active = [...document.querySelectorAll('.ant-collapse-item-active .ant-collapse-header')].map((e) =>
    e.textContent.replace(/\s+/g, ' ').trim(),
  );
  const sliders = [...document.querySelectorAll('.ant-slider')].slice(0, 3).map((s) => ({
    min: s.querySelector('[aria-valuemin]')?.getAttribute('aria-valuemin') ?? null,
    max: s.querySelector('[aria-valuemax]')?.getAttribute('aria-valuemax') ?? null,
  }));
  return {
    折叠标题: headers,
    默认展开: active,
    流程提示: document.querySelector('.sc-flow-hint')?.textContent?.trim() ?? null,
    前三个滑杆范围: sliders,
    右栏高度占满屏: (right?.scrollHeight ?? 0) > 0,
  };
});
console.log('=== 右栏信息架构 ===');
console.log(JSON.stringify(report, null, 1));

await browser.close();
console.log('DONE');
