/**
 * verify-settings-ai-llm-ui.mjs —— 「密钥配置 → AI 大模型参数顾问」真浏览器验收
 *
 * 守住三个已修缺陷：
 *  1. 分类面板被渲染两次（axios 把 map key `ai_llm` 又生成了 camel 别名 `aiLlm`）
 *  2. 库里存的是 Python 风格 "True"，开关却显示关闭（界面与库不一致 = 假信息）
 *  3. 配了 key 不等于可用：只探 /models 会给假绿，必须真发 1 token 才能暴露
 *     `403 AccessDenied.Unpurchased` / `404 Model not exist`
 *
 * 用法：node scripts/verify-settings-ai-llm-ui.mjs（需 dev 5173 + uvicorn 8000 在跑）
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-settings-ai-llm.png';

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
const user = login?.data?.user || {};
if (!token) { console.error('登录失败'); process.exit(1); }

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.addInitScript(
  ({ t, u }) => {
    localStorage.setItem('access_token', t);
    localStorage.setItem('refresh_token', t);
    localStorage.setItem('user_info', JSON.stringify(u));
  },
  { t: token, u: user },
);

const posts = [];
page.on('response', async (r) => {
  if (r.url().includes('/settings/api-keys/ai-llm/test')) {
    let body = null;
    try { body = await r.json(); } catch { /* ignore */ }
    posts.push({ status: r.status(), body });
  }
});

await page.goto(`${BASE}/admin/settings/api-keys`, { waitUntil: 'domcontentloaded' });
await page.locator('.ant-collapse-header').first().waitFor({ timeout: 30000 });

// 1) 面板不得重复
const headers = (await page.locator('.ant-collapse-header').allInnerTexts())
  .map((t) => t.replace(/\s+/g, ' ').trim());
console.log('面板：', JSON.stringify(headers));
const aiCount = headers.filter((h) => h.includes('AI 大模型参数顾问')).length;
if (aiCount !== 1) fail(`「AI 大模型参数顾问」出现 ${aiCount} 次（应为 1 次）`);
else ok('分类面板不重复');

// 2) 展开 AI 面板 → 开关状态必须与库里一致（AI_LLM_ENABLED=True）
const aiHeader = page.locator('.ant-collapse-header', { hasText: 'AI 大模型参数顾问' });
await aiHeader.click();
await page.waitForTimeout(600);
const sw = page.locator('.ant-collapse-item', { hasText: 'AI 大模型参数顾问' }).locator('.ant-switch').first();
const checked = await sw.getAttribute('aria-checked');
if (checked !== 'true') fail(`开关显示 ${checked}，但库里 AI_LLM_ENABLED=True`);
else ok('开关状态与库一致（已开启）');

// 3) 点测试：必须真发请求并把结论如实回填
const btn = page.getByRole('button', { name: '测试连通性（按已保存配置）' });
await btn.click();
await page.waitForResponse(
  (r) => r.url().includes('/settings/api-keys/ai-llm/test'),
  { timeout: 40000 },
);
const scope = page.locator('.ant-collapse-item', { hasText: 'AI 大模型参数顾问' });
await scope.locator('text=/连通|可重试|不可重试/').first().waitFor({ timeout: 40000 });
const verdict = (await scope.innerText()).replace(/\s+/g, ' ');
const last = posts[posts.length - 1];

if (!last) fail('点击「测试连通性」没有发出真实请求');
else console.log(`ℹ️  POST /settings/api-keys/ai-llm/test → HTTP ${last.status}；${JSON.stringify(last.body)}`);

if (!/可重试|不可重试|连通 /.test(verdict)) fail(`结论未回填，面板文本=${verdict.slice(0, 200)}`);
else {
  const m = verdict.match(/(连通 .*?\d+ms|可重试 .*|不可重试 .*)/);
  ok(`结论已回填：${(m?.[1] || verdict).slice(0, 160)}`);
}
if (last && last.body?.error && verdict.includes(last.body.error.slice(0, 12))) {
  ok('错误原因与后端一致（未编造）');
} else if (last && !last.body?.ok) {
  fail('面板未展示后端返回的错误原因');
}

await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);
await browser.close();
process.exit(failed ? 1 : 0);
