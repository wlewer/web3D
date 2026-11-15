/**
 * verify-health-agent-handoff.mjs —— 巡检台 → 智能体「AI 诊断」闭环验收（真浏览器）
 *
 * 证明三件事：
 *  1. 问题行有「AI 诊断」入口，点了会带着该问题原文跳到 AI 助手（?ask=… 预填，不自动发送）
 *  2. 助手真的把这条问题发出去，模型调 health.issues 工具（而不是凭记忆作答）
 *  3. 工具调用成功（进度里出现「成功」），说明 巡检 → 网关 → 工具 → 模型 全链路通
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-health-agent-handoff.png';

let failed = 0;
const fail = (m) => { console.error('❌ ' + m); failed++; };
const ok = (m) => console.log('✅ ' + m);

const res = await fetch(`${API}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
});
const login = await res.json();
const token = login?.data?.access_token;
if (!token) { console.error('登录失败'); process.exit(1); }

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1560, height: 1100 } });
await page.addInitScript(
  ({ t, u }) => {
    localStorage.setItem('access_token', t);
    localStorage.setItem('refresh_token', t);
    localStorage.setItem('user_info', JSON.stringify(u));
  },
  { t: token, u: login?.data?.user || {} },
);

const healthCalls = [];
page.on('response', (r) => {
  const p = new URL(r.url()).pathname;
  if (p.endsWith('/system/health/checks')) healthCalls.push(r.status());
});

// 1) 巡检页 → 点第一行「AI 诊断」
await page.goto(`${BASE}/admin/settings/platform-health`, { waitUntil: 'domcontentloaded' });
await page.locator('tbody tr.ant-table-row').first().waitFor({ timeout: 40000 });
// 操作已收进「操作」下拉（布局返工），先展开再点 AI 诊断
const ops = page.getByRole('button', { name: '操作' }).first();
await ops.waitFor({ timeout: 20000 });
await ops.click();
const diag = page.locator('.ant-dropdown-menu-item', { hasText: 'AI 诊断' }).first();
await diag.waitFor({ timeout: 15000 });
ok('问题行操作下拉含「AI 诊断」');
await diag.click();

await page.waitForURL(/\/admin\/ai\/assistant/, { timeout: 20000 });
ok('已跳转到 AI 助手');

// 2) 输入框被预填（只预填，不自动发送）
const input = page.locator('textarea').first();
await input.waitFor({ timeout: 20000 });
await page.waitForFunction(
  () => (document.querySelector('textarea')?.value || '').includes('health.issues'),
  undefined,
  { timeout: 20000 },
);
const prefill = await input.inputValue();
ok(`输入框已预填（${prefill.length} 字）：${prefill.slice(0, 60)}…`);
if (!prefill.includes('平台巡检发现问题')) fail('预填内容缺少问题原文');

// 3) 选一个可用模型（自定义网关），然后发送
await page.locator('text=系统默认').first().click();
await page.locator('.ant-dropdown-menu-item', { hasText: 'DSH' }).first().click();
await page.waitForTimeout(400);

const before = healthCalls.length;
await input.press('Enter');

// 等真实对话请求 + 工具调用
await page.waitForResponse(
  (r) => /\/llm\/models\/[^/]+\/chat(\/stream)?$/.test(new URL(r.url()).pathname),
  { timeout: 120000 },
);
await page.waitForFunction(
  () => /health\.issues/.test(document.body.innerText),
  undefined,
  { timeout: 120000 },
);
ok('执行进度里出现 health.issues（模型真的调了工具）');

// 等工具调用结束（成功/失败）
await page.waitForFunction(
  () => {
    const t = document.body.innerText;
    return /health\.issues\s*(成功|失败)/.test(t.replace(/\s+/g, ' '));
  },
  undefined,
  { timeout: 120000 },
);
await page.waitForTimeout(2000);

const bodyText = await page.locator('body').innerText();
const flat = bodyText.replace(/\s+/g, ' ');
const m = flat.match(/health\.issues\s*(成功|失败)/);
if (m?.[1] === '成功') ok('health.issues 调用成功');
else fail(`health.issues 调用失败：${flat.slice(flat.indexOf('health.issues'), flat.indexOf('health.issues') + 120)}`);

if (healthCalls.length > before) ok(`工具确实打到巡检接口（HTTP ${healthCalls[healthCalls.length - 1]}）`);
else fail('没有观察到 /system/health/checks 请求，工具可能是假执行');

if (/宿主未注入|未知命令|无法获取/.test(bodyText)) fail('界面出现工具层错误');
else ok('无工具层错误');

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);
await browser.close();
process.exit(failed ? 1 : 0);
