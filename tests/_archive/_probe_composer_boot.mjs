// 冒烟：改动后编排器页面能正常挂载、无运行时错误（不等待大模型加载完成）
import { chromium } from 'playwright';

const SCENE_ID = '7d043381-c890-443f-90a2-9f5d83b8f4de';
const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
const TOKEN = login?.data?.access_token;

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript((tk) => localStorage.setItem('access_token', tk), TOKEN);
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
await page.goto(`http://localhost:5173/admin/scene-composer?scene=${SCENE_ID}`, { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 15000));
const ui = await page.evaluate(() => ({
  hasStage: !!document.querySelector('.sc-stage__viewport'),
  hasCanvas: !!document.querySelector('.sc-stage__viewport canvas'),
  hasToolbar: !!document.querySelector('.sc-toolbar, [class*="toolbar"]'),
  bodySnippet: (document.querySelector('.sc-root')?.textContent || '').slice(0, 120),
}));
console.log('UI:', JSON.stringify(ui));
console.log('errors:', errors.length);
errors.slice(0, 10).forEach((e, i) => console.log(`[E${i}]`, e.slice(0, 200)));
await browser.close();
