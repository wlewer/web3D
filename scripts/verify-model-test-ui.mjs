/**
 * verify-model-test-ui.mjs —— 模型管理「连通性测试」端到端验证（真浏览器 + 真后端）
 *
 * 目的：证明 UI 上的「测试」按钮真的打到 POST /api/v1/llm/models/{id}/test，
 *      并把结果如实回填到「连通性」列（连通+延迟 / 可重试/不可重试+原因）。
 * 不做任何 mock：dev server 5173 + uvicorn 8000 都必须已在运行。
 *
 * 用法：node scripts/verify-model-test-ui.mjs
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const API = 'http://127.0.0.1:8000';
const USER = 'admin';
const PASS = 'Admin123456';

const fail = (msg) => {
  console.error('❌ ' + msg);
  process.exitCode = 1;
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

// 1) 真实登录拿 token（后端真接口，不做 mock）
//    用 Node 原生 fetch：Playwright 的 request context 会继承系统代理，本机 127.0.0.1 偶尔被代理拖到超时
const res = await fetch(`${API}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS }),
});
if (!res.ok) {
  fail(`登录失败 HTTP ${res.status}`);
  await browser.close();
  process.exit(1);
}
const loginBody = await res.json();
const token = loginBody?.data?.access_token || loginBody?.access_token;
if (!token) {
  fail('登录响应里没有 access_token');
  await browser.close();
  process.exit(1);
}

// 2) 注入登录态（与后台同一 key）
await page.addInitScript((t) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
}, token);

// 3) 监听真实网络请求
const posts = [];
page.on('response', async (r) => {
  if (r.url().includes('/llm/models/') && r.url().endsWith('/test')) {
    let body = null;
    try { body = await r.json(); } catch { /* ignore */ }
    posts.push({ status: r.status(), body });
  }
});

await page.goto(`${BASE}/admin/ai/models`, { waitUntil: 'domcontentloaded' });
await page.getByText('模型管理', { exact: true }).first().waitFor({ timeout: 20000 });

// 4) 表头必须真有「连通性」列
const headers = await page.locator('thead th').allInnerTexts();
if (!headers.some((h) => h.includes('连通性'))) {
  fail(`表头缺「连通性」列，实际=${JSON.stringify(headers)}`);
} else {
  console.log('✅ 表头含「连通性」列');
}

const rows = page.locator('tbody tr.ant-table-row');
// 表格数据是异步拉的：先等首行出现，再断言非空（否则会把「加载中」误判为空列表）
await rows.first().waitFor({ timeout: 30000 });
const rowCount = await rows.count();
if (rowCount === 0) fail('列表为空，无法测试');

// 5) 点「测试」→ 等真实 POST 回来 → 等「连通性」列被如实回填
//    注意：表格重渲染会让 elementHandle 失效，所以一律用 locator 轮询（每次重新查询 DOM）
const RESULT_RE = '^(连通|可重试|不可重试)';
async function testRow(row, idx) {
  const cell = row.locator('td').nth(5);
  for (let attempt = 1; attempt <= 2; attempt++) {
    await row.getByRole('button', { name: '测试' }).click();
    try {
      await page.waitForResponse(
        (r) => r.url().includes('/llm/models/') && r.url().endsWith('/test'),
        { timeout: 40000 },
      );
      // 只认「这一行」的第 6 列出现结果，避免被上一行的结果蒙混过关
      await page.waitForFunction(
        ({ re, i }) => {
          const tr = document.querySelectorAll('tbody tr.ant-table-row')[i];
          const td = tr?.querySelectorAll('td')[5];
          return !!td && new RegExp(re).test(td.innerText.trim());
        },
        { re: RESULT_RE, i: idx },
        { timeout: 40000 },
      );
      return (await cell.innerText()).replace(/\s+/g, ' ').trim();
    } catch (e) {
      if (attempt === 2) {
        const dump = await page.locator('tbody').innerText().catch(() => '(读不到 tbody)');
        console.error('— 表格当前内容 —\n' + dump.slice(0, 600));
        throw e;
      }
      console.log('↻ 第一次点击未回填，重试一次（排查是否点到旧 DOM）');
    }
  }
  return '';
}

const firstRow = rows.first();
const rowName = (await firstRow.locator('td').first().innerText()).split('\n')[0].trim();
const cellText = await testRow(firstRow, 0);

if (posts.length === 0) {
  fail('点了「测试」但没有任何真实 POST /test 请求');
} else {
  console.log(`✅ 真实请求 POST /test → HTTP ${posts[0].status}；响应=${JSON.stringify(posts[0].body)}`);
}
if (!/连通|可重试|不可重试/.test(cellText)) {
  fail(`连通性列未如实回填，实际="${cellText}"`);
} else {
  console.log(`✅ 行「${rowName}」连通性回填：${cellText}`);
}

// 6) 其余每一行都打一次：成功的、失败的都必须如实回填（不是只有成功才渲染）
for (let i = 1; i < rowCount; i++) {
  const r = rows.nth(i);
  const name = (await r.locator('td').first().innerText()).split('\n')[0].trim();
  const before = posts.length;
  const text = await testRow(r, i);
  const resp = posts[posts.length - 1];
  console.log(`ℹ️  行「${name}」POST /test → HTTP ${resp?.status}；ok=${resp?.body?.ok} retryable=${resp?.body?.retryable}`);
  if (!/连通|可重试|不可重试/.test(text)) fail(`行「${name}」连通性未回填，实际="${text}"`);
  else console.log(`✅ 行「${name}」连通性回填：${text}`);
  if (before === posts.length) fail(`行「${name}」点击未产生真实请求`);
}

const SHOT = 'docs/04-开发文档/assets/model-test-ui/verify-model-test-ui.png';
await page.screenshot({ path: SHOT, fullPage: true });
console.log(`📸 截图：${SHOT}`);

await browser.close();
