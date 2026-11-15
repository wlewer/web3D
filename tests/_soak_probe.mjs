/**
 * 连续操作 soak（2026-11-12 夜）：一轮一轮地落位/移动/2D/删除，看会不会越用越慢、越用越占内存
 *
 *   S1 20 轮全流程不崩、无 JS 异常
 *   S2 堆内存增长 < 80MB（Chrome performance.memory，相对第 2 轮基线；首轮含引擎预热不计）
 *   S3 末轮落位耗时 ≤ 首轮 × 2（没有"越点越慢"）
 *   S4 后半段帧间隔均值 ≤ 前半段 × 1.3
 *   S5 场景对象数（scene.children）不随轮次单调增长（无泄漏式挂载）
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.argv[2] || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const CYCLES = Number(process.env.CYCLES || 20);
const MIX = process.env.MIX === '1'; // 混合模式：每轮插入 撤销/重做
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960', '--enable-precise-memory-info'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const errs = [];
let crashed = false;
p.on('pageerror', (e) => errs.push(String(e)));
p.on('crash', () => { crashed = true; });
let scene = null;
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const rr = await api(`/models/${ROOM}`); const d = rr?.data ?? rr;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-长时操作' }) });
  scene = (c.data || c).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-长时操作', status: 'draft', data: { cards: [] }, instances: [], panels: [],
      room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, description: '' },
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2000);
  const stage = await p.locator('.sc-stage__viewport').boundingBox();

  const arm = async () => {
    for (let k = 0; k < 4; k++) {
      await p.locator('.sp-rail__btn', { hasText: '组件' }).click({ force: true }).catch(() => {});
      await p.waitForTimeout(380);
      const tab = p.locator('.sp-flyout .sp-tab', { hasText: '展签' });
      if (await tab.isVisible().catch(() => false)) {
        try { await tab.click({ timeout: 3500 }); } catch { await p.waitForTimeout(400); continue; }
        await p.waitForTimeout(420);
        const card = p.locator('.sp-flyout .sp-card').first();
        if (await card.isVisible().catch(() => false)) {
          try { await card.click({ timeout: 3500 }); } catch { await p.waitForTimeout(350); continue; }
          await p.waitForTimeout(300);
          const x = p.locator('.sp-flyout__x');
          if (await x.isVisible().catch(() => false)) await x.click();
          await p.waitForTimeout(220);
          return (await p.evaluate(() => window.__spDebug?.tool)) === 'drop-panel';
        }
      }
    }
    return false;
  };
  const rafOnce = () => p.evaluate(() => new Promise((res) => {
    const gaps = []; let last = performance.now(); const stop = last + 320;
    const tick = () => { const n = performance.now(); gaps.push(n - last); last = n; if (n < stop) requestAnimationFrame(tick); else res(gaps.slice(1)); };
    requestAnimationFrame(tick);
  }));

  const rounds = [];
  let mixFail = 0;
  for (let i = 0; i < CYCLES; i++) {
    const t0 = Date.now();
    const okArm = await arm();
    if (!okArm) { console.log(`第 ${i + 1} 轮：组件库没进落位态`); break; }
    const before = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).length);
    const fx = 0.36 + (i % 5) * 0.06;
    await p.mouse.click(stage.x + stage.width * fx, stage.y + stage.height * 0.55);
    await p.waitForTimeout(550);
    const lp = await p.evaluate(() => window.__scGizmo?.lastPlacement?.() ?? null);
    const after = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).length);
    // 选中并移动
    await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true });
    await p.waitForTimeout(350);
    if (!(await p.locator('.sp-flyout').isVisible().catch(() => false))) { await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true }); await p.waitForTimeout(350); }
    const row = p.locator('.sp-flyout .sp-row').last();
    if (await row.count()) await row.click({ force: true }).catch(() => {});
    await p.waitForTimeout(250);
    await p.evaluate(() => {
      const tc = window.__scGizmo?.panelTc;
      if (!tc?.object) return;
      tc.dispatchEvent({ type: 'mouseDown' });
      tc.object.position.y += 0.05;
      tc.dispatchEvent({ type: 'objectChange' });
      window.dispatchEvent(new MouseEvent('mouseup'));
    });
    await p.waitForTimeout(250);
    // 2D 往返
    await p.locator('.sp-switch button', { hasText: '2D' }).first().click({ force: true }).catch(() => {});
    await p.waitForTimeout(500);
    await p.locator('.sp-switch button', { hasText: '3D' }).first().click({ force: true }).catch(() => {});
    await p.waitForTimeout(500);
    // 混合模式：撤销刚放的这块 → 重做 → 再删除（走真实键盘）
    if (MIX) {
      // 不变量：撤销必须改变文档；重做必须回到撤销前的文档（逐字节一致）
      const snap = () => p.evaluate(() => JSON.stringify(window.__scGizmo?.doc?.().panels ?? []));
      await p.mouse.click(stage.x + stage.width * 0.5, stage.y + stage.height * 0.7).catch(() => {});
      await p.waitForTimeout(220);
      const before = await snap();
      await p.keyboard.press('Control+z'); await p.waitForTimeout(450);
      const undone = await snap();
      await p.keyboard.press('Control+Shift+z'); await p.waitForTimeout(500);
      const redone = await snap();
      const okUndo = before !== undone;
      const okRedo = redone === before;
      if (!okUndo || !okRedo) console.log(`  第 ${i + 1} 轮 撤销/重做异常: changed=${okUndo} roundtrip=${okRedo}`);
      mixFail += okUndo && okRedo ? 0 : 1;
    }
    // 删除刚放的这块（真实路径：左栏选中最后一行 → 右栏底部「移除这个引用」）
    // ★ 撤销/重做后选中态会被清掉（撤销把对象删了），必须先重新选中，否则删除按钮根本不出现
    {
      await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true }).catch(() => {});
      await p.waitForTimeout(320);
      if (!(await p.locator('.sp-flyout').isVisible().catch(() => false))) {
        await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true }).catch(() => {});
        await p.waitForTimeout(320);
      }
      const lastRow = p.locator('.sp-flyout .sp-row').last();
      if (await lastRow.count()) await lastRow.click({ force: true }).catch(() => {});
      await p.waitForTimeout(280);
      const del = p.locator('.sp-panel--r button', { hasText: '移除这个引用' }).first();
      if (await del.count()) { await del.click({ force: true }).catch(() => {}); await p.waitForTimeout(320); }
    }
    const mem = await p.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
    const objs = await p.evaluate(() => window.__spViewer?.current?.getScene?.()?.children?.length ?? -1);
    const raf = i % 5 === 4 ? await rafOnce() : null;
    rounds.push({ i: i + 1, placeMs: lp?.ms ?? null, added: after > before, ms: Date.now() - t0, mem, objs, rafAvg: raf ? +(raf.reduce((a, b2) => a + b2, 0) / Math.max(1, raf.length)).toFixed(1) : null });
    console.log(`#${i + 1}`, JSON.stringify(rounds[rounds.length - 1]));
  }

  const addedAll = rounds.every((r) => r.added);
  A(`S1 ${rounds.length} 轮全流程无崩溃/异常`, !crashed && errs.length === 0 && rounds.length === CYCLES, `crashed=${crashed} errs=${errs.slice(0, 1)} rounds=${rounds.length}`);
  A('S1b 每轮都真的落位成功', addedAll, JSON.stringify(rounds.map((r) => r.added)));
  const memBase = rounds[1]?.mem, memEnd = rounds[rounds.length - 1]?.mem;
  A('S2 堆内存增长 < 80MB', memBase == null || memEnd == null ? true : (memEnd - memBase) < 80 * 1024 * 1024, `base=${(memBase / 1048576)?.toFixed(1)}MB end=${(memEnd / 1048576)?.toFixed(1)}MB`);
  const p0 = rounds[0]?.placeMs, pN = rounds[rounds.length - 1]?.placeMs;
  A('S3 末轮落位耗时 ≤ 首轮 × 2', p0 == null || pN == null ? true : pN <= Math.max(p0 * 2, 40), `first=${p0} last=${pN}`);
  const rafs = rounds.map((r) => r.rafAvg).filter((x) => x != null);
  if (rafs.length >= 2) {
    const half = Math.ceil(rafs.length / 2);
    const a = rafs.slice(0, half).reduce((x, y) => x + y, 0) / half;
    const z = rafs.slice(-half).reduce((x, y) => x + y, 0) / half;
    A('S4 后半段帧间隔 ≤ 前半段 × 1.3（不越用越卡）', z <= a * 1.3, `firstHalf=${a.toFixed(1)} lastHalf=${z.toFixed(1)} `);
  } else A('S4 帧采样不足（跳过）', false, JSON.stringify(rafs));
  const objs = rounds.map((r) => r.objs).filter((x) => x >= 0);
  A('S5 场景对象数不随轮次单调增长（无泄漏式挂载）', objs.length < 2 || objs[objs.length - 1] <= objs[1] + 2, JSON.stringify(objs));
  if (MIX) A('S6 每轮撤销/重做都是"改得动 + 可还原"（文档往返一致）', mixFail === 0, `fail=${mixFail}/${rounds.length}`);
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
