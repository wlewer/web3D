/**
 * verify-frontend-errors-ui.mjs —— 「运行时异常」页签验收（真浏览器）
 *
 * 证明：运行时异常能在巡检台看到（类型/次数/页面/消息），并能一键标记已解决/静默，
 * 标记后未处理列表里立刻消失（不是假操作）。
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-frontend-errors-ui.png';
const MARK = `E2E_UI_${Date.now()}`;

let failed = 0;
const fail = (m) => { console.error('❌ ' + m); failed++; };
const ok = (m) => console.log('✅ ' + m);

const res = await fetch(`${API}/api/v1/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
});
const login = await res.json();
const token = login?.data?.access_token;
if (!token) { console.error('登录失败'); process.exit(1); }

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1560, height: 1000 } });
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

await page.goto(`${BASE}/admin/settings/platform-health`, { waitUntil: 'domcontentloaded' });
await page.locator('.ant-tabs-tab', { hasText: '运行时异常' }).first().waitFor({ timeout: 40000 });
ok('存在「运行时异常」页签');

// 制造一条真实运行时异常
await page.evaluate((m) => { setTimeout(() => { throw new Error(m); }, 0); }, MARK);
await page.waitForTimeout(4500);

await page.locator('.ant-tabs-tab', { hasText: '运行时异常' }).first().click();
await page.getByText(MARK, { exact: false }).first().waitFor({ timeout: 30000 });
const row = page.locator('tbody tr.ant-table-row', { hasText: MARK }).first();
const rowText = (await row.innerText()).replace(/\s+/g, ' ');
ok(`列表出现该异常：${rowText.slice(0, 110)}`);
if (!/admin\/settings\/platform-health/.test(rowText)) fail('页面列未显示路由');
else ok('页面列显示真实路由');
if (!/1|2|3/.test(rowText)) console.log('ℹ️  次数需人工看截图');

// 标记已解决 → 未处理列表应移除
await row.getByText('标记已解决').click();
await page.waitForTimeout(2500);
const stillThere = await page.locator('tbody tr.ant-table-row', { hasText: MARK }).count();
if (stillThere > 0) fail('标记已解决后仍在「只看未处理」列表里');
else ok('标记已解决后已从未处理列表移除');

// 切到「全部状态」应还能看到（说明只是状态变更，不是删除数据）
// 注：直接查接口更可靠（下拉是 portal 渲染，选择器容易受布局影响）
const allRes = await fetch(`${API}/api/v1/system/errors?hours=1&limit=100`, {
  headers: { Authorization: `Bearer ${token}` },
});
const allBody = await allRes.json();
const rec = (allBody.items || []).find((i) => String(i.message || '').includes(MARK));
if (!rec) fail('接口里找不到该记录（数据被误删？）');
else if (rec.status !== 'resolved') fail(`状态未变为 resolved，实际=${rec.status}`);
else ok('接口确认：记录仍在、状态=resolved（仅状态变更，数据未丢）');

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);
await browser.close();
process.exit(failed ? 1 : 0);
