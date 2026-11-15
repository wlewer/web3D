/**
 * 模板库 UI 规范探针（卡片满铺 + 视频帧封面 + 抽屉可拖宽 + 两列表单）
 * 真实页面 /admin/dashboard-templates，截图 = 浏览器真实像素。
 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1100);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  await p.goto('http://localhost:5173/admin/dashboard-templates', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2500);

  /** 等当前页签的卡片真正可见（antd 切页签有淡入，直接量会拿到 0 宽） */
  const waitCards = () => p.waitForFunction(() => {
    const pane = document.querySelector('.ant-tabs-tabpane-active');
    const c = pane?.querySelector('.tpl-card');
    return !!c && c.getBoundingClientRect().width > 200;
  }, null, { timeout: 15000 });

  // ── 视频页签：满铺 + 真实帧 ──
  await p.getByRole('tab', { name: /视频/ }).first().click();
  await waitCards();
  await p.waitForTimeout(600);
  const cardMetrics = await p.evaluate(() => {
    const pane = document.querySelector('.ant-tabs-tabpane-active') || document;
    const cards = [...pane.querySelectorAll('.tpl-card')];
    return cards.map((c) => {
      const cr = c.getBoundingClientRect();
      const cover = c.querySelector('.tpl-card__cover')?.getBoundingClientRect();
      const meta = c.querySelector('.tpl-card__meta')?.getBoundingClientRect();
      const name = c.querySelector('.tpl-card__name');
      return {
        w: Math.round(cr.width), h: Math.round(cr.height),
        coverFill: cover ? +(cover.height / cr.height).toFixed(3) : null,
        hasVideo: !!c.querySelector('video'),
        hasImg: !!c.querySelector('img'),
        metaInside: !!meta && meta.bottom <= cr.bottom + 1,
        nameColor: name ? getComputedStyle(name).color : null,
      };
    });
  });
  assert('视频页签有卡片', cardMetrics.length > 0, `${cardMetrics.length} 张`);
  assert('媒体满铺整卡（cover≥95%）', cardMetrics.every((c) => c.coverFill !== null && c.coverFill >= 0.95),
    cardMetrics.map((c) => c.coverFill).join(','));
  assert('统一卡片比例 16:10', cardMetrics.every((c) => Math.abs(c.w / c.h - 1.6) < 0.03),
    cardMetrics.map((c) => `${c.w}×${c.h}`).join(' '));
  assert('无封面视频用真实 <video> 帧', cardMetrics.some((c) => c.hasVideo), JSON.stringify(cardMetrics.map((c) => c.hasVideo)));
  assert('标题叠在图上（meta 在卡内）', cardMetrics.every((c) => c.metaInside));
  assert('标题为白色（在渐变底上可读）', cardMetrics.every((c) => /255, 255, 255/.test(c.nameColor || '')), cardMetrics[0]?.nameColor);
  await p.screenshot({ path: 'tests/out/spatial/T1-tpl-cards-video.png' });

  // ── 海报 / 展签 页签同样规格 ──
  for (const [tab, shot] of [['海报', 'T2-tpl-cards-poster.png'], ['展签', 'T3-tpl-cards-sign.png']]) {
    await p.getByRole('tab', { name: new RegExp(tab) }).first().click();
    await waitCards();
    await p.waitForTimeout(600);
    const m = await p.evaluate(() => [...(document.querySelector('.ant-tabs-tabpane-active') || document).querySelectorAll('.tpl-card')].map((c) => {
      const cr = c.getBoundingClientRect(); const cov = c.querySelector('.tpl-card__cover')?.getBoundingClientRect();
      return { ratio: +(cr.width / cr.height).toFixed(2), fill: cov ? +(cov.height / cr.height).toFixed(2) : null };
    }));
    assert(`${tab}页签卡片统一规格`, m.length > 0 && m.every((x) => Math.abs(x.ratio - 1.6) < 0.03 && x.fill >= 0.95), JSON.stringify(m.slice(0, 3)));
    await p.screenshot({ path: `tests/out/spatial/${shot}` });
  }

  // ── 展签抽屉：宽度可拖 + 两列表单 + 固定底栏 ──
  await p.getByRole('tab', { name: /展签/ }).first().click();
  await waitCards();
  await p.waitForTimeout(600);
  await p.locator('.ant-tabs-tabpane-active .tpl-card').first().hover();
  await p.locator('.ant-tabs-tabpane-active .tpl-card .tpl-card__acts button').first().click({ force: true });
  await p.waitForTimeout(900);
  const w0 = await p.locator('.ant-drawer-content').boundingBox();
  const formCols = await p.evaluate(() => {
    const f = document.querySelector('.tpl-form');
    return f ? getComputedStyle(f).gridTemplateColumns.split(' ').length : 0;
  });
  const previewAspect = await p.evaluate(() => {
    const el = document.querySelector('.tpl-drawer__preview');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return +(r.width / r.height).toFixed(2);
  });
  const footerVisible = await p.locator('.tpl-drawer__ft').isVisible().catch(() => false);
  assert('抽屉默认两列表单', formCols >= 2, `columns=${formCols}`);
  assert('抽屉预览 16:10（与卡片同一媒体规范）', previewAspect !== null && Math.abs(previewAspect - 1.6) < 0.04, `${previewAspect}`);
  assert('抽屉固定底栏（取消/保存不用滚到底）', footerVisible);
  await p.screenshot({ path: 'tests/out/spatial/T4-tpl-drawer.png' });

  const rz = await p.locator('.tpl-drawer__resizer').boundingBox();
  if (rz) {
    await p.mouse.move(rz.x + rz.width / 2, rz.y + rz.height / 2);
    await p.mouse.down();
    await p.mouse.move(rz.x - 180, rz.y + rz.height / 2, { steps: 12 });
    await p.mouse.up();
    await p.waitForTimeout(500);
  }
  const w1 = await p.locator('.ant-drawer-content').boundingBox();
  assert('抽屉可拖左边缘加宽', !!w0 && !!w1 && w1.width > w0.width + 100, `${Math.round(w0?.width)} → ${Math.round(w1?.width)}`);
  await p.screenshot({ path: 'tests/out/spatial/T5-tpl-drawer-wide.png' });
} finally {
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}
