/**
 * 撤销 → 画布同步探针（2026-10-29）
 * 目标：面板位置提交一次（右栏 位置 X +0.1）→ Ctrl+Z 撤销 → 核对
 *       doc 里的锚点回来了 **且画布上的面板网格也回来了**（二者不一致＝撤销只改数据不改画面）。
 * 结束态必须回到起始值，否则自动保存会把偏移留在库里。
 */
import { chromium } from 'playwright';
const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const ID = 'pnl-mvnzuult-002loy';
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
await page.waitForTimeout(4000);

const read = () => page.evaluate((pid) => {
  const g = window.__scGizmo;
  const p = (g.doc().panels ?? []).find((x) => x.id === pid);
  const o = g.getPanelObject(pid);
  const cam = g.cam();
  return {
    docAnchor: p?.anchor ?? null,
    objWorld: o && cam ? o.getWorldPosition(new (cam.position.constructor)()).toArray().map((v) => +v.toFixed(4)) : null,
  };
}, ID);

await page.locator('.sc-objitem__main', { hasText: '海报 7' }).first().click({ timeout: 8000 });
await page.waitForTimeout(800);
console.log('START ', JSON.stringify(await read()));

const start = (await read()).docAnchor;
const x = page.locator('.sc-col--right').getByLabel('位置 X').first();
await x.click({ clickCount: 3 });
await x.press('Control+a');
await x.fill(String(+(start[0] + 0.1).toFixed(4)));
await x.press('Enter');
await page.waitForTimeout(1200);
console.log('EDITED', JSON.stringify(await read()));

await page.locator('canvas').first().click({ position: { x: 20, y: 20 } }).catch(() => {});
await page.waitForTimeout(400);
await page.keyboard.press('Control+z');
await page.waitForTimeout(1500);
console.log('UNDO  ', JSON.stringify(await read()));

const after = (await read()).docAnchor;
if (after && Math.abs(after[0] - start[0]) > 0.005) {
  console.log('!! 撤销未回到原值，需人工还原', JSON.stringify({ start, after }));
} else {
  console.log('OK 数据已回到原值');
}
await browser.close();
