/**
 * 闭环冒烟：官网「空间展厅」→ 列表卡 → /showroom?scene=… 三栏预览
 * 验证点：
 *  1. /spaces 渲染已发布场景卡
 *  2. 点击跳转 /showroom?scene=<id>
 *  3. 展厅左栏卡片数 = 商品数，海报为已压缩 base64（data:image/jpeg）
 *  4. 右栏存在；编号胶囊渲染（3D 加载后）
 *  5. 收集 console error / pageerror
 */
import { chromium } from 'playwright';

const run = async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)); });

  // 1) 官网导航 → 空间展厅
  await page.goto('http://localhost:5173/spaces', { waitUntil: 'networkidle', timeout: 30000 });
  const navOk = await page.$eval('.app-nav', (n) => n.textContent.includes('空间展厅'));
  console.log('① 导航含「空间展厅」:', navOk);

  const cardName = await page.textContent('.sph-card__name').catch(() => null);
  console.log('② 列表卡:', cardName);

  // 2) 点击 → showroom
  await Promise.all([
    page.waitForURL(/\/showroom\?scene=/, { timeout: 15000 }),
    page.click('.sph-card'),
  ]);
  console.log('③ 跳转:', page.url());

  // 3) 展厅渲染（高斯加载较慢，宽松等待）
  await page.waitForSelector('.sr-card', { timeout: 60000 });
  await page.waitForTimeout(6000);

  const cards = await page.$$eval('.sr-card', (els) =>
    els.map((el) => ({
      name: el.querySelector('.sr-card__name')?.textContent,
      poster: el.querySelector('.sr-card__poster')?.getAttribute('src')?.slice(0, 30) ?? null,
    })),
  );
  console.log('④ 左栏卡片:', JSON.stringify(cards, null, 1));

  const rightOk = !!(await page.$('.sr-right'));
  const pins = (await page.$$('.sr-pin')).length;
  const caption = await page.textContent('.sr-stage__caption').catch(() => null);
  console.log('⑤ 右栏:', rightOk, '| 编号胶囊数:', pins, '| 底部标题:', (caption || '').trim().slice(0, 40));

  console.log('⑥ 页面错误:', errors.length === 0 ? '无' : JSON.stringify(errors.slice(0, 5), null, 1));

  await page.screenshot({ path: 'D:/HBuilderProjects/web3D/src/web-frontend/scripts/loop-showroom.png' });
  console.log('截图: loop-showroom.png');
  await browser.close();
};

run().catch((e) => { console.error('E2E FAILED:', e.message); process.exit(1); });
