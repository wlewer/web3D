/**
 * 2026-11-10 用户诉求三项硬验证：
 *  A. 背景透明统一：外壳/内层头都必须真半透明（不是 rgba 写在最外层、内层又刷不透明底）
 *  B. 画布背景色：后台配色盘（黑白+7色）下发 → 用户选择 → 实际生效并持久化
 *  C. 操作范围「划线」真实性：屏幕点击 → 地面射线交点 → 提交后的多边形 → 镜头钳制，
 *     四段必须是同一组世界坐标（不是"画在屏幕上好看、实际边界没对上"）
 *  D. 手机端布局可用（rail 横排 / 弹框不超出视口）
 *
 * 真实页面 + 真实渲染；除 D 用只读打开用户场景外，A/B/C 走临时场景，结束删除。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const API = 'http://127.0.0.1:8000/api/v1';
const WEB = 'http://localhost:5173';
const MODEL = 'a92e7572-c7a3-43d1-a00b-d667a25a2de5'; // 好八连展馆三层
const OUT = 'tests/out/spatial';
mkdirSync(OUT, { recursive: true });

let token = '';
const api = async (path, opts = {}) => {
  const r = await fetch(`${API}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
let tempScene = null;

const waitReady = async (page, timeoutMs = 90000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ok = await page.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) return true;
    await page.waitForTimeout(1200);
  }
  return false;
};

try {
  await p.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1000);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1600); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  // 后端配色盘真源（前端必须与之同色）
  const palette = (await api('/settings/editor-appearance')).body?.value;
  const colors = palette?.backgrounds ?? [];
  assert('B0 后台配色盘：黑白+彩色共 9 色', colors.length === 9, `count=${colors.length}`);
  assert('B0 含黑白两色', colors.some((c) => c.id === 'ink') && colors.some((c) => c.id === 'paper'));

  // 临时场景：真实房间 + 库机位
  const detail = (await api(`/models/${MODEL}`)).body?.data ?? (await api(`/models/${MODEL}`)).body;
  const camCfg = JSON.parse(detail.camera_params || '{}');
  const pos = camCfg.position || [0, 2, 0];
  const dist = camCfg.distance || 4;
  const pitch = (camCfg.angles?.[0] || 0) * Math.PI / 180;
  const yaw = (camCfg.angles?.[1] || 0) * Math.PI / 180;
  const fwd = [-Math.sin(yaw), Math.cos(yaw) * Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const target = [pos[0] + fwd[0] * dist, pos[1] + fwd[1] * dist, pos[2] + fwd[2] * dist];
  const abs = (u) => (String(u || '').startsWith('http') ? String(u) : `http://localhost:8000${u}`);
  const created = (await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-玻璃/背景/划线' }) })).body;
  tempScene = (created.data || created).id;
  await api(`/scenes/${tempScene}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '探针-玻璃/背景/划线', status: 'draft', panels: [], instances: [], cruise: null, coverUrl: null, panelCullM: null,
      data: {},
      room: {
        model: {
          modelId: detail.id, name: detail.name,
          url: abs(detail.stream_url || detail.model_url), format: String(detail.format || 'sog'), streaming: true,
          thumbnail: detail.thumbnail_url ? abs(detail.thumbnail_url) : undefined,
          category: detail.category, fileSize: detail.file_size,
          modelTransform: detail.metadata_json?.renderConfig?.modelTransform, cameraParams: detail.camera_params,
        },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { id: 'model-default', label: '模型自带机位', position: pos, target, zoom: 1, fov: camCfg.fov ?? 75 },
        description: '',
      },
    }),
  });

  const url = `${WEB}/spatial-editor?scene=${tempScene}`;
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  const ready = await waitReady(p);
  assert('A0 底模加载完成', ready);

  // ── A. 透明统一：外层与内层头都必须真半透明 ──
  const alphaOf = async (sel) => p.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const cs = getComputedStyle(el);
    const m = cs.backgroundColor.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const parts = m[1].split(',').map((x) => parseFloat(x));
    return { a: parts.length > 3 ? parts[3] : 1, filter: cs.backdropFilter || cs.webkitBackdropFilter || 'none' };
  }, sel);
  const shells = ['.sp-rail', '.sp-flyout', '.sp-panel--r', '.sp-dock'];
  for (const s of shells) {
    const st = await alphaOf(s);
    assert(`A1 玻璃：${s} 半透明且有模糊`, !!st && st.a < 0.95 && st.a > 0.3 && /blur/.test(st.filter), st ? `alpha=${st.a} filter=${st.filter}` : 'missing');
  }
  const heads = ['.sp-panel__hd', '.sp-flyout__hd', '.sp-rpane-tabs'];
  for (const s of heads) {
    const st = await alphaOf(s);
    assert(`A2 内层头不盖死玻璃：${s}`, !!st && st.a < 0.95, st ? `alpha=${st.a}` : 'missing');
  }
  await p.screenshot({ path: `${OUT}/G1-glass-dark.png` });

  // ── B. 背景配色盘：设置里选「宣纸白」→ 实际生效 + 持久化 ──
  await p.getByRole('button', { name: /设置/ }).first().click();
  await p.waitForTimeout(400);
  await p.getByRole('tab', { name: '外观主题' }).click();
  await p.waitForTimeout(300);
  const swatchCount = await p.locator('.sp-bgswatch').count();
  assert('B1 设置里渲染出后台全部色板', swatchCount === colors.length, `ui=${swatchCount} api=${colors.length}`);
  await p.screenshot({ path: `${OUT}/G2-settings-palette.png` });
  const paper = colors.find((c) => c.id === 'paper');
  await p.locator(`.sp-bgswatch[aria-label="背景 ${paper.label}"]`).click();
  await p.waitForTimeout(600);
  const bgNow = await p.evaluate(() => getComputedStyle(document.querySelector('.sp-root')).getPropertyValue('--sp-canvas-bg').trim());
  assert('B2 选中后画布底层色 = 后台色值', bgNow.toLowerCase() === paper.color.toLowerCase(), `${bgNow} vs ${paper.color}`);
  const savedId = await p.evaluate(() => JSON.parse(localStorage.getItem('web3d:scene-composer:editorPrefs:v1') || '{}').viewportBgId);
  assert('B3 选择已持久化（只存 id 不存色值）', savedId === 'paper', String(savedId));
  // ★ 真渲染通道：THREE scene.background 必须同步改色（不是只有 CSS 变量变了）
  const sceneBg = await p.evaluate(() => window.__editorScene?.background?.getHexString?.() ?? null);
  assert('B3b THREE scene.background 同步生效', sceneBg === paper.color.replace('#', '').toLowerCase(), String(sceneBg));
  await p.getByRole('button', { name: '完成' }).click();
  await p.waitForTimeout(1200);
  await p.screenshot({ path: `${OUT}/G3-paper-bg.png` });

  // 刷新后仍生效
  await p.reload({ waitUntil: 'domcontentloaded' });
  await waitReady(p);
  const bgAfter = await p.evaluate(() => getComputedStyle(document.querySelector('.sp-root')).getPropertyValue('--sp-canvas-bg').trim());
  assert('B4 刷新后背景选择保留', bgAfter.toLowerCase() === paper.color.toLowerCase(), bgAfter);
  await p.screenshot({ path: `${OUT}/G4-paper-bg-reload.png` });

  // ── C. 划线真实性：屏幕点 → 地面交点 → 提交多边形 → 钳制 ──
  // ★ 先等机位停稳：加载完成后引擎还有 400/1500/2800ms 的重压机位补刀，
  //   镜头还在动时取"点击那一刻的相机"会逐点漂（实测远点被放大成米级差）。
  for (let i = 0; i < 24; i++) {
    const a = await p.evaluate(() => { const c = window.__spViewer?.current?.getCamera?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
    await p.waitForTimeout(400);
    const b2 = await p.evaluate(() => { const c = window.__spViewer?.current?.getCamera?.(); return c ? [c.position.x, c.position.y, c.position.z] : null; });
    if (a && b2 && Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]) < 0.005) break;
  }
  // 打开右栏「环绕」页签
  await p.locator('.sp-rpane-tab', { hasText: '环绕' }).click();
  await p.waitForTimeout(300);
  await p.getByRole('button', { name: /多边形（划线）/ }).click();
  await p.waitForTimeout(400);
  const orbit0 = await p.evaluate(() => window.__spOrbit?.());
  const floorY = orbit0?.floorY ?? 0;
  assert('C1 进入划线模式且拾取平面=房间地面', orbit0?.drawMode === true && Number.isFinite(floorY), `floorY=${floorY}`);

  // 在画布中间区域点四个角（避开面板；用相对画布比例）
  const stage = await p.locator('.sc-stage__viewport').boundingBox();
  const pts = [
    [stage.x + stage.width * 0.30, stage.y + stage.height * 0.62],
    [stage.x + stage.width * 0.70, stage.y + stage.height * 0.62],
    [stage.x + stage.width * 0.68, stage.y + stage.height * 0.82],
    [stage.x + stage.width * 0.32, stage.y + stage.height * 0.82],
  ];
  // 用与实现同一条公式算"应该命中哪里"：相机射线 ∩ y=floorY 平面
  const camDbg = await p.evaluate(() => {
    const c = window.__spViewer?.current?.getCamera?.();
    return c ? { p: [+c.position.x.toFixed(2), +c.position.y.toFixed(2), +c.position.z.toFixed(2)], fov: c.fov, aspect: +c.aspect.toFixed(3), q: c.quaternion.toArray().map((v) => +v.toFixed(3)) } : null;
  });
  console.log('camDbg', JSON.stringify(camDbg));
  // Playwright 的 boundingBox 用 x/y（不是 DOMRect 的 left/top），统一转换后传入
  const stageRect = { left: stage.x, top: stage.y, width: stage.width, height: stage.height };
  // 每点一次算一次期望（用"点击那一刻"的相机）：比批量预算更能证明"逐点真用了当时视角"
  const calcOne = async ([cx, cy]) => p.evaluate(({ cx, cy, floorY, rect }) => {
    const cam = window.__spViewer?.current?.getCamera?.();
    if (!cam) return null;
    cam.updateMatrixWorld?.(true);
    const m = cam.matrixWorld.elements;
    const nx = ((cx - rect.left) / rect.width) * 2 - 1;
    const ny = -((cy - rect.top) / rect.height) * 2 + 1;
    const t = Math.tan((cam.fov * Math.PI) / 360);
    const vx = nx * t * cam.aspect, vy = ny * t;
    const dx = m[0] * vx + m[4] * vy - m[8];
    const dy = m[1] * vx + m[5] * vy - m[9];
    const dz = m[2] * vx + m[6] * vy - m[10];
    const k = (floorY - m[13]) / dy;
    if (!(k > 0)) return null;
    return [+(m[12] + dx * k).toFixed(2), +(m[14] + dz * k).toFixed(2)];
  }, { cx, cy, floorY, rect: stageRect });

  const expected = [];
  for (const [x, y] of pts) {
    const e = await calcOne([x, y]);
    expected.push(e);
    await p.mouse.move(x, y);
    await p.mouse.down(); await p.mouse.up();
    await p.waitForTimeout(320); // 实现里有 260ms 节流
  }
  assert('C2 期望交点解算成功（4 点）', expected.every(Boolean), JSON.stringify(expected));

  const drafted = await p.evaluate(() => window.__spOrbit?.());
  assert('C3 点击真落了 4 个点', drafted?.draft?.length === 4, `draft=${JSON.stringify(drafted?.draft)}`);
  const near = (a, b2, tol = 0.03) => Math.abs(a - b2) <= tol;
  const draftTruth = (drafted?.draft ?? []).every((q, i) => expected[i] && near(q[0], expected[i][0], 0.06) && near(q[1], expected[i][1], 0.06));
  assert('C4 草稿点 = 屏幕射线与地面的真实交点（≤6cm）', draftTruth, JSON.stringify({ draft: drafted?.draft, expected }));
  await p.screenshot({ path: `${OUT}/G6-orbit-draw.png` });

  await p.getByRole('button', { name: /完成（4）/ }).click();
  await p.waitForTimeout(1500);
  const afterFinish = await p.evaluate(() => window.__spOrbit?.());
  const ring = afterFinish?.bound?.ring ?? [];
  assert('C5 提交后边界为 4 点多边形', ring.length === 4, `ring=${JSON.stringify(ring)}`);
  const ringTruth = ring.every((q, i) => expected[i] && near(q[0], expected[i][0], 0.06) && near(q[1], expected[i][1], 0.06));
  assert('C6 落库多边形与点击地面点一致（同一组世界坐标）', ringTruth, JSON.stringify({ ring, expected }));

  // 镜头钳制：把相机/目标丢到圈外远处，壳 rAF 必须把它拉回多边形内
  const clampRes = await p.evaluate(async () => {
    const v = window.__spViewer?.current;
    const cam = window.__editorCam;
    const ctl = window.__editorControls;
    const before = window.__spOrbit();
    const p0 = [before.cam.p[0], before.cam.p[1], before.cam.p[2]];
    cam.position.set(before.bound.center[0] + 60, 2.2, before.bound.center[1] + 60);
    if (ctl?.target) ctl.target.set(before.bound.center[0] + 60, 1.2, before.bound.center[1] + 60);
    cam.lookAt(ctl?.target ?? cam.position);
    v?.requestRender?.();
    await new Promise((r) => setTimeout(r, 600));
    const after = window.__spOrbit();
    return { before: p0, after: after.cam.p, target: after.cam.t, hits: after.hits };
  });
  const inside = (() => {
    const ring2 = afterFinish?.bound?.ring ?? [];
    const pt = [clampRes.after[0], clampRes.after[2]];
    let insidePoly = false;
    for (let i = 0, j = ring2.length - 1; i < ring2.length; j = i++) {
      const xi = ring2[i][0], zi = ring2[i][1], xj = ring2[j][0], zj = ring2[j][1];
      if (((zi > pt[1]) !== (zj > pt[1])) && (pt[0] < ((xj - xi) * (pt[1] - zi)) / (zj - zi) + xi)) insidePoly = !insidePoly;
    }
    // 钳制会把点**投影到最近边**——落在边上属于合法结果（精确比较会误判），故给 12cm 边距容差
    let minD = Infinity;
    for (let i = 0, j = ring2.length - 1; i < ring2.length; j = i++) {
      const ax = ring2[j][0], az = ring2[j][1], bx = ring2[i][0], bz = ring2[i][1];
      const vx = bx - ax, vz = bz - az;
      const len2 = vx * vx + vz * vz || 1;
      const t = Math.max(0, Math.min(1, ((pt[0] - ax) * vx + (pt[1] - az) * vz) / len2));
      const dx = pt[0] - (ax + vx * t), dz = pt[1] - (az + vz * t);
      minD = Math.min(minD, Math.hypot(dx, dz));
    }
    return insidePoly || minD <= 0.12;
  })();
  assert('C7 越界后镜头被拉回多边形内', inside, JSON.stringify(clampRes));
  assert('C8 钳制确实触发（hits 增长）', clampRes.hits > 0, `hits=${clampRes.hits}`);

  // 持久化（自动保存是防抖的：轮询到落库为止，最多 8s）
  let savedRing = null;
  for (let i = 0; i < 8; i++) {
    await p.waitForTimeout(1000);
    const raw = (await api(`/scenes/${tempScene}`)).body;
    const sceneRow = raw?.data ?? raw;
    savedRing = sceneRow?.data?.orbitBound?.ring ?? sceneRow?.orbitBound?.ring ?? null;
    if (Array.isArray(savedRing) && savedRing.length === 4) break;
  }
  assert('C9 边界已落库（刷新/发布不丢）', Array.isArray(savedRing) && savedRing.length === 4, JSON.stringify(savedRing));

  // ── D. 手机端布局 ──
  const mctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const mp = await mctx.newPage();
  await mp.goto(`${WEB}/admin/login`, { waitUntil: 'domcontentloaded' });
  await mp.waitForTimeout(1200);
  const mq = mp.locator('text=快速登录').first();
  if (await mq.count()) { await mq.click(); await mp.waitForTimeout(1500); }
  await mp.goto(url, { waitUntil: 'domcontentloaded' });
  await mp.waitForTimeout(4500);
  // 窄屏默认：rail 在、右栏收、弹框关 → 先点「空间」开弹框再量
  await mp.locator('.sp-rail__btn', { hasText: '空间' }).click();
  await mp.waitForTimeout(500);
  const m = await mp.evaluate(() => {
    const rail = document.querySelector('.sp-rail');
    const fly = document.querySelector('.sp-flyout');
    const rp = document.querySelector('.sp-panel--r');
    const rr = rail?.getBoundingClientRect();
    const fr = fly?.getBoundingClientRect();
    const pr = rp?.getBoundingClientRect();
    const dr = document.querySelector('.sp-dock')?.getBoundingClientRect();
    return {
      railDir: rail ? getComputedStyle(rail).flexDirection : null,
      railBottom: rr ? window.innerHeight - rr.bottom : null,
      fly: fr ? { l: fr.left, r: fr.right, b: fr.bottom, h: fr.height } : null,
      rp: pr ? { l: pr.left, r: pr.right, b: pr.bottom } : null,
      dock: dr ? { t: dr.top, b: dr.bottom } : null,
      vw: window.innerWidth, vh: window.innerHeight,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
    };
  });
  assert('D1 手机端图标栏横排', m.railDir === 'row', String(m.railDir));
  assert('D2 图标栏贴底', m.railBottom != null && m.railBottom < 30, `bottomGap=${m.railBottom}`);
  assert('D3 弹框不出左右边界', !!m.fly && m.fly.l >= 0 && m.fly.r <= m.vw + 1, JSON.stringify(m.fly));
  assert('D5 页面无横向溢出', !m.overflowX);
  assert('D6 弹框不被底部工具条压住', !!m.fly && !!m.dock && m.fly.b <= m.dock.t + 1, `fly.b=${m.fly?.b} dock.t=${m.dock?.t}`);
  await mp.screenshot({ path: `${OUT}/G5-mobile.png` });

  // 右栏：关掉弹框后单独开，量它是否也守规矩（同面积浮层不许叠）
  await mp.locator('.sp-flyout__hd .sp-mini').click();
  await mp.waitForTimeout(350);
  await mp.getByRole('button', { name: '右栏' }).click();
  await mp.waitForTimeout(1200);
  const m2 = await mp.evaluate(() => {
    const el = document.querySelector('.sp-panel--r');
    const pr = el?.getBoundingClientRect();
    const dr = document.querySelector('.sp-dock')?.getBoundingClientRect();
    return {
      rp: pr ? { l: pr.left, r: pr.right, b: pr.bottom, t: pr.top } : null,
      dataOpen: el?.getAttribute('data-open') ?? null,
      transform: el ? getComputedStyle(el).transform : null,
      dock: dr ? { t: dr.top } : null,
      vw: window.innerWidth, vh: window.innerHeight,
    };
  });
  assert('D4 右栏不超出视口', !!m2.rp && m2.rp.l >= 0 && m2.rp.r <= m2.vw + 1 && m2.rp.b <= m2.vh + 1, `${JSON.stringify(m2.rp)} open=${m2.dataOpen} tf=${m2.transform}`);
  assert('D7 右栏不被底部工具条压住', !!m2.rp && !!m2.dock && m2.rp.b <= m2.dock.t + 1, `rp.b=${m2.rp?.b} dock.t=${m2.dock?.t}`);
  await mp.screenshot({ path: `${OUT}/G5b-mobile-right.png` });

  assert('Z1 页面无 JS 异常', errs.length === 0, errs.slice(0, 2).join(' | '));
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  // 清理临时场景（软删）
  if (tempScene) { try { await api(`/scenes/${tempScene}`, { method: 'DELETE' }); } catch { /* ignore */ } }
  await b.close();
  process.exit(fail ? 1 : 0);
}
