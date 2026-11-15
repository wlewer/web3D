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
  async function addOne() {
    await page.locator('button[title*="新增标注"], button[title*="New Pin"]').first().click();
    await page.waitForTimeout(400);
    await pickInIframe();
    for (let t = 0; t < 8; t++) { await page.waitForTimeout(350); if ((await page.locator('.ann-v2-layer-item').count()) >= currently) break; }
  }
  const layersTab = page.locator('.ann-v2-panel-tab:has-text("图层"), .ann-v2-panel-tab:has-text("Layers")').first();
  async function countLayer() { await layersTab.click(); await page.waitForTimeout(250); return await page.locator('.ann-v2-layer-item').count(); }

  let currently = 1;
  await addOne();
  await countLayer();
  const after1 = await countLayer();
  currently = 2;
  await addOne();
  const after2 = await countLayer();
  check('添加 2 个标注 (实际:' + after1 + ',' + after2 + ')', after1 === 1 && after2 === 2);

  // 撤销（点击撤销按钮）应减少 1
  const undoBtn = page.locator('button[title*="撤销"], button[title*="Undo"]').first();
  await undoBtn.click();
  await page.waitForTimeout(400);
  const afterUndo = await countLayer();
  check('撤销后标注数 -1 (应为1, 实际:' + afterUndo + ')', afterUndo === 1);

  // 重做（点击重做按钮）
  const redoBtn = page.locator('button[title*="重做"], button[title*="Redo"]').first();
  await redoBtn.click();
  await page.waitForTimeout(400);
  const afterRedo = await countLayer();
  check('重做后标注数 +1 (应为2, 实际:' + afterRedo + ')', afterRedo === 2);

  // 修改标题后撤销应恢复旧标题
  await page.locator('button[title*="新增标注"], button[title*="New Pin"]').first().click();
  await page.waitForTimeout(400);
  await pickInIframe();
  for (let t = 0; t < 8; t++) { await page.waitForTimeout(350); await layersTab.click().catch(()=>{}); if ((await page.locator('.ann-v2-layer-item').count()) >= 3) break; }
  // 第3个标注添加后 placeAnnotationAt 已选中新标注并切到属性 Tab，直接改标题
  await page.locator('.ann-v2-panel-tab:has-text("属性"), .ann-v2-panel-tab:has-text("Properties")').first().click().catch(()=>{});
  await page.waitForTimeout(300);
  const titleInput = page.locator('.ann-v2-props-title-input').first();
  await titleInput.fill('改名前');
  await titleInput.blur();
  await page.waitForTimeout(200);
  // 撤销标题修改（键盘 Ctrl+Z）
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(400);
  await layersTab.click().catch(()=>{});
  await page.waitForTimeout(300);
  const titleAfterUndo = await page.locator('.ann-v2-layer-title').first().textContent();
  check('标题修改可撤销 (当前:' + (titleAfterUndo || '') + ')', (titleAfterUndo || '') !== '改名前');

  // 键盘撤销路径验证（真实用户场景）：重新添加后 Ctrl+Z
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(()=>{});
  const beforeKb = await countLayer();
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(400);
  const afterKb = await countLayer();
  check('键盘 Ctrl+Z 撤销生效 (前:' + beforeKb + ' 后:' + afterKb + ')', afterKb < beforeKb);

  check('撤销/重做无控制台错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0,5));

  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\n撤销/重做验证: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}
run().catch((e) => { console.error(e); process.exit(2); });
