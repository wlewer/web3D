/**
 * 只读校验：生成页「模型日志」能看到指定训练任务与进度。
 * 用法: node scripts/e2e/opensplat-logs-visible.mjs [uid]
 * Env: ADMIN_PASS
 */
import { chromium } from 'playwright';

const uid = process.argv[2] || process.env.TRAIN_UID;
const PASS = process.env.ADMIN_PASS;
if (!uid || !PASS) { console.error('usage: ADMIN_PASS=... node scripts/e2e/opensplat-logs-visible.mjs <uid>'); process.exit(2); }
const API = 'http://127.0.0.1:8000/api/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PASS }) });
const auth = (await login.json()).data;

const browser = await chromium.launch({ headless: false, args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-gpu'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  await ctx.addInitScript(({ tok, user }) => {
    localStorage.setItem('access_token', tok);
    localStorage.setItem('user_info', JSON.stringify(user));
  }, { tok: auth.access_token, user: auth.user || {} });
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:5173/admin/opensplat/generation', { waitUntil: 'domcontentloaded' });
  await page.getByText('模型日志', { exact: false }).first().waitFor({ timeout: 30000 });
  await page.getByText('模型日志', { exact: false }).first().click();
  let found = false;
  for (let i = 0; i < 30; i += 1) {
    await sleep(1000);
    const txt = await page.evaluate(() => document.body.innerText || '');
    if (txt.includes(uid) || txt.includes(uid.replace('opensplat_', ''))) { found = true; break; }
  }
  await page.screenshot({ path: 'shots/opensplat-logs-visible.png' });
  if (!found) { console.log(`FAIL uid ${uid} not visible in 模型日志`); process.exitCode = 1; }
  else console.log(`PASS uid ${uid} visible in 模型日志`);
} finally {
  await browser.close();
}
