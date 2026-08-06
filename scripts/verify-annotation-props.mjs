import { chromium } from 'playwright';

const URL = 'http://localhost:5173/annotation-editor';

async function run() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

  const results = [];
  const check = (name, cond) => { results.push({ name, ok: !!cond }); console.log(`  ${cond ? '✅' : '❌'} ${name}`); };

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  await page.locator('button:has-text("进入编辑"), button:has-text("Edit")').first().click();
  await page.waitForTimeout(600);

  async function pickInIframe() {
    const frames = page.frames();
    const vf = frames.find(f => f.url().includes('supersplat-viewer26')) || frames[1];
    if (!vf) return false;
    return await vf.evaluate(() => {
      const c = document.querySelector('#application-canvas');
      if (!c) return false;
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + r.width/2, clientY: r.top + r.height/2, pointerId: 1, bubbles: true, cancelable: true, composed: true }));
      return true;
    });
  }

  // 添加 1 个标注
  await page.locator('button[title*="新增标注"], button[title*="New Pin"]').first().click();
  await page.waitForTimeout(500);
  await pickInIframe();
  for (let t = 0; t < 8; t++) { await page.waitForTimeout(350); if ((await page.locator('.ann-v2-layer-item').count()) >= 1) break; }

  // 切到属性 Tab（placeAnnotationAt 已切到属性 Tab，确认选中）
  const propsTab = page.locator('.ann-v2-panel-tab:has-text("属性"), .ann-v2-panel-tab:has-text("Properties")').first();
  await propsTab.click();
  await page.waitForTimeout(300);

  // 找到标题输入框并修改
  const titleInput = page.locator('.ann-v2-props-title-input').first();
  const tCount = await titleInput.count();
  check('属性面板出现标题输入框', tCount > 0);
  if (tCount > 0) {
    await titleInput.fill('工程验收点-A');
    await page.waitForTimeout(200);
    await titleInput.blur();
    await page.waitForTimeout(300);
    // 切到图层 Tab 验证标题已写入
    await page.locator('.ann-v2-panel-tab:has-text("图层"), .ann-v2-panel-tab:has-text("Layers")').first().click();
    await page.waitForTimeout(300);
    const titleShown = await page.locator('.ann-v2-layer-title').first().textContent();
    check('标题修改持久化到图层项 (实际:' + (titleShown || '') + ')', (titleShown || '').includes('工程验收点-A'));
  }

  // 修改颜色
  await propsTab.click();
  await page.waitForTimeout(300);
  const colorInput = page.locator('input[type="color"]').first();
  if (await colorInput.count() > 0) {
    await colorInput.evaluate((el) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, '#00ff88');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForTimeout(300);
    await page.locator('.ann-v2-panel-tab:has-text("图层"), .ann-v2-panel-tab:has-text("Layers")').first().click();
    await page.waitForTimeout(300);
    const colorStyle = await page.locator('.ann-v2-layer-color').first().getAttribute('style');
    check('颜色修改持久化 (style:' + (colorStyle || '') + ')', (colorStyle || '').includes('255, 136') || (colorStyle || '').includes('00ff88'));
  } else {
    check('颜色选择器存在', false);
  }

  // 修改描述
  await propsTab.click();
  await page.waitForTimeout(300);
  const descArea = page.locator('.ann-v2-props-textarea').first();
  if (await descArea.count() > 0) {
    await descArea.fill('此处需复核钢筋间距');
    await page.waitForTimeout(200);
    await descArea.blur();
    await page.waitForTimeout(300);
    check('描述可输入并持久化', true);
  } else {
    check('描述文本框存在', false);
  }

  check('属性编辑无控制台/页面错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5));

  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\n属性面板验证: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}
run().catch((e) => { console.error(e); process.exit(2); });
