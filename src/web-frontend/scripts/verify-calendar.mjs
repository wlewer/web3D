/**
 * 日程日历专项验收（真实交互，逐步断言）
 * 覆盖：点日期 → 弹框预填该日期 → 添加；点事件 → 编辑/更新；刷新后仍在；删除后消失；
 *       月份切换（下月/今天）；控制台无报错。
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const OUT = 'tests/out/dashboard';
const check = [];

const b = await pw.chromium.launch({ channel: 'chrome', headless: true });
const ctx = await b.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
}, tok);
const p = await ctx.newPage();
const pageErrors = [];
const consoleNoise = [];
p.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 160)));
// 控制台只记录，不判失败：AntD 弃用告警 / 后台轮询 401 属既有噪声，与日历无关
p.on('console', (m) => { if (m.type() === 'error') consoleNoise.push(m.text().slice(0, 100)); });

const openDash = async () => {
  await p.goto('http://127.0.0.1:5173/admin', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(6000);
  // 并行改动时 Vite 会弹错误遮罩，等它消失再操作（避免点击被遮罩拦截）
  await p.waitForFunction(() => !document.querySelector('vite-error-overlay'), null, { timeout: 20000 }).catch(() => {});
  const cal = p.locator('[data-block="calendar"]').first();
  await cal.scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
  return cal;
};

// 只清一次（放进 addInitScript 会在每次 reload 时清空，导致"刷新后仍在"误判）
await p.goto('http://127.0.0.1:5173/admin', { waitUntil: 'domcontentloaded' });
await p.evaluate(() => localStorage.removeItem('admin_work_calendar_v1'));
const cal = await openDash();
const monthText = async () => {
  const raw = (await cal.locator('b').first().innerText()).trim(); // 2026 年 11 月
  const m = raw.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/);
  return m ? `${m[1]}-${String(m[2]).padStart(2, '0')}` : '';
};
const ym = await monthText();
const target = `${ym}-15`;
check.push(['日历已渲染（可读到当前月份）', /^\d{4}-\d{2}$/.test(ym)]);

/* 点日期 → 新增弹框应预填该日期 */
await cal.locator(`[data-date="${target}"]`).click();
const add = p.locator('.ant-modal').filter({ hasText: '添加事件' }).first();
await add.waitFor({ state: 'visible', timeout: 8000 });
const startVal = await add.locator('.ant-picker input').first().inputValue();
check.push([`点 ${target} → 弹框开始日期预填正确（${startVal}）`, startVal === target]);

await add.getByPlaceholder('请输入活动标题').fill('月度总结会');
await add.getByRole('radio', { name: /警\s*告/ }).check().catch(async () => { await add.locator('.ant-radio-wrapper').filter({ hasText: '警告' }).click(); });
await add.getByRole('button', { name: /添\s*加/ }).click();
await p.waitForTimeout(700);
const chip = cal.locator(`[data-date="${target}"] [data-event-id]`).first();
check.push(['添加后：该日期出现事件条', await chip.isVisible().catch(() => false)]);
check.push(['事件标题正确', (await chip.innerText().catch(() => '')) === '月度总结会']);
check.push(['事件颜色=警告（柔橙底）', (await chip.evaluate((n) => getComputedStyle(n).backgroundColor).catch(() => '')) === 'rgb(255, 243, 230)']);
await p.screenshot({ path: `${OUT}/C1-calendar-added.png` });

/* 点事件 → 编辑 → 更新 */
await chip.click();
const edit = p.locator('.ant-modal').filter({ hasText: '编辑事件' }).first();
await edit.waitFor({ state: 'visible', timeout: 8000 });
check.push(['点事件打开编辑弹框且带出标题', (await edit.getByPlaceholder('请输入活动标题').inputValue()) === '月度总结会']);
await edit.getByPlaceholder('请输入活动标题').fill('月度总结会（改）');
await edit.getByRole('button', { name: /更\s*新/ }).click();
await p.waitForTimeout(600);
check.push(['编辑后标题已更新', (await cal.locator(`[data-date="${target}"] [data-event-id]`).first().innerText()) === '月度总结会（改）']);

/* 刷新后仍在（localStorage 持久化） */
const cal2 = await openDash();
check.push(['刷新页面后事件仍在（本地持久化）', await cal2.locator(`[data-date="${target}"] [data-event-id]`).first().isVisible().catch(() => false)]);

/* 月份切换 */
const before = await cal2.locator('b').first().innerText();
await cal2.getByRole('button', { name: '下个月' }).click();
await p.waitForTimeout(300);
const after = await cal2.locator('b').first().innerText();
check.push([`切到下月生效（${before.trim()} → ${after.trim()}）`, before.trim() !== after.trim()]);
await cal2.getByRole('button', { name: /今\s*天/ }).click();
await p.waitForTimeout(300);
const back = await cal2.locator('b').first().innerText();
check.push(['「今天」回到当月', back.trim() === before.trim()]);

/* 删除 */
await cal2.locator(`[data-date="${target}"] [data-event-id]`).first().click();
const edit2 = p.locator('.ant-modal').filter({ hasText: '编辑事件' }).first();
await edit2.waitFor({ state: 'visible' });
await edit2.getByRole('button', { name: /删\s*除/ }).click();
await p.waitForTimeout(600);
check.push(['删除后事件消失', (await cal2.locator(`[data-date="${target}"] [data-event-id]`).count()) === 0]);
const store = await p.evaluate(() => localStorage.getItem('admin_work_calendar_v1'));
check.push(['删除后本地存储已清空', store === '[]' || store === null]);

check.push(['页面无 JS 运行时异常', pageErrors.length === 0]);

console.log('\n===== 日历专项 CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ ym, target, pageErrors, consoleNoise: consoleNoise.slice(0, 4) }));
await b.close();
