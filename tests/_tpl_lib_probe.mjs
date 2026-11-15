/**
 * 模板库联调：后台四页签维护 → 编辑器组件库动态调用
 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);
const NAME = `UI联调海报-${Date.now().toString().slice(-5)}`;
const URL = 'http://localhost:8000/app/dashboard-templates/001%20%E6%9C%8D%E5%8A%A1%E5%A4%A7%E6%95%B0%E6%8D%AE%E5%8F%AF%E8%A7%86%E5%8C%96%E7%9B%91%E7%AE%A1%E5%B9%B3%E5%8F%B0/001%20%E6%9C%8D%E5%8A%A1%E5%A4%A7%E6%95%B0%E6%8D%AE%E5%8F%AF%E8%A7%86%E5%8C%96%E7%9B%91%E7%AE%A1%E5%B9%B3%E5%8F%B0.png';

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(900);
const q = p.locator('text=快速登录').first();
if (await q.count()) { await q.click(); await p.waitForTimeout(1500); }

/* ---------- 后台：四页签 ---------- */
await p.goto('http://localhost:5173/admin/dashboard-templates', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3000);
const tabs = await p.evaluate(() => Array.from(document.querySelectorAll('.ant-tabs-tab')).map((t) => t.textContent?.trim()));
ok('后台模板库有四个页签', tabs.length === 4 && tabs.some((t) => t?.includes('大屏')), tabs.join(' | '));

await p.locator('.ant-tabs-tab', { hasText: '海报' }).click();
await p.waitForTimeout(1500);
const before = await p.locator('.ant-tabs-tabpane-active .ant-card').count();
ok('海报页签列出模板包', before >= 3, `cards=${before}`);

await p.locator('button', { hasText: '新增海报模板' }).click();
await p.waitForTimeout(600);
const drawer = p.locator('.ant-drawer-content');
await drawer.locator('input').first().fill(NAME);
await drawer.locator('input[placeholder*="https://"]').first().fill(URL);
await p.locator('.ant-drawer').getByRole('button', { name: /保\s*存/ }).click();
await p.waitForTimeout(1800);
const after = await p.locator('.ant-tabs-tabpane-active .ant-card').count();
ok('新增后列表 +1 且名称出现', after === before + 1 && (await p.locator('.ant-tabs-tabpane-active .ant-card', { hasText: NAME }).count()) === 1, `${before} → ${after}`);
await p.screenshot({ path: 'tests/out/spatial/40-admin-tabs.png' });

/* ---------- 编辑器：组件库动态拉取 ---------- */
await p.goto('http://localhost:5173/admin/spatial-composer', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 8; i++) { await p.waitForTimeout(2000); const s = await p.evaluate(() => window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }
await p.locator('.sp-tab', { hasText: '海报' }).click();
await p.waitForTimeout(1200);
const libNames = await p.evaluate(() => Array.from(document.querySelectorAll('.sp-card__t')).map((e) => e.textContent));
ok('编辑器组件库出现后台新增的模板', libNames.includes(NAME), `${libNames.length} 个：${libNames.slice(0, 5).join(' / ')}…`);
ok('组件库标注了来源', (await p.locator('.sp-lib__src').innerText()).includes('后台'), await p.locator('.sp-lib__src').innerText());

/* ---------- 落位 → 资源自动带入 ---------- */
await p.locator('.sp-card', { hasText: NAME }).first().click();
await p.waitForTimeout(400);
await p.mouse.click(760, 470);
await p.waitForTimeout(1600);
const urlInPanel = await p.evaluate(() => {
  const sec = Array.from(document.querySelectorAll('.sp-prop')).find((s) => s.textContent?.includes('海报图片'));
  return sec?.querySelector('input')?.value ?? '';
});
ok('落位后面板资源地址 = 后台配置的地址', urlInPanel === URL, urlInPanel.slice(0, 60));
await p.screenshot({ path: 'tests/out/spatial/41-editor-from-lib.png' });

/* ---------- 清理：删掉联调用的模板包 ---------- */
await p.goto('http://localhost:5173/admin/dashboard-templates', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2500);
await p.locator('.ant-tabs-tab', { hasText: '海报' }).click();
await p.waitForTimeout(1200);
const card = p.locator('.ant-tabs-tabpane-active .ant-card', { hasText: NAME }).first();
if (await card.count()) {
  await card.locator('.anticon-delete').click();
  await p.waitForTimeout(400);
  await p.locator('.ant-popconfirm button', { hasText: '删' }).first().click();
  await p.waitForTimeout(1200);
}
ok('清理联调数据', (await p.locator('.ant-tabs-tabpane-active .ant-card', { hasText: NAME }).count()) === 0);

console.log('ERRORS:', errs.slice(0, 3).join(' | ') || 'none');
await b.close();
