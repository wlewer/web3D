/**
 * 标签卡（L 形引线）端到端探针 —— 走真实用户路径，不 seed 数据：
 *   组件库「标签卡」页签 → 选「地块标签卡」→ 点画布落位 →
 *   校验 ①卡片存在且尺寸=预设 ②参数行已写入 ③引线是 3 点 L 形折线（首段水平）
 *          ④锚点圆点可见 ⑤右栏切到「标签卡属性」
 * ★ 探针必须 pinned ?scene= 且结束时把场景原样 PUT 回去（不污染用户数据）。
 */
import { chromium } from 'playwright';
const SRC = process.env.SCENE || '8e41e270-9552-4304-899f-11aeb2f752ec';
const API = 'http://127.0.0.1:8000/api/v1';
let token = '';
const api = async (path, opts = {}) => (await (await fetch(`${API}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } })).json());
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; ok(n, v, d); };

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
let snapshot = null;
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1100);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const src = (await api(`/scenes/${SRC}`)).data;
  snapshot = {
    name: src.name, status: 'draft',
    room: src.room, instances: src.instances, cruise: src.cruise, panels: src.panels,
    coverUrl: src.coverUrl, panelCullM: src.panelCullM, data: src.data,
  };
  console.log(`baseline: cards=${(src.data?.cards ?? []).length} panels=${(src.panels ?? []).length}`);

  await p.goto(`http://localhost:5173/spatial-editor?scene=${SRC}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    await p.waitForTimeout(1500);
    const loaded = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (loaded) break;
  }
  await p.waitForTimeout(2500);

  // ① 组件库「标签卡」页签
  const tab = p.getByRole('tab', { name: /标签卡/ }).first();
  await tab.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  assert('组件库存在「标签卡」页签', await tab.count() > 0);
  await tab.click();
  // 等页签真正切换（aria-pressed=true）再选模板，避免仍停留在上一页签的列表上
  await p.waitForFunction(() => {
    const t = [...document.querySelectorAll('[role="tab"]')].find((x) => /标签卡/.test(x.textContent || ''));
    return t && t.getAttribute('aria-pressed') === 'true';
  }, null, { timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(300);
  const libCards = p.locator('.sp-lib__grid .sp-card');
  const libN = await libCards.count();
  assert('标签卡页签内有案例模板', libN >= 5, `${libN} 个`);

  // ② 选「地块标签卡」→ 点画布落位
  const plot = p.locator('.sp-lib__grid .sp-card').filter({ has: p.getByText('地块标签卡', { exact: true }) }).first();
  assert('存在「地块标签卡」模板', await plot.count() > 0);
  await plot.click();
  await p.waitForTimeout(300);
  const pend = await p.locator('.sp-pending').count();
  assert('落位提示条出现', pend > 0);

  const vp = await p.locator('.sp-viewport').boundingBox();
  let dropped = false;
  for (const [dx, dy] of [[0.58, 0.52], [0.52, 0.62], [0.66, 0.45], [0.45, 0.42]]) {
    await p.mouse.click(vp.x + vp.width * dx, vp.y + vp.height * dy);
    await p.waitForTimeout(1400);
    const n = await p.locator('.ov__node').count();
    if (n > 0 && (await p.locator('.sp-pending').count()) === 0) { dropped = true; break; }
  }
  assert('点画布后标签卡落位', dropped);

  const info = await p.evaluate(() => {
    const ov = document.querySelector('.ov');
    const or = ov?.getBoundingClientRect() ?? { x: 0, y: 0 };
    const nodes = [...document.querySelectorAll('.ov__node')].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        id: el.dataset.ovId, kind: el.dataset.kind,
        x: r.x - or.x, y: r.y - or.y, w: r.width, h: r.height,
        pageX: r.x, pageY: r.y,
        text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      };
    });
    const leads = [...document.querySelectorAll('.ov-leads path')].map((pa) => ({ d: pa.getAttribute('d'), display: pa.style.display }));
    const dots = [...document.querySelectorAll('.ov-leads circle')].filter((c) => c.style.display !== 'none')
      .map((c) => ({ cx: +c.getAttribute('cx'), cy: +c.getAttribute('cy'), r: +c.getAttribute('r') }));
    return { nodes, leads, dots, rightTitle: document.querySelector('.sp-panel--r .sp-panel__title')?.textContent || '' };
  });
  const card = info.nodes[0];
  assert('浮层卡已渲染（.ov__node）', !!card, card ? `kind=${card.kind} ${card.w}×${card.h}` : '无');
  assert('卡尺寸=模板预设 240×104', !!card && Math.abs(card.w - 240) <= 2 && Math.abs(card.h - 104) <= 2,
    card ? `${Math.round(card.w)}×${Math.round(card.h)}` : '');
  assert('参数行已写入（编号/9-2）', !!card && /编号/.test(card.text) && /9-2/.test(card.text), card?.text);
  assert('卡片在视口内且未被折叠', !!card && card.w > 100 && card.x > 0 && card.y > 0, card ? `@${Math.round(card.x)},${Math.round(card.y)}` : '');

  // 引线几何：M x1 y1 L x2 y2 L x3 y3，且首段 y 相同（水平出线）
  const lead = info.leads.find((l) => l.d && l.display !== 'none');
  const m = lead?.d?.match(/^M\s*([\d.-]+)\s+([\d.-]+)\s+L\s*([\d.-]+)\s+([\d.-]+)\s+L\s*([\d.-]+)\s+([\d.-]+)$/);
  assert('引线为 L 形三段折线', !!m, lead?.d || '无');
  assert('引线首段水平（同 y）', !!m && Math.abs(+m[2] - +m[4]) < 0.6, m ? `y1=${m[2]} y2=${m[4]}` : '');
  assert('引线有横向段 + 斜段（非退化直线）', !!m && Math.abs(+m[3] - +m[1]) > 6 && Math.abs(+m[6] - +m[4]) > 6,
    m ? `dx=${(+m[3] - +m[1]).toFixed(1)} dy=${(+m[6] - +m[4]).toFixed(1)}` : '');
  assert('引线末点落在锚点圆点', !!m && info.dots.length > 0 && Math.hypot(+m[5] - info.dots[0].cx, +m[6] - info.dots[0].cy) < 1.5,
    info.dots[0] ? `dot=(${info.dots[0].cx},${info.dots[0].cy})` : '无圆点');
  // 起点必须贴着卡片盒（最近点）：在容器坐标系里比对
  const nearX = card ? Math.max(card.x, Math.min(card.x + card.w, info.dots[0]?.cx ?? 0)) : 0;
  const nearY = card ? Math.max(card.y, Math.min(card.y + card.h, info.dots[0]?.cy ?? 0)) : 0;
  assert('引线起点贴着卡片边缘', !!m && Math.hypot(+m[1] - nearX, +m[2] - nearY) < 2,
    m ? `start=(${m[1]},${m[2]}) near=(${nearX.toFixed(0)},${nearY.toFixed(0)})` : '');
  assert('锚点圆点可见（r=3）', info.dots.length > 0 && info.dots[0].r === 3);
  assert('右栏切到「标签卡属性」', /标签卡属性/.test(info.rightTitle), info.rightTitle);
  const insp = await p.locator('.sp-panel--r .sc-panel__title').first().textContent().catch(() => '');
  assert('卡片属性面板已挂载', /卡片属性/.test(insp || ''), insp || '未找到');

  await p.screenshot({ path: 'tests/out/spatial/Y1-plot-card.png' });
  if (card) {
    const ovRect = await p.evaluate(() => { const r = document.querySelector('.ov')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y } : { x: 0, y: 0 }; });
    const dotPageX = ovRect.x + (info.dots[0]?.cx ?? 0);
    const dotPageY = ovRect.y + (info.dots[0]?.cy ?? 0);
    const x0 = Math.max(0, Math.min(card.pageX, dotPageX) - 40);
    const y0 = Math.max(0, Math.min(card.pageY, dotPageY) - 40);
    const x1 = Math.min(vp.x + vp.width, Math.max(card.pageX + card.w, dotPageX) + 40);
    const y1 = Math.min(vp.y + vp.height, Math.max(card.pageY + card.h, dotPageY) + 40);
    await p.screenshot({ path: 'tests/out/spatial/Y2-plot-card-crop.png', clip: { x: x0, y: y0, width: Math.max(80, x1 - x0), height: Math.max(80, y1 - y0) } });
  }
} finally {
  try { if (snapshot) { await api(`/scenes/${SRC}`, { method: 'PUT', body: JSON.stringify(snapshot) }); console.log('scene restored'); } } catch (e) { console.log('RESTORE FAILED', e.message); }
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}
