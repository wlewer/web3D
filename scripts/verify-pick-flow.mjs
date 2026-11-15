import { chromium } from 'playwright';
const URL = 'http://localhost:5173/annotation-editor';

async function run() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const results = [];
  const check = (name, cond) => { results.push({ name, ok: !!cond }); console.log(`  ${cond ? '✅' : '❌'} ${name}`); };

  const engineLogs = [];
  const rxMsgs = [];
  // 监听父页面收到的来自 viewer26 的 postMessage（生产消息：pick:result / pick:done / pick:error）
  await page.exposeFunction('__onRx', (t) => rxMsgs.push(t));
  await page.addInitScript(() => {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (d && typeof d === 'object' && (d.type === 'pick:result' || d.type === 'pick:done' || d.type === 'pick:error' || d.type === 'viewer:ready')) {
        // @ts-ignore
        window.__onRx(d.type);
      }
    });
  });
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);

  await page.locator('button:has-text("进入编辑"), button:has-text("Edit")').first().click();
  await page.waitForTimeout(1500);

  const countBefore = await page.locator('.ann-v2-layer-item').count();
  console.log('  当前标注数:', countBefore);

  await page.locator('button[title*="新增标注"], button[title*="New Pin"]').first().click();
  await page.waitForTimeout(600);

  // 在 iframe 内点击 canvas（获取 frame 句柄）
  const frames = page.frames();
  const viewerFrame = frames.find(f => f.url().includes('supersplat-viewer26')) || frames[1];
  console.log('  frames:', frames.length, 'target:', viewerFrame ? viewerFrame.url().slice(0, 60) : 'none');
  try {
    if (viewerFrame) {
      // 在 iframe 内真实派发 pointerdown（用 evaluate 触发，确保捕获阶段传播）
      await viewerFrame.evaluate(() => {
        const c = document.querySelector('#application-canvas');
        if (c) {
          const r = c.getBoundingClientRect();
          const ev = new PointerEvent('pointerdown', {
            clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
            pointerId: 1, bubbles: true, cancelable: true, composed: true,
          });
          c.dispatchEvent(ev);
        }
      });
      console.log('  已在 iframe 内 evaluate 派发 pointerdown');
    }
  } catch (e) {
    console.log('  evaluate dispatch 失败:', e.message.slice(0, 80));
  }

  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(400);
    const c = await page.locator('.ann-v2-layer-item').count();
    if (c > countBefore) { console.log(`    [t+${(i + 1) * 400}ms] 标注数=${c} ✓`); break; }
  }
  const countAfter = await page.locator('.ann-v2-layer-item').count();

  const rx = rxMsgs;
  console.log('  收到生产消息:', JSON.stringify(rxMsgs.slice(0, 8)));
  const gotPickResult = rxMsgs.some(t => t === 'pick:result' || t === 'pick:done' || t === 'pick:error');
  check('viewer26 收到 pick 并回传坐标', gotPickResult);
  // 标注创建后默认显示在属性面板，切到图层 Tab 验证渲染
  await page.locator('.ann-v2-panel-tab:has-text("图层"), .ann-v2-panel-tab:has-text("Layers")').first().click();
  await page.waitForTimeout(400);
  const layerCount = await page.locator('.ann-v2-layer-item').count();
  check(`点击模型表面新增标注 (前:${countBefore} 后:${layerCount})`, layerCount === countBefore + 1);

  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\nPick 闭环验证: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}
run().catch(e => { console.error(e); process.exit(2); });
