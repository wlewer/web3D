/** 微探针：点空白 / Esc 是否清空面板选中并让只读条消失（定位「cleared 后条仍在」） */
import { chromium } from 'playwright';
import fs from 'node:fs';
const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-overlay';
fs.mkdirSync(OUT, { recursive: true });
const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) { await page.waitForTimeout(500); if (!page.url().includes('/admin/login')) break; }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) { await page.waitForTimeout(1000); if (logs.some((l) => l.includes('真高斯渐现完成'))) break; }
await page.waitForTimeout(5000);

const state = () => page.evaluate(() => {
  const el = document.querySelector('[aria-label="世界坐标（只读）"]');
  const g = window.__scGizmo;
  return {
    strip: el ? el.querySelector('.sc-transform-panel__glabel')?.textContent : null,
    selectedId: g?.selectedId ?? null,
    panelAttached: !!g?.panelTc?.object,
    instAttached: !!g?.tc?.object,
  };
});
const row = page.locator('.sc-objitem__main', { hasText: '海报 7' }).first();
await row.click({ timeout: 5000 }).catch(() => {});
await page.waitForTimeout(600);
console.log('AFTER-LIST ', JSON.stringify(await state()));

const box = await page.locator('canvas').first().boundingBox();
const px = box.x + box.width / 2 - 320;
const py = box.y + box.height / 2 + 260;
await page.evaluate(() => {
  window.__clickLog = [];
  window.addEventListener('click', (e) => window.__clickLog.push({ where: 'window-capture', target: e.target.tagName }), true);
  window.addEventListener('click', (e) => window.__clickLog.push({ where: 'window-bubble', target: e.target.tagName, stopped: e._st }));
  const vp = document.querySelector('.sc-stage__viewport');
  vp.addEventListener('click', () => window.__clickLog.push({ where: 'viewport-bubble' }));
  // 抓「谁把事件掐了」：在 viewport 的捕获阶段记录一次，bubble 阶段记录一次
  vp.addEventListener('click', () => window.__clickLog.push({ where: 'viewport-capture' }), true);
});
console.log('POINT', JSON.stringify({ px, py, hit: await page.evaluate(([x, y]) => {
  const e = document.elementFromPoint(x, y);
  return e ? `${e.tagName}.${e.className}` : null;
}, [px, py]) }));
await page.mouse.click(px, py);
await page.waitForTimeout(600);
console.log('CLICKS', JSON.stringify(await page.evaluate(() => window.__clickLog)));
console.log('AFTER-BLANK', JSON.stringify(await state()));

// 点面板本体 → 应选中并出现只读条；再点空白 → 应取消选中并消失
const panelPoint = await page.evaluate(() => {
  const g = window.__scGizmo;
  const cam = g.cam();
  const obj = g.getPanelObject('pnl-mvnzuult-002loy');
  if (!cam || !obj) return null;
  const V3 = cam.position.constructor;
  const p = obj.getWorldPosition(new V3()).project(cam);
  const r = document.querySelector('canvas').getBoundingClientRect();
  return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
});
console.log('PANEL-POINT', JSON.stringify(panelPoint));
if (panelPoint) {
  await page.mouse.click(panelPoint.x, panelPoint.y);
  await page.waitForTimeout(600);
  console.log('AFTER-BODY', JSON.stringify(await state()));
}
await page.mouse.click(px, py);
await page.waitForTimeout(600);
console.log('AFTER-BLANK2', JSON.stringify(await state()));

await page.keyboard.press('Escape');
await page.waitForTimeout(600);
console.log('AFTER-ESC  ', JSON.stringify(await state()));
await browser.close();
