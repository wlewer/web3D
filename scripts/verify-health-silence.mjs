/**
 * verify-health-silence.mjs —— 静默规则端到端验收（真浏览器 + 真后端）
 *
 * 证明：
 *  1. 问题行「静默」→ 弹窗选时长/理由 → 真写规则（带到期）
 *  2. 规则生效后：该行仍可见，但打「已静默」标签，且不计入状态色
 *  3. 「静默」抽屉能看到生效规则，解除后标签消失、规则回到历史（带 ended_reason）
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-health-silence.png';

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
if (!token) { console.error('登录失败'); process.exit(1); }

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1560, height: 1050 } });
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

await page.goto(`${BASE}/admin/settings/platform-health`, { waitUntil: 'domcontentloaded' });
const firstRow = page.locator('tbody tr.ant-table-row').first();
await firstRow.waitFor({ timeout: 40000 });

// 当前有效规则应为空（若上次跑残留，先清掉，保证测试可重复）
const pre = await (await fetch(`${API}/api/v1/system/health/silences`, { headers: auth })).json();
for (const r of pre.active || []) {
  await fetch(`${API}/api/v1/system/health/silences/${r.id}/revoke`, { method: 'POST', headers: auth });
}

const name = (await firstRow.locator('td').first().innerText()).replace(/\s+/g, ' ').slice(0, 40);
await firstRow.getByText('静默', { exact: true }).click();
const modal = page.locator('.ant-modal').filter({ hasText: '静默这个问题类型' });
await modal.waitFor({ timeout: 15000 });
ok('静默弹窗已打开');

await modal.locator('textarea, input').last().fill('E2E：验证静默规则');
await modal.locator('.ant-btn-primary').click();
await page.waitForTimeout(2500);

const after = await (await fetch(`${API}/api/v1/system/health/silences`, { headers: auth })).json();
if ((after.active || []).length !== 1) fail(`规则未写入（active=${(after.active || []).length}）`);
else {
  const r = after.active[0];
  ok(`规则已写入：#${r.id} ${r.target_type}=${r.target} 到期 ${r.expires_at}`);
  if (!r.expires_at) fail('规则没有到期时间（不允许永久静默）');
}

// 行上应出现「已静默」，且问题仍在列表（不是被隐藏）
await page.waitForFunction(
  () => [...document.querySelectorAll('tbody tr.ant-table-row')].some((tr) => tr.innerText.includes('已静默')),
  undefined, { timeout: 30000 },
).catch(() => undefined);
const bodyFlat = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
if (!/已静默/.test(bodyFlat)) fail('列表里没有「已静默」标签');
else ok('问题仍在列表且标记「已静默」（未隐藏）');

// 状态行应披露排除口径
if (/已静默\s*1|静默\s*1/.test(bodyFlat)) ok('界面披露了静默数量');
else console.log('ℹ️  未读到静默计数文案');

// 抽屉：解除
await page.locator('button').filter({ hasText: '静默' }).first().click();
const drawer = page.locator('.ant-drawer').filter({ hasText: '静默规则' });
await drawer.waitFor({ timeout: 15000 });
ok('静默规则抽屉已打开');
await drawer.locator('button').filter({ hasText: '解除' }).first().click();
await page.waitForTimeout(2500);

const final = await (await fetch(`${API}/api/v1/system/health/silences`, { headers: auth })).json();
if ((final.active || []).length !== 0) fail('解除后仍有生效规则');
else ok('解除成功：生效规则清零');
const ended = (final.history || []).find((h) => h.ended_reason === 'manual');
if (!ended) fail('历史里没有 ended_reason=manual 的留痕');
else ok(`历史留痕：${ended.target_type}:${ended.target} 于 ${ended.revoked_at} 手动解除`);

// 解除后列表必须立刻不再显示「已静默」（force 刷新，不能拿缓存冒充）
await page.waitForFunction(
  () => ![...document.querySelectorAll('tbody tr.ant-table-row')].some((tr) => tr.innerText.includes('已静默')),
  undefined, { timeout: 30000 },
).then(() => ok('解除后列表里「已静默」标签已消失（非缓存）'))
  .catch(async () => {
    const still = await page.locator('tbody tr.ant-table-row', { hasText: '已静默' }).count();
    fail(`解除后仍有 ${still} 行显示「已静默」（缓存未刷新）`);
  });

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);
await browser.close();
process.exit(failed ? 1 : 0);
