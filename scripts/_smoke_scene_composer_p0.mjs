// 场景编辑器第一批 P0 修复加载冒烟测试（D1/D2/D7/D10）— 带登录表单诊断
import { chromium } from 'playwright';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const errors = [];

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 });

const needLogin = await page
  .waitForSelector('input[type=password]', { timeout: 8000 })
  .then(() => true)
  .catch(() => false);

if (needLogin) {
  const formHtml = await page.evaluate(() => {
    const f = document.querySelector('form') || document.querySelector('.ant-form, .login-form, [class*="login"]');
    const btns = Array.from(document.querySelectorAll('button')).map((b) => ({ text: b.innerText, type: b.type, cls: b.className }));
    return { formExists: !!f, formHtml: f ? f.outerHTML.slice(0, 1200) : null, buttons: btns };
  });
  console.log('LOGIN_FORM', JSON.stringify(formHtml).slice(0, 2000));

  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  // 尝试多种提交方式
  await page.click('form button[type=submit]').catch(() => {});
  await page.click('button:has-text("登录")').catch(() => {});
  await page.click('.ant-btn-primary').catch(() => {});
  await page.press('#login_password', 'Enter').catch(() => {});

  // 确认退出登录页
  const leftLogin = await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 10000 }).then(() => true).catch(() => false);
  console.log('LEFT_LOGIN', leftLogin, 'URL', page.url());
  // 登录后应用跳到 /admin/ 仪表盘，需重新进入场景页（同一 context 已带鉴权）
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
}

try {
  await page.waitForSelector('canvas', { state: 'attached', timeout: 40000 });
  await page.waitForTimeout(6000);
  const info = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    return c ? { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight } : null;
  });
  console.log('CANVAS', JSON.stringify(info));
} catch (e) {
  console.log('CANVAS_WAIT_FAILED', page.url(), 'hasPassword=', await page.locator('#login_password').count());
}

console.log('ERROR_COUNT', errors.length);
errors.slice(0, 20).forEach((e) => console.log('ERR', e));
await browser.close();
process.exit(errors.length > 0 ? 2 : 0);
