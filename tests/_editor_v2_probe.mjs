/** 第十二轮验收：底模解锁 / 刻度 / 点位拖动与更新 / 俯瞰与巡航工具 / 工具栏居中 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1000);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 15; i++) { await p.waitForTimeout(2000); const s = await p.evaluate(() => window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }
await p.waitForTimeout(1500);
const dbg = () => p.evaluate(() => window.__spDebug);

// ① 时间刻度 + 真实位置
const ticks = await p.locator('.sp-tl__tick').count();
const labels = await p.locator('.sp-tl__tick').evaluateAll((els) => els.map((e) => e.textContent.trim()));
ok('时间轴有真实刻度', ticks >= 3, `ticks=${ticks} ${labels.slice(0,4).join(',')}`);
const lefts = await p.locator('.sp-tl__kf').evaluateAll((els) => els.map((e) => parseFloat(e.style.left)));
const equal = lefts.every((v, i) => Math.abs(v - (i / (lefts.length - 1)) * 100) < 0.01);
ok('航点位于真实弧长位置（不再等分）', !equal, lefts.map((v) => v.toFixed(1)).join(','));

// ② 底模解锁 → 坐标可编辑 → 锁回
await p.locator('.sp-row--base').click();
await p.waitForTimeout(700);
ok('点底模 → 右栏切到底模信息', (await p.locator('.sp-panel--r').innerText()).includes('底模信息'));
const lockBtn = p.locator('.sp-lockbtn');
ok('左栏底模有锁定开关', (await lockBtn.count()) === 1, await lockBtn.innerText().catch(() => ''));
await lockBtn.click();
await p.waitForTimeout(600);
const d1 = await dbg();
ok('解锁 → roomLocked=false（画布可挂 Gizmo）', d1.roomLocked === false, JSON.stringify({ locked: d1.roomLocked }));
const coordHdr = await p.locator('.sp-sec', { hasText: '空间坐标' }).first().innerText();
ok('空间坐标头显示「空间底模」', coordHdr.includes('空间底模'), coordHdr.split('\n')[0]);
const disabled = await p.locator('.sp-coord input').first().isDisabled();
ok('解锁后位置可编辑', disabled === false);
// 用坐标改一下再改回（不改用户数据的净效果）
const inp = p.locator('.sp-coord input').first();
const before = await inp.inputValue();
await inp.click(); await inp.fill('1.000'); await inp.press('Enter'); await p.waitForTimeout(500);
const d2 = await dbg();
const moved = String(d2.roomPos?.[0]) === '1';
await inp.click(); await inp.fill(before); await inp.press('Enter'); await p.waitForTimeout(500);
const d3 = await dbg();
ok('底模位置可写回并可还原', moved && String(d3.roomPos?.[0]) === String(Number(before)), `${before} → 1 → ${d3.roomPos?.[0]}`);
// 锁回
await p.locator('.sp-panel--r .sp-btn').filter({ hasText: '锁回基准' }).click().catch(() => lockBtn.click());
await p.waitForTimeout(500);
ok('可锁回世界基准', (await dbg()).roomLocked === true);

// ③ 拖动点位改顺序
const kfs = p.locator('.sp-tl__kf');
const name0 = (await kfs.nth(2).getAttribute('title')).replace(/（.*/, '');
const box2 = await kfs.nth(2).boundingBox();
const box4 = await kfs.nth(4).boundingBox();
await p.mouse.move(box2.x + 9, box2.y + 9);
await p.mouse.down();
await p.mouse.move(box4.x + 9, box4.y + 9, { steps: 8 });
await p.mouse.up();
await p.waitForTimeout(900);
const name2 = (await p.locator('.sp-tl__kf').nth(4).getAttribute('title')).replace(/（.*/, '');
ok('拖动点位 → 顺序改变', name0.replace(/^\d+\.\s/, '') === name2.replace(/^\d+\.\s/, ''), `${name0} ⇒ 第5位 ${name2}`);
// 拖回原位（自还原，只验证行为不留下数据变更）
const back = await p.locator('.sp-tl__kf').nth(4).boundingBox();
const back2 = await p.locator('.sp-tl__kf').nth(2).boundingBox();
await p.mouse.move(back.x + 9, back.y + 9);
await p.mouse.down();
await p.mouse.move(back2.x + 9, back2.y + 9, { steps: 8 });
await p.mouse.up();
await p.waitForTimeout(900);
const restored = (await p.locator('.sp-tl__kf').nth(2).getAttribute('title')).replace(/（.*/, '');
ok('拖回后顺序复原（自还原）', restored === name0, restored);

// ④ 更新机位：选一个点，把镜头挪一点再写回
await p.locator('.sp-tl__kf').nth(3).click();
await p.waitForTimeout(900);
await p.locator('.sp-tl__btn[aria-label="更新机位"]').click();
await p.waitForTimeout(700);
const toast = await p.locator('.ant-message').innerText().catch(() => '');
ok('更新机位有成功反馈', /已更新航点/.test(toast), toast.replace(/\n/g, ' ').slice(0, 40));

// ⑤ 俯瞰 & 巡航工具 & 工具栏居中
const topBtn = p.locator('.sp-tool[aria-label*="俯瞰"]');
ok('工具栏有俯瞰按钮', (await topBtn.count()) === 1);
await topBtn.click(); await p.waitForTimeout(1200);
ok('俯瞰 → 按下态', (await topBtn.getAttribute('aria-pressed')) === 'true');
await topBtn.click(); await p.waitForTimeout(1500);
const cruiseBtn = p.locator('.sp-tool[aria-label*="巡航编辑"]');
ok('工具栏有巡航编辑按钮', (await cruiseBtn.count()) === 1);
await cruiseBtn.click(); await p.waitForTimeout(600);
ok('巡航编辑 → 按下态', (await cruiseBtn.getAttribute('aria-pressed')) === 'true');
await cruiseBtn.click(); await p.waitForTimeout(400);
// 居中：dock 中心 ≈ 左右面板之间中线
const geo = await p.evaluate(() => {
  const d = document.querySelector('.sp-dock').getBoundingClientRect();
  const l = document.querySelector('.sp-panel--l').getBoundingClientRect();
  const r = document.querySelector('.sp-panel--r').getBoundingClientRect();
  return { dockC: d.left + d.width / 2, canvasC: (l.right + r.left) / 2 };
});
ok('工具胶囊在可视画布居中（±6px）', Math.abs(geo.dockC - geo.canvasC) < 6, `dock=${geo.dockC.toFixed(1)} canvas=${geo.canvasC.toFixed(1)}`);

ok('无页面异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
await b.close();
