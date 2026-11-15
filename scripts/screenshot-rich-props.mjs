import { chromium } from 'playwright';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5173/annotation-editor', { waitUntil: 'networkidle' });
await page.waitForTimeout(2000);
await page.locator('button:has-text("进入编辑")').first().click();
await page.waitForTimeout(600);
// 选测距工具 → 创建 → 进入属性面板
await page.locator('.ann-v2-tool-btn[title*="测量"]').click();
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
// 完整截图：测距标注的属性面板含数字/标准/内容/图片/装饰
await page.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/ann-editor-rich-final.png', fullPage: false });
console.log('📸 富属性面板截图已保存');
// 切换到形状工具创建
await page.locator('.ann-v2-tool-btn[title*="形状"]').click();
await page.waitForTimeout(200);
await page.locator('button[title*="新增标注"]').first().click();
await page.waitForTimeout(400);
await vf.evaluate(() => {
  const c = document.querySelector('#application-canvas');
  if (c) { const r = c.getBoundingClientRect(); c.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left+r.width/2 + 30, clientY: r.top+r.height/2 + 30, pointerId: 2, bubbles: true, cancelable: true, composed: true })); }
});
await page.waitForTimeout(1200);
// 切到图层 Tab 看多类型标注
await page.locator('.ann-v2-panel-tab:has-text("图层")').click();
await page.waitForTimeout(500);
await page.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/ann-editor-multi-types.png', fullPage: false });
console.log('📸 多类型标注图层截图已保存');
await browser.close();