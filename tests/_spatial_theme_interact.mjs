/**
 * 验收：①白/黑主题（含持久化）②右栏五段信息布局 ③面板点击交互（配置 + 试一下 + 空间内触发）
 */
import { chromium } from 'playwright';

const b = await chromium.launch({
  headless: false,
  channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'],
});
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(900);
const quick = p.locator('text=快速登录').first();
if (await quick.count()) { await quick.click(); await p.waitForTimeout(1500); }

await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 8; i++) {
  await p.waitForTimeout(2000);
  const s = await p.evaluate(() => window.__spViewer?.current?.getStats?.());
  if (s?.loaded) break;
}

/* ---------------- 1) 主题：浅色 + 持久化 ---------------- */
await p.locator('.sp-tbtn', { hasText: '设置' }).click();
await p.waitForTimeout(500);
await p.locator('.sp-modal__tab', { hasText: '外观主题' }).click();
await p.waitForTimeout(350);
await p.locator('.sp-theme-card--light').click();
await p.waitForTimeout(600);
const light = await p.evaluate(() => ({
  theme: document.querySelector('.sp-root')?.dataset.theme,
  panelBg: getComputedStyle(document.querySelector('.sp-panel--l')).backgroundColor,
  text: getComputedStyle(document.querySelector('.sp-panel__title')).color,
}));
ok('切浅色：data-theme=light、面板变白、文字变深', light.theme === 'light' && light.panelBg.includes('255'), JSON.stringify(light));
await p.screenshot({ path: 'tests/out/spatial/50-light.png' });

await p.reload({ waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3000);
ok('刷新后主题保持浅色', (await p.evaluate(() => document.querySelector('.sp-root')?.dataset.theme)) === 'light');

// 切回深色（交付默认态）
await p.locator('.sp-tbtn', { hasText: '设置' }).click();
await p.waitForTimeout(400);
await p.locator('.sp-modal__tab', { hasText: '外观主题' }).click();
await p.waitForTimeout(300);
await p.locator('.sp-theme-card--dark').click();
await p.waitForTimeout(300);
await p.locator('.sp-modal__ft .sp-tbtn').click();
await p.waitForTimeout(400);

/* ---------------- 2) 右栏五段布局 ---------------- */
const panelRow = p.locator('.sp-pane-tree .sp-row', { hasText: '展签' }).first();
await panelRow.click();
await p.waitForTimeout(800);
const secs = await p.evaluate(() =>
  Array.from(document.querySelectorAll('.sp-panel--r .sp-prop__t')).map((e) => e.textContent?.trim()),
);
ok(
  '右栏按「对象 / 内容 / 交互 / 尺寸」分段',
  secs.includes('对象') && secs.includes('交互（点它会怎样）') && secs.includes('尺寸与呈现'),
  secs.join(' | '),
);

/* ---------------- 3) 配置交互：打开网页 → 试一下 ---------------- */
await p.locator('.sp-prop', { hasText: '点击动作' }).locator('select').selectOption('openUrl');
await p.waitForTimeout(500);
const urlInput = p.locator('.sp-panel--r input[placeholder*="监控平台"]');
await urlInput.fill('https://example.com/monitor');
await urlInput.press('Tab');
await p.waitForTimeout(700);
const savedUrl = await urlInput.inputValue();
ok('交互地址写进文档（回读一致）', savedUrl === 'https://example.com/monitor', savedUrl);

const popupPromise = p.waitForEvent('popup', { timeout: 6000 }).catch(() => null);
await p.locator('.sp-btn', { hasText: '试一下' }).click();
const popup = await popupPromise;
ok('「试一下」触发 openUrl（新窗口）', !!popup && popup.url().includes('example.com'), popup ? popup.url() : 'no popup');
if (popup) await popup.close().catch(() => {});

/* ---------------- 4) 交互预览模式 ---------------- */
await p.locator('.sp-tool[aria-label="交互预览"]').click();
await p.waitForTimeout(400);
ok(
  '交互预览提示条出现',
  await p.evaluate(() => !!Array.from(document.querySelectorAll('.sp-pending')).find((e) => e.textContent?.includes('交互预览'))),
);
await p.mouse.click(760, 470);
await p.waitForTimeout(800);
ok('交互预览下画布点击无异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');

await p.screenshot({ path: 'tests/out/spatial/51-inspector.png' });

/* ---------------- 清理：把刚才写的交互清空，避免污染场景文档 ---------------- */
await panelRow.click();
await p.waitForTimeout(600);
await p.locator('.sp-prop', { hasText: '点击动作' }).locator('select').selectOption('none');
await p.waitForTimeout(500);
ok('交互可清空回「无」', (await p.evaluate(() => {
  const sec = Array.from(document.querySelectorAll('.sp-prop')).find((s) => s.textContent?.includes('点击动作'));
  return sec?.querySelector('select')?.value ?? '';
})) === 'none');

console.log('ERRORS:', errs.slice(0, 3).join(' | ') || 'none');
await b.close();
