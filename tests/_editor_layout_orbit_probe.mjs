/**
 * 编辑器布局（画布铺顶 / 图标快捷栏 / 全面展开）+ 环绕范围（圆约束 + 范围线）探针
 * 真实页面、真实渲染；临时场景，结束删除。
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1';
const MODEL = process.env.MODEL || 'fc70d0a8'; // E2E测试-splat（1.9MB 流式，加载快）
let token = '';
const api = async (path, opts = {}) => {
  const r = await fetch(`${API}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
let tempScene = null;
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1100);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const ml = (await api('/models?page=1&page_size=500')).body;
  const list = ml?.data?.items || ml?.data || ml?.items || [];
  const m = list.find((x) => String(x.id).startsWith(MODEL));
  if (!m) throw new Error('测试模型未找到');
  const detail = (await api(`/models/${m.id}`)).body?.data ?? (await api(`/models/${m.id}`)).body;
  const created = (await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-布局与环绕' }) })).body;
  tempScene = (created.data || created).id;
  const abs = (u) => (String(u || '').startsWith('http') ? String(u) : `http://localhost:8000${u}`);
  await api(`/scenes/${tempScene}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '探针-布局与环绕', status: 'draft', panels: [], instances: [], cruise: null, coverUrl: null, panelCullM: null, data: {},
      room: {
        model: {
          modelId: detail.id, name: detail.display_name || detail.name,
          url: abs(detail.stream_url || detail.model_url), format: String(detail.format || 'ply'), streaming: true,
          thumbnail: detail.thumbnail_url ? abs(detail.thumbnail_url) : undefined,
          category: detail.category, fileSize: detail.file_size,
          modelTransform: detail.metadata_json?.renderConfig?.modelTransform, cameraParams: detail.camera_params,
        },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, description: '',
      },
    }),
  });

  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`, { waitUntil: 'domcontentloaded' });
  // ── A. 布局 ──
  await p.waitForTimeout(2500);
  const layout = await p.evaluate(() => {
    const vp = document.querySelector('.sp-viewport')?.getBoundingClientRect();
    const top = document.querySelector('.sp-top');
    const cs = top ? getComputedStyle(top) : null;
    const canvas = document.querySelector('.sp-viewport canvas')?.getBoundingClientRect();
    return {
      vpTop: vp?.top, vpH: vp?.height,
      canvasTop: canvas?.top, canvasH: canvas?.height,
      topPos: cs?.position, topBg: (cs?.backgroundImage || '').slice(0, 40), topPE: cs?.pointerEvents,
    };
  });
  assert('画布从页面顶部开始（顶栏浮在画布上）', layout.vpTop === 0 && layout.canvasTop === 0, JSON.stringify(layout));
  assert('顶栏为渐变浮层且不挡画布手势', layout.topPos === 'absolute' && /gradient/.test(layout.topBg) && layout.topPE === 'none', `${layout.topPos}/${layout.topBg}/${layout.topPE}`);

  console.log('STEP immersive'); await p.getByRole('button', { name: /全面展开/ }).click();
  await p.waitForTimeout(500);
  const imm = await p.evaluate(() => ({
    panel: getComputedStyle(document.querySelector('.sp-panel--l')).display,
    tl: getComputedStyle(document.querySelector('.sp-tl')).display,
    vpBottom: document.querySelector('.sp-viewport').getBoundingClientRect().bottom,
  }));
  assert('全面展开：左右栏/时间轴退场', imm.panel === 'none' && imm.tl === 'none', JSON.stringify(imm));
  await p.screenshot({ path: 'tests/out/spatial/L1-immersive.png' });
  const beforeEsc = await p.evaluate(() => ({ attr: document.querySelector('.sp-root')?.getAttribute('data-immersive'), active: document.activeElement?.tagName }));
  await p.keyboard.press('Escape');
  await p.waitForTimeout(700);
  const direct = await p.evaluate(() => {
    const w = window; w.__escLog = [];
    w.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return w.__escLog.slice();
  });
  console.log('  directDispatch:', JSON.stringify(direct));
  const afterEsc = await p.evaluate(() => ({ attr: document.querySelector('.sp-root')?.getAttribute('data-immersive'), active: document.activeElement?.tagName, escLog: window.__escLog }));
  console.log('  esc:', JSON.stringify({ beforeEsc, afterEsc }));
  const back = await p.evaluate(() => getComputedStyle(document.querySelector('.sp-panel--l')).display);
  assert('Esc 退出全面展开（面板恢复）', back !== 'none', back);

  console.log('STEP collapse-left'); await p.locator('.sp-panel--l .sp-mini').first().click();
  await p.waitForTimeout(500);
  const rail = await p.evaluate(() => {
    const r = document.querySelector('.sp-rail');
    return r ? { n: r.querySelectorAll('button').length, visible: getComputedStyle(r).display !== 'none' } : null;
  });
  assert('收起左栏 → 单列图标快捷栏', !!rail && rail.visible && rail.n >= 5, JSON.stringify(rail));
  console.log('STEP rail-lib'); await p.locator('.sp-rail__btn[title="组件库"]').click();
  await p.waitForTimeout(800);
  const jumped = await p.evaluate(() => {
    const panel = document.querySelector('.sp-panel--l');
    const lib = document.getElementById('sp-sec-lib');
    const pr = panel?.getBoundingClientRect(); const lr = lib?.getBoundingClientRect();
    return { open: getComputedStyle(panel).display !== 'none', libTop: lr?.top, panelTop: pr?.top };
  });
  assert('快捷栏点「组件库」→ 面板打开并滚到该分区', jumped.open && jumped.libTop != null && jumped.libTop < jumped.panelTop + 500, JSON.stringify(jumped));

  // ── B. 环绕范围 ──
  // 等模型就绪（面板里的「按模型自动」依赖底模包围盒）
  for (let i = 0; i < 40; i++) {
    await p.waitForTimeout(1500);
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break;
  }
  await p.waitForTimeout(1500);
  const hasSection = await p.getByText('环绕范围（防镜头出屋）').count();
  assert('右栏出现「环绕范围」设置', hasSection > 0);
  console.log('STEP auto-bound'); await p.locator('.sp-panel--r').getByRole('button', { name: '按模型自动' }).click();
  await p.waitForTimeout(2500);
  const ob = (await api(`/scenes/${tempScene}`)).body?.data?.data?.orbitBound;
  assert('环绕范围已落库（圆心/半径合法）', !!ob && ob.radius > 0 && Number.isFinite(ob.center?.[0]) && Number.isFinite(ob.center?.[1]), JSON.stringify(ob));
  // 俯视一点看范围线（否则相机贴地在圈内，线在视野外）
  await p.evaluate(({ cx, cz, r, fy }) => {
    const v = window.__spViewer.current; const cam = v.getCamera(); const ctl = v.getOrbitControls?.();
    if (cam && ctl) { cam.position.set(cx, (fy ?? 0) + r * 1.8, cz + r * 1.2); ctl.target.set(cx, fy ?? 0, cz); v.requestRender?.(); }
  }, { cx: ob.center[0], cz: ob.center[1], r: ob.radius, fy: ob.floorY });
  await p.waitForTimeout(900);
  await p.screenshot({ path: 'tests/out/spatial/L2-orbit-bound.png' });
  const ring = await p.evaluate(() => {
    const s = window.__spViewer?.current?.getScene?.();
    const line = s?.getObjectByName?.('orbit-bound-ring');
    return line ? { visible: line.visible, pts: line.geometry?.attributes?.position?.count ?? 0 } : null;
  });
  assert('场景里画出了范围线（虚线圆）', !!ring && ring.pts > 100, JSON.stringify(ring));

  // 越界钳制：把相机直接放到圆外 5 倍半径处，主循环应把它拉回圈内
  await p.evaluate(({ cx, cz, r }) => {
    const v = window.__spViewer.current;
    const cam = v.getCamera(); const ctl = v.getOrbitControls?.();
    const t = ctl?.target;
    if (cam && t) {
      cam.position.set(cx + r * 5, (cam.position.y || 2), cz + r * 5);
      t.set(cx + r * 3, t.y, cz + r * 3);
      v.requestRender?.();
    }
  }, { cx: ob.center[0], cz: ob.center[1], r: ob.radius });
  await p.waitForTimeout(1200);
  const after = await p.evaluate(() => {
    const v = window.__spViewer.current;
    const cam = v.getCamera(); const ctl = v.getOrbitControls?.();
    return { p: cam ? [cam.position.x, cam.position.y, cam.position.z] : null, t: ctl?.target ? [ctl.target.x, ctl.target.y, ctl.target.z] : null };
  });
  const dP = Math.hypot(after.p[0] - ob.center[0], after.p[2] - ob.center[1]);
  const dT = Math.hypot(after.t[0] - ob.center[0], after.t[2] - ob.center[1]);
  assert('相机被拉回圈内（XZ ≤ 半径）', dP <= ob.radius + 0.15, `d=${dP.toFixed(2)} r=${ob.radius}`);
  assert('注视点也被夹在圈内（不能靠平移跑出去）', dT <= ob.radius + 0.15, `d=${dT.toFixed(2)}`);
  const yOk = ob.floorY == null || after.p[1] >= ob.floorY + 0.35;
  assert('相机不低于地板（floorY+0.4）', yOk, `y=${after.p?.[1]} floorY=${ob.floorY}`);
  await p.screenshot({ path: 'tests/out/spatial/L2-orbit-bound.png' });

  console.log('STEP clear-bound'); await p.locator('.sp-panel--r').getByRole('button', { name: '清除' }).click();
  await p.waitForTimeout(2000);
  const ob2 = (await api(`/scenes/${tempScene}`)).body?.data?.data?.orbitBound;
  const ring2 = await p.evaluate(() => !!window.__spViewer?.current?.getScene?.()?.getObjectByName?.('orbit-bound-ring'));
  assert('清除后不再限制、范围线移除', !ob2 && !ring2, `bound=${JSON.stringify(ob2)} ring=${ring2}`);
} finally {
  try { if (tempScene) await api(`/scenes/${tempScene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}
