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

  // 监听保存请求
  let saveReq = null;
  page.on('request', (r) => {
    const u = r.url();
    if (u.includes('/api/v1/models/') && r.method() === 'PUT') {
      saveReq = { url: u, body: r.postData() };
    }
  });

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  // 注入 token 以验证保存请求路径（真实登录由后端鉴权，此处仅验证请求构造正确）
  await page.evaluate(() => localStorage.setItem('token', 'test-token-verify'));
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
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
  await page.locator('button[title*="新增标注"], button[title*="New Pin"]').first().click();
  await page.waitForTimeout(400);
  await pickInIframe();
  for (let t = 0; t < 8; t++) { await page.waitForTimeout(350); await layersTab.click().catch(()=>{}); if ((await page.locator('.ann-v2-layer-item').count()) >= 1) break; }

  // 点击保存按钮
  await page.locator('button:has-text("保存"), button:has-text("Save")').first().click();
  await page.waitForTimeout(1500);

  check('保存触发 PUT /api/v1/models 请求', !!saveReq);
  if (saveReq) {
    let payloadOk = false;
    try { const p = JSON.parse(saveReq.body); payloadOk = !!p.metadata_json && Array.isArray(p.metadata_json.annotations) && p.metadata_json.annotations.length === 1; }
    catch {}
    check('保存负载含 metadata_json.annotations 数组', payloadOk);
  }
  // 带有效 token 时发送请求并显示保存成功/过期提示（不崩溃）
  const banner = await page.locator('.ann-v2-save-banner, .ann-v2-banner').first().textContent().catch(() => '');
  check('保存后显示状态横幅', (banner || '').length > 0);

  check('保存流程无控制台错误', errors.length === 0);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 5));

  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\n保存 API 验证: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}
run().catch((e) => { console.error(e); process.exit(2); });
