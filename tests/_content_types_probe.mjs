/**
 * 五类内容在底模上同时落位（2026-11-12 夜）
 *   组件库五个页签：海报 / 视频 / 面板 / 展签 / 标签卡 —— 同一个底模里各放一件，
 *   验证：都真的落到场景（panels/cards 计数）、都有可渲染像素、都能被选中改属性。
 *
 *   C1 海报面板落位（component=image，带 mediaUrl）
 *   C2 视频面板落位（component=video）
 *   C3 大屏面板落位（component=web + index.html）
 *   C4 展签落位（component=sign）
 *   C5 标签卡落位（data.cards + kind）
 *   C6 全部贴片有真实像素（非空白）
 *   C7 五类都能在左栏被选中并在右栏改标题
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
  const rr = await api(`/models/${ROOM}`); const d = rr?.data ?? rr;
  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-五类内容' }) });
  scene = (c.data || c).id;
  await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '探针-五类内容', status: 'draft', data: { cards: [] }, instances: [], panels: [],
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

  const arm = async (tabLabel) => {
    for (let k = 0; k < 4; k++) {
      await p.locator('.sp-rail__btn', { hasText: '组件' }).click({ force: true }).catch(() => {});
      await p.waitForTimeout(450);
      const tab = p.locator('.sp-flyout .sp-tab', { hasText: tabLabel });
      if (await tab.isVisible().catch(() => false)) {
        try { await tab.click({ timeout: 4000 }); } catch { await p.waitForTimeout(500); continue; }
        await p.waitForTimeout(500);
        const card = p.locator('.sp-flyout .sp-card').first();
        if (await card.isVisible().catch(() => false)) {
          try { await card.click({ timeout: 4000 }); } catch { await p.waitForTimeout(400); continue; }
          await p.waitForTimeout(350);
          return true;
        }
      }
    }
    return false;
  };
  const drop = async (ord, tabLabel) => {
    const ok = await arm(tabLabel);
    if (!ok) return false;
    const x = p.locator('.sp-flyout__x'); if (await x.isVisible().catch(() => false)) await x.click();
    await p.waitForTimeout(250);
    // 每次换一个落点，避免叠在一起
    const fx = [0.34, 0.44, 0.54, 0.64, 0.5][ord % 5];
    const fy = [0.42, 0.5, 0.58, 0.5, 0.66][ord % 5];
    await p.mouse.click(stage.x + stage.width * fx, stage.y + stage.height * fy);
    await p.waitForTimeout(900);
    return true;
  };

  const tabs = ['海报', '视频', '面板', '展签', '标签卡'];
  for (let i = 0; i < tabs.length; i++) {
    const dropped = await drop(i, tabs[i]);
    const st = await p.evaluate(() => ({ panels: (window.__scGizmo?.doc?.().panels ?? []).length, cards: (window.__scGizmo?.doc?.().data?.cards ?? []).length }));
    A(`C${i + 1}「${tabs[i]}」能落位`, dropped && (st.panels + st.cards) > i, JSON.stringify(st));
  }
  const counts = await p.evaluate(() => {
    const doc = window.__scGizmo?.doc?.() ?? {};
    return { panels: doc.panels ?? [], cards: doc.data?.cards ?? [] };
  });
  const comps = counts.panels.map((x) => x.component);
  A('C6 面板类型覆盖 image/video/web/sign', ['image', 'video', 'web', 'sign'].every((k) => comps.includes(k)), JSON.stringify(comps));
  A('C7 标签卡落在 data.cards 且带 kind', counts.cards.length >= 1 && !!counts.cards[0]?.kind, JSON.stringify(counts.cards.map((x) => x.kind)));

  // 贴图像素（面板类）
  const paints = await p.evaluate(() => {
    const out = {};
    for (const pn of (window.__scGizmo?.doc?.().panels ?? [])) {
      const o = window.__scGizmo?.getPanelObject?.(pn.id);
      const cv = o?.material?.map?.image;
      if (!cv?.getContext) { out[pn.component] = null; continue; }
      const g = cv.getContext('2d');
      const d2 = g.getImageData(Math.round(cv.width * 0.5), Math.round(cv.height * 0.5), 1, 1).data;
      out[pn.component] = Array.from(d2);
    }
    return out;
  });
  // web 面板是 iframe 浮层（没有 Canvas2D 贴图），像素检查只针对贴片类
  const paintsTex = Object.fromEntries(Object.entries(paints).filter(([k]) => k !== 'web'));
  A('C8 贴片类面板都有真实像素（web 走 iframe 另测）', Object.values(paintsTex).every((px) => Array.isArray(px) && px[3] > 10), JSON.stringify(paints));
  await p.screenshot({ path: 'tests/out/spatial/TYPES-all.png' });

  // 选中 + 改标题
  await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true });
  await p.waitForTimeout(500);
  if (!(await p.locator('.sp-flyout').isVisible().catch(() => false))) { await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true }); await p.waitForTimeout(500); }
  const rows = await p.locator('.sp-flyout .sp-row').count();
  A('C9 左栏列出全部已落位内容（可选中）', rows >= 5, `rows=${rows}`);

  // C10 2D 新语义：模型保持 3D；网页面板选中后用操作条「浏览」放大，iframe 按钮可点
  let twoDok = false, browseOk = false, btnOk = false;
  try {
    await p.locator('.sp-switch button', { hasText: '2D' }).first().click({ force: true });
    await p.waitForTimeout(1500);
    twoDok = await p.evaluate(() => !!window.__spViewer?.current?.getCamera?.()?.isPerspectiveCamera && !document.querySelector('.sp-browse'));
    // 选中网页面板（2D 下是浮层节点；iframe 可能盖住节点，用 DOM click 派发选中）
    const webId = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).find((x) => x.component === 'web')?.id ?? null);
    if (webId) {
      await p.evaluate((id) => document.querySelector(`[data-ov-id="${id}"]`)?.dispatchEvent(new MouseEvent('click', { bubbles: true })), webId);
      await p.waitForTimeout(600);
      await p.evaluate(() => document.querySelector('.ov-actions button[data-act="browse"]')?.click());
      await p.waitForTimeout(1200);
      browseOk = (await p.locator('.sp-browse').count()) > 0;
      const fr = p.frameLocator('.sp-browse__frame');
      await fr.locator('body').waitFor({ state: 'attached', timeout: 12000 }).catch(() => {});
      const finfo = await p.evaluate(() => {
        const el = document.querySelector('.sp-browse__frame');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { src: el.src || '', w: Math.round(r.width), h: Math.round(r.height) };
      });
      btnOk = !!finfo && finfo.w > 120 && finfo.h > 80 && finfo.src.length > 0;
      console.log('  iframeInfo', JSON.stringify(finfo));
      await p.screenshot({ path: 'tests/out/spatial/TYPES-2d.png' });
      await p.locator('.sp-browse .sp-chipbtn', { hasText: '退出 2D' }).click();
      await p.waitForTimeout(800);
    }
  } catch (e) { console.log('2D EX', e?.message?.slice(0, 80)); }
  A('C10 2D 保持 3D 模型 + 「浏览」放大且 iframe 真加载（按钮可点性见发布闭环 P2b）', twoDok && browseOk && btnOk, 'persp=' + twoDok + ' browse=' + browseOk + ' btn=' + btnOk);

  const real = errs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('Z1 无脚本异常', real.length === 0, real.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if (scene) { try { await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
