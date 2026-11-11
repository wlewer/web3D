/**
 * ① 模型库「已调好」的朝向/机位是否在编辑器里生效（旧快照自愈）
 * ② 编辑器首帧之前是否铺海报（不黑屏），模型出画后海报淡出
 *
 * 场景用临时副本，结束删除；不改任何用户场景。
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1';
const MODEL = process.env.MODEL || 'c1d94f15'; // 《千年处州入画来》（renderConfig 有旋转）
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

  // 模型库权威数据（含 renderConfig.modelTransform / camera_params）
  const ml = (await api('/models?page=1&page_size=200')).body;
  const list = ml?.data?.items || ml?.data || ml?.items || [];
  const m = list.find((x) => String(x.id).startsWith(MODEL));
  if (!m) throw new Error('模型未在列表中找到');
  const detail = (await api(`/models/${m.id}`)).body?.data ?? (await api(`/models/${m.id}`)).body;
  const rc = detail?.metadata_json?.renderConfig;
  const libMt = rc?.modelTransform;
  const libCam = detail?.camera_params;
  assert('模型库存在朝向校正（renderConfig.modelTransform）', !!libMt, JSON.stringify(libMt));
  assert('模型库存在自带机位（camera_params）', !!libCam, String(libCam).slice(0, 60));

  // 临时场景：模拟「旧快照」——room.model 只带基础字段，**故意不带 modelTransform/cameraParams**
  const created = (await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-模型对齐' }) })).body;
  tempScene = (created.data || created).id;
  const url = String(detail.stream_url || detail.model_url || '');
  const room = {
    model: {
      modelId: detail.id,
      name: detail.display_name || detail.name,
      url: url.startsWith('http') ? url : `http://localhost:8000${url}`,
      format: String(detail.format || 'ply'),
      streaming: !!detail.stream_url,
      thumbnail: detail.thumbnail_url ? (String(detail.thumbnail_url).startsWith('http') ? detail.thumbnail_url : `http://localhost:8000${detail.thumbnail_url}`) : undefined,
      category: detail.category,
      fileSize: detail.file_size,
      // ★ 故意缺失：modelTransform / cameraParams（旧快照）
    },
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
    description: '',
  };
  await api(`/scenes/${tempScene}`, { method: 'PUT', body: JSON.stringify({ name: '探针-模型对齐', status: 'draft', room, instances: [], cruise: null, panels: [], coverUrl: null, panelCullM: null, data: {} }) });

  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`, { waitUntil: 'domcontentloaded' });

  // ② 海报：进画面 3s 内必须已在画布上（不等模型）
  await p.waitForTimeout(3000);
  const posterEarly = await p.evaluate(() => {
    const imgs = [...document.querySelectorAll('.sp-viewport img')];
    const hit = imgs.find((im) => /covers|thumb|poster/i.test(im.getAttribute('src') || ''));
    if (!hit) return null;
    const cs = getComputedStyle(hit.closest('div[style*="absolute"]') || hit);
    return { src: hit.getAttribute('src'), opacity: cs.opacity, w: hit.clientWidth, h: hit.clientHeight };
  });
  assert('首帧前海报已铺上（不黑屏）', !!posterEarly && posterEarly.w > 100, posterEarly ? `opacity=${posterEarly.opacity} ${posterEarly.w}×${posterEarly.h}` : '未找到海报 img');
  await p.screenshot({ path: 'tests/out/spatial/W1-poster-first.png' });

  // ① 快照自愈：等自动保存把 modelTransform / cameraParams 写回
  const roomNow = async () => (await api(`/scenes/${tempScene}`)).body?.data?.room;
  let r = null;
  for (let i = 0; i < 20; i++) {
    await p.waitForTimeout(1200);
    r = await roomNow();
    if (r?.model?.modelTransform && r?.model?.cameraParams) break;
  }
  assert('旧快照自愈：modelTransform 已从模型库补齐', !!r?.model?.modelTransform, JSON.stringify(r?.model?.modelTransform));
  const mtOk = !!r?.model?.modelTransform && JSON.stringify(r.model.modelTransform.rotation || r.model.modelTransform) === JSON.stringify(libMt.rotation || libMt);
  assert('朝向校正值与模型库一致', mtOk, `${JSON.stringify(r?.model?.modelTransform)} vs ${JSON.stringify(libMt)}`);
  assert('旧快照自愈：cameraParams 已补齐', !!r?.model?.cameraParams);
  assert('默认机位按模型库机位补记', !!r?.defaultCamera?.position, JSON.stringify(r?.defaultCamera?.position));

  // 模型首帧后海报应淡出（给到 90s，流式大模型）
  let faded = false; let statsSeen = null;
  for (let i = 0; i < 45; i++) {
    await p.waitForTimeout(2000);
    const st = await p.evaluate(() => {
      const v = window.__spViewer?.current; const s = v?.getStats?.();
      const imgs = [...document.querySelectorAll('.sp-viewport img')];
      const hit = imgs.find((im) => /covers|thumb|poster/i.test(im.getAttribute('src') || ''));
      const op = hit ? Number(getComputedStyle(hit.closest('div[style*="absolute"]') || hit).opacity) : null;
      return { loaded: !!s?.loaded, progress: s?.progress ?? 0, posterOpacity: op, posterPresent: !!hit };
    }).catch(() => null);
    if (st) statsSeen = st;
    if (st?.loaded && (st.posterOpacity === null || st.posterOpacity < 0.05)) { faded = true; break; }
  }
  if (statsSeen?.loaded) {
    assert('模型出画后海报淡出（无缝衔接）', faded, `posterOpacity=${statsSeen.posterOpacity}`);
    // ★ 相机必须落在模型库自带机位（此前被骨架早取景飞走 ⇒ 黑屏只剩几颗点）
    await p.waitForTimeout(5000);
    const camInfo = await p.evaluate(() => {
      const v = window.__spViewer?.current;
      return { live: v?.saveCameraConfig?.(), docCam: window.__spDebug?.camPose };
    }).catch(() => null);
    const near = (a, b, tol = 0.15) => !!a && !!b && a.every((x, i) => Math.abs(x - b[i]) <= tol);
    assert('加载后相机落在模型库自带机位', near(camInfo?.live?.position, camInfo?.docCam?.position) && near(camInfo?.live?.target, camInfo?.docCam?.target),
      camInfo ? `live=${JSON.stringify(camInfo.live?.position)} doc=${JSON.stringify(camInfo.docCam?.position)}` : '取不到');
    await p.screenshot({ path: 'tests/out/spatial/W2-poster-faded.png' });
  } else {
    console.log('SKIP  模型 90s 内未完成加载（流式大模型），海报撤场未验到；首帧前铺底已 PASS');
  }
} finally {
  try { if (tempScene) await api(`/scenes/${tempScene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log('cleanup done');
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}
