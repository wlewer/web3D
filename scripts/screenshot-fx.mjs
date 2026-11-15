import { chromium } from 'playwright';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5173/annotation-editor', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
await page.locator('button:has-text("进入编辑")').first().click();
await page.waitForTimeout(800);
// 添加一个标注（pick 流程）
await page.locator('button[title*="新增标注"]').first().click();
await page.waitForTimeout(500);
const frames = page.frames();
const vf = frames.find(f => f.url().includes('supersplat-viewer26')) || frames[1];
await vf.evaluate(() => {
  const c = document.querySelector('#application-canvas');
  if (c) { const r = c.getBoundingClientRect(); c.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left+r.width/2, clientY: r.top+r.height/2, pointerId: 1, bubbles: true, cancelable: true, composed: true })); }
});
await page.waitForTimeout(1500);
// 切到背景 Tab
await page.locator('.ann-v2-panel-tab:has-text("背景")').click();
await page.waitForTimeout(500);
// 选渐变
await page.locator('.ann-v2-mode-btn:has-text("渐变")').click();
await page.waitForTimeout(500);
await page.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/ann-editor-bg-gradient.png', fullPage: false });
console.log('📸 背景渐变截图已保存');
// 切到装饰
await page.locator('.ann-v2-panel-tab:has-text("装饰")').click();
await page.waitForTimeout(500);
// 开启粒子
await page.locator('.ann-v2-toggle:has-text("粒子")').click();
await page.waitForTimeout(800);
await page.screenshot({ path: 'd:/HBuilderProjects/web3D/artifacts/ann-editor-fx-particles.png', fullPage: false });
console.log('📸 装饰粒子截图已保存');
await browser.close();