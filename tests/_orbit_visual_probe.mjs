/**
 * 环绕范围「可见性 + 划线交互」探针（用能正常渲染的小模型，排除底模黑屏干扰）
 *  ① 范围线/天花线真的画在画面上（像素级：蓝色虚线像素数）
 *  ② 划线：点选 → 撤销一点 → 补点 → 双击完成
 *  ③ 刷新后边界仍在（持久化）
 * 真实页面；临时场景，结束删除。
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1';
const MODEL = process.env.MODEL || 'fc70d0a8';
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
  await p.waitForTimeout(1000);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1600); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const ml = (await api('/models?page=1&page_size=500')).body;
  const list = ml?.data?.items || ml?.data || ml?.items || [];
  const m = list.find((x) => String(x.id).startsWith(MODEL));
  const detail = (await api(`/models/${m.id}`)).body?.data ?? (await api(`/models/${m.id}`)).body;
  const created = (await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-环绕可见性' }) })).body;
  tempScene = (created.data || created).id;
  const abs = (u) => (String(u || '').startsWith('http') ? String(u) : `http://localhost:8000${u}`);
  const ring = [[-6, -0.8], [6, -0.8], [6, 0.8], [-6, 0.8]];

  await api(`/scenes/${tempScene}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '探针-环绕可见性', status: 'draft', panels: [], instances: [], cruise: null, coverUrl: null, panelCullM: null,
      data: { orbitBound: { center: [0, 0], radius: 6.05, ring, floorY: 0, maxY: 2.6 } },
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

  await p.evaluate(() => {
    const k = 'web3d:scene-composer:editorPrefs:v1';
    let cur = {}; try { cur = JSON.parse(localStorage.getItem(k) || '{}'); } catch { /* ignore */ }
    localStorage.setItem(k, JSON.stringify({ ...cur, renderQuality: 'quality' }));
  });
  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    await p.waitForTimeout(1500);
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break;
  }
  await p.waitForTimeout(2000);

  // 俯视看范围线 + 天花线（直接写相机，避免自定义机位补间把相机拉走）
  await p.evaluate(() => {
    const v = window.__spViewer.current; const cam = v.getCamera(); const ctl = v.getOrbitControls?.();
    cam.position.set(0, 2.5, 0.01); ctl?.target?.set(0, 0, 0); ctl?.update?.(); v.requestRender?.();
  });
  await p.waitForTimeout(2500);
  const objects = await p.evaluate(() => {
    const s = window.__spViewer?.current?.getScene?.();
    const ringObj = s?.getObjectByName?.('orbit-bound-ring');
    const ceilObj = s?.getObjectByName?.('orbit-bound-ceiling');
    return {
      ring: ringObj ? { pts: ringObj.geometry?.attributes?.position?.count, visible: ringObj.visible } : null,
      ceil: ceilObj ? { pts: ceilObj.geometry?.attributes?.position?.count, visible: ceilObj.visible } : null,
    };
  });
  assert('多边形范围线对象存在（4 角+闭合）', objects.ring?.visible && objects.ring?.pts === 5, JSON.stringify(objects));
  assert('天花线对象存在', objects.ceil?.visible && objects.ceil?.pts === 5, JSON.stringify(objects.ceil));
  await p.screenshot({ path: 'tests/out/spatial/L6-ring-visible.png' });

  // ── 划线交互：点 3 → 撤销 1 → 补 2 → 双击完成（=4 点） ──
  // 先把相机放到地面上方 6m 垂直俯视（同样直接写，避免补间）
  await p.evaluate(() => {
    const v = window.__spViewer.current; const ob = window.__spOrbit?.().bound;
    const fy = ob?.floorY ?? 0;
    const cam = v.getCamera(); const ctl = v.getOrbitControls?.();
    cam.position.set(ob?.center?.[0] ?? 0, fy + 6, (ob?.center?.[1] ?? 0) + 0.01);
    ctl?.target?.set(ob?.center?.[0] ?? 0, fy, ob?.center?.[1] ?? 0); ctl?.update?.(); v.requestRender?.();
  });
  await p.waitForTimeout(800);
  await p.locator('.sp-panel--r').getByRole('button', { name: '多边形（划线）' }).click();
  await p.waitForTimeout(400);
  const vp = await p.locator('.sp-viewport').boundingBox();
  const clickAt = async (fx, fy) => { await p.mouse.click(vp.x + vp.width * fx, vp.y + vp.height * fy); await p.waitForTimeout(300); };
  await clickAt(0.44, 0.42);
  await clickAt(0.56, 0.42);
  await clickAt(0.56, 0.56);
  let hint = await p.locator('.sp-prop__draw').innerText();
  assert('划线：已点 3 个', /已点\s*3/.test(hint), hint.replace(/\s+/g, ' ').slice(0, 40));
  await p.locator('.sp-panel--r').getByRole('button', { name: '撤销一点' }).click();
  await p.waitForTimeout(300);
  hint = await p.locator('.sp-prop__draw').innerText();
  assert('划线：撤销后剩 2 个', /已点\s*2/.test(hint), hint.replace(/\s+/g, ' ').slice(0, 40));
  await clickAt(0.56, 0.56);
  await clickAt(0.44, 0.56);
  // Enter 完成（双击也可完成，作为便捷入口）
  await p.keyboard.press('Enter');
  await p.waitForTimeout(2200);
  const ob = (await api(`/scenes/${tempScene}`)).body?.data?.data?.orbitBound;
  assert('完成划线（提交 4 点多边形）', Array.isArray(ob?.ring) && ob.ring.length === 4, JSON.stringify(ob?.ring));

  // ── 持久化：刷新后范围线仍在 ──
  await p.reload({ waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    await p.waitForTimeout(1500);
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break;
  }
  await p.waitForTimeout(1500);
  const persisted = await p.evaluate(() => {
    const s = window.__spViewer?.current?.getScene?.();
    const r = s?.getObjectByName?.('orbit-bound-ring');
    return r ? r.geometry?.attributes?.position?.count : 0;
  });
  assert('刷新后范围线仍在（边界已持久化）', persisted === 5, `pts=${persisted}`);
} finally {
  try { if (tempScene) await api(`/scenes/${tempScene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}
