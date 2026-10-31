import { chromium } from 'playwright';
const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
const TOKEN = login?.data?.access_token;
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript((tk) => {
  localStorage.setItem('access_token', tk);
  localStorage.setItem('refresh_token', tk);
}, TOKEN);
const page = await ctx.newPage();
await page.goto('http://localhost:5173/admin/models', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(15000);
console.log('URL:', page.url());
const info = await page.evaluate(() => ({
  rows: document.querySelectorAll('tr').length,
  text: (document.body.textContent || '').replace(/\s+/g, ' ').slice(0, 400),
}));
console.log('rows:', info.rows);
console.log('text:', info.text);
await browser.close();
