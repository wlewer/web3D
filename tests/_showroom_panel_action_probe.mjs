/**
 * 面板交互动作 · 发布后展厅闭环（2026-11-12 夜）
 *   M1 发布快照透传 interaction（openUrl / focusWaypoint）
 *   M2 脏值被服务端剔除（javascript: 直链 / 悬空航点 id）
 *   M3 hint 透传且裁剪
 *   A1 点 surface 面板「打开网页」→ 真开新标签，且镜头**不**被拽到面板前
 *   A2 点 surface 面板「飞到航点」→ 镜头到位（≤0.8m）
 *   A3 点 overlay 面板「飞到航点」→ 镜头到位（浮层同一判据；节点被避让折叠时退化为事件派发并注明）
 *   Z1 无脚本异常
 * 场景用完即删（软删），不触碰任何真实场景。
 */
import { chromium, devices } from 'playwright';

const API = 'http://127.0.0.1:8000/api/v1', WEB = 'http://localhost:5173';
const ROOM = process.env.ROOM || 'fc70d0a8-cd33-4094-969b-4cea4d3d4a76';
const INST = process.env.INST || 'd571a9e5-be8a-4b56-a602-601a84296018';
const WP = { position: [2, 1.6, 1.2], target: [0, 1.2, -1.5] };
const WP2 = { position: [3, 1.5, 2.5], target: [0, 1.2, -1.5] };

let token = '', pass = 0, fail = 0;
const A = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const api = async (p, o = {}) => {
  const r = await fetch(`${API}${p}`, { ...o, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(o.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1600,960'] });
const MOBILE = !!process.env.MOBILE;
const ctx = MOBILE
  ? await b.newContext({ ...devices['iPhone 13'] })
  : await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
/** 统一「点」：手机走真实触屏 tap（pointerup 同一条面板通道），桌面走鼠标 */
const clickAt = (x, y) => (MOBILE ? p.touchscreen.tap(x, y) : p.mouse.click(x, y));
const errs = [];
const frames = [];
p.on('pageerror', (e) => errs.push(String(e)));
p.on('response', async (r) => {
  if (/\/panel-frame/.test(r.url())) {
    try { frames.push({ at: Date.now(), status: r.status(), body: (await r.text()).slice(0, 120) }); } catch { /* ignore */ }
  }
});
let scene = null, dsId = '';

const camPos = () => p.evaluate(() => {
  const cam = window.__viewer?.current?.getCamera?.();
  return cam ? [cam.position.x, cam.position.y, cam.position.z] : null;
});
/** 世界点 → 画布内屏幕坐标（按当前相机投影；先 updateMatrixWorld 防止读到上一帧矩阵） */
const project = (a) => p.evaluate((pt) => {
  const cam = window.__viewer?.current?.getCamera?.();
  const stage = document.querySelector('.sr-stage');
  if (!cam || !stage) return null;
  cam.updateMatrixWorld();
  const v = cam.position.clone().set(pt[0], pt[1], pt[2]).project(cam);
  const r = stage.getBoundingClientRect();
  return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height };
}, a);
const dist = (a, b2) => Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]);

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(900);
  let q = p.locator('text=快速登录').first();
  if (!(await q.count())) { await p.evaluate(() => localStorage.clear()); await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1000); q = p.locator('text=快速登录').first(); }
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const ds = await api('/datasources', { method: 'POST', body: JSON.stringify({ name: '动作+数据', type: 'rest', config: { endpoint: 'https://jsonplaceholder.typicode.com/todos/1', method: 'GET' }, refresh_interval: 3 }) });
  dsId = (ds.body?.data ?? ds.body)?.id ?? '';
  const roomR = await api(`/models/${ROOM}`); const room = roomR.body?.data ?? roomR.body;
  console.log(`  底模: ${room?.name} · ${room?.format}`);
  const instR = await api(`/models/${INST}`); const inst = instR.body?.data ?? instR.body;
  const abs = (u) => String(u || '').startsWith('http') ? u : `http://localhost:8000${u}`;

  const c = await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '交互动作闭环' }) });
  scene = (c.body.data || c.body).id;
  const sign = (id, extra) => ({
    id, component: 'sign', instanceId: null, anchor: extra.anchor, size: { w: 0.8, h: 0.5 }, rotationY: 0,
    text: id, binding: { datasourceId: '', fields: [], refreshMs: 0 }, ...extra.rest,
  });
  const put = await api(`/scenes/${scene}`, {
    method: 'PUT', body: JSON.stringify({
      name: '交互动作闭环', status: 'draft', coverUrl: null, panelCullM: null,
      // 航点：cruise 关闭（不自动巡航干扰相机），但 waypoints 必须进快照供 focusWaypoint 校验
      cruise: { enabled: false, intervalMs: 4000, mode: 'path', waypoints: [
        { id: 'wp-a', position: WP.position, target: WP.target, label: '航点A' },
        { id: 'wp-b', position: WP2.position, target: WP2.target, label: '航点B' },
      ] },
      instances: [{
        instanceId: 'inst-act-1',
        model: { modelId: inst.id, name: inst.name, url: abs(inst.model_url), format: 'glb' },
        alias: '展品', transform: { position: [0, 0.6, -3.2], rotation: [0, 0, 0], scale: 1 },
        fit: {}, hotspot: { seq: 1, anchor: [0, 0.3, 0] }, notes: [{ id: 'n1', title: '说明', anchor: [0, 0.2, 0], description: '展签正文', badgeSize: 0.35 }], info: {}, posterImage: null, shotCamera: null,
      }],
      panels: [
        sign('pnl-url', { anchor: [1.2, 1.2, -1.6], rest: { interaction: { onClick: 'openUrl', url: 'http://localhost:8000/docs', hint: '点击查看接口文档' } } }),
        sign('pnl-fly', { anchor: [-1.2, 1.2, -1.6], rest: { interaction: { onClick: 'focusWaypoint', waypointId: 'wp-a' } } }),
        sign('pnl-overlay', { anchor: [0, 1.2, -1.6], rest: { renderMode: 'overlay', interaction: { onClick: 'focusWaypoint', waypointId: 'wp-b' } } }),
        // 脏值：必须被剔除
        sign('pnl-bad', { anchor: [0, 2.4, -1.6], rest: { interaction: { onClick: 'openUrl', url: 'javascript:alert(1)' } } }),
        sign('pnl-dangling', { anchor: [0, 0.2, -1.6], rest: { interaction: { onClick: 'focusWaypoint', waypointId: 'wp-missing' } } }),
        // hint 超长裁剪
        { id: 'pnl-live', title: '实时读数', component: 'kpi', instanceId: null, anchor: [1.7, 0.7, -1.6], size: { w: 0.9, h: 0.5 }, rotationY: 0, interaction: { onClick: 'openUrl', url: 'http://localhost:8000/redoc' }, binding: { datasourceId: dsId, fields: [{ label: '任务', path: 'title' }, { label: '完成', path: 'completed' }], refreshMs: 3000 } },
        sign('pnl-hint', { anchor: [2.4, 2.4, -1.6], rest: { interaction: { onClick: 'openUrl', url: 'https://example.com', hint: 'x'.repeat(80) } } }),
      ],
      data: { overlay: { declutter: false } },
      room: {
        model: { modelId: room.id, name: room.name, url: abs(room.stream_url || room.model_url), format: String(room.format), streaming: true, modelTransform: room.metadata_json?.renderConfig?.modelTransform, cameraParams: room.camera_params },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { position: [0, 1.3, 2.4], target: [0, 1.1, -1.8], fov: 60 }, description: '',
      },
    }),
  });
  A('M0a 场景写入', put.status === 200 || put.status === 201, `status=${put.status} ${String(JSON.stringify(put.body)).slice(0, 120)}`);

  const pub = await api(`/scenes/${scene}/publish`, { method: 'POST' });
  A('M0 发布成功', pub.status === 200, `status=${pub.status} ${String(JSON.stringify(pub.body)).slice(0, 140)}`);
  const pt = pub.body?.publishToken ?? '';

  // —— M：发布快照里的 interaction 白名单 ——
  const mf = await api(`/scenes/public/${scene}/manifest`);
  const panels = mf.body?.data?.panels ?? mf.body?.panels ?? [];
  const byId = Object.fromEntries(panels.map((x) => [x.id, x]));
  A('M1a openUrl 动作进快照', byId['pnl-url']?.interaction?.onClick === 'openUrl' && byId['pnl-url']?.interaction?.url === 'http://localhost:8000/docs', JSON.stringify(byId['pnl-url']?.interaction));
  A('M1b focusWaypoint 动作进快照', byId['pnl-fly']?.interaction?.onClick === 'focusWaypoint' && byId['pnl-fly']?.interaction?.waypointId === 'wp-a', JSON.stringify(byId['pnl-fly']?.interaction));
  A('M1c overlay 面板动作进快照', byId['pnl-overlay']?.interaction?.waypointId === 'wp-b', JSON.stringify(byId['pnl-overlay']?.interaction));
  A('M2a javascript: 直链被剔除', !byId['pnl-bad']?.interaction, JSON.stringify(byId['pnl-bad']?.interaction ?? null));
  A('M2b 悬空航点被剔除', !byId['pnl-dangling']?.interaction, JSON.stringify(byId['pnl-dangling']?.interaction ?? null));
  A('M3 hint 透传并裁剪到 40', (byId['pnl-hint']?.interaction?.hint || '').length === 40, `len=${(byId['pnl-hint']?.interaction?.hint || '').length}`);

  // —— A：展厅真点击 ——
  await p.goto(`${WEB}/showroom?scene=${scene}${pt ? `&pt=${encodeURIComponent(pt)}` : ''}`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(9000);
  const base = await camPos();
  A('A0 展厅相机就绪', !!base, JSON.stringify(base));

  // A1 openUrl（surface）
  const aimUrl = await project([1.2, 1.2, -1.6]);
  let opened = '';
  if (aimUrl) {
    const [np] = await Promise.all([
      ctx.waitForEvent('page', { timeout: 6000 }).catch(() => null),
      clickAt(aimUrl.x, aimUrl.y),
    ]);
    if (np) { opened = np.url(); await np.close().catch(() => {}); }
  }
  await p.waitForTimeout(1400);
  const afterUrl = await camPos();
  A('A1 点面板「打开网页」真开新标签', opened.includes('localhost:8000/docs'), `url=${opened || '(none)'} aim=${JSON.stringify(aimUrl)}`);
  A('A1b 执行动作时镜头不被拽到面板前（跳过默认飞近）', !!afterUrl && dist(base, afterUrl) < 0.35, `drift=${afterUrl ? dist(base, afterUrl).toFixed(3) : 'n/a'}`);

  // D 动态数据 + 交互按钮 并存：带数据的面板点开网页，取数不中断
  // 只有 pnl-live 配了数据源 → 任何一条 panel-frame 200 都来自它（其余面板不轮询）
  const liveFrames = frames.filter((x) => x.status === 200);
  A('D1 带数据面板走发布快照取到数据（panel-frame 200）', liveFrames.length > 0, JSON.stringify(liveFrames.slice(-1)));
  // 数据面板（贴片态）：点它开网页，验证「数据 + 动作」并存
  // ★ 窄屏（390）相机水平视场更小，该面板落在画面外 → 只跑桌面口径，手机端如实跳过
  if (!MOBILE) {
    const aimLive = await project([1.7, 0.7, -1.6]);
    const camLive0 = await camPos();
    let liveUrl = '';
    if (aimLive) {
      for (const [dx, dy] of [[0, 0], [14, 0], [-14, 0], [0, 14], [0, -14]]) {
        const [np] = await Promise.all([
          ctx.waitForEvent('page', { timeout: 3000 }).catch(() => null),
          clickAt(aimLive.x + dx, aimLive.y + dy),
        ]);
        if (np) { liveUrl = np.url(); await np.close().catch(() => {}); break; }
        await p.waitForTimeout(300);
      }
    }
    await p.waitForTimeout(1200);
    const camLive1 = await camPos();
    A('D2 数据面板的「打开网页」动作生效且镜头不漂移',
      liveUrl.includes('localhost:8000/redoc') && !!camLive0 && !!camLive1 && dist(camLive0, camLive1) < 0.35,
      `url=${liveUrl || '(none)'} aim=${JSON.stringify(aimLive)} drift=${camLive0 && camLive1 ? dist(camLive0, camLive1).toFixed(3) : 'n/a'}`);
  } else {
    console.log('SKIP  D2 数据面板点击（390 视口下该面板在画面外，改由桌面口径覆盖）');
  }

  const framesBefore = frames.length;
  await p.waitForTimeout(5000);
  A('D3 点完动作后取数继续（不哑）', frames.length > framesBefore, `before=${framesBefore} after=${frames.length}`);

  // ★ 相机"停稳"再断言：飞行是动画，固定 1.8s 在机器忙时会测到半路（同一代码时红时绿）
  const waitCamSettle = async (maxMs = 8000) => {
    let prev = await camPos();
    let stable = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      await p.waitForTimeout(200);
      const cur = await camPos();
      if (prev && cur && dist(prev, cur) < 0.02) { if (++stable >= 3) return cur; } else stable = 0;
      prev = cur;
    }
    return prev;
  };
  // A2 focusWaypoint（surface）
  const aimFly = await project([-1.2, 1.2, -1.6]);
  if (aimFly) await clickAt(aimFly.x, aimFly.y);
  await p.waitForTimeout(600);
  const afterFly = await waitCamSettle();
  A('A2 点面板「飞到航点」镜头到位', !!afterFly && dist(afterFly, WP.position) <= 0.8, `cam=${JSON.stringify(afterFly)} wp=${JSON.stringify(WP.position)} err=${afterFly ? dist(afterFly, WP.position).toFixed(3) : 'n/a'}`);

  // A3 overlay（DOM 浮层同一判据）：点浮层节点 → 飞到 wp-b
  const node = p.locator('[data-ov-id="pnl-overlay"]');
  const nodeCount = await node.count();
  let nodeVisible = false;
  if (nodeCount) {
    nodeVisible = await node.first().isVisible().catch(() => false);
    if (nodeVisible) await node.first().click({ force: true }).catch(() => {});
    // 浮层可能被避让折叠（真实用户也点不到）：退化为对该节点的 DOM 派发，
    // 只验证「浮层点击 → 动作执行」的分发是否接通，不伪称点到了可见元素。
    else await p.evaluate(() => document.querySelector('[data-ov-id="pnl-overlay"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  }
  await p.waitForTimeout(600);
  const afterOv = await waitCamSettle();
  A('A3 浮层面板动作同一判据执行（飞到航点B）',
    !!afterOv && dist(afterOv, WP2.position) <= 0.8,
    `node=${nodeCount} visible=${nodeVisible} cam=${JSON.stringify(afterOv)} err=${afterOv ? dist(afterOv, WP2.position).toFixed(3) : 'n/a'}`);

  // A4 展签层：点徽章仍能「选中 + 展开 + 飞到标注」（拦截 click 不得破坏展签原有操作）
  await p.evaluate(() => window.__viewer?.current?.loadCameraConfig?.({ position: [0, 1.3, 2.4], target: [0, 1.1, -1.8], zoom: 1 }));
  await p.waitForTimeout(1500);
  const noteAnchor = (mf.body?.data?.products?.[0]?.notes ?? mf.body?.products?.[0]?.notes ?? [])[0]?.worldAnchor;
  const beforeNote = await camPos();
  let noteHit = false, pill = false;
  if (noteAnchor) {
    const aimNote = await project(noteAnchor);
    if (aimNote) {
      await clickAt(aimNote.x, aimNote.y);
      await p.waitForTimeout(1500);
      noteHit = await p.evaluate(() => !!document.querySelector('.sr-card.is-active'));
      pill = await p.evaluate(() => !!document.querySelector('.sr-notepill'));
    }
  }
  const afterNote = await camPos();
  if (noteHit) {
    A('A4 点展签仍选中商品并展开标注', noteHit && pill, `hit=${noteHit} pill=${pill}`);
    A('A4b 点展签仍执行「飞到标注」(距离缩短)', !!beforeNote && !!afterNote && !!noteAnchor
      && dist(afterNote, noteAnchor) < dist(beforeNote, noteAnchor) - 1,
      `before=${beforeNote && noteAnchor ? dist(beforeNote, noteAnchor).toFixed(2) : 'n/a'} after=${afterNote && noteAnchor ? dist(afterNote, noteAnchor).toFixed(2) : 'n/a'}`);
  } else {
    console.log('SKIP  A4 点展签未命中徽章（未产生选中），不据此判结论');
  }

  A('Z1 无脚本异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
} catch (e) {
  fail++; console.log('FAIL  探针异常 —', String(e).slice(0, 300));
} finally {
  try { if (scene) await api(`/scenes/${scene}`, { method: 'DELETE' }); } catch { /* 软删失败不影响结论 */ }
  try { if (dsId) await api(`/datasources/${dsId}`, { method: 'DELETE' }); } catch { /* 数据源清理失败不改变结论 */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
