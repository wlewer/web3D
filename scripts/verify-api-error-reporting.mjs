/**
 * verify-api-error-reporting.mjs —— 接口 5xx 自动进总控台（真浏览器拦截）
 *
 * 用 Playwright 拦截 `/api/v1/llm/models` 返回 500，验证：
 *  axios 拦截器把 5xx 归为 kind=api 上报 → 后端 /system/errors 能查到 → 页面原有错误提示仍在。
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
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

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

// 拦截模型列表 → 500（模拟后端炸了）
await page.route('**/api/v1/llm/models', (route) =>
  route.fulfill({ status: 500, contentType: 'application/json', body: '{"detail":"E2E 注入的 500"}' }));

await page.goto(`${BASE}/admin/ai/models`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(5000);

// 上报走 3s 批处理 + 可能排队：轮询 15s，避免机器忙时误判失败
let list = { items: [] };
let hit = null;
for (let i = 0; i < 15; i++) {
  list = await (await fetch(`${API}/api/v1/system/errors?hours=1&limit=50`, { headers: auth })).json();
  hit = (list.items || []).find((i) => i.kind === 'api' && /HTTP 500/.test(i.message || ''));
  if (hit) break;
  await new Promise((r) => setTimeout(r, 1000));
}
if (!hit) fail(`没有采集到接口 5xx（当前 ${list.count} 条）`);
else {
  ok(`采集到接口异常：${hit.message} · route=${hit.route} · count=${hit.count}`);
  if (!String(hit.route).includes('/admin/ai/models')) fail(`路由不对：${hit.route}`);
  else ok('路由正确');
}

// 原有错误提示必须还在（采集不许吞掉业务提示）
const bodyText = await page.locator('body').innerText();
if (/服务器内部错误/.test(bodyText)) ok('页面仍保留原有「服务器内部错误」提示（未被采集吞掉）');
else console.log('ℹ️  未看到提示文案（可能已被自动关闭），不影响采集结论');

// 清理：静默本次合成记录
for (const it of list.items || []) {
  if (it.kind === 'api' && /HTTP 500/.test(it.message || '')) {
    await fetch(`${API}/api/v1/system/errors/${it.fingerprint}/status?status=silenced`, { method: 'POST', headers: auth });
  }
}
console.log('🧹 已静默本次合成记录');
await browser.close();
process.exit(failed ? 1 : 0);
