/**
 * _probe_meta404.mjs — 抓取页面上所有 ≥400 响应的真实 URL + 发起者（定位 meta.json 404 风暴）
 * 用法: node scripts/_probe_meta404.mjs [pagePath]  默认 /showcase
 */
import { chromium } from 'playwright';

const PAGE = process.argv[2] || '/showcase';
const URL = `http://localhost:5173${PAGE}`;
const BAD = [];
const META = [];

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await ctx.newPage();

page.on('response', (r) => {
  const u = r.url();
  if (r.status() >= 400) {
    BAD.push({ status: r.status(), url: u });
  } else if (/meta\.json|settings\.json|lod-meta|static-models/i.test(u)) {
    META.push({ status: r.status(), url: u });
  }
});
page.on('requestfailed', (r) => {
  BAD.push({ status: 'FAIL', url: r.url(), initiator: (r.failure() || {}).errorText || '' });
});
page.on('console', (m) => {
  if (m.type() === 'error') console.log('[console.error]', m.text().slice(0, 160));
});

// 登录（与 _smoke_scene_composer_p0 同款）
await page.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
try {
  await page.waitForSelector('input[type=password]', { timeout: 8000, state: 'attached' });
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.click('form button[type=submit]');
  await page.waitForSelector('input[type=password]', { state: 'detached', timeout: 10000 });
  console.log('LOGIN OK');
} catch { console.log('LOGIN SKIP (maybe already in)'); }

BAD.length = 0; META.length = 0; // 登录期的 4xx 不算
await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(20000); // 给渐进加载/探测留时间

console.log('==== PAGE', URL, 'title =', await page.title());
const iframes = await page.evaluate(() => Array.from(document.querySelectorAll('iframe')).map((f) => f.src.slice(0, 120)));
console.log('==== IFRAMES:', JSON.stringify(iframes, null, 1));
console.log('==== META/STREAM REQUESTS (200):', META.length);
for (const m of META.slice(0, 20)) console.log(`[${m.status}]`, m.url.slice(0, 150));
console.log('==== BAD RESPONSES:', BAD.length);
for (const b of BAD) console.log(`[${b.status}]`, b.url.slice(0, 160));

await browser.close();
