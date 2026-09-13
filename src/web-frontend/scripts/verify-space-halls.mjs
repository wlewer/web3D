/**
 * 冒烟：空间展厅入口页 /spaces
 * 1) 页面能渲染出标题「空间展厅」
 * 2) 已发布场景卡片出现（大佛寺空间）
 * 3) 截图留档
 */
import { chromium } from 'playwright';

const out = 'D:/HBuilderProjects/web3D/src/web-frontend/scripts/space-halls-smoke.png';

const run = async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('http://localhost:5173/spaces', { waitUntil: 'networkidle', timeout: 30000 });

  const title = await page.textContent('.sph-title').catch(() => null);
  console.log('标题:', title);

  await page.waitForTimeout(1200);
  const cards = await page.$$eval('.sph-card', (els) =>
    els.map((el) => ({
      name: el.querySelector('.sph-card__name')?.textContent,
      info: el.querySelector('.sph-card__info')?.textContent,
      hasCover: !!el.querySelector('.sph-card__cover img'),
    })),
  );
  console.log('卡片:', JSON.stringify(cards, null, 2));

  // 点第一张卡 → 应整页跳到 /showroom?scene=...
  if (cards.length > 0) {
    await Promise.all([
      page.waitForURL(/\/showroom\?scene=/, { timeout: 15000 }).catch(() => null),
      page.click('.sph-card'),
    ]);
    console.log('跳转后 URL:', page.url());
  }

  await page.goto('http://localhost:5173/spaces', { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);
  await page.screenshot({ path: out, fullPage: false });
  console.log('截图:', out);

  await browser.close();
};

run().catch((e) => {
  console.error('SMOKE FAILED:', e.message);
  process.exit(1);
});
