/**
 * 卡片直接拖动改位置（2026-11-13）
 *   A1 世界锚点卡：拖 120px → 位置跟着走、镜头不转
 *   A2 一次拖动 = 一步撤销（Ctrl+Z 还原，Ctrl+Shift+Z 重做）
 *   A3 挂实例卡：拖 → 实例面变换不变、锚点折回局部坐标
 *   A4 Shift 拖动 = 只改高度（X/Z 基本不动）
 *   A5 3px 内的拖动不算拖动（双击编辑照常）
 *   A6 2D 内容模式（模型仍 3D）卡片仍可拖动
 *   A7 自动保存落库
 * 临时场景软删；不改任何真实数据。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'd3eedb47-6216-4a3b-a26a-8722c40a984a';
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

const docOf = () => p.evaluate(() => window.__scGizmo?.doc?.() ?? null);
const camOf = () => p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);
const cardOf = async (id) => ((await docOf())?.data?.cards ?? []).find((c) => c.id === id);
const offOf = (c) => (c?.offsetPx ?? [0, 0]);
const offMoved = (a, b2) => !!a && !!b2 && Math.hypot(offOf(a)[0] - offOf(b2)[0], offOf(a)[1] - offOf(b2)[1]) > 1;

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

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-卡片拖动' }) });
  scene = (c.body.data || c.body).id;
  const instData = {
    instanceId: 'inst-drag-1',
    model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
    alias: '设备', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
    fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
  };
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-卡片拖动', status: 'draft', instances: [instData],
      panels: [],
      data: { cards: [
        {
          id: 'crd-free', kind: 'text', title: '自由卡', text: '拖我', instanceId: null,
          anchor: [0, 1.7, -1.5], sizePx: { w: 220, h: 100 }, priority: 50, placement: 'world', occlusion: 'none',
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
        {
          id: 'crd-att', kind: 'text', title: '挂实例卡', text: '跟着设备', instanceId: 'inst-drag-1',
          anchor: [0.5, 0.3, 0], sizePx: { w: 200, h: 90 }, priority: 50, placement: 'world', occlusion: 'none',
          binding: { datasourceId: '', fields: [], refreshMs: 0 },
        },
      ] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.model_url), format: String(room.format), streaming: false, modelTransform: room.metadata_json?.renderConfig?.modelTransform },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.5, 1.6], target: [0, 1.3, -1.8], fov: 62 }, description: '',
      },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2500);

  const node = p.locator('[data-ov-id="crd-free"]');
  const attNode = p.locator('[data-ov-id="crd-att"]');
  A('A0 两张卡都上屏', (await node.count()) > 0 && (await attNode.count()) > 0, `free=${await node.count()} att=${await attNode.count()}`);

  const inst0 = (await docOf())?.instances?.find((i) => i.instanceId === 'inst-drag-1');
  const free0 = await cardOf('crd-free');
  const att0 = await cardOf('crd-att');
  const cam0 = await camOf();
  const box0 = await node.first().boundingBox();

  // A1 拖 120px 右、20px 下
  if (box0) {
    const sx = box0.x + box0.width / 2, sy = box0.y + box0.height / 2;
    await p.mouse.move(sx, sy);
    await p.mouse.down();
    for (let i = 1; i <= 8; i++) await p.mouse.move(sx + i * 15, sy + i * 2.5);
    await p.mouse.up();
    await p.waitForTimeout(700);
  }
  const free1 = await cardOf('crd-free');
  const cam1 = await camOf();
  const box1 = await node.first().boundingBox();
  const movedPx = box0 && box1 ? Math.hypot(box1.x - box0.x, box1.y - box0.y) : 0;
  const anchorMoved = free0 && free1 ? dist(free0.anchor, free1.anchor) : 0;
  // 新口径（2026-11-13）：圆点必须贴模型 —— 有表面时锚点吸到表面；没表面时锚点不动、位移记到 offsetPx
  A('A1 拖动 120px：卡跟着走、文档有变化（锚点或卡片偏移）、镜头不转',
    movedPx > 80 && (anchorMoved > 0.05 || offMoved(free0, free1)) && !!cam0 && !!cam1 && dist(cam0, cam1) < 0.05,
    `domMoved=${movedPx.toFixed(0)}px anchorΔ=${anchorMoved.toFixed(3)} offΔ=${offMoved(free0, free1)} camΔ=${cam0 && cam1 ? dist(cam0, cam1).toFixed(3) : 'n/a'}`);

  // A2 一步撤销 / 重做
  await p.locator('.sc-stage__viewport canvas').click({ position: { x: 30, y: 30 } }).catch(() => {});
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(700);
  const freeUndo = await cardOf('crd-free');
  await p.keyboard.press('Control+Shift+z');
  await p.waitForTimeout(700);
  const freeRedo = await cardOf('crd-free');
  const sameCard = (a, b2) => !!a && !!b2 && dist(a.anchor, b2.anchor) < 1e-6 && !offMoved(a, b2);
  A('A2 一次拖动 = 一步撤销（Ctrl+Z 还原、Shift+Z 重做）',
    sameCard(freeUndo, free0) && sameCard(freeRedo, free1),
    JSON.stringify({ undo: freeUndo?.anchor, undoOff: freeUndo?.offsetPx, redo: freeRedo?.anchor, redoOff: freeRedo?.offsetPx }));

  // A3 挂实例卡：拖 60px → 实例不变、锚点仍是局部（会变）
  const abox = await attNode.first().boundingBox();
  if (abox) {
    // 抓卡中心（顶部是"拖动移动"提示条，抓边缘/提示条会偶发不触发拖动）
    const sx = abox.x + abox.width / 2, sy = abox.y + abox.height / 2;
    await p.mouse.move(sx, sy); await p.mouse.down();
    for (let i = 1; i <= 6; i++) await p.mouse.move(sx + i * 10, sy + i * 2);
    await p.mouse.up();
    await p.waitForTimeout(700);
  }
  const att1 = await cardOf('crd-att');
  const instAfter = (await docOf())?.instances?.find((i) => i.instanceId === 'inst-drag-1');
  // 与"加载后快照"对比（平台会自动适配 scale，不能拿上传载荷比）
  const sameT = (a, b2) => !!a && !!b2 && a.length === b2.length && a.every((v, i) => Math.abs(v - b2[i]) < 1e-6);
  const td = instAfter?.transform ?? {};
  const instSame = sameT(td.position, inst0?.transform?.position) && sameT(td.rotation, inst0?.transform?.rotation) && Math.abs((td.scale ?? 1) - (inst0?.transform?.scale ?? 1)) < 1e-6;
  A('A3 挂实例卡拖动：实例变换不变、卡仍挂在实例（锚点或偏移有变化）',
    !!att1 && att1.instanceId === 'inst-drag-1' && (dist(att0.anchor, att1.anchor) > 0.02 || offMoved(att0, att1)) && instSame,
    JSON.stringify({ anchor0: att0.anchor, anchor1: att1.anchor, offMoved: offMoved(att0, att1), instSame, inst0: inst0?.transform, instNow: td }));

  // A4 Shift 拖动 = 只改高度
  const fbox = await node.first().boundingBox();
  const free2 = await cardOf('crd-free');
  if (fbox) {
    const sx = fbox.x + fbox.width / 2, sy = fbox.y + fbox.height / 2;
    await p.mouse.move(sx, sy); await p.mouse.down();
    await p.keyboard.down('Shift');
    for (let i = 1; i <= 6; i++) await p.mouse.move(sx, sy - i * 12);
    await p.keyboard.up('Shift');
    await p.mouse.up();
    await p.waitForTimeout(700);
  }
  const free3 = await cardOf('crd-free');
  const dHoriz = free2 && free3 ? Math.hypot(free3.anchor[0] - free2.anchor[0], free3.anchor[2] - free2.anchor[2]) : 9;
  const dVert = free2 && free3 ? free3.anchor[1] - free2.anchor[1] : 0;
  A('A4 Shift 拖动只改高度（X/Z 基本不动）', dVert > 0.05 && dHoriz < 0.05, JSON.stringify({ dVert: +dVert.toFixed(3), dHoriz: +dHoriz.toFixed(3) }));

  // A5 3px 内的"拖"不算拖动；双击仍打开编辑器
  const gbox = await node.first().boundingBox();
  const beforeTiny = (await cardOf('crd-free'))?.anchor;
  if (gbox) {
    const sx = gbox.x + gbox.width / 2, sy = gbox.y + gbox.height / 2;
    await p.mouse.move(sx, sy); await p.mouse.down(); await p.mouse.move(sx + 2, sy + 1); await p.mouse.up();
    await p.waitForTimeout(500);
  }
  const afterTiny = (await cardOf('crd-free'))?.anchor;
  const tinySame = !!beforeTiny && !!afterTiny && dist(beforeTiny, afterTiny) < 1e-6;
  await node.first().dblclick({ force: true }).catch(async () => {
    await p.evaluate(() => document.querySelector('[data-ov-id="crd-free"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 700, clientY: 300 })));
  });
  await p.waitForTimeout(500);
  const edOpen = (await p.locator('.sp-inlineed').count()) > 0;
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  A('A5 3px 内不算拖动，双击编辑照常', tinySame && edOpen, JSON.stringify({ tinySame, edOpen }));

  // A6 2D 内容模式（模型仍 3D）：卡片仍可拖动
  await p.locator('.sp-switch button', { hasText: '2D' }).click();
  await p.waitForTimeout(1200);
  const before2dCard = await cardOf('crd-free');
  const before2d = before2dCard?.anchor;
  let box2d = null;
  try { box2d = await node.first().boundingBox({ timeout: 3000 }); } catch { /* 2D 下卡片可能收起 */ }
  if (box2d) {
    const sx = box2d.x + box2d.width / 2, sy = box2d.y + box2d.height / 2;
    await p.mouse.move(sx, sy); await p.mouse.down();
    for (let i = 1; i <= 5; i++) await p.mouse.move(sx + i * 14, sy);
    await p.mouse.up();
    await p.waitForTimeout(500);
  }
  const after2dCard = await cardOf('crd-free');
  const after2d = after2dCard?.anchor;
  await p.keyboard.press('Escape');
  await p.waitForTimeout(800);
  const cam2d = await camOf();
  A('A6 2D 内容模式里卡片仍可拖动（模型仍 3D）',
    !!box2d && !!before2d && !!after2d && (dist(before2d, after2d) > 0.02 || offMoved(before2dCard, after2dCard)),
    JSON.stringify({ box2d: !!box2d, moved: before2d && after2d ? +dist(before2d, after2d).toFixed(3) : null, offMoved: offMoved(before2dCard, after2dCard) }));

  // A7 自动保存落库
  let persisted = null;
  for (let i = 0; i < 20; i++) {
    const cur = await api(`/scenes/${scene}`);
    const d = cur.body?.data ?? cur.body;
    const fc = (d?.data?.cards ?? d?.cards ?? []).find((x) => x.id === 'crd-free');
    if (fc && after2dCard && dist(fc.anchor, after2dCard.anchor) < 1e-6 && !offMoved(fc, after2dCard)) { persisted = { anchor: fc.anchor, offsetPx: fc.offsetPx ?? null }; break; }
    await p.waitForTimeout(600);
  }
  A('A7 拖动结果自动保存落库', !!persisted, JSON.stringify({ persisted }));

  // A8 拖动中显示实时坐标 HUD；A9 写入按 rAF 合帧（写入数 < 指针 move 数）
  const hbox = await node.first().boundingBox();
  let hudDuring = false, hudText = '', writes = 0, moves = 30;
  if (hbox) {
    const sx = hbox.x + hbox.width / 2, sy = hbox.y + hbox.height / 2;
    await p.evaluate(() => { window.__cardDragWrites = 0; });
    await p.mouse.move(sx, sy);
    await p.mouse.down();
    for (let i = 1; i <= moves; i++) await p.mouse.move(sx + i * 2, sy - i * 1);
    hudDuring = (await p.locator('.sc-carddrag-hud').count()) > 0;
    hudText = (await p.locator('.sc-carddrag-hud').textContent().catch(() => '')) || '';
    await p.mouse.up();
    await p.waitForTimeout(500);
    writes = await p.evaluate(() => window.__cardDragWrites || 0);
  }
  const hudAfter = await p.locator('.sc-carddrag-hud').count();
  A('A8 拖动中显示实时坐标 HUD，松手收起', hudDuring && hudText.includes('X ') && hudText.includes('Y ') && hudAfter === 0, JSON.stringify({ hudDuring, hudText: hudText.slice(0, 40), hudAfter }));
  A('A9 拖动期间不写文档（松手一次提交，避免逐帧重渲染）', writes === 0, JSON.stringify({ writes, moves }));

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* 软删失败不影响结论 */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
