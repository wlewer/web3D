import { chromium } from 'playwright';
const URL = 'http://localhost:5173/annotation-editor';

async function run() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/401|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  const results = [];
  const check = (name, cond) => { results.push({ name, ok: !!cond }); console.log(`  ${cond ? '✅' : '❌'} ${name}`); };

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);

  // 检查顶部 4 个面板 Tab
  const tabs = await page.locator('.ann-v2-panel-tab').allTextContents();
  check('右侧 5 个 Tab 可见 (' + tabs.join('|') + ')', tabs.length >= 5 && tabs.some(t => t.includes('工具')) && tabs.some(t => t.includes('属性')) && tabs.some(t => t.includes('图层')) && tabs.some(t => t.includes('背景')) && tabs.some(t => t.includes('装饰')));

  // 切到背景 Tab
  await page.locator('.ann-v2-panel-tab:has-text("背景")').click();
  await page.waitForTimeout(400);
  const bgActive = await page.locator('.ann-v2-panel-tab-active:has-text("背景")').count();
  check('背景 Tab 可激活', bgActive > 0);
  // 模式按钮 4 个
  const modeBtns = await page.locator('.ann-v2-mode-btn').count();
  check('背景模式按钮 4 个', modeBtns === 4);
  // 切到渐变模式看预览
  await page.locator('.ann-v2-mode-btn:has-text("渐变")').click();
  await page.waitForTimeout(300);
  const gradientPreview = await page.locator('.ann-v2-bg-gradient-preview').count();
  check('渐变预览可见', gradientPreview > 0);

  // 切到装饰 Tab
  await page.locator('.ann-v2-panel-tab:has-text("装饰")').click();
  await page.waitForTimeout(400);
  const fxActive = await page.locator('.ann-v2-panel-tab-active:has-text("装饰")').count();
  check('装饰 Tab 可激活', fxActive > 0);
  const toggles = await page.locator('.ann-v2-toggle').count();
  check('装饰开关 3 个 (光晕/粒子/雾)', toggles >= 3);

  // 开启粒子看画布叠加层
  await page.locator('.ann-v2-toggle:has-text("粒子")').click();
  await page.waitForTimeout(500);
  const particles = await page.locator('.ann-v2-particle').count();
  check('粒子叠加层生效 (' + particles + ' 个)', particles > 0);

  // 顶部快捷按钮
  const topBg = await page.locator('.ann-v2-topbar-center button[title*="背景"]').count();
  const topFx = await page.locator('.ann-v2-topbar-center button[title*="装饰"]').count();
  check('顶部背景/装饰快捷按钮', topBg > 0 && topFx > 0);

  // 截图
  await page.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/ann-editor-fx.png', fullPage: false });
  console.log('  📸 截图: artifacts/ann-editor-fx.png');

  check('无控制台错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5));

  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\n背景/装饰面板验证: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}
run().catch((e) => { console.error(e); process.exit(2); });