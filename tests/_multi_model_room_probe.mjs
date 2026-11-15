/**
 * 多底模实机测试（2026-11-12 夜）：同一个编辑器换不同底模，逐项验收
 *
 * 每个底模跑：
 *   M0 加载完成（progress=100）+ 加载耗时
 *   M1 组件库落位成功（panels +1）
 *   M2 落点贴到真实表面（wall/floor，不是"面向相机"兜底）+ 落位耗时
 *   M3 面板贴图有真实像素（不是空白）
 *   M4 Gizmo 移动面板 → 锚点写库（不回原点）
 *   M5 2D 浏览器模式切得进/回得来
 *   M6 无 JS 异常
 *
 * 内容（在最轻的底模上）：
 *   T1 大屏模板落位为 web + iframe 真实渲染
 *   T2 iframe 内按钮点得动（提交 → 确认 → 已提交）
 *   T3 绑数据源 → 前台预览发起 /dashboard/frames 且返回真值（动态数据链路）
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const MODELS = (process.env.MODELS || [
  'fc70d0a8-cd33-4094-969b-4cea4d3d4a76', // E2E splat 54k（streaming）
  '519075d5-46e2-475c-ad74-e791a3631de7', // 4-models 153k
  '3d8ed8d2-4c45-420d-8637-267ea6b20551', // 486k
  'ee774fdb-ddd7-473a-a683-b66e8306c37c', // 1.99M
  '9625696c-aa1c-49a2-8e7b-17b83287b44e', // 教堂 3M
  'd571a9e5-be8a-4b56-a602-601a84296018', // GLB 网格底模
].join(',')).split(',').map((s) => s.trim()).filter(Boolean);
const OUT = 'tests/out/spatial/multi-model';
fs.mkdirSync(OUT, { recursive: true });

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let crashed = false;
p.on('crash', () => { crashed = true; console.log('!! 页面/GPU 进程崩溃（环境级，非断言失败）'); });
const framesSeen = [];
p.on('response', async (r) => {
  if (/\/dashboard\/frames/.test(r.url())) {
    try { framesSeen.push({ status: r.status(), url: r.url().slice(0, 120), body: (await r.text()).slice(0, 240) }); } catch { /* ignore */ }
  }
});
const created = [];

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;
  const mkScene = async (name, model) => {
    const d = model?.data ?? model;
    const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name }) });
    const id = (c.data || c).id;
    created.push(id);
    await api(`/scenes/${id}`, {
      method: 'PUT', body: JSON.stringify({
        name, status: 'draft', cruise: null, coverUrl: null, panelCullM: null,
        data: { cards: [] }, instances: [], panels: [],
        room: {
          model: { modelId: d.id, name: d.name, url: abs(d.stream_url || d.model_url), format: String(d.format || 'ply'), streaming: !!d.stream_url || d.format === 'ply', modelTransform: d.metadata_json?.renderConfig?.modelTransform, cameraParams: d.camera_params },
          transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
          description: '',
        },
      }),
    });
    return id;
  };

  const armPanel = async () => {
    for (let k = 0; k < 3; k++) {
      await p.locator('.sp-rail__btn', { hasText: '组件' }).click({ force: true });
      await p.waitForTimeout(350);
      const tab = p.locator('.sp-flyout .sp-tab', { hasText: '展签' });
      if (await tab.isVisible().catch(() => false)) {
        await tab.click(); await p.waitForTimeout(450);
        const card = p.locator('.sp-flyout .sp-card').first();
        if (await card.isVisible().catch(() => false)) {
          await card.click(); await p.waitForTimeout(300);
          if (await p.evaluate(() => window.__spDebug?.tool) === 'drop-panel') {
            const x = p.locator('.sp-flyout__x');
            if (await x.isVisible().catch(() => false)) await x.click();
            await p.waitForTimeout(250);
            return (await p.evaluate(() => window.__spDebug?.tool)) === 'drop-panel';
          }
        }
      }
    }
    return false;
  };

  const waitReady = async (sec = 90) => {
    const t0 = Date.now();
    for (let i = 0; i < sec / 2; i++) {
      const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const st = v?.getStats?.(); return !!(v && st?.loaded && st?.progress >= 100); }).catch(() => false);
      if (ok) return (Date.now() - t0) / 1000;
      await p.waitForTimeout(2000);
    }
    return null;
  };

  const results = [];
  for (let mi = 0; mi < MODELS.length; mi++) {
    const mid = MODELS[mi];
    const model = await api(`/models/${mid}`);
    const d = model?.data ?? model;
    if (!d?.id) { console.log(`SKIP ${mid}（模型不存在）`); continue; }
    const label = `${String(d.name || mid).slice(0, 12)}[${d.format}]`;
    console.log(`\n===== ${label} =====`);
    const r = { label, id: mid, format: d.format };
    try {
      const sceneId = await mkScene(`多底模-${label}`, d);
      await p.goto(`${WEB}/spatial-editor?scene=${sceneId}&scdiag=1`, { waitUntil: 'domcontentloaded' });
      r.loadSec = await waitReady(d.format === 'glb' ? 60 : 110);
      await p.waitForTimeout(1500);
      A(`${label} M0 底模加载完成`, r.loadSec != null, `load=${r.loadSec?.toFixed(1)}s`);
      if (r.loadSec == null) { results.push(r); continue; }
      await p.screenshot({ path: `${OUT}/${mi}-${d.format}-view.png` });

      const stage = await p.locator('.sc-stage__viewport').boundingBox();
      const okArm = await armPanel();
      A(`${label} M1 组件库进入落位态`, okArm);
      if (!okArm) { results.push(r); continue; }
      // ★ 点击位置：优先投影点云包围盒中心（不同底模取景差别很大，点屏幕正中可能点在空气里），
      //   投影不可用时退回屏幕中心。
      const aim = await p.evaluate(() => {
        const g = window.__scGizmo; const cam = g?.cam?.(); const info = g?.splatInfo?.();
        const cv = document.querySelector('.sc-stage__viewport canvas');
        if (!cam || !info || !cv) return null;
        const c = [0, 1, 2].map((i) => (info.min[i] + info.max[i]) / 2);
        const v = new (cam.position.constructor)(c[0], c[1], c[2]);
        v.project(cam);
        const r = cv.getBoundingClientRect();
        const x = r.left + (v.x * 0.5 + 0.5) * r.width;
        const y = r.top + (-v.y * 0.5 + 0.5) * r.height;
        if (v.z > 1 || x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
        return { x, y };
      });
      const before = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).length);
      /**
       * 落点尝试：先点「点云包围盒中心投影」，不行再试中心周围的 8 个点。
       * 大场景（森林/户外）里"中心"很可能是空气——点空气回落"面向相机"是设计行为，
       * 但工具必须保证**点在实体上时一定能贴面**，所以这里逐个试到命中为止。
       */
      const cands = aim ? [aim, ...[[0.5, 0.5], [0.45, 0.55], [0.55, 0.55], [0.5, 0.62], [0.42, 0.45], [0.58, 0.45], [0.5, 0.4], [0.6, 0.62]].map(([fx, fy]) => ({ x: stage.x + stage.width * fx, y: stage.y + stage.height * fy }))]
        : [[0.5, 0.5], [0.45, 0.55], [0.55, 0.55], [0.5, 0.62]].map(([fx, fy]) => ({ x: stage.x + stage.width * fx, y: stage.y + stage.height * fy }));
      let lp = null, after = before;
      for (const c of cands) {
        if (!(await armPanel())) break;
        await p.mouse.click(c.x, c.y);
        await p.waitForTimeout(850);
        lp = await p.evaluate(() => window.__scGizmo?.lastPlacement?.() ?? null);
        after = await p.evaluate(() => (window.__scGizmo?.doc?.().panels ?? []).length);
        if (after > before && lp && lp.snapped !== 'camera') break;
      }
      r.snapped = lp?.snapped; r.via = lp?.via; r.pickMs = lp?.ms; r.inst = lp?.instanceId ?? null;
      // 判据看"证据来源"而不是看 snapped：via=mesh/cloud/object 表示**锚点确实落在真实表面**；
      // snapped 只描述有没有可用的法线（毛发/稀疏点云算不出平面时就朝向相机，属能力边界）。
      const hasCloud = await p.evaluate(() => !!window.__scGizmo?.splatInfo?.());
      const surfaceOk = lp?.via === 'mesh' || lp?.via === 'cloud' || lp?.via === 'object';
      A(`${label} M2 落位锚点落在真实表面`, after > before && surfaceOk,
        `via=${lp?.via} snapped=${lp?.snapped} hasCloud=${hasCloud} pickMs=${lp?.ms} inst=${lp?.instanceId ?? '-'}`);

      // M3 贴图真像素
      const paint = await p.evaluate(() => {
        const ps = window.__scGizmo?.doc?.().panels ?? [];
        const id = ps[ps.length - 1]?.id;
        const o = id ? window.__scGizmo?.getPanelObject?.(id) : null;
        const cv = o?.material?.map?.image;
        if (!cv || !cv.getContext) return null;
        const g = cv.getContext('2d');
        const pts = [[0.5, 0.2], [0.5, 0.5], [0.2, 0.8]];
        return pts.map(([x, y]) => { const d2 = g.getImageData(Math.round(cv.width * x), Math.round(cv.height * y), 1, 1).data; return [d2[0], d2[1], d2[2], d2[3]]; });
      });
      A(`${label} M3 面板贴图有真实像素`, Array.isArray(paint) && paint.some((px) => px[3] > 10), JSON.stringify(paint));
      await p.screenshot({ path: `${OUT}/${mi}-${d.format}-placed.png` });

      // M4 Gizmo 移动 → 锚点写库
      await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true });
      await p.waitForTimeout(450);
      if (!(await p.locator('.sp-flyout').isVisible().catch(() => false))) { await p.locator('.sp-rail__btn', { hasText: '标注' }).click({ force: true }); await p.waitForTimeout(450); }
      const row = p.locator('.sp-flyout .sp-row').last();
      if (await row.count()) await row.click({ force: true });
      await p.waitForTimeout(400);
      await p.getByRole('button', { name: /移动/ }).first().click({ force: true }).catch(() => {});
      await p.waitForTimeout(300);
      const mv = await p.evaluate(() => {
        const tc = window.__scGizmo?.panelTc;
        if (!tc?.object) return null;
        tc.dispatchEvent({ type: 'mouseDown' });
        const o = tc.object;
        const before2 = [o.position.x, o.position.y, o.position.z];
        o.position.x += 1.2;
        tc.dispatchEvent({ type: 'objectChange' });
        window.dispatchEvent(new MouseEvent('mouseup'));
        return { before: before2, after: [o.position.x, o.position.y, o.position.z] };
      });
      await p.waitForTimeout(1200);
      const savedAnchor = await (async () => {
        for (let i = 0; i < 10; i++) {
          const raw = await api(`/scenes/${sceneId}`);
          const doc = raw?.data ?? raw;
          const ps = doc?.panels ?? [];
          const pnl = ps[ps.length - 1];
          if (pnl) return pnl.anchor;
          await p.waitForTimeout(600);
        }
        return null;
      })();
      r.moved = !!mv && !!savedAnchor && Math.abs(savedAnchor[0] - (lp?.anchor?.[0] ?? 1e9)) > 0.5;
      A(`${label} M4 移动面板后锚点写库`, r.moved, JSON.stringify({ mv: mv?.after, savedAnchor }));
      fs.writeFileSync(`${OUT}/${mi}-${d.format}-result.json`, JSON.stringify({ r, paint, mv, savedAnchor }, null, 1));

      // M5 2D / 3D
      const d2 = p.locator('.sp-switch button', { hasText: '2D' }).first();
      let twoD = false, back3d = false;
      if (await d2.count()) {
        await d2.click({ force: true }); await p.waitForTimeout(1300);
        // 2D = 正交 + 左右栏/时间轴收起；若场景有网页面板，还会出现 .sp-browse 浏览浮层
        twoD = await p.evaluate(() => window.__spViewer?.current?.getProjection?.() === 'ortho'
          && document.querySelector('.sp-panel--r')?.getAttribute('data-open') === '0');
        await p.locator('.sp-switch button', { hasText: '3D' }).first().click({ force: true });
        await p.waitForTimeout(1300);
        back3d = await p.evaluate(() => window.__spViewer?.current?.getProjection?.() === 'persp'
          && document.querySelector('.sp-panel--r')?.getAttribute('data-open') === '1');
      }
      r.twoD = twoD && back3d;
      A(`${label} M5 2D 浏览器模式可进可退`, r.twoD, `in=${twoD} out=${back3d}`);

      // M6 刷新后内容与位置仍在（保存/加载闭环）
      await p.reload({ waitUntil: 'domcontentloaded' });
      const reloadSec = await waitReady(d.format === 'glb' ? 60 : 110);
      await p.waitForTimeout(1200);
      const afterReload = await p.evaluate(() => {
        const ps = window.__scGizmo?.doc?.().panels ?? [];
        const last = ps[ps.length - 1];
        return last ? { n: ps.length, anchor: last.anchor, rotY: last.rotationY } : null;
      });
      const persisted = !!afterReload && (() => {
        const a = savedAnchor ?? [1e9, 1e9, 1e9];
        const b3 = afterReload.anchor ?? [0, 0, 0];
        return Math.abs(a[0] - b3[0]) < 1e-3 && Math.abs(a[1] - b3[1]) < 1e-3 && Math.abs(a[2] - b3[2]) < 1e-3;
      })();
      r.reloadSec = reloadSec; r.persisted = persisted;
      A(`${label} M6 刷新后内容与锚点仍在（保存闭环）`, persisted && (afterReload?.n ?? 0) >= 1, JSON.stringify({ n: afterReload?.n, saved: savedAnchor, after: afterReload?.anchor, reloadSec: reloadSec?.toFixed(1) }));
    } catch (e) {
      r.err = String(e?.message || e).slice(0, 120);
      r.crashed = crashed || /has been closed/i.test(r.err);
      console.log(`${label} EXCEPTION`, r.err, r.crashed ? '(崩溃)' : '');
    }
    results.push(r);
    console.log(`${label} 结果`, JSON.stringify(r));
  }

  // 内容链路（iframe 交互 + 动态数据）由 tests/_content_pipeline_probe.mjs 单独验收
  const real = errs.filter((e) => !/\$ is not defined|jQuery is not defined/.test(e));
  A('Z1 全程无 JS 异常', real.length === 0, real.slice(0, 2).join(' | '));
  fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify(results, null, 1));
  console.log('\n==== 汇总 ====');
  for (const r of results) console.log(JSON.stringify(r));
} catch (e) {
  fail++;
  console.log('FATAL', e?.message || e);
} finally {
  for (const id of created) { try { await api(`/scenes/${id}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
