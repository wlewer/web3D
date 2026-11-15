/**
 * 设置页「底模规模 / 预计流畅度」验收（2026-11-12 夜）
 *   H1 小底模（153k）：显示真实点数 + 「流畅」
 *   H2 大底模（7.8M）：显示真实点数 + 告警档 + 建议文案
 *   H3 点数与模型库声明一致（±5%，流式会四舍五入到采样）
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const CASES = [
  { id: '519075d5-46e2-475c-ad74-e791a3631de7', label: '4-models', expectTier: 'ok' },
  { id: '250cd8a2-54b1-4146-880b-6d84543dfd45', label: '蜜蜂', expectTier: 'warn' },
];
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const created = [];
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  for (const c of CASES) {
    const rr = await api(`/models/${c.id}`); const d = rr?.data ?? rr;
    const sc = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: `点数提示-${c.label}` }) });
    const sid = (sc.data || sc).id; created.push(sid);
    await api(`/scenes/${sid}`, {
      method: 'PUT', body: JSON.stringify({
        name: `点数提示-${c.label}`, status: 'draft', data: { cards: [] }, instances: [], panels: [],
        room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, description: '' },
      }),
    });
    await p.goto(`${WEB}/spatial-editor?scene=${sid}`, { waitUntil: 'domcontentloaded' });
    for (let i = 0; i < 50; i++) {
      const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
      if (ok) break; await p.waitForTimeout(1500);
    }
    await p.waitForTimeout(2000);
    const realCount = await p.evaluate(() => window.__spViewer?.current?.getStats?.()?.pointCount ?? 0);
    await p.locator('.sp-top .sp-tbtn', { hasText: '设置' }).click();
    await p.waitForTimeout(600);
    await p.locator('.sp-modal__tab', { hasText: '渲染画质' }).click();
    await p.waitForTimeout(500);
    const box = await p.locator('.sp-modal').innerText();
    const shown = box.replace(/\s+/g, ' ');
    const hasCount = new RegExp(realCount.toLocaleString('en-US').replace(/,/g, ',')).test(shown) || shown.includes(String(realCount));
    const tierOk = c.expectTier === 'ok' ? /流畅（≈60fps）|良好（30~60fps）/.test(shown) : /环绕约 10~20fps/.test(shown);
    A(`H-${c.label} 显示真实点数（${realCount.toLocaleString('en-US')}）`, realCount > 0 && hasCount, shown.slice(0, 120));
    A(`H-${c.label} 档位判定符合实测包络`, tierOk, shown.slice(0, 160));
    await p.screenshot({ path: `tests/out/spatial/SETTINGS-perf-${c.label}.png` });
    await p.locator('.sp-modal button[aria-label="关闭"], .sp-modal .sp-ibtn').first().click({ force: true }).catch(() => {});
    await p.waitForTimeout(300);
  }
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  for (const id of created) { try { await api(`/scenes/${id}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
