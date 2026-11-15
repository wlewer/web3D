import { chromium } from 'playwright';
import fs from 'fs';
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
  const layersTab = page.locator('.ann-v2-panel-tab:has-text("图层"), .ann-v2-panel-tab:has-text("Layers")').first();
  async function countLayer() { await layersTab.click().catch(()=>{}); await page.waitForTimeout(250); return await page.locator('.ann-v2-layer-item').count(); }

  // 添加 2 个标注
  for (let i = 0; i < 2; i++) {
    await page.locator('button[title*="新增标注"], button[title*="New Pin"]').first().click();
    await page.waitForTimeout(400);
    await pickInIframe();
    for (let t = 0; t < 8; t++) { await page.waitForTimeout(350); await layersTab.click().catch(()=>{}); if ((await page.locator('.ann-v2-layer-item').count()) >= i + 1) break; }
  }
  const before = await countLayer();
  check('导出前存在标注 (数:' + before + ')', before === 2);

  // 导出：拦截下载
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 5000 }).catch(() => null),
    page.locator('button:has-text("导出JSON"), button:has-text("Export")').first().click(),
  ]);
  let exportOk = false;
  if (download) {
    const path = await download.path();
    const content = fs.readFileSync(path, 'utf-8');
    try { const arr = JSON.parse(content); exportOk = Array.isArray(arr) && arr.length === 2; console.log('  [导出] 解析到 ' + arr.length + ' 个标注'); }
    catch { exportOk = false; }
  }
  check('导出 JSON 下载并解析为 ' + before + ' 个标注', exportOk);

  // 删除所有标注（逐个删除），然后导入
  while ((await countLayer()) > 0) {
    const del = page.locator('.ann-v2-layer-action-del').first();
    if (await del.count() > 0) { await del.click({ force: true }); await page.waitForTimeout(250); }
    else break;
  }
  const cleared = await countLayer();
  check('清空标注 (剩:' + cleared + ')', cleared === 0);

  // 写入导出文件到临时路径并导入
  const tmpFile = '/tmp/import-ann.json';
  if (download) {
    const p = await download.path();
    fs.copyFileSync(p, tmpFile);
  }
  const fileInput = page.locator('input[type="file"][accept=".json"]');
  await fileInput.setInputFiles(tmpFile);
  await page.waitForTimeout(600);
  const afterImport = await countLayer();
  check('导入 JSON 恢复标注 (数:' + afterImport + ')', afterImport === 2);

  check('导入/导出无控制台错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0,5));

  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\n导入/导出验证: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}
run().catch((e) => { console.error(e); process.exit(2); });
