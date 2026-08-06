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

  const editBtn = page.locator('button:has-text("进入编辑"), button:has-text("Edit")').first();
  await editBtn.click();
  await page.waitForTimeout(800);

  const addBtn = page.locator('button[title*="新增标注"], button[title*="New Pin"]').first();
  const layersTab = page.locator('.ann-v2-panel-tab:has-text("图层"), .ann-v2-panel-tab:has-text("Layers")').first();

  const pickInIframe = async () => {
    const frames = page.frames();
    const vf = frames.find(f => f.url().includes('supersplat-viewer26')) || frames[1];
    if (!vf) return false;
    return await vf.evaluate(() => {
      const c = document.querySelector('#application-canvas');
      if (!c) return false;
      const r = c.getBoundingClientRect();
      const ev = new PointerEvent('pointerdown', {
        clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
        pointerId: 1, bubbles: true, cancelable: true, composed: true,
      });
      c.dispatchEvent(ev);
      return true;
    });
  };

  const countLayer = async () => {
    await layersTab.click();
    await page.waitForTimeout(300);
    return await page.locator('.ann-v2-layer-item').count();
  };

  // --- 场景1: 连续添加 3 个标注 ---
  let ok = true;
  for (let i = 0; i < 3; i++) {
    await addBtn.click();
    await page.waitForTimeout(500);
    const dispatched = await pickInIframe();
    if (!dispatched) ok = false;
    for (let t = 0; t < 8; t++) {
      await page.waitForTimeout(350);
      if ((await page.locator('.ann-v2-layer-item').count()) >= i + 1) break;
    }
  }
  const c3 = await countLayer();
  check('连续添加 3 个标注成功 (实际:' + c3 + ')', c3 === 3 && ok);

  // --- 场景2: 删除一个标注 ---
  // 选中第一个 layer-item 再点删除
  // 删除按钮在图层 Tab 内可见，直接点击第一个删除按钮（不先点 layer-item 避免切到属性 Tab）
  const delBtn = page.locator('.ann-v2-layer-action-del').first();
  if (await delBtn.count() > 0) {
    await delBtn.click({ force: true });
    await page.waitForTimeout(400);
  }
  const cAfterDel = await countLayer();
  check('删除后标注数 -1 (前:3 后:' + cAfterDel + ')', cAfterDel === 2);

  // --- 场景3: ESC 后重复进入 placing 模式不残留 toast ---
  await addBtn.click();
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const toastAfterEsc = await page.locator('.ann-v2-placing-toast').count();
  check('ESC 退出后无残留 toast', toastAfterEsc === 0);
  // 再次进入并成功放置
  await addBtn.click();
  await page.waitForTimeout(400);
  await pickInIframe();
  for (let t = 0; t < 8; t++) {
    await page.waitForTimeout(350);
    if ((await page.locator('.ann-v2-layer-item').count()) >= 3) break;
  }
  const cAgain = await countLayer();
  check('ESC 复用后再次添加成功 (实际:' + cAgain + ')', cAgain === 3);

  // --- 无运行时错误 ---
  check('边界场景无控制台/页面错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5));

  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\n边界场景验证: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}
run().catch((e) => { console.error(e); process.exit(2); });
