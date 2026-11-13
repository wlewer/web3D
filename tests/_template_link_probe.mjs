/**
 * 模板自带交互按钮 · 作者路径端到端（2026-11-13 凌晨）
 *   后台模板包登记「点击跳转」→ 编辑器组件库选中落位 → 面板自动带 interaction.openUrl →
 *   编辑器交互预览可点 → 发布快照透传 → 展厅点击打开链接且镜头不漂移。
 * 临时模板包 + 临时场景，结束全部删除；不碰真实数据。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
const LINK = 'http://localhost:8000/docs';
const PACK_NAME = '探针·带跳转海报';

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
let scene = null, packId = '';

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  // 临时模板包：登记「点击跳转」+ 版式令牌
  const pk = await api('/template-packs', {
    method: 'POST', body: JSON.stringify({
      kind: 'poster', name: PACK_NAME, desc: '探针包·带跳转', assetUrl: '/app/scene-notes/0c67f218d04143d38bbcdf9f3ae5cef2.jpg', thumbUrl: '',
      size: { w: 1.4, h: 0.9 }, text: '', audioMode: 'near', enabled: true, sort: 1, variant: 'landscape',
      extra: { link: LINK, layout: { preset: 'bold', accent: '#d8b46a' } },
    }),
  });
  packId = (pk.body?.data ?? pk.body)?.id ?? '';
  A('T0 临时模板包创建（含 link + layout）', pk.status === 200 || pk.status === 201, `status=${pk.status} id=${packId}`);

  const rr = await api(`/models/${ROOM}`); const d = rr.body?.data ?? rr.body;
  const ir = await api(`/models/${INST}`); const inst = ir.body?.data ?? ir.body;
  const sc = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-模板跳转' }) });
  scene = (sc.body.data || sc.body).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-模板跳转', status: 'draft', data: { cards: [] }, panels: [],
      instances: [{ instanceId: 'inst-tpl-1', model: { modelId: inst.id, name: inst.name, url: `http://localhost:8000${inst.model_url}`, format: 'glb' }, alias: '展品', transform: { position: [0, 0.6, -3.2], rotation: [0, 0, 0], scale: 1 }, fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null }],
      room: { model: { modelId: d.id, name: d.name, url: `http://localhost:8000${d.stream_url || d.model_url}`, format: String(d.format), streaming: true, modelTransform: d.metadata_json?.renderConfig?.modelTransform, cameraParams: d.camera_params }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }, defaultCamera: { position: [0, 1.4, 1.8], target: [0, 1.3, -1.8], fov: 62 }, description: '' },
    }),
  });

  await p.goto(`${WEB}/spatial-editor?scene=${scene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); });
    if (ok) break; await p.waitForTimeout(1200);
  }
  await p.waitForTimeout(2000);
  const stage = await p.locator('.sc-stage__viewport').boundingBox();

  // 打开组件库 → 海报 → 点带跳转的模板卡
  let armed = false;
  for (let k = 0; k < 4 && !armed; k++) {
    await p.locator('.sp-rail__btn', { hasText: '组件' }).click({ force: true }).catch(() => {});
    await p.waitForTimeout(450);
    const tab = p.locator('.sp-flyout .sp-tab', { hasText: '海报' });
    if (await tab.isVisible().catch(() => false)) {
      await tab.click({ timeout: 4000 }).catch(() => {});
      await p.waitForTimeout(500);
      const card = p.locator('.sp-flyout .sp-card', { hasText: PACK_NAME }).first();
      if (await card.isVisible().catch(() => false)) { await card.click({ timeout: 4000 }).catch(() => {}); armed = true; }
    }
  }
  A('T1 组件库出现后台登记的模板', armed, `armed=${armed}`);
  const x = p.locator('.sp-flyout__x'); if (await x.isVisible().catch(() => false)) await x.click();
  await p.waitForTimeout(250);
  await p.mouse.click(stage.x + stage.width * 0.5, stage.y + stage.height * 0.5);
  await p.waitForTimeout(1200);

  const doc = await p.evaluate(() => window.__scGizmo?.doc?.() ?? {});
  const panel = (doc.panels ?? [])[0];
  A('T2 落位后面板自动带「打开网页」动作', panel?.interaction?.onClick === 'openUrl' && panel?.interaction?.url === LINK, JSON.stringify(panel?.interaction));
  A('T3 模板版式令牌随落位写入', panel?.layout?.preset === 'bold' && panel?.layout?.accent === '#d8b46a', JSON.stringify(panel?.layout));

  // 编辑器交互预览：点它 → 新标签
  const btn = p.locator('.sp-dock .sp-tool[aria-label*="交互预览"]').first();
  let on = false;
  if (await btn.count()) { await btn.click({ force: true }); await p.waitForTimeout(400); on = (await btn.getAttribute('aria-pressed')) === 'true'; }
  const aim = await p.evaluate(() => {
    const g = window.__scGizmo; const cam = g?.cam?.();
    const cv = document.querySelector('.sc-stage__viewport canvas');
    const pn = (g?.doc?.().panels ?? [])[0];
    if (!cam || !cv || !pn) return null;
    const r = cv.getBoundingClientRect();
    const v = g.panelAnchor(pn.id);
    if (!v) return null;
    const vec = new (cam.position.constructor)(v[0], v[1], v[2]);
    vec.project(cam);
    return { x: r.left + (vec.x * 0.5 + 0.5) * r.width, y: r.top + (-vec.y * 0.5 + 0.5) * r.height };
  });
  let edUrl = '';
  if (on && aim) {
    const [pop] = await Promise.all([
      ctx.waitForEvent('page', { timeout: 6000 }).catch(() => null),
      p.mouse.click(aim.x, aim.y),
    ]);
    if (pop) { edUrl = pop.url(); await pop.close().catch(() => {}); }
  }
  A('T4 编辑器交互预览里点模板海报 → 打开登记链接', edUrl.includes('localhost:8000/docs'), `interact=${on} url=${edUrl || '(none)'}`);

  // 先离开编辑器再发布：编辑器还在页面里时自动保存会继续 PUT（含 status=draft），
  // 会把刚发布的状态覆盖回草稿（实测公共清单 404）。真实流程也是「编辑完再发布」。
  await p.goto('about:blank');
  await p.waitForTimeout(400);

  // 落位是自动保存（防抖）：发布前必须等文档真的落库，否则发布快照里没有这块面板
  let persisted = 0;
  for (let i = 0; i < 24; i++) {
    const cur = await api(`/scenes/${scene}`);
    persisted = ((cur.body?.data ?? cur.body)?.panels ?? []).length;
    if (persisted > 0) break;
    await p.waitForTimeout(500);
  }
  A('T5a 落位面板已落库（自动保存生效）', persisted > 0, `panels=${persisted}`);

  // 发布 → 展厅
  const save = await api(`/scenes/${scene}/publish`, { method: 'POST' });
  A('T5 场景发布成功', save.status === 200, `status=${save.status}`);
  const pt = save.body?.publishToken ?? '';
  const mf = await api(`/scenes/public/${scene}/manifest`);
  const mp = (mf.body?.data?.panels ?? mf.body?.panels ?? [])[0];
  A('T5b 发布快照带着模板动作', mp?.interaction?.url === LINK, `status=${mf.status} panels=${(mf.body?.data?.panels ?? mf.body?.panels ?? []).length} interaction=${JSON.stringify(mp?.interaction)}`);

  await p.goto(`${WEB}/showroom?scene=${scene}${pt ? `&pt=${encodeURIComponent(pt)}` : ''}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(9000);
  const camOf = () => p.evaluate(() => { const c = window.__viewer?.current?.getCamera?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
  const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);
  const wa = mp?.worldAnchor;
  const cam0 = await camOf();
  let shUrl = '';
  if (wa) {
    const aim2 = await p.evaluate((pt2) => {
      const cam = window.__viewer?.current?.getCamera?.();
      const st = document.querySelector('.sr-stage');
      if (!cam || !st) return null;
      cam.updateMatrixWorld();
      const v = cam.position.clone().set(pt2[0], pt2[1], pt2[2]).project(cam);
      const r = st.getBoundingClientRect();
      return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height };
    }, wa);
    if (aim2) {
      for (const [dx, dy] of [[0, 0], [12, 0], [-12, 0], [0, 12], [0, -12]]) {
        const [np] = await Promise.all([
          ctx.waitForEvent('page', { timeout: 3000 }).catch(() => null),
          p.mouse.click(aim2.x + dx, aim2.y + dy),
        ]);
        if (np) { shUrl = np.url(); await np.close().catch(() => {}); break; }
        await p.waitForTimeout(300);
      }
    }
  }
  await p.waitForTimeout(1000);
  const cam1 = await camOf();
  A('T6 展厅点模板海报 → 打开登记链接且镜头不漂移', shUrl.includes('localhost:8000/docs') && !!cam0 && !!cam1 && dist(cam0, cam1) < 0.35,
    `url=${shUrl || '(none)'} drift=${cam0 && cam1 ? dist(cam0, cam1).toFixed(3) : 'n/a'}`);

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* 软删失败不影响结论 */ }
  try { if (packId) await api(`/template-packs/${packId}`, { method: 'DELETE' }); } catch { /* 模板包清理失败不改变结论 */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
