const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  try {
    // 1. 进入登录页
    await page.goto('http://localhost:5173/admin/login', { waitUntil: 'networkidle', timeout: 15000 });
    console.log('Page loaded: admin/login');

    // 2. 填用户名密码
    await page.waitForSelector('input[placeholder*="用户名"]', { timeout: 5000 }).catch(() => {});
    await page.waitForSelector('input[placeholder*="密码"], input[type="password"]', { timeout: 5000 }).catch(() => {});

    // 尝试多种选择器
    const inputs = await page.locator('input').all();
    console.log(`Found ${inputs.length} inputs`);
    if (inputs.length >= 2) {
      await inputs[0].fill('admin');
      await inputs[1].fill('Admin123456');
      console.log('Filled credentials');
    }

    // 3. 点击登录
    const loginBtn = page.locator('button').filter({ hasText: /登录|login|sign in/i }).first();
    await loginBtn.waitFor({ timeout: 5000 });
    await loginBtn.click();
    console.log('Clicked login');

    // 4. 等待跳转
    await page.waitForURL(/\/admin(\/|$)/, { timeout: 10000 });
    console.log('Navigated to admin');

    // 5. 等侧边栏菜单渲染（antd Menu）
    await page.waitForSelector('.ant-menu, [class*="sider"]', { timeout: 10000 });
    console.log('Sidebar rendered');

    // 多截图几张
    await page.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/admin-sidebar-full.png', fullPage: false });
    console.log('Screenshot saved: admin-sidebar-full.png');

    // 截图仅侧边栏区域
    const sider = page.locator('.ant-layout-sider, [class*="sider"]').first();
    if (await sider.count() > 0) {
      await sider.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/admin-sidebar-only.png' });
      console.log('Screenshot saved: admin-sidebar-only.png');
    }

    // 展开一个有子菜单的（比如模型管理），再截图
    const modelMenu = page.locator('.ant-menu-submenu-title').filter({ hasText: /模型管理|Model/ }).first();
    if (await modelMenu.count() > 0) {
      await modelMenu.click();
      console.log('Clicked 模型管理 submenu');
      await page.waitForTimeout(500);
      await page.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/admin-sidebar-expanded.png', fullPage: false });
      console.log('Screenshot saved: admin-sidebar-expanded.png');
    }

    console.log('DONE');
  } catch (e) {
    console.error('Error:', e.message);
    await page.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/admin-error.png' });
  } finally {
    await browser.close();
  }
})();
