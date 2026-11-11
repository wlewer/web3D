/**
 * verify-abort-noise.mjs —— 切页取消请求不得被当成"网络错误"上报
 *
 * 背景：实测一次全量验收里，E2E 切页导致在途请求被 abort，被误报成 api 级异常（3 条）。
 * 现在 axios 侧识别 CanceledError/abort，不再上报。本脚本用"加载中途切页"复现该场景。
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

const t0 = Date.now();
for (let i = 0; i < 3; i++) {
  await page.goto(`${BASE}/admin/models`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(250);          // 请求已发出但未完成
  await page.goto(`${BASE}/admin/dashboard`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
}
await page.waitForTimeout(4000);           // 等上报批次

const list = await (await fetch(`${API}/api/v1/system/errors?hours=1&limit=100`, { headers: auth })).json();
const noise = (list.items || []).filter((it) =>
  it.kind === 'api' && /网络错误/.test(it.message || '') && /admin\/models/.test(it.route || '')
  && Date.parse(String(it.last_seen).replace(' ', 'T')) >= t0 - 5000);
if (noise.length) fail(`切页中止被误报为网络错误：${noise.length} 条 → ${noise[0].message}`);
else ok('切页中止未产生假"网络错误"上报');

// 清理本脚本可能产生的任何记录
for (const it of noise) {
  await fetch(`${API}/api/v1/system/errors/${it.fingerprint}/status?status=resolved`, { method: 'POST', headers: auth });
}
await browser.close();
process.exit(failed ? 1 : 0);
