import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const ok = (n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1000);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
for (let i=0;i<15;i++){ await p.waitForTimeout(2000); const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }
await p.waitForTimeout(1200);
await p.locator('.sp-pane-stack .sp-row').nth(1).click(); // 彩虹蝴蝶
await p.waitForTimeout(800);
const view = p.locator('.sp-viewport');
await p.screenshot({ path: 'tests/out/spatial/H1-gizmo-translate.png', clip: await view.boundingBox() });
await p.locator('.sp-tool[aria-label="旋转 (E)"]').click();
await p.waitForTimeout(600);
await p.screenshot({ path: 'tests/out/spatial/H2-gizmo-rotate.png', clip: await view.boundingBox() });
await p.locator('.sp-tool[aria-label="移动 (W)"]').click();
await p.waitForTimeout(400);
const camBefore = await p.evaluate(() => { const c = window.__spViewer.current.getCamera(); const oc = window.__spViewer.current.getOrbitControls(); return { pos: [+c.position.x.toFixed(1), +c.position.y.toFixed(1), +c.position.z.toFixed(1)], tgt: [+oc.target.x.toFixed(1), +oc.target.y.toFixed(1), +oc.target.z.toFixed(1)] }; });
await p.locator('.sp-tool[aria-label*="俯瞰"]').click();
// 内核相机 tween 最长 2500ms：等它走完再断言（中途采样只会看到半路）
await p.waitForTimeout(3200);
const camAfter = await p.evaluate(() => { const c = window.__spViewer.current.getCamera(); const oc = window.__spViewer.current.getOrbitControls(); return { pos: [+c.position.x.toFixed(1), +c.position.y.toFixed(1), +c.position.z.toFixed(1)], tgt: [+oc.target.x.toFixed(1), +oc.target.y.toFixed(1), +oc.target.z.toFixed(1)], pressed: document.querySelector('.sp-tool[aria-label*="俯瞰"]')?.getAttribute('aria-pressed') }; });
ok('俯瞰：相机抬到目标正上方', camAfter.pos[1] > camBefore.pos[1] + 5 && Math.abs(camAfter.pos[0]-camAfter.tgt[0]) < 2, `${JSON.stringify(camBefore)} → ${JSON.stringify(camAfter)}`);
await p.screenshot({ path: 'tests/out/spatial/H3-topview.png', clip: await view.boundingBox() });
await p.locator('.sp-tool[aria-label*="俯瞰"]').click();
await p.waitForTimeout(1800);
const back = await p.evaluate(() => document.querySelector('.sp-tool[aria-label*="俯瞰"]')?.getAttribute('aria-pressed'));
ok('再点一次退出俯瞰', back === 'false', `pressed=${back}`);
await b.close();
