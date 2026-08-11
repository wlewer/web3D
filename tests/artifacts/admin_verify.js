const { chromium } = require('playwright');
const path = require('path');
const OUT_DIR = __dirname; // 截图写入本脚本所在目录 tests/artifacts/

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  try {
    // Login
    await page.goto('http://localhost:5173/admin/login', { waitUntil: 'networkidle', timeout: 15000 });
    const inputs = await page.locator('input').all();
    if (inputs.length >= 2) {
      await inputs[0].fill('admin');
      await inputs[1].fill('Admin123456');
    }
    const loginBtn = page.locator('button').filter({ hasText: /登录|login|sign in/i }).first();
    await loginBtn.click();
    await page.waitForURL(/\/admin(\/|$)/, { timeout: 10000 });
    await page.waitForSelector('.ant-menu', { timeout: 8000 });
    console.log('Logged in');

    // 1. Click "模型审核" directly
    const reviewItem = page.locator('.ant-menu-item').filter({ hasText: /模型审核/ }).first();
    if (await reviewItem.count() > 0) {
      // First expand "模型管理" if needed
      const modelMenu = page.locator('.ant-menu-submenu-title').filter({ hasText: /模型管理/ }).first();
      if (await modelMenu.count() > 0) {
        await modelMenu.click();
        await page.waitForTimeout(500);
      }
      // Click "模型审核"
      const review = page.locator('.ant-menu-item').filter({ hasText: /模型审核/ }).first();
      if (await review.count() > 0) {
        await review.click();
        await page.waitForTimeout(800);
        console.log('Clicked 模型审核');
      }
    }
    await page.screenshot({ path: `${OUT_DIR}/admin-models-review.png` });
    console.log('Screenshot: models-review');

    // 2. Click "仪表盘" to go back, then click "模型管理" (parent, should just expand, not navigate away)
    const dashItem = page.locator('.ant-menu-item').filter({ hasText: /仪表盘/ }).first();
    if (await dashItem.count() > 0) {
      await dashItem.click();
      await page.waitForTimeout(500);
    }
    // Now click "模型管理" parent
    const modelMenu2 = page.locator('.ant-menu-submenu-title').filter({ hasText: /模型管理/ }).first();
    if (await modelMenu2.count() > 0) {
      await modelMenu2.click();
      await page.waitForTimeout(500);
      console.log('Clicked 模型管理 (parent) - should expand, not navigate');
    }
    await page.screenshot({ path: `${OUT_DIR}/admin-parent-click.png` });
    console.log('Screenshot: parent-click');

    console.log('DONE');
  } catch (e) {
    console.error('Error:', e.message);
    await page.screenshot({ path: `${OUT_DIR}/admin-verify-error.png` });
  } finally {
    await browser.close();
  }
})();
