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

  // 检查 5 个 Tab 可见（工具/属性/图层/背景/装饰）
  const tabTexts = await page.locator('.ann-v2-panel-tab').allTextContents();
  check('右侧 5 个 Tab 可见 (' + tabTexts.join('|') + ')', tabTexts.length >= 5 && tabTexts.some(t => t.includes('工具')));

  // 点击测量工具 → 右侧出现工具面板 + 测量设置字段
  await page.locator('.ann-v2-tool-btn[title*="测量"]').click();
  await page.waitForTimeout(400);
  const toolActive = await page.locator('.ann-v2-panel-tab-active:has-text("工具")').count();
  const measureHeader = await page.locator('.ann-v2-tool-header-title:has-text("测距")').count();
  check('点击测量 → 工具面板激活 + 测距标题', toolActive > 0 && measureHeader > 0);
  const unitSelect = await page.locator('.ann-v2-tool-panel select').count();
  check('测量单位下拉可见', unitSelect > 0);

  // 切换单位为 m
  const unitSel = page.locator('.ann-v2-tool-panel select').first();
  await unitSel.selectOption('m');
  await page.waitForTimeout(200);

  // 点击标注工具 → 出现大小滑杆 + 颜色
  await page.locator('.ann-v2-tool-btn[title*="标注"]').first().click();
  await page.waitForTimeout(300);
  const pinSlider = await page.locator('.ann-v2-tool-panel input[type="range"]').count();
  const pinColor = await page.locator('.ann-v2-tool-panel input[type="color"]').count();
  check('标注工具 → 滑杆+颜色', pinSlider > 0 && pinColor > 0);

  // 创建标注验证默认值合并（测量单位=m 应生效）
  await page.locator('.ann-v2-tool-btn[title*="测量"]').first().click();
  await page.waitForTimeout(200);
  await page.locator('button[title*="新增标注"]').first().click();
  await page.waitForTimeout(400);
  const frames = page.frames();
  const vf = frames.find(f => f.url().includes('supersplat-viewer26')) || frames[1];
  await vf.evaluate(() => {
    const c = document.querySelector('#application-canvas');
    if (c) { const r = c.getBoundingClientRect(); c.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left+r.width/2, clientY: r.top+r.height/2, pointerId: 1, bubbles: true, cancelable: true, composed: true })); }
  });
  await page.waitForTimeout(1500);
  // 属性面板应有 测量值 且单位为 m
  await page.locator('.ann-v2-panel-tab:has-text("属性")').click();
  await page.waitForTimeout(300);
  const unitVal = await page.locator('.ann-v2-props-select-sm option:checked').textContent().catch(() => '');
  check('新建测量标注继承单位 ' + (unitVal || ''), unitVal === 'm');

  // 工具栏分组标签
  const groupLabel = await page.locator('.ann-v2-tool-group-label').count();
  check('工具栏分组标签', groupLabel > 0);

  // 截图
  await page.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/ann-editor-tool-panel.png', fullPage: false });
  console.log('  📸 截图: artifacts/ann-editor-tool-panel.png');

  check('无控制台错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5));

  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\n工具面板联动验证: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}
run().catch((e) => { console.error(e); process.exit(2); });