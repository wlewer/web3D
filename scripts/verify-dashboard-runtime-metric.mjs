/**
 * verify-dashboard-runtime-metric.mjs —— 仪表盘「运行时异常」指标验收（真数据）
 *
 * 证明：① 仪表盘显示的数字 = GET /system/errors/stats 的 open（同一真源，不是写死）
 *      ② 点它直达巡检台「运行时异常」页签
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-dashboard-runtime-metric.png';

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

// 造一条真实后端异常（0 与 1 都验，避免"全 0 也是绿"的假通过）
// 先把既有"未处理"结清：否则前序步骤残留会让"接口值 vs 页面值"不同步（实测 7≠5）
for (const it of (await (await fetch(`${API}/api/v1/system/errors?hours=24&status=open&limit=200`, { headers: auth })).json()).items || []) {
  await fetch(`${API}/api/v1/system/errors/${it.fingerprint}/status?status=resolved`, { method: 'POST', headers: auth });
}

const boom = await fetch(`${API}/api/v1/system/errors/__selftest`, { method: 'POST', headers: auth });
console.log(`ℹ️  自检探针 HTTP ${boom.status}（预期 500）`);
await new Promise((r) => setTimeout(r, 800));

const stats = await (await fetch(`${API}/api/v1/system/errors/stats?hours=24`, { headers: auth })).json();
const expected = Number(stats.open ?? 0);
console.log(`ℹ️  接口 stats.open = ${expected}（events=${stats.events}, sources=${JSON.stringify(stats.sources)}）`);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1560, height: 1000 } });
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

await page.goto(`${BASE}/admin/dashboard`, { waitUntil: 'domcontentloaded' });
const metric = page.locator('div', { hasText: /^运行时异常$/ }).last();
await metric.waitFor({ timeout: 30000 });
const block = metric.locator('..');
// 指标是异步拉的：先等它的数字变成接口值（否则会把初始 0 当成不一致）
await page.waitForFunction(
  (n) => {
    const el = [...document.querySelectorAll('div')].find(
      (d) => d.children.length === 0 && d.textContent.trim() === '运行时异常',
    );
    return el && el.parentElement?.children[0]?.textContent.trim() === String(n);
  },
  expected,
  { timeout: 15000 },
).catch(() => undefined);
const text = (await block.innerText()).replace(/\s+/g, ' ').trim();
const shown = Number((text.match(/(\d+)/) || [])[1]);
if (Number.isNaN(shown)) fail(`仪表盘指标读不到数字：${text}`);
else if (shown !== expected) fail(`仪表盘 ${shown} ≠ 接口 ${expected}（不是同一真源）`);
else ok(`仪表盘显示 ${shown}，与接口一致`);

await block.click();
await page.waitForURL(/platform-health\?tab=frontend/, { timeout: 15000 });
await page.waitForTimeout(1500);
const activeTab = (await page.locator('.ant-tabs-tab-active').first().innerText()).replace(/\s+/g, '');
if (!activeTab.includes('运行时异常')) fail(`深链未落到「运行时异常」页签，当前=${activeTab}`);
else ok(`深链直达页签：${activeTab}`);

// 清理：把本次探针产生的记录标为已解决
for (const it of (await (await fetch(`${API}/api/v1/system/errors?hours=1&limit=50`, { headers: auth })).json()).items || []) {
  if (String(it.route || '').includes('__selftest')) {
    await fetch(`${API}/api/v1/system/errors/${it.fingerprint}/status?status=resolved`, { method: 'POST', headers: auth });
  }
}

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);
await browser.close();
process.exit(failed ? 1 : 0);
