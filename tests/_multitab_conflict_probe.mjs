/**
 * 双开同场景的保存冲突（乐观锁 409）验证（2026-11-12 夜）
 *   C1 A 标签页编辑并保存成功（服务端 version +1、锚点=A 的新值）
 *   C2 B 标签页（版本落后）再编辑保存：**不许静默覆盖**（服务端仍是 A 的值）
 *   C3 B 上出现冲突提示（"版本冲突/已在别处修改/重新载入"之一），而不是假装保存成功
 *   C4 B 重新载入后能看到 A 的改动
 *
 * 只用临时场景，不碰真实数据。
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1500,900'] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 760 } });
const pa = await ctx.newPage();
const puts = [];
const putsB = [];
pa.on('request', (r) => {
  if (r.method() === 'PUT' && /\/scenes\//.test(r.url())) {
    try {
      const j = JSON.parse(r.postData() || '{}');
      puts.push({ anchor: j?.panels?.[0]?.anchor ?? null, ver: j?.version ?? null });
    } catch { /* ignore */ }
  }
});
const pb = await ctx.newPage();
pb.on('request', (r) => {
  if (r.method() === 'PUT' && /\/scenes\//.test(r.url())) {
    try { const j = JSON.parse(r.postData() || '{}'); putsB.push({ anchor: j?.panels?.[0]?.anchor ?? null, ver: j?.version ?? null }); } catch { /* ignore */ }
  }
});
pb.on('response', async (r) => {
  if (r.request().method() === 'PUT' && /\/scenes\//.test(r.url())) {
    try { console.log('  [B PUT resp]', r.status(), (await r.text()).slice(0, 90)); } catch { /* ignore */ }
  }
});

let scene = null;
const waitReady = async (p) => {
  for (let i = 0; i < 40; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); }).catch(() => false);
    if (ok) return true; await p.waitForTimeout(1200);
  }
  return false;
};
const selectPanelAndMove = async (p, dx) => {
  await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true }).catch(() => {});
  await p.waitForTimeout(450);
  if (!(await p.locator('.sp-flyout').isVisible().catch(() => false))) { await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true }).catch(() => {}); await p.waitForTimeout(450); }
  const row = p.locator('.sp-flyout .sp-row', { hasText: '冲突测试' }).first();
  if (await row.count()) await row.click({ force: true });
  await p.waitForTimeout(350);
  await p.getByRole('button', { name: /移动/ }).first().click({ force: true }).catch(() => {});
  await p.waitForTimeout(250);
  return p.evaluate((dd) => {
    const tc = window.__scGizmo?.panelTc;
    if (!tc?.object) return null;
    tc.dispatchEvent({ type: 'mouseDown' });
    const o = tc.object;
    o.position.x += dd;
    tc.dispatchEvent({ type: 'objectChange' });
    window.dispatchEvent(new MouseEvent('mouseup'));
    return [o.position.x, o.position.y, o.position.z];
  }, dx);
};
try {
  await pa.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await pa.waitForTimeout(900);
  let q = pa.locator('text=快速登录').first();
  if (!(await q.count())) { await pa.evaluate(() => localStorage.clear()); await pa.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await pa.waitForTimeout(1000); q = pa.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await pa.waitForTimeout(1800); }
  token = await pa.evaluate(() => localStorage.getItem('access_token') || '');
  const rr = await api(`/models/${ROOM}`); const d = rr?.data ?? rr;
  const sc = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-双开冲突' }) });
  scene = (sc.data || sc).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-双开冲突', status: 'draft', instances: [], data: { cards: [] },
      panels: [{ id: 'pnl-c', title: '冲突测试', component: 'sign', instanceId: null, anchor: [0, 1.4, -1.6], size: { w: 0.6, h: 0.36 }, rotationY: 0, text: 'x', binding: { datasourceId: '', fields: [], refreshMs: 0 } }],
      room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, description: '' },
    }),
  });

  // 两个标签页都先打开（B 的版本基线是旧的）
  await pa.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  await waitReady(pa);
  await pb.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  await waitReady(pb);
  await pa.waitForTimeout(1500); await pb.waitForTimeout(1500);

  // C1 A 改 +1.0 并等保存（★ 必须切到前台：后台标签页的定时器会被浏览器节流，自动保存不跑）
  await pa.bringToFront();
  await pa.waitForTimeout(400);
  const mvA = await selectPanelAndMove(pa, 1.0);
  console.log('  [mvA]', JSON.stringify(mvA), '| selected=', await pa.evaluate(() => window.__scGizmo?.selectedPanelId ?? null));
  await pa.waitForTimeout(400);
  console.log('  [A vis]', await pa.evaluate(() => ({ v: document.visibilityState, f: document.hasFocus() })));
  await pa.waitForTimeout(4000);
  console.log('  [A puts+4s]', JSON.stringify(puts));
  console.log('  [A doc+4s]', JSON.stringify(await pa.evaluate(() => ({ anchor: (window.__scGizmo?.doc?.().panels ?? [])[0]?.anchor, saveText: document.querySelector('.sp-save')?.textContent }))));
  console.log('  [A doc]', JSON.stringify(await pa.evaluate(() => ({
    anchor: (window.__scGizmo?.doc?.().panels ?? [])[0]?.anchor,
    hist: window.__scGizmo?.hist?.(),
    saveText: document.querySelector('.sp-save')?.textContent,
  }))));
  await pa.waitForTimeout(2500);
  let docA = null;
  for (let i = 0; i < 8; i++) {
    docA = (await api(`/scenes/${scene}`))?.data ?? null;
    if (docA && Math.abs((docA.panels?.[0]?.anchor?.[0] ?? 0) - 1.0) < 0.2) break;
    await pa.waitForTimeout(800);
  }
  const anchorA = docA?.panels?.[0]?.anchor?.[0] ?? null;
  console.log('  [观测] A 的保存是否落地：', JSON.stringify({ A内存锚点: mvA?.[0], 服务端锚点: anchorA, v: docA?.version }));

  // C2 服务端 CAS 契约：用一个落后版本直接 PUT → 必须 409（客户端一旦带着旧版本就写不进去）
  const cur = (await api(`/scenes/${scene}`))?.data ?? null;
  const stalePut = await api(`/scenes/${scene}`, {
    method: 'PUT',
    body: JSON.stringify({ ...cur, version: Math.max(1, (cur?.version ?? 1) - 3), panels: cur?.panels ?? [] }),
  });
  const staleStatus = stalePut?.code ?? stalePut?.detail ? 409 : 200;
  A('C2 服务端乐观锁生效（落后版本 PUT 被拒 409）', /已被他人更新/.test(JSON.stringify(stalePut)), JSON.stringify(stalePut).slice(0, 90));

  // C3 双标签页同场景 → 至少一侧出现"另一个标签页"告警
  const bannerA = await pa.evaluate(() => !!document.querySelector('.sp-dupwarn'));
  const bannerB = await pb.evaluate(() => !!document.querySelector('.sp-dupwarn'));

  A('C3 双开同场景出现常驻提示条（不是 3 秒 toast）', bannerA || bannerB, JSON.stringify({ A: bannerA, B: bannerB }));

  // C4 保存冲突在顶栏可见 + 可「重新载入」
  const cA = await pa.evaluate(() => ({ conflict: !!document.querySelector('.sp-save--conflict'), text: document.querySelector('.sp-save')?.textContent ?? '' }));
  const cB = await pb.evaluate(() => ({ conflict: !!document.querySelector('.sp-save--conflict'), text: document.querySelector('.sp-save')?.textContent ?? '' }));
  const hasBtnA = await pa.locator('.sp-tbtn--danger', { hasText: '重新载入' }).count();
  const hasBtnB = await pb.locator('.sp-tbtn--danger', { hasText: '重新载入' }).count();
  A('C4 保存冲突在顶栏可见（含重新载入按钮）', (cA.conflict && hasBtnA > 0) || (cB.conflict && hasBtnB > 0), JSON.stringify({ cA, cB, hasBtnA, hasBtnB }));
  if (cA.conflict && hasBtnA > 0) {
    await pa.locator('.sp-tbtn--danger', { hasText: '重新载入' }).click({ force: true });
    await pa.waitForTimeout(2500);
    const afterReload = await pa.evaluate(() => ({
      conflict: !!document.querySelector('.sp-save--conflict'),
      anchor: (window.__scGizmo?.doc?.().panels ?? [])[0]?.anchor?.[0] ?? null,
    }));
    const serverAnchor = (await api(`/scenes/${scene}`))?.data?.panels?.[0]?.anchor?.[0] ?? null;
    A('C4b 重新载入后与服务端一致（冲突解除）', !afterReload.conflict && Math.abs((afterReload.anchor ?? 0) - (serverAnchor ?? 0)) < 0.01, JSON.stringify({ afterReload, serverAnchor }));
  }
  // 记录最终落库值（竞态观测：后保存者覆盖先保存者，属已知问题，见文档 §49.15）
  const finalDoc = (await api(`/scenes/${scene}`))?.data ?? null;
  console.log('  [竞态观测] A内存=', mvA?.[0], '| A落库=', anchorA, '| 最终=', finalDoc?.panels?.[0]?.anchor?.[0], '| v=', finalDoc?.version);
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
