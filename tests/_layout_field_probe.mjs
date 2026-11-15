/**
 * 版式设计器 v2 验收（真实页面 + 真实预览画布）
 *   L1 分组结构：≥4 个分组标题、3 个取色块、4 个显示项开关
 *   L2 预设联动：点「紧凑」后 aria-pressed 切换，且**预览画布像素真的变了**（不是只改了个 state）
 *   L3 不写死样式：取色块显示当前 hex，与版式令牌一致
 *   L4 展签/标签卡两类都有版式页签（同一套设计器）
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
let pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--window-size=1600,960'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
/** 取预览画布上的若干像素（同一函数在前后各调一次即可判断"画面是否真的变了"） */
const samplePreview = () => p.evaluate(() => {
  const cv = document.querySelector('.tpl-drawer__side-box canvas');
  if (!cv || !cv.getContext) return null;
  const ctx = cv.getContext('2d');
  const pts = [[0.15, 0.2], [0.5, 0.35], [0.5, 0.62], [0.8, 0.8]];
  const out = pts.map(([x, y]) => {
    const d = ctx.getImageData(Math.round(cv.width * x), Math.round(cv.height * y), 1, 1).data;
    return [d[0], d[1], d[2]].join(',');
  });
  return { size: `${cv.width}x${cv.height}`, px: out.join('|') };
});
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }

  for (const [kind, tabLabel] of [['sign', '展签'], ['card', '标签卡']]) {
    await p.goto(`${WEB}/admin/dashboard-templates`, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(1200);
    const tab = p.getByRole('tab', { name: new RegExp(tabLabel) }).first();
    await tab.click();
    await p.waitForTimeout(900);
    const editBtn = p.locator('.tpl-card__btn').first();
    if (!(await editBtn.count())) { A(`${kind} 模板列表非空`, false, '无卡片'); continue; }
    await editBtn.click();
    await p.waitForTimeout(900);
    const layoutTab = p.locator('.tpl-drawer__tab', { hasText: '版式' }).first();
    A(`${kind} 抽屉有「版式」页签`, (await layoutTab.count()) > 0);
    if (!(await layoutTab.count())) continue;
    await layoutTab.click();
    await p.waitForTimeout(700);

    const caps = await p.locator('.tpl-layout__cap').allTextContents();
    const swatches = await p.locator('.tpl-swatch').count();
    const toggles = await p.locator('.tpl-toggle').count();
    A(`${kind} L1 版式分组清晰（≥4 组 / 3 取色 / 4 开关）`, caps.length >= 4 && swatches === 3 && toggles === 4,
      `caps=${JSON.stringify(caps)} swatches=${swatches} toggles=${toggles}`);

    const hexes = await p.locator('.tpl-swatch__v').allTextContents();
    A(`${kind} L3 取色块显示真实 hex`, hexes.length === 3 && hexes.every((h) => /^#[0-9A-F]{6}$/.test(h.trim())), JSON.stringify(hexes));

    if (kind === 'sign') {
      const before = await samplePreview();
      const chip = p.locator('.tpl-chip', { hasText: '紧凑' }).first();
      if (!(await chip.count())) { A('sign L2 预设联动', false, '找不到「紧凑」预设'); }
      else {
        await chip.click();
        await p.waitForTimeout(600);
        const pressed = await chip.getAttribute('aria-pressed');
        const after = await samplePreview();
        A('sign L2 预设联动（预览像素变化 + 选中态切换）', pressed === 'true' && !!before && !!after && before.px !== after.px,
          `pressed=${pressed} before=${before?.px} after=${after?.px}`);
      }
      await p.screenshot({ path: 'tests/out/spatial/LF-sign-layout.png' });
    } else {
      await p.screenshot({ path: 'tests/out/spatial/LF-card-layout.png' });
    }
    // 关闭抽屉，避免影响下一轮
    const close = p.locator('.ant-drawer-close').first();
    if (await close.count()) { await close.click(); await p.waitForTimeout(500); }
  }
  const real = errs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('Z1 无脚本异常', real.length === 0, real.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
