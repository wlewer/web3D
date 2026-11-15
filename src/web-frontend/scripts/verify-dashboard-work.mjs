/**
 * 仪表盘「日常工作四块 + 通知归类」验收（真实交互）
 * 覆盖：日历增/改/删事件、待办增/勾选/删、通知分组标签、四块卡片存在。
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const OUT = 'tests/out/dashboard';
const check = [];

const b = await pw.chromium.launch({ channel: 'chrome', headless: true });
const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
  localStorage.removeItem('admin_work_calendar_v1');
  localStorage.removeItem('admin_work_todos_v1');
}, tok);
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
await p.goto('http://127.0.0.1:5173/admin', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(7000);

for (const [blk, t] of [['calendar', '日程日历'], ['todo', '待办事项'], ['models', '最近新增模型'], ['features', '最新功能']]) {
  check.push([`四块卡片存在：${t}`, await p.locator(`[data-block="${blk}"]`).first().isVisible().catch(() => false)]);
}
check.push(['最近新增模型有真实数据行', (await p.locator('div').filter({ hasText: '按创建时间倒序' }).locator('xpath=..').locator('div').count()) > 0]);

/* 常用入口：5 个、不含仪表盘自身、3+2 两行大磁贴 */
const qe = await p.evaluate(() => [...document.querySelectorAll('[data-quick-entry]')].map((e) => {
  const r = e.getBoundingClientRect();
  return { route: e.getAttribute('data-quick-entry'), label: e.textContent.trim(), y: Math.round(r.y), h: Math.round(r.height), w: Math.round(r.width) };
}));
check.push([`常用入口 5 个（实际 ${qe.length}）`, qe.length === 5]);
check.push(['常用入口不含仪表盘自身', !qe.some((x) => x.route === '/admin' || x.label === '仪表盘')]);
const sameRow = qe.every((x) => Math.abs(x.y - qe[0].y) <= 2);
const widths = qe.map((x) => x.w);
check.push([`入口 5 个并排一行、等宽、占两行高度（宽 ${Math.min(...widths)}~${Math.max(...widths)}px，高 ${qe[0] ? qe[0].h : '-'}px）`,
  qe.length === 5 && sameRow && Math.max(...widths) - Math.min(...widths) <= 2 && qe[0].h >= 70]);

/* 顶部「前中后」：前=等宽入口方块 / 中=9 指标方框 / 后=平台健康+巡检入口(靠最右, 上下) */
const fmb = await p.evaluate(() => {
  const entries = document.querySelector('[data-quick-entry]');
  const metrics = [...document.querySelectorAll('[data-metric]')];
  const status = document.querySelector('[data-group="status"]');
  const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('巡检中心'));
  const rect = (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
  const topCard = document.querySelector('.ant-layout-content').firstElementChild;
  const text = topCard ? topCard.textContent || '' : '';
  const lastMetric = metrics[metrics.length - 1];
  return {
    orderOk: !!entries && !!status && !!btn && entries.getBoundingClientRect().x < (lastMetric ? lastMetric.getBoundingClientRect().x : 0)
      && !!lastMetric && lastMetric.getBoundingClientRect().x < status.getBoundingClientRect().x,
    statusRight: !!status && !!lastMetric && status.getBoundingClientRect().left >= lastMetric.getBoundingClientRect().right - 2,
    stacked: !!status && !!btn && status.contains(btn)
      && btn.getBoundingClientRect().top > status.getBoundingClientRect().top + 10,
    boxes: metrics.length,
    metricRows: new Set(metrics.map((m) => Math.round(m.getBoundingClientRect().y))).size,
    styled: metrics.every((e) => getComputedStyle(e).borderRadius !== '0px'),
    noExtraTitles: !text.includes('常用入口') && !text.includes('黄·降级相关信息') && !text.includes('模型、待审、引擎、用户'),
    sections: (() => {
      const f = entries ? entries.parentElement.getBoundingClientRect() : null;
      const midEl = metrics[0] ? metrics[0].parentElement.parentElement.parentElement : null;
      const m = midEl ? midEl.getBoundingClientRect() : null;
      const sr = status ? status.getBoundingClientRect() : null;
      if (!f || !m || !sr) return null;
      const row1 = metrics.slice(0, 5);
      const contentW = row1.length ? Math.round(row1[row1.length - 1].getBoundingClientRect().right - row1[0].getBoundingClientRect().left) : 0;
      return {
        f: Math.round(f.width), m: Math.round(m.width), s: Math.round(sr.width),
        gapFM: Math.round(m.left - f.right), gapMS: Math.round(sr.left - m.right),
        midContentW: contentW,
      };
    })(),
  };
});
check.push(['前中后顺序（入口方块 → 指标 → 右侧健康/操作）', fmb.orderOk]);
check.push(['平台健康在最右列（指标右侧）', fmb.statusRight]);
check.push(['健康信息与巡检按钮上下排列', fmb.stacked]);
check.push(['没有任何多余标题提示', fmb.noExtraTitles]);
check.push([`三段宽度均衡 4:4:2（${fmb.sections ? `${fmb.sections.f}/${fmb.sections.m}/${fmb.sections.s}` : '-'}）`,
  !!fmb.sections && Math.abs(fmb.sections.f - fmb.sections.m) <= 6
  && fmb.sections.s > 0 && fmb.sections.s <= fmb.sections.f * 0.65]);
check.push([`段间无死空档（间距 ${fmb.sections ? `${fmb.sections.gapFM}/${fmb.sections.gapMS}` : '-'}px）`,
  !!fmb.sections && fmb.sections.gapFM <= 20 && fmb.sections.gapMS <= 20]);
check.push([`指标区铺满中段（内容 ${fmb.sections ? fmb.sections.midContentW : '-'} / 段宽 ${fmb.sections ? fmb.sections.m : '-'}）`,
  !!fmb.sections && Math.abs(fmb.sections.midContentW - fmb.sections.m) <= 8]);
check.push([`顶部指标方框化（${fmb.boxes} 个 / ${fmb.metricRows} 行，全部圆角边框）`, fmb.boxes === 9 && fmb.metricRows === 2 && fmb.styled]);

/* 用户要求：去掉「立即巡检」按钮，只保留「巡检中心」入口 */
const hasRunBtn = await p.getByRole('button', { name: /立即巡检/ }).count();
const hasCenter = await p.getByRole('button', { name: /巡检中心/ }).count();
check.push(['已去掉「立即巡检」按钮', hasRunBtn === 0]);
check.push(['保留「巡检中心」入口', hasCenter > 0]);

/* ===== 新版版面断言（对齐设计稿） ===== */
const radar = p.locator('[data-block="radar"]').first();
const issues = p.locator('[data-block="issues"]').first();
const actCard = p.locator('[data-block="activity"]').first();
const featureCard = p.locator('[data-block="features"]').first();
const calCard1 = p.locator('[data-block="calendar"]').first();
const todoCard = p.locator('[data-block="todo"]').first();
const modelCard = p.locator('[data-block="models"]').first();
const rb = await radar.boundingBox();
const ib = await issues.boundingBox();
const ab0 = await actCard.boundingBox();
const fb = await featureCard.boundingBox();
const calB = await calCard1.boundingBox();
const tb = await todoCard.boundingBox();
const mb = await modelCard.boundingBox();

check.push(['保留：技术雷达可见', !!rb]);
check.push(['保留：巡检异常在右、且顶边与雷达对齐', !!ib && !!rb && ib.x > rb.x && Math.abs(ib.y - rb.y) <= 6]);
check.push([`巡检异常高度 = 雷达高度（差 ${rb && ib ? Math.abs(Math.round(ib.height - rb.height)) : '-'}px）`,
  !!ib && !!rb && Math.abs(ib.height - rb.height) <= 8]);
check.push(['保留：最近活动在雷达下方', !!ab0 && !!rb && ab0.y > rb.y]);

/* 最近活动：时间与标题同一行（不再单独占一行） */
const actLine = await p.evaluate(() => {
  const row = document.querySelector('[data-activity-row]');
  if (!row) return null;
  const t = row.querySelector('[data-activity-time]');
  const b = row.querySelector('b');
  if (!t || !b) return null;
  const tr = t.getBoundingClientRect();
  const br = b.getBoundingClientRect();
  return { dy: Math.abs(Math.round(tr.top - br.top)), time: t.textContent.trim() };
});
check.push([`最近活动：时间与标题同一行（Δy=${actLine ? actLine.dy : '-'}px，时间 ${actLine ? actLine.time : '-'}）`,
  !!actLine && actLine.dy <= 4 && /^\d{2}:\d{2}$/.test(actLine.time)]);

/* 雷达：fork 数量统计 */
const forkInfo = await p.evaluate(() => {
  const els = [...document.querySelectorAll('[data-fork-count]')];
  return { n: els.length, sample: els[0] ? els[0].textContent.trim() : '' };
});
check.push([`雷达卡片显示 fork 数量（${forkInfo.n} 张卡，示例「${forkInfo.sample}」）`,
  forkInfo.n > 0 && /\d/.test(forkInfo.sample)]);

check.push(['最近活动与最新功能左右各半（同一行）',
  !!ab0 && !!fb && Math.abs(ab0.y - fb.y) <= 6 && fb.x > ab0.x
  && Math.abs((ab0.width - fb.width)) <= 8]);

check.push(['日历在巡检异常下方（右列）', !!calB && !!ib && calB.y >= ib.y + ib.height - 4]);

check.push(['底部两块：待办(左) ｜ 最近模型(右) 同一行',
  !!tb && !!mb && Math.abs(tb.y - mb.y) <= 6 && mb.x > tb.x
  && !!calB && tb.y >= calB.y + calB.height - 4]);

/* 四块用顶部色条区分（颜色互不相同） */
const accent = async (blk) => p.locator(`[data-block="${blk}"]`).first()
  .evaluate((n) => getComputedStyle(n).borderTopColor).catch(() => '');
const colors = [await accent('calendar'), await accent('todo'), await accent('models'), await accent('features')];
check.push(['四块顶部色条互不相同（可区分）', new Set(colors.filter(Boolean)).size === 4]);

/* 滚动与空档：内容区必须是滚动容器，且左右两列底边对齐 */
const layout = await p.evaluate(() => {
  const c = document.querySelector('.ant-layout-content');
  const row = document.querySelector('.ant-row');
  const left = row.children[0].firstElementChild;
  const right = row.children[1].firstElementChild;
  const lb = left.getBoundingClientRect();
  const rb2 = right.getBoundingClientRect();
  return {
    cch: c.clientHeight, csh: c.scrollHeight, max: c.scrollHeight - c.clientHeight,
    gap: Math.round(rb2.bottom - lb.bottom),
  };
});
check.push([`内容区可滚动（可滚 ${layout.max}px，不再卡死）`, layout.max > 50]);
check.push([`左右两列底边对齐（空档 ${layout.gap}px）`, Math.abs(layout.gap) <= 4]);

/* ---------- 日历：新增 ---------- */
const cal = p.locator('[data-block="calendar"]').first();
// 设计稿里没有「新增」按钮：点日期格即新增
await cal.locator('[data-date]').nth(8).click();
const modal = p.locator('.ant-modal').filter({ hasText: '添加事件' }).first();
await modal.waitFor({ state: 'visible', timeout: 10000 });
await modal.getByPlaceholder('请输入活动标题').fill('月度总结会');
await modal.getByRole('button', { name: /添\s*加/ }).click();
await p.waitForTimeout(800);
check.push(['日历：新增事件后格子里出现标题', await cal.getByText('月度总结会').first().isVisible().catch(() => false)]);
await p.screenshot({ path: `${OUT}/E4-calendar-added.png` });

/* ---------- 日历：编辑 ---------- */
await cal.getByText('月度总结会').first().click();
const edit = p.locator('.ant-modal').filter({ hasText: '编辑事件' }).first();
await edit.waitFor({ state: 'visible', timeout: 10000 });
await edit.getByPlaceholder('请输入活动标题').fill('月度总结会（改）');
await edit.getByRole('button', { name: /更\s*新/ }).click();
await p.waitForTimeout(800);
check.push(['日历：编辑后标题已更新', await cal.getByText('月度总结会（改）').first().isVisible().catch(() => false)]);

/* ---------- 日历：删除 ---------- */
await cal.getByText('月度总结会（改）').first().click();
await edit.waitFor({ state: 'visible', timeout: 10000 });
await edit.getByRole('button', { name: /删\s*除/ }).click();
await p.waitForTimeout(800);
check.push(['日历：删除后事件消失', (await cal.getByText('月度总结会（改）').count()) === 0]);

/* ---------- 待办：新增 / 勾选 / 删除 ---------- */
const todo = p.locator('[data-block="todo"]').first();
await todo.getByPlaceholder('＋ 添加待办，回车保存').fill('检查上传向导回归');
await todo.getByPlaceholder('＋ 添加待办，回车保存').press('Enter');
await p.waitForTimeout(600);
check.push(['待办：新增成功', await todo.getByText('检查上传向导回归').isVisible().catch(() => false)]);
check.push(['待办：默认「重要」标签', await todo.locator('.ant-tag').filter({ hasText: '重要' }).first().isVisible().catch(() => false)]);
await todo.locator('.ant-checkbox-input').first().check();
await p.waitForTimeout(400);
check.push(['待办：勾选后完成态（删除线）', await todo.locator('div[style*="line-through"]').first().isVisible().catch(() => false)]);
await todo.locator('button:has(.anticon-delete)').first().click();
await p.waitForTimeout(500);
check.push(['待办：删除成功', (await todo.getByText('检查上传向导回归').count()) === 0]);
await p.screenshot({ path: `${OUT}/E5-work-cards.png` });

/* ---------- 通知归类 ---------- */
await p.locator('header button, .ant-layout-header button').filter({ has: p.locator('.anticon-bell') }).first().click().catch(async () => {
  await p.locator('button:has(.anticon-bell)').first().click();
});
await p.waitForTimeout(1200);
const pop = p.locator('.ant-popover').filter({ hasText: '通知' }).last();
const hasUrgent = (await pop.getByText('紧急', { exact: true }).count()) > 0;
const hasImportant = (await pop.getByText('重要', { exact: true }).count()) > 0;
const hasInfo = (await pop.getByText('提示', { exact: true }).count()) > 0;
check.push(['通知：出现分类标签（紧急/重要/提示 至少两类）', [hasUrgent, hasImportant, hasInfo].filter(Boolean).length >= 2]);
await p.screenshot({ path: `${OUT}/E6-notify-groups.png` });

console.log('\n===== 仪表盘日常工作 CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ errs: errs.slice(0, 3), tags: { hasUrgent, hasImportant, hasInfo } }));
await b.close();
