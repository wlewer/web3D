/**
 * 「加载即按模型库保存的坐标/机位」验收（用户：主要加载模型坐标必须用数据库保存好的纠正坐标）
 *  A) 有 DB 纠正（Burger spz, rotation X=π）→ 渲染矩阵必须**沿用 DB**，不能套默认 Zπ
 *  B) 无 DB 纠正（好八连 sog）→ 用生产同款 Zπ 兜底（viewer26 基线），机位=库机位
 * 两例都断言：模型世界矩阵 ≈ 期望旋转；实机相机 ≈ 库机位。
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1';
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
const tmp = [];

async function loadModelDetail(id) {
  const body = (await api(`/models/${id}`)).body;
  return body?.data?.detail ?? body?.data ?? body;
}

async function openScene(detail, name) {
  const cam = JSON.parse(detail.camera_params || '{}');
  const pos = cam.position || [0, 2, 0];
  const dist = cam.distance || 4;
  const pitch = (cam.angles?.[0] || 0) * Math.PI / 180;
  const yaw = (cam.angles?.[1] || 0) * Math.PI / 180;
  const fwd = [-Math.sin(yaw), Math.cos(yaw) * Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const target = [pos[0] + fwd[0] * dist, pos[1] + fwd[1] * dist, pos[2] + fwd[2] * dist];
  const abs = (u) => (String(u || '').startsWith('http') ? String(u) : `http://localhost:8000${u}`);
  const created = (await api('/scenes', { method: 'POST', body: JSON.stringify({ name }) })).body;
  const id = (created.data || created).id;
  tmp.push(id);
  const hasStream = !!detail.stream_url;
  await api(`/scenes/${id}`, {
    method: 'PUT',
    body: JSON.stringify({
      name, status: 'draft', panels: [], instances: [], cruise: null, coverUrl: null, panelCullM: null, data: {},
      room: {
        model: {
          modelId: detail.id, name: detail.display_name || detail.name,
          url: abs(detail.stream_url || detail.model_url), format: String(detail.format || 'ply'), streaming: hasStream,
          thumbnail: detail.thumbnail_url ? abs(detail.thumbnail_url) : undefined,
          category: detail.category, fileSize: detail.file_size,
          modelTransform: detail.metadata_json?.renderConfig?.modelTransform,
          cameraParams: detail.camera_params,
        },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { id: 'model-default', label: '模型自带机位', position: pos, target, zoom: 1, fov: cam.fov ?? 75 },
        description: '',
      },
    }),
  });
  await p.evaluate(() => {
    const k = 'web3d:scene-composer:editorPrefs:v1';
    let cur = {}; try { cur = JSON.parse(localStorage.getItem(k) || '{}'); } catch { /* ignore */ }
    localStorage.setItem(k, JSON.stringify({ ...cur, renderQuality: 'quality' }));
  });
  await p.goto(`http://localhost:5173/spatial-editor?scene=${id}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 50; i++) {
    await p.waitForTimeout(1500);
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break;
  }
  let settled = false;
  for (let i = 0; i < 14; i++) {
    await p.waitForTimeout(800);
    const ok = await p.evaluate(() => {
      const v = window.__spViewer?.current; const cam2 = v?.getCamera(); const d = window.__spDebug;
      if (!cam2 || !d?.camPose) return false;
      return Math.hypot(cam2.position.x - d.camPose.position[0], cam2.position.y - d.camPose.position[1], cam2.position.z - d.camPose.position[2]) < 0.15;
    });
    if (ok) { settled = true; break; }
  }
  const state = await p.evaluate(() => {
    const v = window.__spViewer?.current;
    const m = v?.getModel?.();
    let mat = null;
    try {
      m?.updateWorldMatrix?.(true, false);
      const e = m?.matrixWorld?.elements;
      if (e) {
        // 3x3 旋转（列主序）
        const r = [[e[0], e[4], e[8]], [e[1], e[5], e[9]], [e[2], e[6], e[10]]];
        // 转 ZYX 欧拉角（仅用于对比，模型只会有单轴 π）
        const sy = Math.hypot(r[0][0], r[1][0]);
        const y = Math.atan2(r[1][0], r[0][0]);
        const x = Math.atan2(-r[2][1], r[2][2]);
        const z = Math.atan2(-r[1][2], r[1][1]);
        mat = { x, y, z, pos: [e[12], e[13], e[14]], scale: [Math.hypot(r[0][0], r[1][0], r[2][0]), Math.hypot(r[0][1], r[1][1], r[2][1]), Math.hypot(r[0][2], r[1][2], r[2][2])] };
      }
    } catch { /* ignore */ }
    return { mat, cam: v?.saveCameraConfig?.(), docCam: window.__spDebug?.camPose, modelType: m?.constructor?.name ?? null, hasMW: !!m?.matrixWorld };
  }).catch(() => null);
  return { id, settled, state };
}

try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1000);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1600); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  // ── A. 有 DB 纠正（Burger，rotation=[π,0,0]）──
  const burger = await loadModelDetail('748b3795');
  const mtB = burger.metadataJson?.renderConfig?.modelTransform ?? burger.metadata_json?.renderConfig?.modelTransform ?? burger.renderConfig?.modelTransform;
  assert('Penguin 有 DB 纠正', !!mtB, `${JSON.stringify(mtB)} keys=${Object.keys(burger).slice(0, 12).join(',')}`);
  const A = await openScene(burger, '验收-库内纠正');
  assert('有 DB 纠正：相机落在库机位', A.settled);
  if (A.state?.mat) {
    // 期望：绕 X π（DB），而不是编辑器默认 Zπ
    const rotX = Math.abs(Math.abs(A.state.mat.x) - Math.PI) < 0.08;
    const rotZ = Math.abs(Math.abs(A.state.mat.z) - Math.PI) < 0.08;
    assert('有 DB 纠正：模型按库内 rotation(X=π) 加载（未误套 Zπ）', rotX && !rotZ, `x=${A.state.mat.x.toFixed(3)} z=${A.state.mat.z.toFixed(3)}`);
  } else assert('有 DB 纠正：可读取模型世界矩阵', false, JSON.stringify(A.state));

  // ── B. 无 DB 纠正（好八连 sog）→ 生产同款 Zπ 兜底 ──
  const hbl = await loadModelDetail('a92e7572-c7a3-43d1-a00b-d667a25a2de5');
  const mtH = hbl.metadata_json?.renderConfig?.modelTransform;
  assert('好八连 无 DB 纠正（走兜底基线）', !mtH, JSON.stringify(mtH));
  const B = await openScene(hbl, '验收-兜底朝向');
  assert('无 DB 纠正：相机落在库机位', B.settled);
  if (B.state?.mat) {
    const rotZ = Math.abs(Math.abs(B.state.mat.z) - Math.PI) < 0.1;
    assert('无 DB 纠正：按生产同款 Zπ 兜底（不再倒立）', rotZ, `x=${B.state.mat.x.toFixed(3)} y=${B.state.mat.y.toFixed(3)} z=${B.state.mat.z.toFixed(3)}`);
  } else assert('无 DB 纠正：可读取模型世界矩阵', false);
  await p.screenshot({ path: 'tests/out/spatial/M1-db-transform.png' });
} finally {
  for (const id of tmp) { try { await api(`/scenes/${id}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}
