/**
 * verify-agent-gateway-chat.mjs —— 智能体用「自定义网关模型」真对话验收
 *
 * 证明：AI 助手模型下拉里能选到自定义网关模型（DSH/lumorian），
 *      选中后对话走 `/llm/models/{id}/chat/stream`，模型真的回了内容，界面把它渲染出来。
 * 不做任何 mock：dev 5173 + uvicorn 8000 + 网关都必须是真实可用的。
 *
 * 用法：node scripts/verify-agent-gateway-chat.mjs
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const MODEL_LABEL = process.env.MODEL_LABEL || 'DSH';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-agent-gateway-chat.png';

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
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
await page.addInitScript(
  ({ t, u }) => {
    localStorage.setItem('access_token', t);
    localStorage.setItem('refresh_token', t);
    localStorage.setItem('user_info', JSON.stringify(u));
  },
  { t: token, u: login?.data?.user || {} },
);

const chats = [];
page.on('response', (r) => {
  if (/\/llm\/models\/[^/]+\/chat(\/stream)?$/.test(new URL(r.url()).pathname)) {
    chats.push({ url: r.url(), status: r.status() });
  }
});

await page.goto(`${BASE}/admin/ai/assistant`, { waitUntil: 'domcontentloaded' });
await page.locator('text=系统默认').first().waitFor({ timeout: 30000 });

// 1) 打开模型下拉，必须能选到自定义网关模型
await page.locator('text=系统默认').first().click();
const item = page.locator('.ant-dropdown-menu-item', { hasText: MODEL_LABEL }).first();
await item.waitFor({ timeout: 15000 });
const itemText = (await item.innerText()).replace(/\s+/g, ' ').trim();
ok(`模型下拉可见：${itemText}`);
await item.click();
await page.waitForTimeout(500);

const chipText = (await page.locator('.ant-dropdown-trigger', { hasText: MODEL_LABEL }).first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
if (!chipText.includes(MODEL_LABEL)) fail(`顶栏模型未切到 ${MODEL_LABEL}，实际="${chipText}"`);
else ok(`顶栏已切换到：${chipText}`);
// 底部「上下文」选择器不得再叫「系统默认」，否则用户会以为模型没切（已改名「默认上下文」）
const ctx = await page.locator('text=默认上下文').first().isVisible().catch(() => false);
if (!ctx) fail('底部上下文选择器未显示「默认上下文」，仍与模型名混淆');
else ok('底部上下文选择器显示「默认上下文」（与模型选择器区分开）');

// 2) 发送一条可判定的消息
const input = page.locator('textarea').first();
await input.fill('只回复两个字：通了');
await input.press('Enter');

// 3) 等流式对话真返回
await page.waitForResponse(
  (r) => /\/llm\/models\/[^/]+\/chat(\/stream)?$/.test(new URL(r.url()).pathname),
  { timeout: 90000 },
);
await page.waitForFunction(
  () => {
    const t = document.body.innerText;
    // 用户消息里也有「通了」，所以要求出现第二次（助手回复）
    return (t.match(/通了/g) || []).length >= 2;
  },
  undefined,
  { timeout: 90000 },
);
ok('助手回复已渲染（出现第二条含「通了」的内容）');

await page.waitForTimeout(1200);
const body = await page.locator('body').innerText();
if (/请求失败|网络错误|服务器内部错误|权限不足/.test(body)) fail('界面出现错误提示');
else ok('无错误提示');

const last = chats[chats.length - 1];
if (!last) fail('没有捕获到 /llm/models/{id}/chat 请求');
else ok(`真实请求 ${new URL(last.url).pathname} → HTTP ${last.status}`);

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);
await browser.close();
process.exit(failed ? 1 : 0);
