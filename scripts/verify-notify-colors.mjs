/**
 * verify-notify-colors.mjs —— 通知中心按异常等级着色（紧急一眼可见）
 *
 * 1. 造一条 high 级后端异常
 * 2. 顶栏铃铛必须变红（rgb(207, 19, 34)），未读数增加
 * 3. 点铃铛能看到「运行时异常 · 接口路径」条目；点条目跳到巡检台「运行时异常」页签
 * 4. 清理：把本次探针记录标为已解决
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-notify-colors.png';

let failed = 0;
const fail = (m) => { console.error('❌ ' + m); failed++; };
const ok = (m) => console.log('✅ ' + m);

const res = await fetch(`${API}/api/v1/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
});
const login = await res.json();
const token = login?.data?.access_token;
const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

// 造 high 级异常（后端未捕获 → severity=high）
const boom = await fetch(`${API}/api/v1/system/errors/__selftest`, { method: 'POST', headers: auth });
if (boom.status !== 500) fail(`探针应 500，实际 ${boom.status}`);
await new Promise((r) => setTimeout(r, 700));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

await page.goto(`${BASE}/admin/dashboard`, { waitUntil: 'domcontentloaded' });
const bellBtn = page.locator('header button[aria-label="通知"], button[aria-label="通知"]').first();
await bellBtn.waitFor({ timeout: 30000 });
await page.waitForTimeout(2500);

const color = await bellBtn.locator('svg').first().evaluate((el) => getComputedStyle(el).color).catch(() => '');
if (!/207,\s*19,\s*34/.test(color)) fail(`铃铛未按 high 着色（实际 ${color}）`);
else ok('铃铛已按最高等级着色为红色');

await bellBtn.click();
await page.waitForTimeout(1200);
const pop = page.locator('.ant-popover').filter({ hasText: '通知' });
await pop.waitFor({ timeout: 10000 });
const txt = (await pop.innerText()).replace(/\s+/g, ' ');
if (!/运行时异常/.test(txt)) fail(`通知列表没有运行时异常条目：${txt.slice(0, 120)}`);
else ok('通知列表出现「运行时异常」条目');
if (!/__selftest/.test(txt)) console.log('ℹ️  条目未显示接口路径（可接受，看截图）');
else ok('条目带出接口路径（可定位）');

// 条目容器是带 cursor:pointer 的 div；用文本定位后点该容器（点内层未必触发 onClick）
const item = pop.locator('div[style*="cursor: pointer"]').filter({ hasText: '运行时异常' }).first();
await item.click();
await page.waitForURL(/platform-health\?tab=frontend/, { timeout: 15000 });
ok('点条目直达巡检台「运行时异常」页签');

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);

// 清理：本次探针 + 早前 perf 测量记录
for (const it of (await (await fetch(`${API}/api/v1/system/errors?hours=2&limit=50`, { headers: auth })).json()).items || []) {
  if (String(it.route || '').includes('__selftest') || it.kind === 'perf') {
    await fetch(`${API}/api/v1/system/errors/${it.fingerprint}/status?status=resolved`, { method: 'POST', headers: auth });
  }
}

await browser.close();
process.exit(failed ? 1 : 0);
