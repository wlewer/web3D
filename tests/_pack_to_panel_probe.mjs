/** 模板库 → 编辑器：海报跳转 / 展签参数行 是否真的写进面板（含自清理） */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);
const P_NAME = '联调-海报-跳转';
const S_NAME = '联调-展签-参数行';
const LINK = 'https://example.com/from-pack';

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(900);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1500); }

// 建两条模板包（API）
const ids = await p.evaluate(async ({ P_NAME, S_NAME, LINK }) => {
  const token = localStorage.getItem('access_token') || '';
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const mk = async (body) => {
    const r = await fetch('/api/v1/template-packs', { method: 'POST', headers: H, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(`POST ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
    return j;
  };
  const poster = await mk({ kind: 'poster', name: P_NAME, desc: '带跳转', variant: 'landscape',
    assetUrl: '/app/dashboard-templates/021%20%E5%A4%A7%E6%95%B0%E6%8D%AE%E9%80%9A%E7%94%A8%E6%A8%A1%E7%89%88/index.html',
    size: { w: 3.8, h: 2.14 }, extra: { link: LINK }, enabled: true, sort: 5, audioMode: 'near', text: '', thumbUrl: '' });
  const sign = await mk({ kind: 'sign', name: S_NAME, desc: '带参数行', variant: 'plate',
    assetUrl: '', thumbUrl: '', size: { w: 0.6, h: 0.36 }, text: '', audioMode: 'near',
    extra: { rows: [{ k: '型号', v: 'YRS-2500' }, { k: '额定功率', v: '450 kW' }],
             slots: [{ label: '轴承温度', path: '$.temp', unit: '℃' }] }, enabled: true, sort: 5 });
  return [poster.id, sign.id];
}, { P_NAME, S_NAME, LINK });
ok('两条模板包已创建', ids.every(Boolean), JSON.stringify(ids));

try {
  await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 8; i++) { await p.waitForTimeout(2000); const s = await p.evaluate(() => window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }

  // ① 海报：落位后应带 openUrl
  await p.locator('.sp-tab', { hasText: '海报' }).click(); await p.waitForTimeout(800);
  const pcard = p.locator('.sp-card', { hasText: P_NAME }).first();
  ok('组件库出现联调海报包', await pcard.count() > 0);
  await pcard.click(); await p.waitForTimeout(300);
  await p.mouse.click(760, 470); await p.waitForTimeout(1500);
  const act = await p.evaluate(() => {
    const sec = Array.from(document.querySelectorAll('.sp-prop')).find((s) => s.textContent?.includes('点击动作'));
    return sec?.querySelector('select')?.value ?? '';
  });
  const urlVal = await p.locator('.sp-panel--r input[placeholder*="监控平台"]').inputValue().catch(() => '');
  ok('海报包 → 面板交互 = openUrl', act === 'openUrl', `act=${act}`);
  ok('海报包 → 跳转地址已带入', urlVal === LINK, urlVal);
  // 移除本次落位
  await p.locator('.sp-btn', { hasText: '移除这个引用' }).click(); await p.waitForTimeout(700);

  // ② 展签：落位后正文应含参数行
  await p.locator('.sp-tab', { hasText: '展签' }).click(); await p.waitForTimeout(800);
  const scard = p.locator('.sp-card', { hasText: S_NAME }).first();
  ok('组件库出现联调展签包', await scard.count() > 0);
  await scard.click(); await p.waitForTimeout(300);
  await p.mouse.click(800, 470); await p.waitForTimeout(1500);
  const text = await p.locator('.sp-panel--r textarea').first().inputValue().catch(() => '');
  ok('展签包 → 参数行写入正文', /型号：YRS-2500/.test(text) && /额定功率：450 kW/.test(text), text.replace(/\n/g, ' | '));
  const vals = await p.locator('.sp-panel--r input').evaluateAll((els) => els.map((e) => e.value).filter(Boolean));
  ok('展签包 → 数据槽位预填为读数行', vals.includes('轴承温度'), JSON.stringify(vals.slice(-5)));
  await p.locator('.sp-btn', { hasText: '移除这个引用' }).click(); await p.waitForTimeout(700);
  ok('无页面异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} finally {
  // 清理：删两条模板包
  await p.evaluate(async (ids) => {
    const token = localStorage.getItem('access_token') || '';
    const H = { Authorization: `Bearer ${token}` };
    for (const id of ids) if (id) await fetch(`/api/v1/template-packs/${id}`, { method: 'DELETE', headers: H });
  }, ids);
  await b.close();
}
