/**
 * 左栏「图标栏 + 右侧带边框弹框」探针
 *   · 每个菜单按钮（空间/标注/坐标/组件）点击都在右侧弹出带边框/圆角/阴影的弹框
 *   · 一次只开一个；再点同一个 = 收起；Esc 关闭
 *   · 弹框位置紧贴图标栏右侧；画布不被挤压（浮层）
 */
import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '583d145a-e61b-4f02-84ef-09a9bdcc2e49';
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1500); }
  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 50; i++) {
    await p.waitForTimeout(1500);
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break;
  }
  await p.waitForTimeout(2000);
  const flyShown = () => p.evaluate(() => {
    const f = document.querySelector('.sp-flyout');
    return !!f && !f.hasAttribute('hidden') && getComputedStyle(f).display !== 'none';
  });

  const rail = await p.evaluate(() => {
    const r = document.querySelector('.sp-rail');
    const btns = [...(r?.querySelectorAll('.sp-rail__btn') ?? [])].map((el) => (el.querySelector('.sp-rail__lb')?.textContent || el.getAttribute('title') || '').trim());
    return { exists: !!r, labels: btns, rect: r?.getBoundingClientRect().toJSON() ?? null };
  });
  assert('左侧图标栏常驻（空间/标注/组件，设置与坐标已移除）',
    rail.exists && ['空间', '标注', '组件'].every((s) => rail.labels.includes(s)) && !rail.labels.includes('坐标') && !rail.labels.includes('设置'),
    JSON.stringify(rail.labels));

  const fly = await p.evaluate(() => {
    const f = document.querySelector('.sp-flyout');
    const r = document.querySelector('.sp-rail')?.getBoundingClientRect();
    const fr = f?.getBoundingClientRect();
    const cs = f ? getComputedStyle(f) : null;
    return {
      exists: !!f, rect: fr?.toJSON() ?? null,
      gap: r && fr ? Math.round(fr.left - r.right) : null,
      border: cs?.borderTopWidth, radius: cs?.borderTopLeftRadius, shadow: cs?.boxShadow !== 'none',
      title: f?.querySelector('.sp-flyout__t')?.textContent ?? '',
      hasModels: !!f?.querySelector('#sp-sec-tree'),
      hasRefs: !!f?.querySelector('#sp-sec-refs'),
      vpWidth: document.querySelector('.sp-viewport')?.getBoundingClientRect().width,
    };
  });
  assert('默认弹出「空间与模型」弹框', fly.exists && fly.title === '空间与模型' && fly.hasModels, JSON.stringify({ title: fly.title }));
  assert('弹框紧贴图标栏右侧（gap≈8-12px）', fly.gap !== null && fly.gap >= 4 && fly.gap <= 16, `gap=${fly.gap}`);
  assert('弹框有边框/圆角/阴影（"边框弹出"效果）', parseFloat(fly.border) >= 0.5 && parseFloat(fly.radius) >= 10 && fly.shadow, `${fly.border}/${fly.radius}/${fly.shadow}`);
  assert('画布不被挤压（弹框是浮层）', fly.vpWidth >= 1400, `vp=${fly.vpWidth}`);
  const coords0 = await p.evaluate(() => {
    const c = document.querySelector('.sp-flyout__coords');
    return c ? { visible: getComputedStyle(c).display !== 'none', hasPos: !!c.querySelector('input[readonly]') || c.textContent?.includes('位置') } : null;
  });
  assert('弹框底部常驻「空间坐标」（模型/底模/标注都跟手）', !!coords0 && coords0.visible && coords0.hasPos, JSON.stringify(coords0));
  await p.screenshot({ path: 'tests/out/spatial/F1-flyout-models.png' });

  const switchTo = async (label, expectTitle, expectSel) => {
    await p.locator('.sp-rail__btn', { hasText: label }).click();
    await p.waitForTimeout(400);
    const r = await p.evaluate((sel) => {
      const f = document.querySelector('.sp-flyout');
      return { title: f?.querySelector('.sp-flyout__t')?.textContent ?? '', has: !!f?.querySelector(sel) };
    }, expectSel);
    assert(`点「${label}」→ 弹框「${expectTitle}」`, r.title === expectTitle && r.has, JSON.stringify(r));
  };
  await switchTo('标注', '标注与面板', '#sp-sec-refs');
  await p.screenshot({ path: 'tests/out/spatial/F2-flyout-refs.png' });
  await switchTo('组件', '组件库', '#sp-sec-lib');
  await p.screenshot({ path: 'tests/out/spatial/F3-flyout-lib.png' });

  // 再点同一个 = 收起
  await p.locator('.sp-rail__btn', { hasText: '组件' }).click();
  await p.waitForTimeout(300);
  const closed = await flyShown();
  assert('再点同一个按钮 → 弹框收起', closed === false, `shown=${closed}`);

  // 重新打开 → Esc 关闭
  await p.locator('.sp-rail__btn', { hasText: '空间' }).click();
  await p.waitForTimeout(300);
  const reopened = await flyShown();
  await p.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await p.waitForTimeout(400);
  const afterEsc = await flyShown();
  assert('重新打开后 Esc 可关闭弹框', reopened === true && afterEsc === false, `open=${reopened} afterEsc=${afterEsc}`);

  // 收起图标栏 → 小手柄；点手柄恢复
  await p.locator('.sp-rail__btn[title="收起图标栏"]').click();
  await p.waitForTimeout(300);
  const collapsed = await p.evaluate(() => { const f = document.querySelector('.sp-flyout'); return { rail: !!document.querySelector('.sp-rail'), handle: !!document.querySelector('.sp-rail-handle'), fly: !!f && !f.hasAttribute('hidden') && getComputedStyle(f).display !== 'none' }; });
  await p.locator('.sp-rail-handle').click();
  await p.waitForTimeout(300);
  const restored = await p.evaluate(() => !!document.querySelector('.sp-rail'));
  assert('收起图标栏后弹框关闭、出现小把手；点把手可恢复', collapsed.rail === false && collapsed.handle === true && collapsed.fly === false && restored === true, JSON.stringify(collapsed));

  // 全面展开时图标栏/弹框退场
  await p.getByRole('button', { name: /全面展开/ }).click();
  await p.waitForTimeout(300);
  const imm = await p.evaluate(() => { const f = document.querySelector('.sp-flyout'); return { rail: !!document.querySelector('.sp-rail'), fly: !!f && !f.hasAttribute('hidden') && getComputedStyle(f).display !== 'none' }; });
  await p.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await p.waitForTimeout(300);
  assert('全面展开时图标栏/弹框退场，Esc 恢复', imm.rail === false && imm.fly === false, JSON.stringify(imm));

  // 只开一个：任意时刻最多一个弹框
  await p.locator('.sp-rail__btn', { hasText: '空间' }).click();
  await p.waitForTimeout(200);
  await p.locator('.sp-rail__btn', { hasText: '标注' }).click();
  await p.waitForTimeout(300);
  const one = await p.evaluate(() => {
    const list = [...document.querySelectorAll('.sp-flyout')];
    const shown = list.filter((f) => !f.hasAttribute('hidden') && getComputedStyle(f).display !== 'none');
    return { total: list.length, shown: shown.length, title: shown[0]?.querySelector('.sp-flyout__t')?.textContent ?? '' };
  });
  assert('一次只开一个弹框（且切到「标注与面板」）', one.total === 1 && one.shown === 1 && one.title === '标注与面板', JSON.stringify(one));
} finally {
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}
