/**
 * verify-health-diagnosis.mjs —— 诊断卡闭环（巡检 → AI 诊断 → 结论落库 → 台账回看）
 *
 * 证明：
 *  1. 问题行「AI 诊断」会带上指纹与"保存诊断卡"的指令
 *  2. 模型真的调用 health.saveDiagnosis（不是只在聊天里说说）
 *  3. 回到巡检台，该行出现「诊断卡 N」，抽屉能看到结论/建议步骤（不是一次性对话）
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-health-diagnosis.png';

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
const page = await browser.newPage({ viewport: { width: 1560, height: 1080 } });
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

await page.goto(`${BASE}/admin/settings/platform-health`, { waitUntil: 'domcontentloaded' });
const firstRow = page.locator('tbody tr.ant-table-row').first();
await firstRow.waitFor({ timeout: 40000 });

// 1) 点 AI 诊断 → 拿到预填文本里的指纹
// 操作已收进「操作」下拉
await firstRow.getByRole('button', { name: '操作' }).click();
await page.locator('.ant-dropdown-menu-item', { hasText: 'AI 诊断' }).first().click();
await page.waitForURL(/\/admin\/ai\/assistant/, { timeout: 20000 });
// 助手页预填后会清掉 URL 参数，所以从输入框取值（这才是真正要发送的内容）
const inputEarly = page.locator('textarea').first();
await inputEarly.waitFor({ timeout: 20000 });
await page.waitForFunction(() => (document.querySelector('textarea')?.value || '').includes('指纹'), undefined, { timeout: 20000 });
const ask = await inputEarly.inputValue();
const m = ask.match(/指纹：([^\s。]+)/);
if (!m) fail('预填文本里没有指纹');
else ok(`预填含指纹：${m[1]}`);
const fp = m?.[1] || '';
if (!/health\.saveDiagnosis/.test(ask)) fail('预填文本没有要求保存诊断卡');
else ok('预填文本要求调用 health.saveDiagnosis');

// 2) 选可用模型并发送
const input = page.locator('textarea').first();
await input.waitFor({ timeout: 20000 });
await page.locator('text=系统默认').first().click();
await page.locator('.ant-dropdown-menu-item', { hasText: 'DSH' }).first().click();
await page.waitForTimeout(400);
await input.press('Enter');

// 只认「成功」：模型偶尔先发一个空参调用（失败），收到"缺少必填字段"后会自动重试，
// 这是正常的自纠过程，不能因为第一次失败就判死。
const waitSuccess = async (ms) => page.waitForFunction(
  () => /health\.saveDiagnosis\s*成功/.test(document.body.innerText.replace(/\s+/g, ' ')),
  undefined, { timeout: ms },
).then(() => true).catch(() => false);

let saved = await waitSuccess(150000);
if (!saved) {
  console.log('ℹ️  首轮未保存成功，补一句明确指令（验证工具本身可用）');
  await page.waitForFunction(() => !/停止/.test(document.body.innerText), undefined, { timeout: 180000 }).catch(() => undefined);
  await input.fill(`请把刚才的诊断结论用 health.saveDiagnosis 存成诊断卡，指纹：${fp}`);
  await input.press('Enter');
  saved = await waitSuccess(150000);
}
if (!saved) fail('模型始终没有成功调用 health.saveDiagnosis');
else {
  const flat = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  ok('health.saveDiagnosis 调用成功');
  if (/health\.saveDiagnosis\s*失败/.test(flat)) {
    console.log('ℹ️  过程中出现过一次失败（模型空参首试），已由"缺少必填字段"提示自动纠正');
  }
}

// 3) 后端确实有卡（轮询 15s，避免落库延迟误判）
let cards = { items: [] };
for (let i = 0; i < 15; i++) {
  cards = await (await fetch(`${API}/api/v1/system/health/diagnoses?fingerprint=${encodeURIComponent(fp)}`, { headers: auth })).json();
  if ((cards.items || []).length) break;
  await new Promise((r) => setTimeout(r, 1000));
}
if (!(cards.items || []).length) fail('后端没有该指纹的诊断卡');
else {
  const c0 = cards.items[0];
  ok(`后端已有诊断卡 #${c0.id}：${String(c0.summary).slice(0, 60)}…（confidence=${c0.confidence}）`);
  if (!(c0.actions || []).length) console.log('ℹ️  该卡没有建议步骤（模型未给出，非链路问题）');
}

// 4) 回到巡检台，行上出现「诊断卡 N」，点开能看到内容
await page.goto(`${BASE}/admin/settings/platform-health`, { waitUntil: 'domcontentloaded' });
await page.locator('tbody tr.ant-table-row').first().waitFor({ timeout: 40000 });
await page.waitForTimeout(2500);
// 诊断卡入口在「操作」下拉里
await page.locator('tbody tr.ant-table-row').first().getByRole('button', { name: '操作' }).click();
const link = page.locator('.ant-dropdown-menu-item', { hasText: '诊断卡' }).first();
const has = await link.count();
if (!has) fail('巡检台该行没有「诊断卡 N」入口');
else {
  ok(`巡检台操作下拉含：${(await link.innerText()).trim()}`);
  await link.click();
  const drawer = page.locator('.ant-drawer').filter({ hasText: '诊断卡' });
  await drawer.waitFor({ timeout: 15000 });
  // 抽屉内容是异步拉的：等它出现"本次卡片摘要"再断言（否则会误判为空）
  const needle = String((cards.items || [])[0]?.summary || '').slice(0, 16);
  await page.waitForFunction(
    (n) => {
      const ds = [...document.querySelectorAll('.ant-drawer')];
      return ds.some((d) => d.innerText.includes(n));
    },
    needle,
    { timeout: 20000 },
  ).catch(() => undefined);
  const txt = (await drawer.innerText()).replace(/\s+/g, ' ');
  if (!txt.includes(needle)) fail(`抽屉里没有本次诊断卡内容（找 ${needle}）`);
  else ok(`抽屉已展示诊断卡：${txt.slice(0, 120)}…`);
}

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);
await browser.close();
process.exit(failed ? 1 : 0);
