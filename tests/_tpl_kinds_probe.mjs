/** 模板库分型验收：四类各自表单 + 预览 + 列表长相 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--window-size=1560,980'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 920 } });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(900);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1500); }
await p.goto('http://localhost:5173/admin/dashboard-templates', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2500);

ok('页头改版（标题 + 规范说明）', await p.locator('.tpl-lib-page__title').count() > 0 && await p.locator('.tpl-lib-page__sub').count() > 0);
ok('页签有图标与计数徽标', await p.locator('.tpl-lib-page .ant-tabs-tab .tpl-tab-count').count() >= 1,
  String(await p.locator('.tpl-lib-page .ant-tabs-tab').allInnerTexts()));
await p.screenshot({ path: 'tests/out/spatial/A0-screen-tab.png' });

// 海报：版式 + 主视觉 + 按钮
await p.locator('.ant-tabs-tab', { hasText: '海报' }).click();
await p.waitForTimeout(1200);
ok('海报列表有自己的卡片网格', await p.locator('.tpl-packs[data-kind="poster"] .tpl-card').count() > 0);
await p.locator('button', { hasText: '新增海报模板' }).click();
await p.waitForTimeout(700);
const posterForm = await p.locator('.tpl-drawer').innerText();
ok('海报表单：版式/主视觉/按钮文案', /版式/.test(posterForm) && /主视觉/.test(posterForm) && /行动按钮文案/.test(posterForm));
await p.screenshot({ path: 'tests/out/spatial/A1-poster.png' });
await p.locator('.ant-drawer').getByRole('button', { name: /取\s*消/ }).click();
await p.waitForTimeout(400);

// 视频：类型 + 播放策略
await p.locator('.ant-tabs-tab', { hasText: '视频' }).click();
await p.waitForTimeout(1000);
await p.locator('button', { hasText: '新增视频模板' }).click();
await p.waitForTimeout(700);
const videoForm = await p.locator('.tpl-drawer').innerText();
ok('视频表单：类型/播放策略/循环', /视频类型/.test(videoForm) && /播放策略/.test(videoForm) && /循环/.test(videoForm));
await p.screenshot({ path: 'tests/out/spatial/A2-video.png' });
await p.locator('.ant-drawer').getByRole('button', { name: /取\s*消/ }).click();
await p.waitForTimeout(400);

// 展签：变体 + 参数行 + 槽位 + 真实牌面预览
await p.locator('.ant-tabs-tab', { hasText: '展签' }).click();
await p.waitForTimeout(1000);
await p.locator('button', { hasText: '新增展签模板' }).click();
await p.waitForTimeout(900);
const signForm = await p.locator('.tpl-drawer').innerText();
ok('展签表单：变体/参数行/槽位', /牌面变体/.test(signForm) && /参数行/.test(signForm) && /数据槽位/.test(signForm));
ok('展签预览是真实牌面 canvas', await p.locator('.tpl-drawer__preview canvas').count() > 0);
await p.screenshot({ path: 'tests/out/spatial/A3-sign.png' });
await p.locator('.ant-drawer').getByRole('button', { name: /取\s*消/ }).click();
await p.waitForTimeout(300);

ok('无页面异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
await b.close();
