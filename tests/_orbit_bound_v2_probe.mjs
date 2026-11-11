/**
 * 环绕范围 v2 探针：多边形边界（划线）+ 高度上下限 + 范围线/天花线
 * 真实页面 + 真实渲染；临时场景，结束删除。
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
  await p.waitForTimeout(1100);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const ml = (await api('/models?page=1&page_size=500')).body;
  const list = ml?.data?.items || ml?.data || ml?.items || [];
  const m = list.find((x) => String(x.id).startsWith(MODEL));
  const detail = (await api(`/models/${m.id}`)).body?.data ?? (await api(`/models/${m.id}`)).body;
  const created = (await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-环绕v2' }) })).body;
  tempScene = (created.data || created).id;
  const abs = (u) => (String(u || '').startsWith('http') ? String(u) : `http://localhost:8000${u}`);

  // 长走廊多边形（宽 16m × 深 2m）+ 高度 0~2.5m
  const ring = [[-8, -1], [8, -1], [8, 1], [-8, 1]];
  await api(`/scenes/${tempScene}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '探针-环绕v2', status: 'draft', panels: [], instances: [], cruise: null, coverUrl: null, panelCullM: null,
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
      data: {
        orbitBound: { center: [0, 0], radius: +Math.hypot(8, 1).toFixed(2), ring, floorY: 0, maxY: 2.5 },
      },
    }),
  });

  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    await p.waitForTimeout(1500);
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break;
  }
  await p.waitForTimeout(1500);

  // ── A. 范围线/天花线 ──
  const lines = await p.evaluate(() => {
    const s = window.__spViewer?.current?.getScene?.();
    const ring = s?.getObjectByName?.('orbit-bound-ring');
    const ceil = s?.getObjectByName?.('orbit-bound-ceiling');
    return {
      ringPts: ring?.geometry?.attributes?.position?.count ?? 0,
      ringVisible: !!ring && ring.visible,
      ceilPts: ceil?.geometry?.attributes?.position?.count ?? 0,
      ceilVisible: !!ceil && ceil.visible,
    };
  });
  assert('地面多边形范围线已绘制（4 角+闭合）', lines.ringVisible && lines.ringPts === 5, JSON.stringify(lines));
  assert('高度上限另画一圈天花线', lines.ceilVisible && lines.ceilPts === 5, JSON.stringify(lines));

  // ── B. 钳制：多边形 + 高度 ──
  const setCam = (pos, tgt) => p.evaluate(({ pos, tgt }) => {
    const v = window.__spViewer.current;
    const cam = v.getCamera(); const ctl = v.getOrbitControls?.();
    cam.position.set(...pos);
    ctl?.target?.set(...tgt);
    // 保证渲染循环在此断言窗口内持续跑（编辑器是"按需渲染"，空闲会停；真实拖拽时循环一直在跑）
    v.setContinuousRender?.('orbit-probe', true);
    v.requestRender?.();
  }, { pos, tgt });
  const readCam = () => p.evaluate(() => {
    const v = window.__spViewer.current;
    const cam = v.getCamera(); const c = v.getOrbitControls?.();
    return { p: [cam.position.x, cam.position.y, cam.position.z], t: c?.target ? [c.target.x, c.target.y, c.target.z] : null };
  });

  await setCam([0, 1.5, 9], [0, 1, 0]); await p.waitForTimeout(900);
  const dbg = await p.evaluate(() => ({ clamp: window.__orbitClamp, ob: window.__orbitBound }));
  console.log('  clampDebug:', JSON.stringify(dbg));
  let c = await readCam();
  assert('长走廊：相机从 z=9 被拉回 z≈1', Math.abs(c.p[2] - 1) < 0.15, JSON.stringify(c.p));

  await setCam([12, 1.5, 0], [0, 1, 0]); await p.waitForTimeout(900);
  c = await readCam();
  assert('长走廊：相机从 x=12 被拉回 x≈8', Math.abs(c.p[0] - 8) < 0.15, JSON.stringify(c.p));

  await setCam([0, 6, 0.5], [0, 1, 0]); await p.waitForTimeout(900);
  c = await readCam();
  assert('高度上限：相机 y=6 → ≤2.5', c.p[1] <= 2.55, `y=${c.p[1].toFixed(2)}`);

  await setCam([0, -3, 0.5], [0, 1, 0]); await p.waitForTimeout(900);
  c = await readCam();
  assert('地面下限：相机 y=-3 → ≥0.4', c.p[1] >= 0.35, `y=${c.p[1].toFixed(2)}`);

  await setCam([0, 1.5, 0.5], [0, 1, 0]); await p.waitForTimeout(900);
  c = await readCam();
  await p.evaluate(() => window.__spViewer?.current?.setContinuousRender?.('orbit-probe', false));
  assert('圈内位置不被篡改', Math.abs(c.p[2] - 0.5) < 0.15, JSON.stringify(c.p));

  // ── C. 高度上限 UI 落库 ──
  const maxInput = p.locator('.sp-panel--r input[placeholder="上限(米)"]').first();
  await maxInput.fill('3.2');
  await maxInput.blur();
  await p.waitForTimeout(2000);
  const ob1 = (await api(`/scenes/${tempScene}`)).body?.data?.data?.orbitBound;
  assert('高度上限输入框可改并落库', Math.abs((ob1?.maxY ?? 0) - 3.2) < 0.001, JSON.stringify(ob1?.maxY));

  // ── D. 划线生成多边形（真实点击地面） ──
  await p.evaluate(() => {
    const v = window.__spViewer.current;
    v.loadCameraConfig({ position: [0, 14, 0.01], target: [0, 0, 0], zoom: 1 });
  });
  await p.waitForTimeout(2500);
  await p.locator('.sp-panel--r').getByRole('button', { name: '多边形（划线）' }).click();
  await p.waitForTimeout(600);
  const vp = await p.locator('.sp-viewport').boundingBox();
  const pts = [[0.4, 0.42], [0.6, 0.42], [0.6, 0.58], [0.4, 0.58]];
  for (const [dx, dy] of pts) {
    await p.mouse.click(vp.x + vp.width * dx, vp.y + vp.height * dy);
    await p.waitForTimeout(320);
  }
  const countText = await p.locator('.sp-prop__draw').innerText().catch(() => '');
  assert('划线：点地面累计角点', /已点\s*4/.test(countText), countText.replace(/\s+/g, ' ').slice(0, 60));
  await p.keyboard.press('Enter');
  await p.waitForTimeout(2500);
  const ob2 = (await api(`/scenes/${tempScene}`)).body?.data?.data?.orbitBound;
  assert('划线：Enter 提交为多边形边界（4 点）', Array.isArray(ob2?.ring) && ob2.ring.length === 4, JSON.stringify(ob2?.ring));
  const ringPts2 = await p.evaluate(() => {
    const s = window.__spViewer?.current?.getScene?.();
    const r = s?.getObjectByName?.('orbit-bound-ring');
    return r?.geometry?.attributes?.position?.count ?? 0;
  });
  assert('提交后范围线按多边形重绘', ringPts2 === 5, `pts=${ringPts2}`);

  await p.screenshot({ path: 'tests/out/spatial/L3-orbit-polygon.png' });
} finally {
  try { if (tempScene) await api(`/scenes/${tempScene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}
