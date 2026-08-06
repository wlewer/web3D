import { chromium } from 'playwright';

const URL = 'http://localhost:5173/annotation-editor';

async function run() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  page.on('response', (r) => { if (r.status() === 404) errors.push('404: ' + r.url()); });

  const results = [];
  const check = (name, cond) => { results.push({ name, ok: !!cond }); console.log(`  ${cond ? '✅' : '❌'} ${name}`); };

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);

  // 1. 标题渲染
  const title = await page.locator('.ann-v2-title').first().textContent();
  check('标题渲染', title && title.includes('标注'));

  // 2. 工具栏存在 6 个工具按钮
  const toolBtns = await page.locator('.ann-v2-tool-btn').count();
  check('工具栏按钮数量=6 (实际:' + toolBtns + ')', toolBtns === 6);

  // 3. 顶部栏撤销/重做按钮（disabled 初始）
  const undoBtn = page.locator('button[title*="撤销"], button[title*="Undo"]').first();
  const undoDisabled = await undoBtn.isDisabled();
  check('初始撤销按钮 disabled', undoDisabled);

  // 4. 进入编辑
  const editBtn = page.locator('button:has-text("进入编辑"), button:has-text("Edit")').first();
  await editBtn.click();
  await page.waitForTimeout(800);
  const toolDisabledAfter = await page.locator('.ann-v2-tool-btn').first().isDisabled();
  check('进入编辑后工具栏启用', toolDisabledAfter === false);

  // 5. 点 "+" 进入 placingMode
  const addBtn = page.locator('button[title*="新增标注"], button[title*="New Pin"]').first();
  await addBtn.click();
  await page.waitForTimeout(500);
  const placingToast = await page.locator('.ann-v2-placing-toast').count();
  check('点+后出现放置提示层', placingToast > 0);

  // 6. ESC 退出 placingMode
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  const placingAfterEsc = await page.locator('.ann-v2-placing-toast').count();
  const overlayAfterEsc = await page.locator('.ann-v2-placing-overlay').count();
  check('ESC 退出放置模式', placingAfterEsc === 0 && overlayAfterEsc === 0);
  console.log(`    [debug] toast=${placingAfterEsc} overlay=${overlayAfterEsc}`);

  // 7. 切到图层 Tab（右侧面板 Tab），搜索框聚焦
  const layersTab = page.locator('.ann-v2-panel-tab:has-text("图层"), .ann-v2-panel-tab:has-text("Layers")').first();
  await layersTab.click();
  await page.waitForTimeout(350);
  const searchExists = await page.locator('.ann-v2-search').count();
  check('图层 Tab 搜索框存在', searchExists > 0);

  // 8. 切回属性 Tab
  const propsTab = page.locator('button:has-text("属性"), button:has-text("Properties")').first();
  await propsTab.click();
  await page.waitForTimeout(200);

  // 9. 快捷键 V 设置 activeTool（无报错）
  await page.keyboard.press('v');
  await page.waitForTimeout(200);

  // 10. 无运行时错误
  check('无控制台/页面错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5));

  await browser.close();

  let pass = 0;
  for (const r of results) {
    console.log(`${r.ok ? '✅' : '❌'} ${r.name}`);
    if (r.ok) pass++;
  }
  console.log(`\n通过 ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}

run().catch((e) => { console.error(e); process.exit(2); });
