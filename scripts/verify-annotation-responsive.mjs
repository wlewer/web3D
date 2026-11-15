import { chromium } from 'playwright';
const URL = 'http://localhost:5173/annotation-editor';

async function run() {
  const browser = await chromium.launch();
  const results = [];
  const check = (name, cond) => { results.push({ name, ok: !!cond }); console.log(`  ${cond ? '✅' : '❌'} ${name}`); };

  const viewports = [
    { w: 1440, h: 900, tag: '桌面' },
    { w: 1024, h: 768, tag: '平板横屏' },
    { w: 900, h: 700, tag: '中等' },
    { w: 768, h: 900, tag: '平板竖屏' },
    { w: 480, h: 800, tag: '手机' },
    { w: 360, h: 640, tag: '小屏手机' },
  ];

  for (const v of viewports) {
    const page = await browser.newPage({ viewport: { width: v.w, height: v.h } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(URL, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);

    const canvas = await page.locator('.ann-v2-canvas').boundingBox().catch(() => null);
    const panel = await page.locator('.ann-v2-panel').boundingBox().catch(() => null);
    const hasEditor = await page.locator('.ann-editor-v2').count();

    const canvasUsable = canvas && canvas.width >= 100 && canvas.height >= 200;
    const panelVisible = panel && panel.width > 0;
    const noError = errors.length === 0;

    // 手机宽度下画布必须有可用宽度（覆盖层面板不挤压画布）
    let canvasOk = canvasUsable;
    if (v.w <= 768) {
      // 覆盖层模式下画布应占据整宽
      canvasOk = canvasUsable && canvas.width > 300;
    }

    check(`[${v.tag} ${v.w}x${v.h}] 编辑器渲染 (canvas=${Math.round(canvas?.width||0)}x${Math.round(canvas?.height||0)}, panel=${Math.round(panel?.width||0)})`, hasEditor > 0 && canvasOk && panelVisible && noError);
    if (errors.length) console.log('    ERRORS:', errors.slice(0,3));
    await page.close();
  }

  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\n响应式验证: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
}
run().catch((e) => { console.error(e); process.exit(2); });
