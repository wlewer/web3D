/**
 * 3D 空间编辑 · 验收探针（有头真机：真实 GPU / 真实 DPR）
 * 断言：壳结构、底模加载、选中→坐标回读、3D⇄2D、折叠、设置、旧入口不受影响
 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push('[pageerror] ' + e.message));
p.on('console', (m) => { if (m.type() === 'error') errs.push('[err] ' + m.text().slice(0, 120)); });
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(800);
const q = p.locator('text=快速登录').first();
if (await q.count()) { await q.click(); await p.waitForTimeout(1400); }

await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
let st = null;
for (let i = 0; i < 12; i++) {
  await p.waitForTimeout(2500);
  st = await p.evaluate(() => window.__spViewer?.current?.getStats?.() || null);
  if (st && st.loaded) break;
}
ok('底模流式加载完成', !!st?.loaded, JSON.stringify(st));

const shell = await p.evaluate(() => ({
  root: !!document.querySelector('.sp-root'),
  leftPanel: !!document.querySelector('.sp-panel--l'),
  rightPanel: !!document.querySelector('.sp-panel--r'),
  dock: document.querySelectorAll('.sp-tool').length,
  libCards: document.querySelectorAll('.sp-card').length,
  legacyCoordBar: (() => { const e = document.querySelector('.sp-viewport .sc-transform-panel'); return e ? getComputedStyle(e).display : 'absent'; })(),
  noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
}));
ok('五区壳结构齐备', shell.root && shell.leftPanel && shell.rightPanel && shell.dock >= 4, JSON.stringify(shell));
// ★ 校正断言：坐标条是"选中对象后"才挂载的，未选中时查不到 ≠ 没隐藏。
//   必须在选中之后再看 display，否则就是探针自己误报（本轮踩过）。
ok('无横向溢出', shell.noOverflow);

// 选中实例 → 坐标回读
await p.locator('.sp-pane-tree .sp-row', { hasText: '彩虹蝴蝶' }).first().click();
await p.waitForTimeout(800);
const coord = await p.evaluate(() => {
  const v = Array.from(document.querySelectorAll('.sp-coord__row .sp-cell input')).slice(0, 3).map((i) => i.value);
  const gz = !!document.querySelector('.sp-viewport .sc-stage canvas');
  return { v, gz };
});
ok('选中实例 → 位置三值回读', coord.v.length === 3 && coord.v.some((x) => Math.abs(Number(x)) > 0.001), coord.v.join(','));
const legacyBar = await p.evaluate(() => {
  const e = document.querySelector('.sp-viewport .sc-transform-panel');
  return e ? getComputedStyle(e).display : 'absent';
});
ok('旧版底部坐标条已隐藏（避免双入口）', legacyBar === 'none' || legacyBar === 'absent', legacyBar);
await p.screenshot({ path: 'tests/out/spatial/10-3d.png' });

// 2D
await p.locator('.sp-switch button', { hasText: '2D' }).click();
await p.waitForTimeout(900);
ok('2D 安全框出现', await p.evaluate(() => !!document.querySelector('.sp-safe__box')));
await p.screenshot({ path: 'tests/out/spatial/11-2d.png' });
await p.locator('.sp-switch button', { hasText: '3D' }).click();
await p.waitForTimeout(700);

// 折叠
const x0 = await p.evaluate(() => document.querySelector('.sp-panel--l').getBoundingClientRect().left);
await p.locator('.sp-panel--l .sp-mini').first().click();
await p.waitForTimeout(400);
const x1 = await p.evaluate(() => document.querySelector('.sp-panel--l').getBoundingClientRect().left);
ok('左栏可收起', x1 < x0 - 200, `${x0} → ${x1}`);
await p.evaluate(() => document.querySelectorAll('.sp-handle')[0].click());
await p.waitForTimeout(400);

// 设置
await p.locator('.sp-tbtn', { hasText: '设置' }).click();
await p.waitForTimeout(400);
ok('设置弹窗可用', await p.evaluate(() => !!document.querySelector('.sp-modal')));
await p.screenshot({ path: 'tests/out/spatial/12-settings.png' });
await p.locator('.sp-ibtn[aria-label="关闭"]').click();

// 旧入口不受影响
await p.goto('http://localhost:5173/admin/scene-composer', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(6000);
const oldOk = await p.evaluate(() => ({
  stage: !!document.querySelector('.sc-stage'),
  canvases: document.querySelectorAll('canvas').length,
  hasSpRoot: !!document.querySelector('.sp-root'),
}));
ok('旧入口仍正常（且不混入新壳）', oldOk.stage && oldOk.canvases >= 1 && !oldOk.hasSpRoot, JSON.stringify(oldOk));

console.log('ERRORS:', errs.filter((e) => !/DevTools|vite/.test(e)).slice(0, 4).join(' | ') || 'none');
await b.close();
