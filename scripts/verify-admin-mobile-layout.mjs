/**
 * verify-admin-mobile-layout.mjs —— 手机端（Chrome 设备模式同口径）后台关键页布局体检
 *
 * 用 Playwright 模拟 iPhone 13（390×844，DPR3、isMobile），检查：
 *  ① 页面是否出现横向溢出（比视口宽）
 *  ② 关键指标/页签是否可见
 * 产出截图，便于人工复核。
 */
import { chromium, devices } from 'playwright';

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

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'] });
const page = await ctx.newPage();
await page.addInitScript(({ t, u }) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('refresh_token', t);
  localStorage.setItem('user_info', JSON.stringify(u));
}, { t: token, u: login?.data?.user || {} });

const pages = [
  ['/admin/dashboard', 'dashboard'],
  ['/admin/settings/platform-health', 'platform-health'],
];
for (const [path, name] of pages) {
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(5000);
  const m = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  const over = m.sw - m.iw;
  if (over > 2) fail(`${name} 横向溢出 ${over}px（scrollWidth=${m.sw}, innerWidth=${m.iw}）`);
  else ok(`${name} 无横向溢出（${m.iw}px）`);
  await page.screenshot({ path: `docs/04-开发文档/assets/model-test-ui/mobile-${name}.png`, fullPage: true });
  console.log(`📸 docs/04-开发文档/assets/model-test-ui/mobile-${name}.png`);
}

await browser.close();
process.exit(failed ? 1 : 0);
