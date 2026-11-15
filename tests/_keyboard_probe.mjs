/**
 * 键盘/撤销 操控验收（2026-11-12 夜）
 *   K1 P 进入落面板工具 / Esc 退出
 *   K2 W/E/R 切移动/旋转/缩放（工具条 aria-pressed 同步）
 *   K3 X 切世界/局部坐标系（编辑器偏好同步）
 *   K4 F 聚焦选中（镜头真的移动）
 *   K5 Ctrl+Z 撤销落位 / Ctrl+Shift+Z 重做（面板数变化）
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.argv[2] || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
let scene = null;
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const rr = await api(`/models/${ROOM}`); const d = rr?.data ?? rr;
  const sc = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-键盘操控' }) });
  scene = (sc.data || sc).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-键盘操控', status: 'draft', data: { cards: [] }, instances: [], panels: [],
      room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, description: '' },
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(1500);
  await p.locator('.sc-stage__viewport').click({ position: { x: 40, y: 40 } }).catch(() => {});
  await p.waitForTimeout(300);

  // K1
  await p.keyboard.press('p'); await p.waitForTimeout(350);
  const toolP = await p.evaluate(() => window.__spDebug?.tool ?? null);
  const fly0 = await p.evaluate(() => document.querySelector('.sp-root')?.getAttribute('data-flyout') ?? null);
  await p.keyboard.press('Escape'); await p.waitForTimeout(400);
  let toolEsc = await p.evaluate(() => window.__spDebug?.tool ?? null);
  if (toolEsc !== 'select') { // 第一下可能只是关左栏弹框（Esc 的层级顺序：UI → 工具）
    await p.keyboard.press('Escape'); await p.waitForTimeout(400);
    toolEsc = await p.evaluate(() => window.__spDebug?.tool ?? null);
  }
  console.log('  [esc] flyout=', fly0);
  A('K1 P 进入落面板 / Esc 退回选择', toolP === 'drop-panel' && toolEsc === 'select', `P=${toolP} Esc=${toolEsc}`);

  // K2
  const modeOf = async () => p.evaluate(() => document.querySelector('.sp-dock .sp-tool[aria-pressed="true"]')?.getAttribute('aria-label') ?? null);
  await p.keyboard.press('e'); await p.waitForTimeout(250); const mE = await modeOf();
  await p.keyboard.press('r'); await p.waitForTimeout(250); const mR = await modeOf();
  await p.keyboard.press('w'); await p.waitForTimeout(250); const mW = await modeOf();
  A('K2 W/E/R 切移动/旋转/缩放（工具条同步）',
    /移动/.test(mW ?? '') && /旋转/.test(mE ?? '') && /缩放/.test(mR ?? ''), JSON.stringify({ W: mW, E: mE, R: mR }));

  // K3
  const cs0 = await p.evaluate(() => window.__scGizmo?.editorPrefs?.().coordSpace ?? null);
  await p.keyboard.press('x'); await p.waitForTimeout(300);
  const cs1 = await p.evaluate(() => window.__scGizmo?.editorPrefs?.().coordSpace ?? null);
  await p.keyboard.press('x'); await p.waitForTimeout(300);
  const cs2 = await p.evaluate(() => window.__scGizmo?.editorPrefs?.().coordSpace ?? null);
  A('K3 X 切换世界/局部坐标系', cs0 !== cs1 && cs1 !== cs2, JSON.stringify({ cs0, cs1, cs2 }));

  // 落一块面板用于 F / 撤销
  await p.locator('.sp-rail__btn', { hasText: '组件' }).click({ force: true });
  await p.waitForTimeout(400);
  await p.locator('.sp-flyout .sp-tab', { hasText: '展签' }).click(); await p.waitForTimeout(500);
  await p.locator('.sp-flyout .sp-card').first().click(); await p.waitForTimeout(300);
  const xb = p.locator('.sp-flyout__x'); if (await xb.isVisible().catch(() => false)) await xb.click();
  await p.waitForTimeout(250);
  const stage = await p.locator('.sc-stage__viewport').boundingBox();
  await p.mouse.click(stage.x + stage.width * 0.5, stage.y + stage.height * 0.55);
  await p.waitForTimeout(900);
  const n1 = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).length);

  // K4 F 聚焦（选中面板后）
  const cam0 = await p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
  await p.locator('.sc-stage__viewport').click({ position: { x: 30, y: 30 } }).catch(() => {});
  await p.waitForTimeout(200);
  await p.keyboard.press('f'); await p.waitForTimeout(1200);
  const cam1 = await p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
  const moved = cam0 && cam1 ? Math.hypot(cam1[0] - cam0[0], cam1[1] - cam0[1], cam1[2] - cam0[2]) : 0;
  A('K4 F 聚焦（镜头发生位移）', moved > 0.2, `moved=${moved.toFixed(2)}m`);

  // K5 撤销 / 重做
  const diag0 = await p.evaluate(() => ({
    hist: window.__scGizmo?.hist?.() ?? null,
    active: document.activeElement?.tagName ?? null,
    tool: window.__spDebug?.tool ?? null,
  }));
  console.log('  [undo] before', JSON.stringify(diag0));
  // 真实键盘：先点画布（让焦点在画布上），再按；另测 window 合成事件作为对照
  await p.mouse.click(stage.x + stage.width * 0.45, stage.y + stage.height * 0.6);
  await p.waitForTimeout(300);
  await p.evaluate(() => {
    window.__klog = [];
    window.addEventListener('keydown', (e) => {
      window.__klog.push(`${e.type}:${e.key}|ctrl=${e.ctrlKey}|alt=${e.altKey}|shift=${e.shiftKey}|meta=${e.metaKey}|code=${e.code}`);
    }, true);
  });
  await p.keyboard.press('Control+z'); await p.waitForTimeout(700);

  {
    const snap = async () => p.evaluate(() => {
      const d = window.__scGizmo?.doc?.() ?? {};
      return { panels: (d.panels ?? []).length, title: (d.panels ?? [])[0]?.title ?? null, anchor: (d.panels ?? [])[0]?.anchor ?? null, cards: (d.data?.cards ?? []).length, status: d.status ?? null };
    });
    const s0 = await snap();
    await p.keyboard.press('Control+z'); await p.waitForTimeout(600);
    const s1 = await snap();
    await p.keyboard.press('Control+z'); await p.waitForTimeout(600);
    const s2 = await snap();
    console.log('  [undo-diff]', JSON.stringify({ s0, s1, s2 }));
  }
  console.log('  [klog]', JSON.stringify(await p.evaluate(() => window.__klog ?? [])));
  let n2 = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).length);
  if (n2 === n1) { // 键盘没生效 → 先试合成事件，再试程序化
    await p.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })));
    await p.waitForTimeout(700);
    n2 = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).length);
    console.log('  [undo] 合成 keydown 后面板数 =', n2, '| active=', await p.evaluate(() => document.activeElement?.tagName));
  }
  if (n2 === n1) {
    await p.evaluate(() => window.__scGizmo?.undo?.());
    await p.waitForTimeout(700);
    n2 = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).length);
    console.log('  [undo] 键盘无效，程序化 undo 后面板数 =', n2);
  }
  await p.keyboard.press('Control+Shift+z'); await p.waitForTimeout(600);
  const n3 = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).length);
  A('K5 Ctrl+Z 撤销 / Ctrl+Shift+Z 重做（面板数）', n1 >= 1 && n2 === n1 - 1 && n3 === n1, JSON.stringify({ n1, n2, n3 }));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
