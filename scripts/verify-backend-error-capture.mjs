/**
 * verify-backend-error-capture.mjs —— 后端运行时异常兜底采集（真服务 + 真浏览器）
 *
 * 步骤：
 *  1. 调自检探针 POST /system/errors/__selftest（故意抛未捕获异常）→ 期望 500
 *  2. GET /system/errors 必须看到该条：kind=backend、source=backend、route=接口路径
 *  3. 巡检（refresh）必须把它汇总为 runtime_error，且因后端来源判 medium（不是 low 蒙混）
 *  4. 浏览器「运行时异常」页签能看到「来源=后端」行；标记已解决后消失
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-backend-error-capture.png';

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
if (!token) { console.error('登录失败'); process.exit(1); }

// 0) 幂等准备：把上次跑残留的同类记录重置为 open（否则被静默的指纹不会重开，会误判失败）
{
  const pre = await (await fetch(`${API}/api/v1/system/errors?hours=72&limit=200`, { headers: auth })).json();
  for (const it of pre.items || []) {
    if (String(it.route || '').includes('__selftest') || it.kind === 'task') {
      await fetch(`${API}/api/v1/system/errors/${it.fingerprint}/status?status=open`, { method: 'POST', headers: auth });
    }
  }
}

// 1) 自检探针
const boom = await fetch(`${API}/api/v1/system/errors/__selftest`, { method: 'POST', headers: auth });
if (boom.status !== 500) fail(`自检探针应返回 500，实际 ${boom.status}`);
else ok('自检探针返回 500（预期）');

// 1b) 任务异常（没人 await）也必须被 asyncio 钩子兜住
const t = await fetch(`${API}/api/v1/system/errors/__selftest?mode=task`, { method: 'POST', headers: auth });
if (t.status !== 200) fail(`task 探针应 200，实际 ${t.status}`);
await new Promise((r) => setTimeout(r, 1500));

// 2) 采集入库
await new Promise((r) => setTimeout(r, 800));
const list = await (await fetch(`${API}/api/v1/system/errors?hours=1&limit=50`, { headers: auth })).json();
const hit = (list.items || []).find((i) => i.kind === 'backend' && String(i.route || '').includes('__selftest'));
if (!hit) fail(`后端异常未入库（当前 ${list.count} 条）`);
else ok(`入库：kind=${hit.kind} source=${hit.source} route=${hit.route} count=${hit.count}`);

const taskRec = (list.items || []).find((i) => i.kind === 'task');
if (!taskRec) fail('无人 await 的任务异常未入库');
else ok(`任务异常入库：kind=${taskRec.kind} route=${taskRec.route}（${String(taskRec.message).slice(0, 40)}）`);

// 3) 巡检汇总口径
const rep = await (await fetch(`${API}/api/v1/system/health/checks?persist=false&refresh=true`, { headers: auth })).json();
const issue = (rep.issues || []).find((i) => i.kind === 'runtime_error');
if (!issue) fail('巡检没有汇总 runtime_error');
else {
  ok(`巡检汇总：${issue.severity} · ${String(issue.detail).slice(0, 100)}…`);
  if (issue.severity !== 'medium') fail(`后端异常应为 medium（服务端故障不当低），实际 ${issue.severity}`);
  else ok('后端来源判定为 medium（未按 low 蒙混）');
}

// 4) 浏览器页签
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1560, height: 1000 } });
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

await page.goto(`${BASE}/admin/settings/platform-health`, { waitUntil: 'domcontentloaded' });
await page.locator('.ant-tabs-tab', { hasText: '运行时异常' }).first().waitFor({ timeout: 40000 });
ok('页签已更名「运行时异常」');
await page.locator('.ant-tabs-tab', { hasText: '运行时异常' }).first().click();
await page.waitForTimeout(2500);
const row = page.locator('tbody tr.ant-table-row', { hasText: '__selftest' }).first();
if (!(await row.count())) fail('页签里没有后端异常行');
else {
  const t = (await row.innerText()).replace(/\s+/g, ' ');
  ok(`行内容：${t.slice(0, 120)}`);
  if (!/后端/.test(t)) fail('没有「来源=后端」标识');
  else ok('来源列显示「后端」');

  await row.getByText('标记已解决').click();
  await page.waitForTimeout(2500);
  const still = await page.locator('tbody tr.ant-table-row', { hasText: '__selftest' }).count();
  if (still) fail('标记已解决后仍在未处理列表');
  else ok('标记已解决后已移出未处理列表');
}

// 清理：把本次探针产生的记录（含 mode=task 的 asyncio 行）标为已解决，
// 否则残留会让巡检一直是 yellow（合成数据不得冒充真实故障）
for (const it of (await (await fetch(`${API}/api/v1/system/errors?hours=1&limit=50`, { headers: auth })).json()).items || []) {
  if (String(it.route || '').includes('__selftest') || it.kind === 'task' || it.route === 'asyncio') {
    await fetch(`${API}/api/v1/system/errors/${it.fingerprint}/status?status=resolved`, { method: 'POST', headers: auth });
  }
}

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);
await browser.close();
process.exit(failed ? 1 : 0);
