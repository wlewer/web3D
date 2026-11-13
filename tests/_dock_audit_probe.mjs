/**
 * 底部工具栏审计（2026-11-13）
 *   D1 无航点/无动作面板时：巡航编辑、交互预览**不出现**（死模式不占位）
 *   D2 此时按 T 也不会进入"航点模式"（自动退回选择，点展签仍能选中）
 *   D3 O = 俯瞰（相机升高），再按 O 还原（回到原机位）
 *   D4 无动作面板时 K 不进入交互预览（无横幅）
 *   D5 3D/2D 切换真改投影（persp ⇄ ortho）
 *   D6 摆正镜头有效（乱机位 → 点它镜头明显变化）
 *   D7 W/E/R 三个变换按钮互斥可用
 *   D8 有航点/有动作面板后：巡航编辑、交互预览出现；T/K 直达并复位
 *   Z  无脚本异常
 * 临时场景软删。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;

const cam = () => p.evaluate(() => {
  const c = window.__spViewer?.current?.getCamera?.();
  return c ? { pos: [c.position.x, c.position.y, c.position.z], ortho: c.isOrthographicCamera === true } : null;
});
const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);
const dockInfo = () => p.evaluate(() => {
  const dock = document.querySelector('.sp-dock');
  if (!dock) return null;
  const r = dock.getBoundingClientRect();
  const btns = [...dock.querySelectorAll('button')].map((b2) => ({
    label: b2.getAttribute('aria-label') || b2.textContent?.trim() || '',
    pressed: b2.getAttribute('aria-pressed'),
  }));
  return { width: Math.round(r.width), buttons: btns };
});

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const rr = await api(`/models/${ROOM}`); const room = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const baseRoom = {
    model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
    defaultCamera: { position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], fov: 62 }, description: '',
  };
  const baseInstances = [{
    instanceId: 'inst-dock-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
    alias: '展品', transform: { position: [0, 0.6, -3.2], rotation: [0, 0, 0], scale: 1 },
    fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
  }];

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-底栏审计' }) });
  scene = (c.body.data || c.body).id;
  // A：无航点、面板无动作
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-底栏审计', status: 'draft', instances: baseInstances, data: { cards: [] },
      panels: [{ id: 'pnl-plain', component: 'sign', title: '纯展签', text: '无动作', instanceId: null, anchor: [0, 1.1, -1.8], size: { w: 0.8, h: 0.5 }, rotationY: 0, binding: { datasourceId: '', fields: [], refreshMs: 0 } }],
      room: baseRoom,
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2500);

  const d0 = await dockInfo();
  const labels0 = (d0?.buttons ?? []).map((x) => x.label).join('|');
  A('D1 无航点/无动作 → 不显示巡航编辑与交互预览', !!d0 && !labels0.includes('巡航编辑') && !labels0.includes('交互预览'), JSON.stringify({ width: d0?.width, labels: labels0 }));

  // D2 按 T 不应把画布留在"航点模式"：点展签仍能选中（右栏出现展签内容）
  await p.locator('.sc-stage__viewport canvas').click({ position: { x: 40, y: 40 } }).catch(() => {});
  await p.keyboard.press('t');
  await p.waitForTimeout(400);
  const aim = await p.evaluate(() => {
    const g = window.__scGizmo; const cam2 = g?.cam?.();
    const cv = document.querySelector('.sc-stage__viewport canvas');
    if (!cam2 || !cv) return null;
    const r = cv.getBoundingClientRect();
    const v = g.panelAnchor('pnl-plain');
    if (!v) return null;
    const vec = new (cam2.position.constructor)(v[0], v[1], v[2]);
    vec.project(cam2);
    return { x: r.left + (vec.x * 0.5 + 0.5) * r.width, y: r.top + (-vec.y * 0.5 + 0.5) * r.height };
  });
  if (aim) { await p.mouse.click(aim.x, aim.y); await p.waitForTimeout(400); }
  const paneHasSign = await p.evaluate(() => (document.querySelector('.sp-panel--r')?.textContent || '').includes('展签内容'));
  A('D2 无航点时按 T 自动退回选择（点展签仍选中）', paneHasSign, JSON.stringify({ aim, paneHasSign }));

  // D3 O 俯瞰：相机升高；再按还原
  const camBase = await cam();
  await p.keyboard.press('o');
  await p.waitForTimeout(1400);
  const camTop = await cam();
  await p.keyboard.press('o');
  await p.waitForTimeout(1600);
  const camBack = await cam();
  const rose = !!(camBase && camTop) && camTop.pos[1] > camBase.pos[1] + 0.5;
  const back = !!(camBase && camBack) && dist(camBase.pos, camBack.pos) < 0.2;
  A('D3 O 俯瞰升起、再按 O 还原机位', rose && back, JSON.stringify({ base: camBase?.pos, top: camTop?.pos, back: camBack?.pos }));

  // D4 无动作面板时 K 不进入交互预览（无横幅）
  await p.keyboard.press('k');
  await p.waitForTimeout(400);
  const banner = await p.locator('.sp-pending', { hasText: '交互预览' }).count();
  A('D4 无动作面板时 K 不进入交互预览', banner === 0, `banner=${banner}`);

  // D5 3D/2D 投影切换
  await p.locator('.sp-switch button', { hasText: '2D' }).click();
  await p.waitForTimeout(1200);
  const cam2d = await cam();
  await p.keyboard.press('Escape');
  await p.waitForTimeout(1000);
  const cam3d = await cam();
  // ★ 2026-11-13 定稿：2D 只切内容形态（面板/卡片走浮层），模型保持 3D 透视、机位不动
  const camSame23 = !!cam2d && !!cam3d && cam2d.ortho === false && cam3d.ortho === false;
  A('D5 3D/2D 不切投影（模型保持 3D 透视）', camSame23, JSON.stringify({ ortho2d: cam2d?.ortho, ortho3d: cam3d?.ortho }));

  // D6 摆正镜头：先弄乱机位再点
  await p.evaluate(() => window.__spViewer?.current?.loadCameraConfig?.({ position: [3, 4, 5], target: [0, 0, 0], zoom: 1 }));
  await p.waitForTimeout(900);
  const camMessy = await cam();
  await p.locator('.sp-dock button[aria-label="摆正镜头"]').click();
  await p.waitForTimeout(1200);
  const camFix = await cam();
  A('D6 摆正镜头有效（乱机位 → 明显变化）', !!(camMessy && camFix) && dist(camMessy.pos, camFix.pos) > 0.5, `moved=${camMessy && camFix ? dist(camMessy.pos, camFix.pos).toFixed(2) : 'n/a'}`);

  // D7 W/E/R 互斥
  let modesOk = true;
  const modeObs = [];
  for (const [label, key] of [['移动 (W)', 'w'], ['旋转 (E)', 'e'], ['缩放 (R)', 'r']]) {
    const btn = p.locator(`.sp-dock button[aria-label="${label}"]`);
    if (await btn.count()) await btn.click(); else { await p.keyboard.press(key); }
    await p.waitForTimeout(250);
    const pressed = await p.evaluate(() => [...document.querySelectorAll('.sp-dock button[aria-pressed="true"]')].map((b2) => b2.getAttribute('aria-label')));
    const hit = pressed.some((l) => (l || '').startsWith(label.split(' ')[0]));
    modeObs.push({ label, pressed, hit });
    if (!hit) modesOk = false;
  }
  A('D7 移动/旋转/缩放互斥可用', modesOk, JSON.stringify(modeObs));

  // B：加航点 + 面板动作，重开编辑器
  await p.goto('about:blank');
  await p.waitForTimeout(400);
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-底栏审计', status: 'draft', instances: baseInstances, data: { cards: [] },
      cruise: { enabled: false, intervalMs: 4000, mode: 'path', waypoints: [
        { id: 'wp-1', position: [1.2, 1.4, 0.6], target: [0, 1.2, -1.8] },
        { id: 'wp-2', position: [-1.2, 1.4, 0.6], target: [0, 1.2, -1.8] },
      ] },
      panels: [{ id: 'pnl-act', component: 'sign', title: '动作展签', text: '点我', instanceId: null, anchor: [0, 1.1, -1.8], size: { w: 0.8, h: 0.5 }, rotationY: 0, interaction: { onClick: 'openUrl', url: 'http://localhost:8000/docs' }, binding: { datasourceId: '', fields: [], refreshMs: 0 } }],
      room: baseRoom,
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2200);
  const d1 = await dockInfo();
  const labels1 = (d1?.buttons ?? []).map((x) => x.label).join('|');
  A('D8 有航点/有动作 → 巡航编辑与交互预览出现', !!d1 && labels1.includes('巡航编辑') && labels1.includes('交互预览'), JSON.stringify({ width: d1?.width, labels: labels1 }));

  // T 切入航点模式、再按退出；K 切入交互预览并出现横幅
  await p.locator('.sc-stage__viewport canvas').click({ position: { x: 40, y: 40 } }).catch(() => {});
  await p.keyboard.press('t');
  await p.waitForTimeout(400);
  const tPressed = await p.evaluate(() => !!document.querySelector('.sp-dock button[aria-label*="巡航编辑"][aria-pressed="true"]'));
  await p.keyboard.press('t');
  await p.waitForTimeout(400);
  const tOut = await p.evaluate(() => !document.querySelector('.sp-dock button[aria-label*="巡航编辑"][aria-pressed="true"]'));
  A('D8b T 切入/退出巡航编辑', tPressed && tOut, JSON.stringify({ tPressed, tOut }));

  await p.keyboard.press('k');
  await p.waitForTimeout(500);
  const kBanner = await p.locator('.sp-pending', { hasText: '交互预览' }).count();
  await p.keyboard.press('k');
  await p.waitForTimeout(400);
  const kOff = await p.locator('.sp-pending', { hasText: '交互预览' }).count();
  A('D8c K 切入/退出交互预览（横幅同步）', kBanner === 1 && kOff === 0, JSON.stringify({ kBanner, kOff }));

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* 软删失败不影响结论 */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
