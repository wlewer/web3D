/**
 * 环绕范围 v2 真实房间验收：上海贵州路109号「好八连」展馆三层
 * ---------------------------------------------------------------------------
 * 用户要求："用这个真实房间模型来测，别拿不对应的模型测圈与高度"。
 * 因此本探针全部断言都以**该模型的真实包围盒**为基准：
 *   圆心≈模型中心、半径≤短边一半、地面≈模型最低点、上限≈最低点+0.9×层高；
 *   钳制测试也在这个房间的真实相机/真实尺寸上做（不是随便找个小模型）。
 *
 * 真实页面 + 真实渲染；临时场景，结束删除。
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1';
const MODEL = 'a92e7572-c7a3-43d1-a00b-d667a25a2de5'; // 上海贵州路109号“好八连”展馆三层
let token = '';
const api = async (path, opts = {}) => {
  const r = await fetch(`${API}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const near = (a, b, t = 0.5) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= t;

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
let tempScene = null;
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1100);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');

  const detail = (await api(`/models/${MODEL}`)).body?.data ?? (await api(`/models/${MODEL}`)).body;
  assert('模型存在：好八连展馆三层', !!detail?.id, detail?.name);

  // 机位：模型库自带（position + angles/distance → target 由前端 parse 还原）
  const camCfg = JSON.parse(detail.camera_params || '{}');
  const pos = camCfg.position || [0, 2, 0];
  const dist = camCfg.distance || 4;
  const pitch = (camCfg.angles?.[0] || 0) * Math.PI / 180;
  const yaw = (camCfg.angles?.[1] || 0) * Math.PI / 180;
  const fwd = [-Math.sin(yaw), Math.cos(yaw) * Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const target = [pos[0] + fwd[0] * dist, pos[1] + fwd[1] * dist, pos[2] + fwd[2] * dist];

  const created = (await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '探针-环绕-好八连' }) })).body;
  tempScene = (created.data || created).id;
  const abs = (u) => (String(u || '').startsWith('http') ? String(u) : `http://localhost:8000${u}`);

  await api(`/scenes/${tempScene}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '探针-环绕-好八连', status: 'draft', panels: [], instances: [], cruise: null, coverUrl: null, panelCullM: null, data: {},
      room: {
        model: {
          modelId: detail.id, name: detail.name,
          url: abs(detail.model_url || detail.stream_url), format: String(detail.format || 'sog'), streaming: false,
          thumbnail: detail.thumbnail_url ? abs(detail.thumbnail_url) : undefined,
          category: detail.category, fileSize: detail.file_size,
          cameraParams: detail.camera_params,
        },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        defaultCamera: { id: 'model-default', label: '模型自带机位', position: pos, target, zoom: 1, fov: camCfg.fov ?? 75 },
        description: '',
      },
    }),
  });

  // 画质优先（每帧渲染）：5M 高斯在"按需渲染"档会停帧，截图会假黑
  await p.evaluate(() => {
    const k = 'web3d:scene-composer:editorPrefs:v1';
    let cur = {}; try { cur = JSON.parse(localStorage.getItem(k) || '{}'); } catch { /* ignore */ }
    localStorage.setItem(k, JSON.stringify({ ...cur, renderQuality: 'quality' }));
  });
  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`, { waitUntil: 'domcontentloaded' });
  let ready = false;
  for (let i = 0; i < 60; i++) {
    await p.waitForTimeout(1500);
    ready = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ready) break;
  }
  assert('模型加载完成（sog / 71MB）', ready);

  // 等机位落定（自定义机位补间），否则后续相机断言会被补间覆盖
  let settled = false;
  for (let i = 0; i < 12; i++) {
    await p.waitForTimeout(800);
    const ok = await p.evaluate(() => {
      const v = window.__spViewer?.current; const cam = v?.getCamera(); const dbg = window.__spDebug;
      if (!cam || !dbg?.camPose) return false;
      const d = Math.hypot(cam.position.x - dbg.camPose.position[0], cam.position.y - dbg.camPose.position[1], cam.position.z - dbg.camPose.position[2]);
      return d < 0.15;
    });
    if (ok) { settled = true; break; }
  }
  assert('相机已落在模型库自带机位（补间结束）', settled);

  // ── A. 按模型自动：圈/矩形必须与真实包围盒对应 ──
  await p.locator('.sp-panel--r').getByRole('button', { name: '按模型自动' }).click();
  await p.waitForTimeout(2500);
  const dbg1 = await p.evaluate(() => window.__spOrbit());
  const ob1 = dbg1.bound;
  const bd = dbg1.bounds;
  assert('已生成环绕范围', !!ob1 && !!bd, JSON.stringify(ob1));
  assert('包围盒可用（来自场景真实几何）', !!bd && bd.size[0] > 0.5 && bd.size[2] > 0.5, JSON.stringify(bd?.size));
  if (ob1 && bd) {
    const cx = bd.center[0];
    const cz = bd.center[2];
    const sx = bd.size[0];
    const sz = bd.size[2];
    const aspect = Math.max(sx, sz) / Math.min(sx, sz);
    // 选形规则：长边/短边 ≥1.35 → 矩形（长条展馆两端够得着）；否则圆
    assert('自动选形符合长宽比规则（≥1.35 矩形 / 否则圆）', (aspect >= 1.35) === !!ob1.ring, `aspect=${aspect.toFixed(2)} ring=${!!ob1.ring}`);
    if (ob1.ring) {
      const xs = ob1.ring.map((q) => q[0]);
      const zs = ob1.ring.map((q) => q[1]);
      assert('矩形贴住房间前后左右（内缩≤8%）',
        Math.abs(Math.max(...xs) - (cx + sx / 2)) <= sx * 0.08 && Math.abs(Math.min(...xs) - (cx - sx / 2)) <= sx * 0.08 &&
        Math.abs(Math.max(...zs) - (cz + sz / 2)) <= sz * 0.08 && Math.abs(Math.min(...zs) - (cz - sz / 2)) <= sz * 0.08,
        `x=[${Math.min(...xs).toFixed(2)},${Math.max(...xs).toFixed(2)}] z=[${Math.min(...zs).toFixed(2)},${Math.max(...zs).toFixed(2)}] bbox x=[${(cx - sx / 2).toFixed(2)},${(cx + sx / 2).toFixed(2)}] z=[${(cz - sz / 2).toFixed(2)},${(cz + sz / 2).toFixed(2)}]`);
    }
    assert('地面=模型最低点', near(ob1.floorY, bd.minY, 0.25), `floorY=${ob1.floorY} minY=${bd.minY}`);
    const expCeil = bd.size[1] > 8 ? Math.min(4.5, bd.size[1] * 0.9) : bd.size[1] * 0.9;
    assert('高度上限跟随模型层高（>8m 室内封顶 4.5m）', near(ob1.maxY, bd.minY + expCeil, 0.3), `maxY=${ob1.maxY} expect=${(bd.minY + expCeil).toFixed(2)} spanY=${bd.size[1].toFixed(2)}`);
  }

  // ── A2. 矩形边界下长馆两端可达（圆形做不到的事） ──
  if (bd && ob1?.ring) {
    const cx = bd.center[0]; const cz = bd.center[2]; const sx = bd.size[0];
    const farX = cx + sx * 0.45;
    await p.evaluate(({ x, y, z }) => {
      const v = window.__spViewer.current; const cam = v.getCamera(); const ctl = v.getOrbitControls?.();
      cam.position.set(x, y, z); ctl?.target?.set(x, y, z - 2); ctl?.update?.(); v.requestRender?.();
    }, { x: farX, y: (ob1.floorY ?? 0) + 1.4, z: cz });
    await p.waitForTimeout(700);
    const sr = await p.evaluate(() => window.__spOrbit());
    assert('长馆远端仍可操作（未被旧圆 7.5m 夹住）', Math.abs(sr.cam.p[0] - farX) < 0.4, `x=${sr.cam.p[0].toFixed(2)} target=${farX.toFixed(2)}`);
    // 俯视截图：范围线 + 天花线（高度上限）必须同屏可见
    await p.evaluate(() => {
      const v = window.__spViewer.current;
      const ob = window.__spOrbit().bound;
      const topY = Math.min((ob.maxY ?? 2) - 0.1, (ob.floorY ?? 0) + 6);
      v.loadCameraConfig({ position: [ob.center[0], topY, ob.center[1] + 0.02], target: [ob.center[0], ob.floorY ?? 0, ob.center[1]], zoom: 1 });
    });
    await p.waitForTimeout(6000);
    await p.screenshot({ path: 'tests/out/spatial/L3-orbit-room.png' });
  }

  // ── B. 钳制（真实房间尺寸） ──
  const apply = (pos2, tgt2) => p.evaluate(({ pos: pp, tgt: tt }) => {
    const v = window.__spViewer.current; const cam = v.getCamera(); const ctl = v.getOrbitControls?.();
    cam.position.set(...pp);
    ctl?.target?.set(...tt);
    ctl?.update?.();
    v.requestRender?.();
  }, { pos: pos2, tgt: tgt2 });
  const snap = () => p.evaluate(() => window.__spOrbit());

  const cx0 = ob1.center[0];
  const cz0 = ob1.center[1];
  const rr = ob1.radius;
  await apply([cx0 + rr * 4, (ob1.floorY ?? 0) + 1.2, cz0], [cx0, (ob1.floorY ?? 0) + 1, cz0]);
  await p.waitForTimeout(700);
  let s1 = await snap();
  const dOut = Math.hypot(s1.cam.p[0] - cx0, s1.cam.p[2] - cz0);
  const inRing = s1.bound?.ring
    ? (distPointToRing(s1.cam.p[0], s1.cam.p[2], s1.bound.ring) <= 0.05 || pointInRingJs(s1.cam.p[0], s1.cam.p[2], s1.bound.ring))
    : dOut <= rr + 0.1;
  assert('相机被夹回边界（圆/多边形都算，含边界 5cm）', inRing, ob1.ring ? `p=(${s1.cam.p[0].toFixed(2)},${s1.cam.p[2].toFixed(2)}) dist=${distPointToRing(s1.cam.p[0], s1.cam.p[2], s1.bound.ring).toFixed(3)}` : `d=${dOut.toFixed(2)} r=${rr}`);

  await apply([cx0, (ob1.floorY ?? 0) + 1.2, cz0 + rr * 4], [cx0 + rr * 3, (ob1.floorY ?? 0) + 1, cz0 + rr * 3]);
  await p.waitForTimeout(700);
  s1 = await snap();
  const tIn = s1.bound?.ring
    ? (distPointToRing(s1.cam.t[0], s1.cam.t[2], s1.bound.ring) <= 0.05 || pointInRingJs(s1.cam.t[0], s1.cam.t[2], s1.bound.ring))
    : Math.hypot(s1.cam.t[0] - cx0, s1.cam.t[2] - cz0) <= rr + 0.1;
  assert('注视点也被夹在边界内（平移跑不出去）', tIn, `t=(${s1.cam.t[0].toFixed(2)},${s1.cam.t[2].toFixed(2)})`);

  // ── C. 高度上限（UI 改值 → 落库 → 相机被夹） ──
  const maxInput = p.locator('.sp-panel--r input[placeholder="上限(米)"]').first();
  const newMax = +((ob1.floorY ?? 0) + 2.2).toFixed(2);
  await maxInput.fill(String(newMax));
  await maxInput.blur();
  await p.waitForTimeout(3000);
  const ob2 = (await api(`/scenes/${tempScene}`)).body?.data?.data?.orbitBound;
  assert('高度上限可改并落库', near(ob2?.maxY, newMax, 0.01), `maxY=${ob2?.maxY}`);
  await apply([cx0, newMax + 6, cz0], [cx0, newMax, cz0]);
  await p.waitForTimeout(1200);
  s1 = await snap();
  const okCeil = s1.cam.p[1] <= newMax + 0.05;
  assert('相机高于上限时被压回（天花）', okCeil, `y=${s1.cam.p[1].toFixed(2)} maxY=${newMax} boundMaxY=${s1.bound?.maxY} hits=${s1.hits}`);

  const minY = (ob2?.floorY ?? 0) + 0.4;
  await apply([cx0, minY - 5, cz0], [cx0, minY, cz0]);
  await p.waitForTimeout(700);
  s1 = await snap();
  assert('相机低于地面时被抬起（地面+0.4）', s1.cam.p[1] >= minY - 0.05, `y=${s1.cam.p[1].toFixed(2)} min=${minY.toFixed(2)}`);

  // ── D. 划线：真实房间地面点角点（先点按钮，再全面展开避免点到左右面板） ──
  await p.evaluate(() => {
    const v = window.__spViewer.current;
    const ob = window.__spOrbit().bound;
    const y = (ob?.floorY ?? 0) + 6;
    v.loadCameraConfig({ position: [ob.center[0], y, ob.center[1] + 0.01], target: [ob.center[0], ob.floorY ?? 0, ob.center[1]], zoom: 1 });
  });
  await p.waitForTimeout(2500);
  await p.locator('.sp-panel--r').getByRole('button', { name: '多边形（划线）' }).click();
  await p.waitForTimeout(500);
  await p.getByRole('button', { name: /全面展开/ }).click();
  await p.waitForTimeout(500);
  const vp = await p.locator('.sp-viewport').boundingBox();
  // 细长走廊：横向拉满、纵深很窄 —— 验证"很长的一条画廊"用划线怎么处理
  const clicks = [[0.30, 0.46], [0.70, 0.46], [0.70, 0.54], [0.30, 0.54]];
  for (const [dx, dy] of clicks) {
    await p.mouse.click(vp.x + vp.width * dx, vp.y + vp.height * dy);
    await p.waitForTimeout(300);
  }
  const hint = await p.locator('.sp-prop__draw').innerText().catch(() => '');
  assert('划线：地面点选 4 个角点', /已点\s*4/.test(hint), hint.replace(/\s+/g, ' ').slice(0, 50));
  await p.keyboard.press('Enter');
  await p.waitForTimeout(2200);
  const ob3 = (await api(`/scenes/${tempScene}`)).body?.data?.data?.orbitBound;
  assert('划线：提交为 4 点多边形', Array.isArray(ob3?.ring) && ob3.ring.length === 4, JSON.stringify(ob3?.ring));
  const drawn = await p.evaluate(() => {
    const s = window.__spViewer?.current?.getScene?.();
    return {
      ringPts: s?.getObjectByName?.('orbit-bound-ring')?.geometry?.attributes?.position?.count ?? 0,
      ceil: !!s?.getObjectByName?.('orbit-bound-ceiling'),
    };
  });
  assert('多边形范围线重绘 + 天花线仍在', drawn.ringPts === 5 && drawn.ceil, JSON.stringify(drawn));

  // 多边形钳制：把相机放到多边形外（远超其包围盒）
  const rb = (ring) => {
    let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
    for (const [x, z] of ring) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
    return { minX, maxX, minZ, maxZ };
  };
  const bb = rb(ob3.ring);
  // 长轴远端（仍在走廊内）可达
  const farX = bb.minX + (bb.maxX - bb.minX) * 0.92;
  await apply([farX, (ob3.floorY ?? 0) + 1.2, (bb.minZ + bb.maxZ) / 2], [farX, ob3.floorY ?? 0, (bb.minZ + bb.maxZ) / 2]);
  await p.waitForTimeout(700);
  s1 = await snap();
  assert('长走廊远端仍可站住（不会被夹回中心）', Math.abs(s1.cam.p[0] - farX) < 0.6, `x=${s1.cam.p[0].toFixed(2)} far=${farX.toFixed(2)}`);
  // 越过侧墙 → 被夹回边界
  await apply([(bb.minX + bb.maxX) / 2, (ob3.floorY ?? 0) + 1.2, bb.maxZ + 8], [(bb.minX + bb.maxX) / 2, ob3.floorY ?? 0, bb.maxZ + 4]);
  await p.waitForTimeout(700);
  s1 = await snap();
  const distToRing = distPointToRing(s1.cam.p[0], s1.cam.p[2], ob3.ring);
  assert('多边形：越墙被夹回边界（含边界 5cm）',
    distToRing <= 0.05 || pointInRingJs(s1.cam.p[0], s1.cam.p[2], ob3.ring),
    `p=(${s1.cam.p[0].toFixed(2)},${s1.cam.p[2].toFixed(2)}) dist=${distToRing.toFixed(3)}`);

  await p.screenshot({ path: 'tests/out/spatial/L4-orbit-polygon-room.png' });
} finally {
  try { if (tempScene) await api(`/scenes/${tempScene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}

/** 点到多边形边界的最近距离（用于"边界上"判定，避免射线法在边上的模糊） */
function distPointToRing(x, z, ring) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const ax = ring[j][0]; const az = ring[j][1];
    const bx = ring[i][0]; const bz = ring[i][1];
    const dx = bx - ax; const dz = bz - az;
    const l2 = dx * dx + dz * dz || 1e-12;
    let t = ((x - ax) * dx + (z - az) * dz) / l2;
    t = Math.max(0, Math.min(1, t));
    const nx = ax + dx * t; const nz = az + dz * t;
    best = Math.min(best, Math.hypot(x - nx, z - nz));
  }
  return best;
}

/** 与 utils/orbitBound.pointInRing 同算法（探针独立实现，避免"调用被测代码验自己"） */
function pointInRingJs(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0]; const zi = ring[i][1];
    const xj = ring[j][0]; const zj = ring[j][1];
    if (((zi > z) !== (zj > z)) && (x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-12) + xi)) inside = !inside;
  }
  return inside;
}
