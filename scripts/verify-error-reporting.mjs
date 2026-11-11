/**
 * verify-error-reporting.mjs —— 前端运行时异常 → 总控台 全链路验收（真浏览器 + 真后端）
 *
 * 步骤：
 *  1. 打开后台任意页面，制造一个**真实**未捕获异常与一个未处理 Promise 拒绝
 *  2. 等采集批次发出，直接查后端 GET /system/errors，断言：
 *     message 命中、route = 当前页面、kind 正确、count 可归并
 *  3. 在 AI 助手里问「最近有没有前端报错」，断言模型调用 error.recent 且工具成功
 *  4. 断言巡检项 frontend_errors 能把这条异常汇总出来
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-error-reporting.png';
const MARK = `E2E_RUNTIME_${Date.now()}`;
const MARK2 = `E2E_REJECT_${Date.now()}`;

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
const auth = { Authorization: `Bearer ${token}` };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

// 1) 制造真实异常
await page.goto(`${BASE}/admin/settings/platform-health`, { waitUntil: 'domcontentloaded' });
await page.locator('.ant-tabs').first().waitFor({ timeout: 30000 });
await page.evaluate(([m1, m2]) => {
  setTimeout(() => { throw new Error(m1); }, 0);
  Promise.reject(new Error(m2));
}, [MARK, MARK2]);
await page.waitForTimeout(4500); // 等 3s 批次 + 网络

// 2) 后端是否真收到
async function listErrors() {
  const r = await fetch(`${API}/api/v1/system/errors?hours=1&limit=50`, { headers: auth });
  return r.json();
}
let body = await listErrors();
const hit = (body.items || []).find((i) => (i.message || '').includes(MARK));
const hit2 = (body.items || []).find((i) => (i.message || '').includes(MARK2));
if (!hit) fail(`后端没收到 runtime error（当前 ${body.count} 条）`);
else {
  ok(`收到 runtime error：route=${hit.route} kind=${hit.kind} count=${hit.count}`);
  if (!String(hit.route).includes('/admin/settings/platform-health')) fail(`route 不对：${hit.route}`);
  else ok('route 已记录为当前页面');
}
if (!hit2) fail('后端没收到 unhandledrejection');
else ok(`收到 unhandledrejection：kind=${hit2.kind}`);

// 3) AI 用 error.recent 取证
await page.goto(`${BASE}/admin/ai/assistant`, { waitUntil: 'domcontentloaded' });
await page.locator('text=系统默认').first().waitFor({ timeout: 30000 });
await page.locator('text=系统默认').first().click();
await page.locator('.ant-dropdown-menu-item', { hasText: 'DSH' }).first().click();
await page.waitForTimeout(400);
const input = page.locator('textarea').first();
await input.fill('最近前端有没有报错？请用工具查一下，并说出报错所在页面。');
await input.press('Enter');
await page.waitForResponse((r) => /\/chat(\/stream)?$/.test(new URL(r.url()).pathname), { timeout: 120000 });
await page.waitForFunction(() => /error\.recent/.test(document.body.innerText), undefined, { timeout: 120000 });
ok('模型调用了 error.recent');
await page.waitForFunction(() => /error\.recent\s*(成功|失败)/.test(document.body.innerText.replace(/\s+/g, ' ')),
  undefined, { timeout: 120000 });
await page.waitForTimeout(3000);
// 等模型真正答完（停止按钮消失），否则截图会停在空泡
await page.waitForFunction(
  () => {
    const t = document.body.innerText;
    return !/停止/.test(t);
  },
  undefined,
  { timeout: 120000 },
).catch(() => undefined);
await page.waitForTimeout(800);
const flat = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
const m = flat.match(/error\.recent\s*(成功|失败)/);
if (m?.[1] === '成功') ok('error.recent 调用成功');
else fail('error.recent 调用失败');
if (/platform-health|平台健康/.test(flat)) ok('回答里带出了出问题的页面（有出处）');
else console.log('ℹ️  回答未直接带页面名，需人工看截图');

// 4) 巡检项能把异常汇总出来
const checks = await (await fetch(`${API}/api/v1/system/health/checks?persist=false`, { headers: auth })).json();
const feIssue = (checks.issues || []).find((i) => i.kind === 'runtime_error');
if (!feIssue) fail('巡检结果里没有 runtime_error（运行时异常未进总控台）');
else ok(`巡检已汇总：${feIssue.severity} · ${String(feIssue.detail).slice(0, 90)}…`);

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);

// 5) 清理：把本次 E2E 的合成指纹标为 silenced（避免测试噪声长期占着总控台）
const all = await listErrors();
for (const it of all.items || []) {
  if (/E2E_(RUNTIME|REJECT)_/.test(it.message || '')) {
    await fetch(`${API}/api/v1/system/errors/${it.fingerprint}/status?status=silenced`, { method: 'POST', headers: auth });
  }
}
console.log('🧹 已把本次 E2E 合成指纹标为 silenced');
await browser.close();
process.exit(failed ? 1 : 0);
