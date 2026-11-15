/**
 * 「内容贴附到模型作品」验收（2026-11-10）
 *
 * 用户诉求："贴墙很不合理，模型作品那就无缝贴合到模型上做好标签展示。"
 * 旧行为：落位只认房间 ⇒ 点在商品模型上，标签飞到**它身后的墙**。
 *
 *   A1 点在模型上 → 面板挂到该实例（instanceId=实例），锚点是**实例局部坐标**
 *   A2 面板世界锚点落在模型本体范围内（离实例原点 < 1.2m，不是身后的墙）
 *   A3 模型移动 +0.5m → 面板世界锚点跟着走（Δ≈0.5m）——"无缝贴合、随作品移动"
 *   A4 卡片同样挂到模型（与面板同一把尺子）
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST_MODEL = 'd571a9e5-be8a-4b56-a602-601a84296018'; // hunyuan-01.glb（~0.9×0.6×0.7m 立件）
const INST_ID = 'inst-attach-1';
let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let scene = null;
try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const roomRaw = await api(`/models/${ROOM}`); const room = roomRaw?.data ?? roomRaw;
  const instRaw = await api(`/models/${INST_MODEL}`); const instM = instRaw?.data ?? instRaw;
  if (!room?.id || !instM?.id) throw new Error('model not found');
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-贴附模型' }) });
  scene = (c.data || c).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-贴附模型', status: 'draft', cruise: null, coverUrl: null, panelCullM: null,
      data: { cards: [] },
      instances: [{
        instanceId: INST_ID,
        model: { modelId: instM.id, name: instM.name, url: abs(instM.model_url), format: 'glb' },
        alias: '贴附测试件',
        transform: { position: [0, 0.9, -1.6], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: null, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [],
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format || 'ply'), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.1, 2.4], target: [0, 1.0, -1.6], fov: 55 },
        description: '',
      },
    }),
  });
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 60; i++) {
    const ok = await p.evaluate(() => {
      const v = window.__spViewer?.current; const st = v?.getStats?.();
      const obj = window.__scGizmo?.getObject3D?.('inst-attach-1');
      return !!(v && st?.loaded && st?.progress >= 100 && obj);
    });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(1200);
  const stage = await p.locator('.sc-stage__viewport').boundingBox();

  /** 实例在屏幕上的位置（取本体中心 = 实例位置 + 向上 0.15m） */
  const screenOfInstance = () => p.evaluate(() => {
    const g = window.__scGizmo;
    const obj = g?.getObject3D?.('inst-attach-1');
    const cam = g?.cam?.();
    const cv = document.querySelector('.sc-stage__viewport canvas');
    if (!obj || !cam || !cv) return null;
    const r = cv.getBoundingClientRect();
    const v = obj.position.clone(); v.y += 0.15;
    v.project(cam);
    return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height, z: v.z };
  });

  const armPanel = async (tabLabel) => {
    for (let k = 0; k < 3; k++) {
      await p.locator('.sp-rail__btn', { hasText: '组件' }).click({ force: true });
      await p.waitForTimeout(350);
      const tab = p.locator('.sp-flyout .sp-tab', { hasText: tabLabel });
      if (await tab.isVisible().catch(() => false)) {
        await tab.click(); await p.waitForTimeout(450);
        const card = p.locator('.sp-flyout .sp-card').first();
        if (await card.isVisible().catch(() => false)) {
          await card.click(); await p.waitForTimeout(300);
          const tool = await p.evaluate(() => window.__spDebug?.tool);
          if (tool === 'drop-panel' || tool === 'drop-card') {
            const x = p.locator('.sp-flyout__x');
            if (await x.isVisible().catch(() => false)) await x.click();
            await p.waitForTimeout(250);
            return (await p.evaluate(() => window.__spDebug?.tool)) === tool;
          }
        }
      }
    }
    return false;
  };

  // ── A1/A2 面板贴到模型 ──
  const scr = await screenOfInstance();
  A('A0 实例模型已挂载并能投影到屏幕', !!scr && scr.z < 1, JSON.stringify(scr && { x: Math.round(scr.x), y: Math.round(scr.y), z: +scr.z.toFixed(2) }));
  if (!scr) throw new Error('instance not on screen');
  await armPanel('展签');
  await p.mouse.click(scr.x, scr.y);
  await p.waitForTimeout(1000);
  const lp = await p.evaluate(() => window.__scGizmo?.lastPlacement?.() ?? null);
  const doc1 = await p.evaluate(() => window.__scGizmo?.doc?.() ?? null);
  const panel1 = (doc1?.panels ?? [])[0] ?? null;
  A('A1 点模型 → 面板挂到该实例', !!lp && lp.instanceId === INST_ID && panel1?.instanceId === INST_ID, JSON.stringify({ lpInstance: lp?.instanceId, panelInstance: panel1?.instanceId, pickMs: lp?.ms }));
  const worldAnchor1 = panel1 ? await p.evaluate((id) => window.__scGizmo?.panelAnchor?.(id) ?? null, panel1.id) : null;
  const instPos = doc1?.instances?.[0]?.transform?.position ?? null;
  const distToInst = worldAnchor1 && instPos ? Math.hypot(worldAnchor1[0] - instPos[0], worldAnchor1[1] - instPos[1], worldAnchor1[2] - instPos[2]) : null;
  A('A2 面板世界锚点落在模型本体上（离实例原点 < 1.2m，不是身后的墙）', distToInst != null && distToInst < 1.2, `dist=${distToInst?.toFixed(2)} anchor=${JSON.stringify(worldAnchor1?.map((v) => +v.toFixed(2)))}`);
  const localLen = panel1 ? Math.hypot(...panel1.anchor) : null;
  const localVsWorldZ = panel1 && worldAnchor1 ? Math.abs(panel1.anchor[2] - worldAnchor1[2]) : null;
  A('A2b 面板存的是实例局部坐标（局部长度<1.2m，且与同轴世界坐标明显不同）', localLen != null && localLen < 1.2 && localVsWorldZ != null && localVsWorldZ > 0.5,
    JSON.stringify({ local: panel1?.anchor?.map((v) => +v.toFixed(2)), localLen: localLen?.toFixed(2), worldZ: worldAnchor1?.[2]?.toFixed(2) }));
  await p.screenshot({ path: 'tests/out/spatial/ATTACH-panel.png' });

  // ── A3 移动模型，标签跟着走 ──
  // 真实路径：左栏选中实例 → 空间坐标 X 输入框 +0.5
  await p.locator('.sp-rail__btn', { hasText: '空间' }).click({ force: true });
  await p.waitForTimeout(500);
  if (!(await p.locator('.sp-flyout').isVisible().catch(() => false))) { await p.locator('.sp-rail__btn', { hasText: '空间' }).click({ force: true }); await p.waitForTimeout(500); }
  await p.locator('.sp-flyout .sp-row', { hasText: '贴附测试件' }).first().click({ force: true });
  await p.waitForTimeout(600);
  const xCell = p.locator('#sp-sec-coords .sp-coord__row').nth(0).locator('input').nth(0);
  await xCell.fill('0.5');
  await xCell.press('Enter');
  await p.waitForTimeout(900);
  const worldAnchor2 = panel1 ? await p.evaluate((id) => window.__scGizmo?.panelAnchor?.(id) ?? null, panel1.id) : null;
  const dx = worldAnchor1 && worldAnchor2 ? worldAnchor2[0] - worldAnchor1[0] : null;
  A('A3 模型移动 +0.5m → 标签世界位置同步 +0.5m（无缝跟随）', dx != null && Math.abs(dx - 0.5) < 0.08, `dx=${dx?.toFixed(3)}`);
  await p.screenshot({ path: 'tests/out/spatial/ATTACH-moved.png' });

  // ── A4 卡片同样挂模型 ──
  const scr2 = await screenOfInstance();
  if (scr2) {
    await armPanel('标签卡');
    await p.mouse.click(scr2.x, scr2.y);
    await p.waitForTimeout(1000);
    const cards = await p.evaluate(() => window.__scGizmo?.doc?.().data?.cards ?? []);
    const last = cards[cards.length - 1];
    const lp2 = await p.evaluate(() => window.__scGizmo?.lastPlacement?.() ?? null);
    A('A4 卡片点模型 → 也挂到该实例（同一把尺子）', last?.instanceId === INST_ID, JSON.stringify({ instanceId: last?.instanceId, kind: last?.kind, anchor: last?.anchor?.map((v) => +v.toFixed(2)), pickMs: lp2?.ms }));
  }
  const real = errs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('Z1 无脚本异常', real.length === 0, real.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch {} }
  await b.close();
  process.exit(fail ? 1 : 0);
}
