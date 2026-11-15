/**
 * 展厅视频屏拖拽进度条（2026-11-12 收尾回归）
 * 背景：内容层改为「只吞 click、不拦 pointerup」后，拖拽结束必须仍然：
 *   S1 真的 seek（endScrub 写 currentTime），不是"拖一下就哑了"
 *   S2 松手后自动续播（paused=false）
 *   S3 松手不触发画布「点击重焦」——镜头漂移 < 0.35m
 *   S4 拖拽全程无脚本异常
 * 临时场景用完软删；不碰真实数据。
 */
import { chromium } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
const VIDEO = '/app/scene-notes/1671c7776fff4ebc8d8559e62e0ed84d.mp4';

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
// 视频元素是 renderer 内部 createElement 出来的（不在 DOM），只能从原型上记录 seek
await ctx.addInitScript(() => {
  window.__seeks = [];
  window.__vids = [];
  const ce = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, ...rest) {
    const el = ce.call(this, tag, ...rest);
    if (String(tag).toLowerCase() === 'video') window.__vids.push(el);
    return el;
  };
  const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    configurable: true,
    get: d.get,
    set(v) { try { window.__vid = this; window.__seeks.push({ v, dur: this.duration }); } catch { /* ignore */ } return d.set.call(this, v); },
  });
});
const p = await ctx.newPage();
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

  const roomR = await api(`/models/${ROOM}`); const room = roomR.body?.data ?? roomR.body;
  const instR = await api(`/models/${INST}`); const inst = instR.body?.data ?? instR.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '视频拖拽回归' }) });
  scene = (c.body.data || c.body).id;
  const put = await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '视频拖拽回归', status: 'draft', cruise: null, coverUrl: null, panelCullM: null, data: {},
      instances: [{
        instanceId: 'inst-vid-1',
        model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.2], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [{
        id: 'pnl-video', title: '视频屏', component: 'video', instanceId: null,
        anchor: [0, 1.4, -1.6], size: { w: 2.0, h: 1.2 }, rotationY: 0, audioMode: 'muted',
        binding: { datasourceId: '', fields: [], refreshMs: 0, resource: VIDEO },
      }],
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.3, 2.4], target: [0, 1.1, -1.8], fov: 60 }, description: '',
      },
    }),
  });
  A('S0a 场景写入', put.status === 200 || put.status === 201, `status=${put.status}`);
  const pub = await api(`/scenes/${scene}/publish`, { method: 'POST' });
  A('S0 发布成功', pub.status === 200, `status=${pub.status} ${String(JSON.stringify(pub.body)).slice(0, 120)}`);
  const pt = pub.body?.publishToken ?? '';

  await p.goto(`${WEB}/showroom?scene=${scene}${pt ? `&pt=${encodeURIComponent(pt)}` : ''}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(9000);

  const camOf = () => p.evaluate(() => {
    const cam = window.__viewer?.current?.getCamera?.();
    return cam ? [cam.position.x, cam.position.y, cam.position.z] : null;
  });
  const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);

  // 视频屏四角投影 → 屏幕矩形（进度条 = 底部 48px 条带）
  const rect = await p.evaluate(() => {
    const cam = window.__viewer?.current?.getCamera?.();
    const stage = document.querySelector('.sr-stage');
    if (!cam || !stage) return null;
    cam.updateMatrixWorld();
    const r = stage.getBoundingClientRect();
    const toS = (x, y, z) => {
      const v = cam.position.clone().set(x, y, z).project(cam);
      return [r.left + (v.x * 0.5 + 0.5) * r.width, r.top + (-v.y * 0.5 + 0.5) * r.height];
    };
    const bl = toS(-1, 0.8, -1.6), br = toS(1, 0.8, -1.6), tr = toS(1, 2.0, -1.6);
    return { x0: bl[0], x1: br[0], yTop: tr[1], yBottom: bl[1] };
  });
  A('S0b 视频屏在画面上（可定位进度条）', !!rect && rect.x1 > rect.x0 && rect.yBottom > rect.yTop, JSON.stringify(rect));

  const before = await camOf();
  let pausedDuringDrag = null;
  if (rect) {
    const w = rect.x1 - rect.x0;
    const barY = rect.yTop + (rect.yBottom - rect.yTop) * 0.97;
    await p.mouse.move(rect.x0 + w * 0.5, rect.yTop + (rect.yBottom - rect.yTop) * 0.5);   // hover 出控制条
    await p.waitForTimeout(600);
    await p.mouse.move(rect.x0 + w * 0.3, barY);
    await p.mouse.down();
    await p.mouse.move(rect.x0 + w * 0.35, barY);
    await p.waitForTimeout(300);
    pausedDuringDrag = await p.evaluate(() => window.__vids?.[0]?.paused ?? null);
    for (let i = 1; i <= 8; i++) await p.mouse.move(rect.x0 + w * (0.3 + 0.4 * i / 8), barY);
    await p.mouse.up();
  }
  await p.waitForTimeout(1200);

  const seeks = await p.evaluate(() => window.__seeks || []);
  const meaningful = seeks.filter((s) => s && typeof s.v === 'number' && s.v > 0.05 * (s.dur || 1));
  A('S1 松手真的 seek（写 currentTime，进度 >5%）', meaningful.length > 0, JSON.stringify(seeks.slice(-3)));
  const pausedAfter = await p.evaluate(() => window.__vids?.[0]?.paused ?? null);
  A('S2 拖拽中暂停、松手自动续播', pausedDuringDrag === true && pausedAfter === false, `during=${pausedDuringDrag} after=${pausedAfter}`);
  const camAfter = await camOf();
  A('S3 松手后镜头不被点击重焦拽走', !!before && !!camAfter && dist(before, camAfter) < 0.35, `drift=${before && camAfter ? dist(before, camAfter).toFixed(3) : 'n/a'}`);
  A('S4 拖拽全程无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* 软删失败不影响结论 */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
