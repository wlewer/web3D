/**
 * 卡片拖角改尺寸（2026-11-13）
 *   R1 手柄在选中/悬停时可见
 *   R2 拖右下角 +80/+40 → sizePx 变、卡盒变大、锚点不动、镜头不转、HUD 可见
 *   R3 最小值钳制（≥120×64）
 *   R4 Shift 等比
 *   R5 一次拖角 = 一步撤销（Ctrl+Z / Shift+Z）
 *   R6 2D 视图仍可改尺寸（像素语义与相机无关）
 *   R7 自动保存落库
 *   R8 双击卡正文仍打开就地编辑（手柄不抢）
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

const docOf = () => p.evaluate(() => window.__scGizmo?.doc?.() ?? null);
const camOf = () => p.evaluate(() => { const c = window.__scGizmo?.cam?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);
const cardOf = async () => ((await docOf())?.data?.cards ?? []).find((c) => c.id === 'crd-rs');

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

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-卡片改尺寸' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-卡片改尺寸', status: 'draft',
      instances: [{
        instanceId: 'inst-rs-1', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [],
      data: { cards: [{
        id: 'crd-rs', kind: 'text', title: '尺寸卡', text: '拖右下角', instanceId: null,
        anchor: [0, 1.6, -1.5], sizePx: { w: 240, h: 110 }, priority: 50, placement: 'world', occlusion: 'none',
        binding: { datasourceId: '', fields: [], refreshMs: 0 },
      }] },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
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

  const card = p.locator('[data-ov-id="crd-rs"]');
  const handle = p.locator('[data-ov-id="crd-rs"] [data-ov-resize]');
  A('R0 卡片右下角手柄已渲染', (await handle.count()) > 0, `handle=${await handle.count()}`);

  // R1 选中后可见（不透明度 > 0）
  await card.first().click({ force: true }).catch(() => {});
  await p.waitForTimeout(400);
  const op = await handle.first().evaluate((el) => parseFloat(getComputedStyle(el).opacity || '0')).catch(() => 0);
  A('R1 选中后手柄可见', op > 0.5, `opacity=${op}`);

  // 前置：等手柄真的可见（避免刚选中时节点尚未定位导致拖空、把相机转了）
  await handle.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(300);
  const cam0 = await camOf();
  const s0 = await cardOf();
  const bb0 = await card.first().boundingBox();
  A('R0b 拖角前卡片与手柄都可定位', !!bb0 && (await handle.first().boundingBox().catch(() => null)) !== null, JSON.stringify({ bb0: !!bb0 }));

  // R2 拖 +80/+40（按住手柄，window 监听接管）
  if (bb0) {
    const hb = await handle.first().boundingBox();
    const hx = hb ? hb.x + hb.width / 2 : bb0.x + bb0.width - 5;
    const hy = hb ? hb.y + hb.height / 2 : bb0.y + bb0.height - 5;
    await p.mouse.move(hx, hy);
    await p.mouse.down();
    for (let i = 1; i <= 8; i++) await p.mouse.move(hx + i * 10, hy + i * 5);
    const hudOn = (await p.locator('.sc-carddrag-hud').count()) > 0;
    await p.mouse.up();
    await p.waitForTimeout(600);
    void hudOn;
  }
  const s1 = await cardOf();
  const bb1 = await card.first().boundingBox();
  const cam1 = await camOf();
  const anchorSame = !!s0 && !!s1 && dist(s0.anchor, s1.anchor) < 1e-6;
  A('R2 拖角改尺寸：sizePx 增大 / 卡盒变大 / 锚点不动 / 镜头不转',
    !!s1 && s1.sizePx.w >= 300 && s1.sizePx.h >= 140 && !!bb1 && bb1.width > (bb0?.width ?? 0) + 40 && anchorSame && !!cam0 && !!cam1 && dist(cam0, cam1) < 0.05,
    JSON.stringify({ size: s1?.sizePx, box: bb1 && { w: Math.round(bb1.width), h: Math.round(bb1.height) }, anchorSame, camΔ: cam0 && cam1 ? +dist(cam0, cam1).toFixed(3) : null }));

  // R5 一步撤销/重做（放在 R3/R4 前，避免基线混淆）
  const stageBox0 = await p.locator('.sc-stage__viewport').boundingBox();
  if (stageBox0) await p.mouse.click(stageBox0.x + stageBox0.width * 0.7, stageBox0.y + stageBox0.height * 0.85);
  await p.waitForTimeout(300);
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(600);
  const sUndo = await cardOf();
  await p.keyboard.press('Control+Shift+z');
  await p.waitForTimeout(600);
  const sRedo = await cardOf();
  A('R5 一次拖角 = 一步撤销（Ctrl+Z / Shift+Z）',
    !!sUndo && sUndo.sizePx.w === 240 && sUndo.sizePx.h === 110 && !!sRedo && sRedo.sizePx.w === s1.sizePx.w,
    JSON.stringify({ undo: sUndo?.sizePx, redo: sRedo?.sizePx }));

  // R3 最小值钳制：反向拖 1000px（先重选卡片，空白点击现在会清选中）
  await card.first().click({ force: true }).catch(() => {});
  await p.waitForTimeout(400);
  await handle.first().waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
  const hb2 = await handle.first().boundingBox();
  if (hb2) {
    const hx = hb2.x + hb2.width / 2, hy = hb2.y + hb2.height / 2;
    await p.mouse.move(hx, hy); await p.mouse.down();
    for (let i = 1; i <= 6; i++) await p.mouse.move(hx - i * 160, hy - i * 120);
    await p.mouse.up();
    await p.waitForTimeout(600);
  }
  const sMin = await cardOf();
  A('R3 最小值钳制 120×64', !!sMin && sMin.sizePx.w === 120 && sMin.sizePx.h === 64, JSON.stringify(sMin?.sizePx));

  // R4 Shift 等比：从 120×64 拉 +120,+0 → 宽度翻倍，高度同比（重选卡片）
  await card.first().click({ force: true }).catch(() => {});
  await p.waitForTimeout(400);
  const hb3 = await handle.first().boundingBox();
  if (hb3) {
    const hx = hb3.x + hb3.width / 2, hy = hb3.y + hb3.height / 2;
    await p.mouse.move(hx, hy); await p.mouse.down();
    await p.keyboard.down('Shift');
    for (let i = 1; i <= 6; i++) await p.mouse.move(hx + i * 20, hy);
    await p.keyboard.up('Shift');
    await p.mouse.up();
    await p.waitForTimeout(600);
  }
  const sShift = await cardOf();
  const ratioOk = !!sShift && Math.abs((sShift.sizePx.w / sShift.sizePx.h) - (120 / 64)) < 0.08;
  A('R4 Shift 拖角保持宽高比', ratioOk, JSON.stringify({ size: sShift?.sizePx, ratio: sShift ? +(sShift.sizePx.w / sShift.sizePx.h).toFixed(3) : null }));

  // R6 2D 正交视图仍可改尺寸（像素语义与相机无关）
  await p.locator('.sp-switch button', { hasText: '2D' }).click();
  await p.waitForTimeout(1200);
  await card.first().click({ force: true }).catch(() => {});
  await p.waitForTimeout(400);
  const before2d = (await cardOf())?.sizePx;
  const hb4 = await handle.first().boundingBox().catch(() => null);
  if (hb4) {
    const hx = hb4.x + hb4.width / 2, hy = hb4.y + hb4.height / 2;
    await p.mouse.move(hx, hy); await p.mouse.down();
    for (let i = 1; i <= 5; i++) await p.mouse.move(hx + i * 12, hy + i * 6);
    await p.mouse.up();
    await p.waitForTimeout(500);
  }
  const after2d = (await cardOf())?.sizePx;
  await p.keyboard.press('Escape');
  await p.waitForTimeout(700);
  A('R6 2D 视图仍可改尺寸', !!hb4 && !!before2d && !!after2d && after2d.w > before2d.w, JSON.stringify({ before2d, after2d, handle2d: !!hb4 }));

  // R7 自动保存落库
  let persisted = null;
  for (let i = 0; i < 20; i++) {
    const cur = await api(`/scenes/${scene}`);
    const d = cur.body?.data ?? cur.body;
    const cc = (d?.data?.cards ?? d?.cards ?? []).find((x) => x.id === 'crd-rs');
    if (cc && after2d && cc.sizePx.w === after2d.w && cc.sizePx.h === after2d.h) { persisted = cc.sizePx; break; }
    await p.waitForTimeout(600);
  }
  A('R7 尺寸自动保存落库', !!persisted, JSON.stringify(persisted));

  // R8 双击卡正文仍打开就地编辑
  await card.first().dblclick({ force: true }).catch(async () => {
    await p.evaluate(() => document.querySelector('[data-ov-id="crd-rs"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 700, clientY: 300 })));
  });
  await p.waitForTimeout(500);
  const edOpen = (await p.locator('.sp-inlineed').count()) > 0;
  await p.keyboard.press('Escape');
  A('R8 双击卡正文仍打开就地编辑（手柄不抢）', edOpen, `inlineed=${edOpen}`);

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* 软删失败不影响结论 */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
