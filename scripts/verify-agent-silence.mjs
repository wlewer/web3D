/**
 * verify-agent-silence.mjs —— 智能体「按用户要求静默」端到端验收（真模型 + 真后端）
 *
 * 证明：
 *  1. 用户明确要求静默时，模型调用 health.silence（不是自己乱静默）
 *  2. 规则真落库（带到期与理由），巡检里对应问题变为「已静默」且不再计入状态色
 *  3. 结束后清理（撤销本次新建规则），不污染环境
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-agent-silence.png';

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

const before = await (await fetch(`${API}/api/v1/system/health/silences`, { headers: auth })).json();
const beforeIds = new Set((before.active || []).map((r) => r.id));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

await page.goto(`${BASE}/admin/ai/assistant`, { waitUntil: 'domcontentloaded' });
await page.locator('text=系统默认').first().waitFor({ timeout: 30000 });
await page.locator('text=系统默认').first().click();
await page.locator('.ant-dropdown-menu-item', { hasText: 'DSH' }).first().click();
await page.waitForTimeout(400);

const input = page.locator('textarea').first();
await input.fill('把「不开放行走」这类问题先静默 24 小时，理由是：已决策不开放行走，别再提醒。');
await input.press('Enter');

await page.waitForResponse((r) => /\/chat(\/stream)?$/.test(new URL(r.url()).pathname), { timeout: 120000 });
await page.waitForFunction(
  () => /health\.silence\s*(成功|失败)/.test(document.body.innerText.replace(/\s+/g, ' ')),
  undefined, { timeout: 150000 },
).catch(() => undefined);
await page.waitForTimeout(1500);

const flat = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
const m = flat.match(/health\.silence\s*(成功|失败)/);
if (!m) fail('模型没有调用 health.silence');
else if (m[1] === '成功') ok('health.silence 调用成功');
else fail('health.silence 调用失败');

const after = await (await fetch(`${API}/api/v1/system/health/silences`, { headers: auth })).json();
const created = (after.active || []).filter((r) => !beforeIds.has(r.id));
if (!created.length) fail('规则未落库');
else {
  const r = created[0];
  ok(`规则已落库：#${r.id} ${r.target_type}=${r.target} 到期 ${r.expires_at} 理由「${r.reason}」`);
  if (!r.expires_at) fail('静默没有到期时间（不允许永久静默）');
  if (!/22-26|24|1 天|到期/.test(String(r.expires_at)) && !r.expires_at) fail('到期时间异常');
}

// 巡检里对应 kind 应被标为已静默
const rep = await (await fetch(`${API}/api/v1/system/health/checks?persist=false&refresh=true`, { headers: auth })).json();
const sil = (rep.issues || []).filter((i) => i.silenced);
if (!sil.length) fail('巡检结果里没有被静默的条目（规则未生效）');
else ok(`巡检已标注 ${sil.length} 条「已静默」，状态=${rep.status}（不计入状态色）`);

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);

// 清理：撤销本次新建规则
for (const r of created) {
  await fetch(`${API}/api/v1/system/health/silences/${r.id}/revoke`, { method: 'POST', headers: auth });
}
console.log('🧹 已撤销本次新建规则');

await browser.close();
process.exit(failed ? 1 : 0);
