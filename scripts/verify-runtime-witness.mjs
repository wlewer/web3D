/**
 * verify-runtime-witness.mjs —— 进程自证可见性验收
 *
 * 断言：① /system/health/runtime 返回 boot_count/started_at/uptime
 *      ② 巡检页状态行显示"后端运行 Xh Ym（#N）"
 * 目的：让"后端偷偷重启/崩溃"在界面上可见，而不是只看端口绿。
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-runtime-witness.png';

let failed = 0;
const fail = (m) => { console.error('❌ ' + m); failed++; };
const ok = (m) => console.log('✅ ' + m);

const res = await fetch(`${API}/api/v1/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
});
const login = await res.json();
const token = login?.data?.access_token;
const auth = { Authorization: `Bearer ${token}` };

const rt = await (await fetch(`${API}/api/v1/system/health/runtime`, { headers: auth })).json();
if (!rt.boot_count || !rt.started_at) fail(`运行时自证字段缺失：${JSON.stringify(rt)}`);
else ok(`后端启动 #${rt.boot_count} · ${rt.started_at} · uptime ${rt.uptime_s}s`);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

await page.goto(`${BASE}/admin/settings/platform-health`, { waitUntil: 'domcontentloaded' });
await page.locator('.ant-tabs').first().waitFor({ timeout: 30000 });
await page.waitForTimeout(3000);
const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
if (!/后端运行\s*\d+[hm]/.test(body)) fail(`页面未显示后端运行时长：${body.slice(0, 160)}`);
else ok('页面状态行显示「后端运行 Xh Ym（#N）」');

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);
await browser.close();
process.exit(failed ? 1 : 0);
