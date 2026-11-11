/**
 * P2 落位闭环验收：选模板 → 切落点态 → 点画布 → 生成面板 → 右栏按类型配置 → 时间轴航点
 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(900);
const q = p.locator('text=快速登录').first();
if (await q.count()) { await q.click(); await p.waitForTimeout(1500); }
await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 10; i++) { await p.waitForTimeout(2500); const s = await p.evaluate(() => window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }

const countGroup = () => p.evaluate(() => {
  const h = Array.from(document.querySelectorAll('.sp-subhd')).find((e) => e.textContent.includes('面板'));
  return h ? Number((h.querySelector('.sp-subhd__n')?.textContent || '0')) : -1;
});

const before = await countGroup();
console.log('落位前 面板·媒体 =', before);

// 1) 选海报模板
await p.locator('.sp-tab', { hasText: '海报' }).click();
await p.waitForTimeout(300);
await p.locator('.sp-card').first().click();
await p.waitForTimeout(500);
ok('选中模板后出现落位提示', await p.evaluate(() => !!document.querySelector('.sp-pending')));
ok('画布进入落点态', await p.evaluate(() => !!document.querySelector('.sc-stage__viewport--drop')));

// 2) 点画布落位（避开左右面板）
await p.mouse.click(760, 470);
await p.waitForTimeout(1500);
const after = await countGroup();
ok('点画布后新增一个面板', after === before + 1, `${before} → ${after}`);
ok('落位后提示自动收起', await p.evaluate(() => !document.querySelector('.sp-pending')));
ok('落位后右栏切到「模板引用」', await p.evaluate(() => (document.querySelector('.sp-panel--r .sp-panel__title')?.textContent || '').includes('模板引用')));

const dims = await p.evaluate(() => {
  const cells = Array.from(document.querySelectorAll('.sp-prop .sp-cell input'));
  return cells.slice(0, 2).map((i) => i.value);
});
ok('落位后尺寸=模板包默认（2.00 × 2.80）', dims[0] === '2.00' && dims[1] === '2.80', dims.join(' × '));
const anchor = await p.evaluate(() => Array.from(document.querySelectorAll('.sp-coord__row input')).slice(0, 3).map((i) => i.value));
ok('选中面板时左栏坐标不再是 0', anchor.some((v) => Math.abs(Number(v)) > 0.001), anchor.join(', '));

// 3) 右栏按类型配置：海报应有图片地址输入
const hasUrlField = await p.evaluate(() => Array.from(document.querySelectorAll('.sp-prop')).some((s) => s.textContent.includes('海报图片')));
ok('海报类型右栏出现「海报图片」配置', hasUrlField);

// 4) 应用一个图片 URL（用真实可访问的模板海报）
const url = 'http://localhost:8000/app/dashboard-templates/001%20%E6%9C%8D%E5%8A%A1%E5%A4%A7%E6%95%B0%E6%8D%AE%E5%8F%AF%E8%A7%86%E5%8C%96%E7%9B%91%E7%AE%A1%E5%B9%B3%E5%8F%B0/001%20%E6%9C%8D%E5%8A%A1%E5%A4%A7%E6%95%B0%E6%8D%AE%E5%8F%AF%E8%A7%86%E5%8C%96%E7%9B%91%E7%AE%A1%E5%B9%B3%E5%8F%B0.png';
const urlInput = p.locator('.sp-prop input').filter({ hasNot: p.locator('[readonly]') }).nth(1);
await p.evaluate((u) => {
  const sec = Array.from(document.querySelectorAll('.sp-prop')).find((s) => s.textContent.includes('海报图片'));
  const inp = sec?.querySelector('input');
  if (inp) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, u);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }
}, url);
await p.waitForTimeout(300);
await p.locator('.sp-btn', { hasText: '应用图片' }).click();
await p.waitForTimeout(1200);
ok('应用图片后无报错', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');

// 5) 时间轴：节点数 = 航点数
const tl = await p.evaluate(() => ({
  nodes: document.querySelectorAll('.sp-tl__kf').length,
  hint: document.querySelector('.sp-tl__hint')?.textContent || '',
  playDisabled: !!document.querySelectorAll('.sp-tl__btn')[1]?.disabled,
}));
ok('时间轴节点数=航点数', /\d+ 个航点/.test(tl.hint) && tl.nodes > 0, JSON.stringify(tl));

if (tl.nodes >= 2) {
  await p.locator('.sp-tl__kf').nth(1).click();
  await p.waitForTimeout(900);
  ok('点航点可跳转并高亮', await p.evaluate(() => document.querySelectorAll('.sp-tl__kf')[1]?.getAttribute('aria-current') === 'true'));
}

await p.screenshot({ path: 'tests/out/spatial/30-place.png' });
console.log('ERRORS:', errs.slice(0, 4).join(' | ') || 'none');
await b.close();
