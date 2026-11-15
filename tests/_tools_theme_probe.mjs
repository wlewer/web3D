/** 工具切换作用于选中模型 + 白色主题对比度 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs=[]; p.on('pageerror',e=>errs.push(e.message));
const ok = (n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1000);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
for (let i=0;i<15;i++){ await p.waitForTimeout(2000); const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }
await p.waitForTimeout(1200);

// ① 选中实例后切换工具
await p.locator('.sp-pane-stack .sp-row').nth(1).click();  // 彩虹蝴蝶
await p.waitForTimeout(700);
await p.locator('.sp-tool[aria-label="旋转 (E)"]').click();
await p.waitForTimeout(400);
const d1 = await p.evaluate(() => window.__spDebug);
ok('选中模型 → 切旋转工具生效（mode=rotate）', d1.mode === 'rotate', `mode=${d1.mode} sel=${d1.selectedId}`);
await p.locator('.sp-tool[aria-label="缩放 (R)"]').click();
await p.waitForTimeout(400);
ok('再切缩放工具生效（mode=scale）', (await p.evaluate(() => window.__spDebug)).mode === 'scale');
await p.locator('.sp-tool[aria-label="移动 (W)"]').click();
await p.waitForTimeout(400);
ok('切回移动工具生效（mode=translate）', (await p.evaluate(() => window.__spDebug)).mode === 'translate');
ok('切换过程无异常', errs.length === 0, errs.slice(0,2).join(' | ') || 'clean');

// ② 白色主题对比度：采样关键文字的计算色
await p.evaluate(() => localStorage.setItem('sp-theme', 'light'));
await p.reload({ waitUntil: 'domcontentloaded' });
for (let i=0;i<15;i++){ await p.waitForTimeout(2000); const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }
await p.waitForTimeout(1500);
const colors = await p.evaluate(() => {
  const pick = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).color : null; };
  return {
    rowName: pick('.sp-row__name'),
    secTitle: pick('.sp-sec__hd'),
    code: pick('.sp-tl__code'),
    hint: pick('.sp-tl__hint'),
    dockTip: pick('.sp-tool'),
    body: getComputedStyle(document.querySelector('.sp-root')).backgroundColor,
  };
});
const lum = (c) => { const m = c.match(/\d+/g); if (!m) return null; const [r,g,b] = m.map(Number); return 0.2126*r + 0.7152*g + 0.0722*b; };
const dark = (c) => lum(c) !== null && lum(c) < 140;
ok('白主题：清单名深色字', dark(colors.rowName), `${colors.rowName} / bg ${colors.body}`);
ok('白主题：分区标题深色字', dark(colors.secTitle), colors.secTitle);
ok('白主题：时间码深色字', dark(colors.code), colors.code);
ok('白主题：提示字可读（非纯白）', dark(colors.hint), colors.hint);
await p.screenshot({ path: 'tests/out/spatial/F1-light-full.png' });
const left = await p.locator('.sp-panel--l').boundingBox();
if (left) await p.screenshot({ path: 'tests/out/spatial/F2-light-left.png', clip: left });
const rt = await p.locator('.sp-panel--r').boundingBox();
if (rt) await p.screenshot({ path: 'tests/out/spatial/F3-light-right.png', clip: rt });
await p.evaluate(() => localStorage.setItem('sp-theme', 'dark'));
await b.close();
