/**
 * 选中卡片的就地操作条（2026-11-13）
 *   C1 选中卡 → 卡上方出现操作条（编辑/复制/对准/删除），不越出视口
 *   C2 「编辑」打开就地编辑浮层
 *   C3 「复制」新增同内容卡（右移 0.3），一次撤销可回退
 *   C4 「对准」镜头飞近卡片（卡锚点不变）
 *   C5 「删除」移除卡片，Ctrl+Z 可撤销
 *   C6 拖卡过程中操作条隐藏（不与拖动抢）
 *   C7 全链路点击不改变卡片锚点（除对准只改镜头）
 *   C8 展厅不渲染操作条（只读）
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
const cards = async () => ((await docOf())?.data?.cards ?? []);
const cardById = async (id) => (await cards()).find((c) => c.id === id);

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

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-卡片操作条' }) });
  scene = (c.body.data || c.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-卡片操作条', status: 'draft',
      instances: [{
        instanceId: 'inst-act-2', model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.4], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [],
      data: { cards: [{
        id: 'crd-act', kind: 'text', title: '操作条', text: '点我', instanceId: null,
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

  const node = p.locator('[data-ov-id="crd-act"]');
  await node.first().click({ force: true });
  await p.waitForTimeout(400);

  const bar = p.locator('[data-ov-id="crd-act"] .ov-actions');
  const barBox = await bar.boundingBox().catch(() => null);
  const nodeBox = await node.first().boundingBox();
  const vp = await p.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const inView = !!barBox && barBox.x >= 0 && barBox.y >= 0 && barBox.x + barBox.width <= vp.w + 1 && barBox.y + barBox.height <= vp.h + 1;
  const above = !!(barBox && nodeBox) && barBox.y + barBox.height <= nodeBox.y + 2;
  const acts = await bar.locator('button[data-act]').evaluateAll((els) => els.map((e) => e.getAttribute('data-act'))).catch(() => []);
  await p.screenshot({ path: 'tests/out/spatial/ACTIONS-card.png' });
  A('C1 操作条贴住卡片顶部、图标齐全、不出视口',
    inView && above && ['edit', 'copy', 'focus', 'delete'].every((t) => acts.includes(t)) && !!barBox && !!nodeBox && nodeBox.y - (barBox.y + barBox.height) <= 4,
    JSON.stringify({ acts, barBox, nodeY: nodeBox?.y, gap: nodeBox && barBox ? +(nodeBox.y - (barBox.y + barBox.height)).toFixed(1) : null, inView, above }));

  const a0 = (await cardById('crd-act'))?.anchor;
  const cam0 = await camOf();

  // C2 编辑
  await bar.locator('button[data-act="edit"]').click();
  await p.waitForTimeout(600);
  const edOpen = (await p.locator('.sp-inlineed').count()) > 0;
  await p.keyboard.press('Escape');
  await p.waitForTimeout(400);
  A('C2 「编辑」打开就地编辑浮层', edOpen, `inlineed=${edOpen}`);

  // C3 复制
  await bar.locator('button[data-act="copy"]').click();
  await p.waitForTimeout(700);
  const afterCopy = await cards();
  const copy = afterCopy.find((x) => x.id !== 'crd-act');
  const copyOk = afterCopy.length === 2 && !!copy && Math.abs(copy.anchor[0] - ((a0?.[0] ?? 0) + 0.3)) < 1e-6;
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(600);
  const afterUndoCopy = (await cards()).length;
  A('C3 「复制」新增同内容卡（右移 0.3），一次撤销可回退', copyOk && afterUndoCopy === 1, JSON.stringify({ count: afterCopy.length, copyAnchor: copy?.anchor, afterUndoCopy }));

  // C4 对准：镜头飞近，锚点不变
  await node.first().click({ force: true });
  await p.waitForTimeout(300);
  const camBefore = await camOf();
  await p.locator('[data-ov-id="crd-act"] .ov-actions button[data-act="focus"]').click();
  await p.waitForTimeout(1500);
  const camAfter = await camOf();
  const a1 = (await cardById('crd-act'))?.anchor;
  const camMoved = camBefore && camAfter ? dist(camBefore, camAfter) : 0;
  A('C4 「对准」镜头飞近且卡片锚点不变', camMoved > 0.5 && !!a0 && !!a1 && dist(a0, a1) < 1e-6, `camMoved=${camMoved.toFixed(2)}`);

  // C5 删除 + 撤销
  await p.locator('[data-ov-id="crd-act"] .ov-actions button[data-act="delete"]').click().catch(async () => {
    await p.evaluate(() => [...document.querySelectorAll('.ov-actions button')].find((b2) => b2.textContent?.includes('删除'))?.click());
  });
  await p.waitForTimeout(600);
  const afterDel = (await cards()).length;
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(600);
  const afterUndoDel = (await cards()).length;
  A('C5 「删除」移除卡片，Ctrl+Z 可撤销', afterDel === 0 && afterUndoDel === 1, JSON.stringify({ afterDel, afterUndoDel }));

  // C6 拖卡时操作条隐藏
  await node.first().click({ force: true });
  await p.waitForTimeout(300);
  const nbox = await node.first().boundingBox();
  let barDuringDrag = -1;
  if (nbox) {
    const sx = nbox.x + nbox.width / 2, sy = nbox.y + nbox.height / 2;
    await p.mouse.move(sx, sy); await p.mouse.down();
    for (let i = 1; i <= 5; i++) await p.mouse.move(sx + i * 12, sy);
    barDuringDrag = await p.locator('.ov-actions').count();
    await p.mouse.up();
    await p.waitForTimeout(500);
  }
  const barAfterDrag = await p.locator('.ov-actions').count();
  A('C6 拖卡过程中操作条隐藏、松手恢复', barDuringDrag === 0 && barAfterDrag === 1, JSON.stringify({ barDuringDrag, barAfterDrag }));

  // C7 点击操作条（编辑/对准）前后，卡片锚点不变
  const a2 = (await cardById('crd-act'))?.anchor;
  await p.locator('[data-ov-id="crd-act"] .ov-actions button[data-act="edit"]').click();
  await p.waitForTimeout(500);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  await p.locator('[data-ov-id="crd-act"] .ov-actions button[data-act="focus"]').click().catch(() => {});
  await p.waitForTimeout(1200);
  const a3 = (await cardById('crd-act'))?.anchor;
  A('C7 点击操作条不误改卡片锚点', !!a2 && !!a3 && dist(a2, a3) < 1e-6, JSON.stringify({ before: a2, after: a3 }));

  // C8 展厅只读：无操作条
  await p.goto('about:blank');
  await p.waitForTimeout(400);
  const pub = await api(`/scenes/${scene}/publish`, { method: 'POST' });
  const pt = pub.body?.publishToken ?? '';
  await p.goto(`${WEB}/showroom?scene=${scene}${pt ? `&pt=${encodeURIComponent(pt)}` : ''}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(9000);
  const shBar = await p.locator('.ov-actions').count();
  A('C8 展厅无操作条（只读）', shBar === 0, `actions=${shBar} publish=${pub.status}`);

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* 软删失败不影响结论 */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
