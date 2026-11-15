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
  await page.locator('button:has-text("进入编辑")').first().click();
  await page.waitForTimeout(600);

  async function pickInIframe() {
    const frames = page.frames();
    const vf = frames.find(f => f.url().includes('supersplat-viewer26')) || frames[1];
    if (!vf) return false;
    return await vf.evaluate(() => {
      const c = document.querySelector('#application-canvas');
      if (!c) return false;
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left+r.width/2, clientY: r.top+r.height/2, pointerId: 1, bubbles: true, cancelable: true, composed: true }));
      return true;
    });
  }

  // 测距标注 → 应显示 measure/shape 字段
  await page.locator('.ann-v2-tool-btn[title*="测量"]').click();
  await page.waitForTimeout(300);
  await page.locator('button[title*="新增标注"]').first().click();
  await page.waitForTimeout(500);
  await pickInIframe();
  await page.waitForTimeout(1500);
  // 切到属性 Tab
  await page.locator('.ann-v2-panel-tab:has-text("属性")').click();
  await page.waitForTimeout(400);
  // 检查关键字段
  const secTypes = await page.locator('.ann-v2-prop-section-title:has-text("测距标注")').count();
  check('测距专属组渲染', secTypes > 0);
  const numSec = await page.locator('.ann-v2-prop-section-title:has-text("数字")').count();
  check('数字字段组渲染', numSec > 0);
  const stdSec = await page.locator('.ann-v2-prop-section-title:has-text("标准")').count();
  check('标准字段组渲染', stdSec > 0);
  const richSec = await page.locator('.ann-v2-prop-section-title:has-text("内容")').count();
  check('内容字段组渲染', richSec > 0);
  const imgSec = await page.locator('.ann-v2-prop-section-title:has-text("图片")').count();
  check('图片字段组渲染', imgSec > 0);
  const decorSec = await page.locator('.ann-v2-prop-section-title:has-text("背景装饰")').count();
  check('背景装饰组渲染', decorSec > 0);

  // 评分点击
  const stars = page.locator('.ann-v2-star');
  const starCount = await stars.count();
  check('评分 5 星可点击 (' + starCount + ')', starCount === 5);
  if (starCount === 5) {
    await stars.nth(2).click();
    await page.waitForTimeout(200);
    const active = await page.locator('.ann-v2-star-active').count();
    check('点击评分生效', active >= 3);
  }

  // 添加严重程度 chip
  await page.locator('.ann-v2-severity-high').first().click();
  await page.waitForTimeout(200);
  const sevActive = await page.locator('.ann-v2-severity-high.ann-v2-chip-active').count();
  check('严重程度切换', sevActive > 0);

  // 优先级格子
  await page.locator('.ann-v2-priority-cell').nth(4).click();
  await page.waitForTimeout(200);

  // 标签输入
  const tagInput = page.locator('.ann-v2-tag-input');
  if (await tagInput.count() > 0) {
    await tagInput.fill('电气');
    await tagInput.press('Enter');
    await page.waitForTimeout(200);
    const tagChips = await page.locator('.ann-v2-tag-chip').count();
    check('标签可添加 (' + tagChips + ')', tagChips > 0);
  }

  // 测量值修改
  const measureInputs = page.locator('.ann-v2-props-row input[type="number"]');
  const mCount = await measureInputs.count();
  check('数字输入框可见', mCount >= 3);

  // 装饰预览
  const decorPreview = await page.locator('.ann-v2-decor-preview').count();
  check('装饰预览可见', decorPreview > 0);

  // 截图
  await page.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/ann-editor-rich-props.png', fullPage: false });
  console.log('  📸 截图: artifacts/ann-editor-rich-props.png');

  check('无控制台错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5));

  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\n富属性面板验证: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}
run().catch((e) => { console.error(e); process.exit(2); });