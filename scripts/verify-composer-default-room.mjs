/**
 * 编排器「默认底模选中 + 默认机位生效」验证（一次性诊断脚本）
 *
 * 覆盖 2026-09-13 用户诉求：
 *   ① 进入编排器右栏默认展示「空间底模」信息（而不是一屏非阻断体检提示）
 *   ② 已记录的默认机位在加载后自动生效（控制台会打印「已应用默认机位」）
 *
 * 用法：node scripts/verify-composer-default-room.mjs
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

// 场景是否已记录机位
const list = await fetch(`${API}/api/v1/scenes`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
const scene = (list.data ?? list.items)[0];
const doc = await fetch(`${API}/api/v1/scenes/${scene.id}`, { headers: { Authorization: `Bearer ${token}` } })
  .then((r) => r.json())
  .then((r) => r.data ?? r);
console.log('scene =', scene?.name, '| defaultCamera =', JSON.stringify(doc.room?.defaultCamera ?? null));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const consoleLines = [];
page.on('console', (m) => {
  const t = m.text();
  consoleLines.push(t);
});
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await page.goto(`${APP}/admin/login`, { waitUntil: 'domcontentloaded' });
await page.evaluate(([t, u]) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('user_info', u);
}, [token, userInfo]);
await page.goto(`${APP}/admin/scene-composer`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(20000);

const report = await page.evaluate(() => {
  const right = document.querySelector('.sc-col--right');
  return {
    右栏文首: (right?.innerText ?? '').replace(/\n+/g, ' | ').slice(0, 420),
    含底模标题: !!right?.querySelector('.sc-panel__title'),
    默认机位区块: (right?.innerText ?? '').includes('默认机位'),
    机位已记录: (right?.innerText ?? '').includes('已记录'),
    底模卡选中: !!document.querySelector('.sc-roomcard.is-active'),
    有记录按钮: [...(right?.querySelectorAll('button') ?? [])].some((b) => b.textContent?.includes('记录当前视角')),
  };
});
console.log('=== 右栏（默认态）===');
console.log(JSON.stringify(report, null, 1));

console.log('=== 机位相关控制台 ===');
console.log(consoleLines.filter((l) => l.includes('默认机位')).slice(0, 5).join('\n') || '（无）');

await browser.close();
console.log('DONE');
