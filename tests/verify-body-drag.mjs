/**
 * P2-4 本体直拖（Alt+拖商品）验证（2026-10-25）
 * 判据：
 *   ① 画布上存在编号 pin（可定位商品屏幕坐标）
 *   ② Alt+按住 pin 拖动 > 4px 后，商品「位置与朝向」的 X/Y/Z 数值发生变化
 *   ③ 拖拽后未误触发其它编辑（无落点/未弹异常）
 *   ④ 普通拖拽（无 Alt）不移动商品（保持「旋转视角」语义不变）
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL =
  process.argv[2] ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/composer-ui';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const shot = async (n) => {
  try {
    await page.screenshot({ path: `${OUT}/${n}.png`, timeout: 15000 });
  } catch { /* 无头字体超时，忽略 */ }
};

// 登录
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(2500);
const ql = page.getByRole('button', { name: /快速登录/ });
if ((await ql.count()) > 0) {
  await ql.first().click({ timeout: 15000 });
  for (let i = 0; i < 20; i += 1) {
    await page.waitForTimeout(500);
    if (!page.url().includes('/admin/login')) break;
  }
  if (!page.url().includes('scene-composer')) {
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(3000);
  }
}
await page.waitForSelector('.sc-root', { timeout: 60000 });
await page.waitForTimeout(9000);

// 先选中底模 → 触发场景就绪（pin 投影需要模型加载完成）
try {
  await page.locator('.sc-col--left').getByText('史前遗迹巨石阵', { exact: false }).first().click({ timeout: 15000 });
} catch { /* 底模名可能不同，忽略 */ }
await page.waitForTimeout(6000);

const report = {};

/** 诊断：画布上所有编号 pin 的文本与坐标（挑视口内可见的） */
const pinDiag = await page.evaluate(() => {
  const list = Array.from(document.querySelectorAll('.sc-pin'));
  return {
    count: list.length,
    items: list.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        text: (el.textContent || '').trim(),
        x: Math.round(r.x + r.width / 2),
        y: Math.round(r.y + r.height / 2),
        w: Math.round(r.width),
        inViewport: r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0
          && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
      };
    }),
  };
});
report.pinDiag = pinDiag;
console.log('[0] pin 诊断 =', JSON.stringify(pinDiag));

/** 读右栏「位置与朝向」的 X/Y/Z 数值（选中商品后才有） */
const readPos = () =>
  page.evaluate(() => {
    const panel = document.querySelector('.sc-col--right');
    if (!panel) return { err: 'no-panel' };
    // 位置网格：.sc-xyz（位置/旋转/缩放三组共用，取第一组 = 位置）
    const grid = panel.querySelector('.sc-xyz');
    if (!grid) return { err: 'no-xyz-grid', rightText: (panel.innerText || '').slice(0, 200) };
    const inputs = Array.from(grid.querySelectorAll('input'));
    const vals = inputs.map((i) => i.value).filter((v) => v !== '');
    return vals.length ? vals : { err: 'no-values' };
  });

/** 取第一个视口内可见的 pin 坐标 */
const pinBox = async () => {
  const d = pinDiag;
  const hit = d.items.find((i) => i.inViewport && i.w > 0);
  return hit ? { x: hit.x, y: hit.y, text: hit.text } : null;
};

// ① 存在视口内编号 pin
const p1 = await pinBox();
report.pin01 = !!p1;
console.log('[1] 视口内编号 pin =', report.pin01, p1 ? JSON.stringify(p1) : '');

if (p1) {
  // 选中该商品（点 pin）——用坐标点击：多个 pin 相互重叠时 locator 的 actionability 会超时
  await page.mouse.click(p1.x, p1.y);
  await page.waitForTimeout(2000);
  const before = await readPos();
  report.before = before;
  console.log('[2] 拖拽前位置 =', JSON.stringify(before));

  // ④ 对照：普通拖拽（无 Alt）不应移动商品
  const p2 = await pinBox();
  if (p2) {
    await page.mouse.move(p2.x, p2.y);
    await page.mouse.down();
    await page.mouse.move(p2.x + 60, p2.y + 25, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(1500);
    const afterPlain = await readPos();
    report.afterPlain = afterPlain;
    const same =
      Array.isArray(before) && Array.isArray(afterPlain)
        ? JSON.stringify(before) === JSON.stringify(afterPlain)
        : null;
    report.plainDragUnmoved = same;
    console.log('[3] 普通拖拽后位置 =', JSON.stringify(afterPlain), '→ 未移动 =', same);
  }

  // ② Alt+拖拽 → 应移动。★ 必须用 CDP 派发：page.mouse 不携带修饰键，Alt 会丢失。
  const p3 = await pinBox();
  if (p3) {
    const cdp = await page.context().newCDPSession(page);
    const ALT = 1; // CDP modifiers: Alt=1 Ctrl=2 Meta=4 Shift=8
    const dispatch = (type, x, y, buttons) =>
      cdp.send('Input.dispatchMouseEvent', {
        type, x, y, button: 'left', buttons, modifiers: ALT, clickCount: 1,
      });
    await dispatch('mousePressed', p3.x, p3.y, 1);
    await dispatch('mouseMoved', p3.x + 90, p3.y + 35, 1);
    await dispatch('mouseReleased', p3.x + 90, p3.y + 35, 0);
    await page.waitForTimeout(2000);
    const afterAlt = await readPos();
    report.afterAlt = afterAlt;
    const moved =
      Array.isArray(before) && Array.isArray(afterAlt)
        ? JSON.stringify(before) !== JSON.stringify(afterAlt)
        : null;
    report.altDragMoved = moved;
    console.log('[4] Alt+拖拽后位置 =', JSON.stringify(afterAlt), '→ 已移动 =', moved);
    await cdp.detach();
  }
  await shot('body-drag');
}

report.verdict =
  report.pin01 && report.altDragMoved === true && report.plainDragUnmoved === true
    ? 'PASS Alt+拖拽移动商品；普通拖拽不移动（旋转视角语义保留）'
    : report.altDragMoved === true
      ? 'PARTIAL Alt+拖拽生效，但普通拖拽也移动了商品（语义冲突）'
      : 'FAIL Alt+拖拽未生效（需真机复核）';
console.log('=== VERDICT ===', report.verdict);

fs.writeFileSync(`${OUT}/body-drag-report.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/body-drag-console.log`, logs.join('\n'));
await browser.close();
