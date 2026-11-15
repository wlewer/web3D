/**
 * 编辑器交互性能探针（2026-10-29）
 *
 * 为什么要它：用户诉求已从「操控对不对」升级为「操控丝不丝滑」。丝滑不能口头断言，拆成可测量：
 *   ① 输入侧 pointermove 间隔（主线程被渲染堵住 ⇒ 间隔膨胀/事件丢）
 *   ② 绘制侧 rAF 间隔 + Base3DViewer 真实出画次数（__scRenderStat：拖 13 下只画 20 帧 = 手眼脱节）
 *   ③ 阻塞侧 longtask 与总阻塞时长
 *   ④ 扇出侧 Composer Provider 重渲染次数（__scPerf.storeRenders：拖拽每帧 silent() 的直接代价）
 *   ⑤ 归因侧 CDP CPU Profile 自耗时 Top 函数（把「猜哪慢」变成「这里慢」）
 * 另含一条功能断言：在商品自身的屏幕中心点单击，看能不能选中它（用户明确要「可点击选择」）。
 *
 * 用法：node tests/_drag_perf_probe.mjs         （需 dev server 在 5173）
 *      REPEAT=5 node tests/_drag_perf_probe.mjs （默认拖拽场景重复 3 次取中位）
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-dragperf';
const REPEAT = Number(process.env.REPEAT || 3);
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(500);
    if (!page.url().includes('/admin/login')) break;
  }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
await page.waitForTimeout(6000);

// ── CDP 采样（时间去向归因）───────────────────────────────────────────────────
const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
const profStart = () => cdp.send('Profiler.start');
const profStop = async (name) => {
  const { profile } = await cdp.send('Profiler.stop').catch(() => ({ profile: null }));
  if (!profile) return [];
  fs.writeFileSync(`${OUT}/${name}.cpuprofile`, JSON.stringify(profile));
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const deltas = profile.timeDeltas ?? [];
  profile.samples.forEach((id, i) => {
    const n = byId.get(id);
    if (!n) return;
    const f = n.callFrame;
    const file = (f.url || '').split('/').pop() || '(native)';
    const key = `${f.functionName || '(anon)'} ← ${file}:${(f.lineNumber ?? -1) + 1}`;
    self.set(key, (self.get(key) || 0) + (deltas[i] || 0) / 1000);
  });
  return [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([k, ms]) => `${k} ${ms.toFixed(0)}ms`);
};

// ── 页内计量器 ────────────────────────────────────────────────────────────────
await page.evaluate(() => {
  const P = {
    raf: { count: 0, gaps: [], last: 0 },
    move: { count: 0, gaps: [], last: 0 },
    longtasks: [],
  };
  window.__dragPerf = P;
  window.__scRenderStat = window.__scRenderStat || { total: 0, skipped: 0, reasons: {} };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (P.longtasks.length < 80) P.longtasks.push({ t: Math.round(e.startTime), dur: Math.round(e.duration) });
    }
  }).observe({ entryTypes: ['longtask'] });
  const tick = () => {
    const now = performance.now();
    if (P.raf.last && P.raf.gaps.length < 600) P.raf.gaps.push(+(now - P.raf.last).toFixed(1));
    P.raf.last = now;
    P.raf.count += 1;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.addEventListener('pointermove', () => {
    const now = performance.now();
    if (P.move.last && P.move.gaps.length < 600) P.move.gaps.push(+(now - P.move.last).toFixed(1));
    P.move.last = now;
    P.move.count += 1;
  }, true);
  P.baseStore = window.__scPerf ? window.__scPerf.storeRenders : 0;
});

const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;

const reset = () => page.evaluate(() => {
  const P = window.__dragPerf;
  P.raf = { count: 0, gaps: [], last: 0 };
  P.move = { count: 0, gaps: [], last: 0 };
  P.longtasks = [];
  P.baseStore = window.__scPerf ? window.__scPerf.storeRenders : 0;
  const st = window.__scRenderStat;
  st.total = 0; st.skipped = 0; st.reasons = {};
  st.paints = 0; st.locked = 0; st.maxPaintGap = 0; st.paintGaps = []; st.lastPaint = 0; st.sortMs = 0;
  st.lockStuck = 0;
});
const pct = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor(s.length * q))].toFixed(1);
};
const read = async (label, wallMs) => {
  const r = await page.evaluate(() => {
    const P = window.__dragPerf;
    const st = window.__scRenderStat;
    return {
      rafGaps: P.raf.gaps,
      moveCount: P.move.count,
      moveGaps: P.move.gaps,
      longtasks: P.longtasks,
      storeRenders: (window.__scPerf ? window.__scPerf.storeRenders : 0) - P.baseStore,
      frames: st.total,
      drawn: st.total - st.skipped,
      reasons: st.reasons,
      sortInterval: st.sortInterval,
      // ★ 真实出画（不是 rAF tick、不是 needRender 判定）：丝滑的硬指标
      paints: st.paints || 0,
      locked: st.locked || 0,
      lockStuck: st.lockStuck || 0,
      maxPaintGap: st.maxPaintGap || 0,
      paintGaps: st.paintGaps || [],
      sortMs: st.sortMs || 0,
    };
  });
  const meanGap = r.rafGaps.length ? r.rafGaps.reduce((a, g) => a + g, 0) / r.rafGaps.length : 0;
  const paintHz = r.paints && wallMs ? +(r.paints * 1000 / wallMs).toFixed(1) : null;
  return {
    label,
    wallMs,
    // ★ 用户说的「丝滑」= 画面多久更新一次。paintHz / maxPaintGap 是直接答案，
    //   fps（rAF tick 均速）只说明浏览器还在呼吸，不说明画面动了。
    paintHz,
    maxPaintGap: r.maxPaintGap,
    p95PaintGap: pct(r.paintGaps, 0.95),
    sortMs: r.sortMs,
    locked: r.locked,
    paints: r.paints,
    fps: meanGap ? +(1000 / meanGap).toFixed(1) : null,
    p95FrameGap: pct(r.rafGaps, 0.95),
    maxFrameGap: r.rafGaps.length ? Math.max(...r.rafGaps) : null,
    moveCount: r.moveCount,
    p95MoveGap: pct(r.moveGaps, 0.95),
    maxMoveGap: r.moveGaps.length ? Math.max(...r.moveGaps) : null,
    longtaskCount: r.longtasks.length,
    blockingMs: +r.longtasks.reduce((a, t) => a + Math.max(0, t.dur - 50), 0).toFixed(0),
    storeRenders: r.storeRenders,
    frames: r.frames,
    drawn: r.drawn,
    // 手眼比：真实出画次数 / 输入事件数。<1 就是「拖了但画面没跟上」
    paintPerMove: r.moveCount ? +(r.paints / r.moveCount).toFixed(2) : null,
    reasons: r.reasons,
  };
};

// 一次被计量 + 被采样的场景执行
const scenario = async (name, run) => {
  await reset();
  await profStart();
  const t0 = Date.now();
  await run();
  const wall = Date.now() - t0;
  const top = await profStop(name);
  const m = await read(name, wall);
  m.top = top;
  console.log(`PERF ${name.padEnd(11)}`, JSON.stringify({ ...m, top: undefined }));
  console.log(`   TOP ${name}: ${top.slice(0, 6).join(' | ')}`);
  return m;
};

const stepsDrag = async (x0, y0, dx, dy, ms, prep) => {
  const steps = 12;
  if (prep) await prep();
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(x0 + (dx * i) / steps, y0 + (dy * i) / steps);
    await page.waitForTimeout(Math.max(1, Math.round(ms / steps - 4)));
  }
  await page.mouse.up();
};

/**
 * 一次「确认抓住手柄」的轴拖：按下后立刻验 `tc.axis` 非空，否则判定为没抓住并放弃本轮。
 *   为什么要验：手柄位置由 3D 投影算出，而相机可能在两次测量之间被「单击改方位」等逻辑挪走，
 *   于是按下的坐标落到了空白处 —— 上一版探针的 gizmo 轮次里有两轮其实拖成了「转相机」，
 *   数据全是废的（reasons 里没有 force/drag，只有 cammove）。宁可标 invalid 也不给假数字。
 */
const verifiedAxisDrag = async (grab, dx, dy, ms, shotName = null) => {
  await page.mouse.move(grab.sx, grab.sy);
  await page.mouse.down();
  const axis = await page.evaluate(() => window.__scGizmo?.tc?.axis ?? null);
  if (!axis) { await page.mouse.up(); return { ok: false, axis: null }; }
  const steps = 12;
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(grab.sx + (dx * i) / steps, grab.sy + (dy * i) / steps);
    // 拖拽中途取帧：冻结排序的画质代价只能这样看（帧率数字看不出次序错乱）
    if (shotName && i === 7) await page.screenshot({ path: `${OUT}/${shotName}` });
    await page.waitForTimeout(Math.max(1, Math.round(ms / steps - 4)));
  }
  await page.mouse.up();
  return { ok: true, axis };
};

const gizmoState = () => page.evaluate(() => {
  const g = window.__scGizmo;
  const tc = g?.tc;
  const obj = tc?.object ?? null;
  return g ? {
    selectedId: g.selectedId,
    hasTc: !!tc,
    axis: tc?.axis ?? null,
    dragging: tc?.dragging ?? null,
    mode: tc?.mode ?? null,
    attached: obj ? obj.name || obj.uuid.slice(0, 8) : null,
  } : null;
});

// 商品世界位 → 屏幕像素 + 三轴投影方向（Gizmo 手柄在 WebGL 画布里，DOM 无坐标，只能投影算）
const handlePlan = () => page.evaluate(() => {
  const g = window.__scGizmo;
  const tc = g?.tc;
  const cam = g.cam();
  if (!tc || !tc.object || !cam) return null;
  const V = cam.position.constructor;
  const r = document.querySelector('canvas').getBoundingClientRect();
  const project = (v) => {
    const p = v.clone().project(cam);
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  };
  const wp = tc.object.getWorldPosition(new V());
  const origin = project(wp);
  const dirs = {};
  for (const [name, e] of [['X', [1, 0, 0]], ['Y', [0, 1, 0]], ['Z', [0, 0, 1]]]) {
    const b = project(wp.clone().add(new V(e[0] * 0.5, e[1] * 0.5, e[2] * 0.5)));
    const d = Math.hypot(b.x - origin.x, b.y - origin.y) || 1;
    dirs[name] = { ux: (b.x - origin.x) / d, uy: (b.y - origin.y) / d };
  }
  return { origin, dirs, world: wp.toArray() };
});

/**
 * 等相机真正静止（两次连续采样位姿一致）。
 *   为什么必须等：手柄/本体屏幕坐标全靠投影，而「单击改方位」「列表选中飞行」「环绕阻尼」
 *   都会让相机在事件之后再动一段。上一版探针 3/3 抓不住手柄、alt 轮全部 moved=null，
 *   根因就是在动画中途取投影 —— 按下的坐标落到空白，拖的其实是视角。
 */
const settle = async (maxMs = 3000) => {
  const snap = () => page.evaluate(() => {
    const cam = window.__scGizmo?.cam?.();
    if (!cam) return null;
    const tgt = window.__editorControls?.target;
    return [...cam.position.toArray(), ...cam.quaternion.toArray(), ...(tgt ? tgt.toArray?.() ?? [] : [])];
  });
  let prev = await snap();
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await page.waitForTimeout(120);
    const cur = await snap();
    if (prev && cur && cur.length === prev.length && cur.every((v, i) => Math.abs(v - prev[i]) < 1e-4)) return true;
    prev = cur;
  }
  return false;
};

/** 列表选中商品并等相机飞到位（探针唯一可靠的选中路径） */
const selectViaList = async () => {
  const item = page.locator('.sc-institem__main').first();
  if (!(await item.count())) return null;
  await item.click({ timeout: 5000 }).catch(() => {});
  await settle();
  const s = await gizmoState();
  return s?.hasTc && s.selectedId && s.selectedId !== '__room__' ? s : null;
};

const report = {};

// ── 功能断言：点商品本体投影中心能不能选中它 ─────────────────────────────────
//   它会改选中并触发单击改方位，必须独立做完；测完用列表重新选中，后面场景照样有 Gizmo。
report.clickOnProductBody = null;
{
  const s0 = await selectViaList();
  const p0 = s0 ? await handlePlan() : null;
  if (p0) {
    await page.mouse.click(cx - 300, cy + 260);   // 点空白 → 选中回落底模（'idle' 源，不挂 Gizmo）
    await settle();
    const cleared = await gizmoState();
    await page.mouse.click(p0.origin.x, p0.origin.y);
    await page.waitForTimeout(400);
    const onBody = await gizmoState();
    report.clickOnProductBody = {
      clearedSelected: cleared?.selectedId,
      afterBodyClick: onBody?.selectedId,
      hit: !!onBody?.selectedId && onBody.selectedId !== '__room__',
    };
  }
  console.log('CLICK-BODY', JSON.stringify(report.clickOnProductBody));
}

// ── 选中商品：先按用户手势（画布点本体），失败再退左栏列表 ────────────────────
report.canvasClick = [];
let picked = null;
for (const [ox, oy] of [[0, 0], [60, -40], [-80, 30], [140, 60], [-160, -70], [200, -120]]) {
  await page.mouse.click(cx + ox, cy + oy);
  await page.waitForTimeout(350);
  const s = await gizmoState();
  report.canvasClick.push({ at: [ox, oy], ...s });
  if (s?.selectedId && s.selectedId !== '__room__' && s.hasTc) { picked = { ...s, via: 'canvas' }; break; }
}
if (!picked) {
  const s = await selectViaList();
  if (s) picked = { ...(await gizmoState()), via: 'list' };
}
report.pick = picked;
console.log('PICK', JSON.stringify(picked));

let plan = null;
if (picked) {
  await settle();
  plan = await handlePlan();
  report.plan = plan;
}

// ── 场景 1：静置基线 ──────────────────────────────────────────────────────────
report.idle = await scenario('idle', () => page.waitForTimeout(1200));

// ── 场景 2：环绕拖拽 ─────────────────────────────────────────────────────────
report.orbit = await scenario('orbit', () => stepsDrag(cx - 260, cy + 220, 120, 0, 420));
// ★ 位移守卫断言（2026-10-29）：拖视角的收尾 click 不是点击 —— 不得把商品取消选中。
//   上一版探针正是在这里掉 Gizmo（选中回落底模 ⇒ tc  detach ⇒ 后面全废）。
await page.waitForTimeout(300);
report.selectionAfterOrbit = await gizmoState();
console.log('AFTER-ORBIT', JSON.stringify({
  selectedId: report.selectionAfterOrbit?.selectedId,
  stillHasTc: report.selectionAfterOrbit?.hasTc,
}));
await settle();
if (!report.selectionAfterOrbit?.hasTc) {
  const s = await selectViaList();
  console.log('AFTER-ORBIT 重新选中', JSON.stringify(s));
}

/** 在当前相机投影下找一个能抓住的手柄（命中判据 = tc.axis 非空） */
const findGrab = async (p) => {
  if (!p) return null;
  for (const axis of ['X', 'Y', 'Z']) {
    for (const off of [56, 40, 72, 88, 104]) {
      const d = p.dirs[axis];
      const sx = p.origin.x + d.ux * off;
      const sy = p.origin.y + d.uy * off;
      await page.mouse.move(sx, sy);
      await page.waitForTimeout(120);
      if (await page.evaluate(() => window.__scGizmo?.tc?.axis ?? null)) return { axis, sx, sy, dirs: p.dirs };
    }
  }
  return null;
};

const worldPos = () => page.evaluate(() => {
  const o = window.__scGizmo?.tc?.object;
  const cam = window.__scGizmo?.cam?.();
  if (!o || !cam) return null;
  return o.getWorldPosition(new (cam.position.constructor)()).toArray();
});
const camPos = () => page.evaluate(() => {
  const cam = window.__scGizmo?.cam?.();
  return cam ? cam.position.toArray() : null;
});
const dist3 = (a, b) => (a && b ? +Math.hypot(...a.map((v, i) => v - (b[i] ?? v))).toFixed(3) : null);

const docPos = () => page.evaluate(() => {
  const id = window.__scGizmo?.selectedId;
  const d = window.__scGizmo?.doc?.();
  if (!id || !d) return null;
  if (id === '__room__') return d.room?.transform?.position ?? null;
  const it = (d.instances ?? []).find((x) => x.instanceId === id);
  return it ? it.transform.position : null;
});

/**
 * 精确复位到拖拽前的世界位：撤探针自己那一步（Ctrl+Z），不再用「反向拖一遍」近似。
 *   反向拖不可靠：手柄屏幕位随对象一起动了，第二次投影早就偏了（上一版就是这么把商品留在几米外，
 *   还得再写一个 _probe_restore_anchor.mjs 擦屁股）。比的是 **doc 里的值**——落库的是它。
 *   只在确实拖过之后按；没拖过就去按撤的是用户此前的编辑。
 */
const undoTo = async (targetWorld) => {
  for (let i = 0; i < 3; i += 1) {
    const cur = (await docPos()) ?? (await worldPos());
    if (!cur) { await selectViaList(); continue; }
    if (dist3(cur, targetWorld) < 0.01) return true;
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(450);
  }
  const last = (await docPos()) ?? (await worldPos());
  return !!last && dist3(last, targetWorld) < 0.01;
};

// ── 场景 3：Gizmo 轴拖（商品世界坐标位移主路径），每轮重新投影 + 验证真的抓住 ──
let draggedAny = false;
{
  const runs = [];
  for (let i = 0; i < REPEAT; i += 1) {
    let m = null;
    for (let attempt = 0; attempt < 2 && !m; attempt += 1) {
      await settle();
      let p = await handlePlan();
      if (!p) { await selectViaList(); p = await handlePlan(); }
      p = p ?? plan;
      const grabbed = await findGrab(p);
      if (!grabbed) break;
      const d = grabbed.dirs[grabbed.axis];
      const before = await worldPos();
      const camBefore = await camPos();
      let drag = null;
      const res = await scenario(`gizmo-${i}`, async () => {
        drag = await verifiedAxisDrag(grabbed, d.ux * 130, d.uy * 130, 420,
          process.env.SHOT && i === 0 ? 'gizmo-mid-drag.png' : null);
      });
      const after = await worldPos();
      res.grabAxis = drag?.axis ?? null;
      res.movedWorldUnits = dist3(after, before);
      // camDrift 单列（不再参与 valid）：它量的是「拖商品时镜头有没有被拖着跑」，
      //   上一版这里 moved 与 camDrift **逐位相同** ⇒ 相机按对象位移同量平移 = followSelected 补账。
      res.camDrift = dist3(await camPos(), camBefore);
      res.valid = !!drag?.ok && !!res.movedWorldUnits;
      console.log(`   gizmo-${i} valid=${res.valid} axis=${drag?.axis} moved=${res.movedWorldUnits} camDrift=${res.camDrift}`);
      if (drag?.ok) {
        if (res.movedWorldUnits) draggedAny = true;
        res.restored = res.movedWorldUnits ? await undoTo(before) : null;
        runs.push(res);
        m = res;
      }
    }
    if (!m) console.log(`GIZMO-${i} 未能完成一次可信轴拖（手柄投影未命中）`);
  }
  report.gizmo = runs;
}

// ── 场景 4：Alt + 本体直拖（第二条位移路径：不走 Gizmo，直接拖商品网格）────────
{
  const runs = [];
  for (let i = 0; i < REPEAT; i += 1) {
    await settle();
    let p = await handlePlan();
    if (!p) { await selectViaList(); p = await handlePlan(); }
    p = p ?? plan;
    if (!p) break;
    const sx = p.origin.x;
    const sy = p.origin.y;
    const before = await worldPos();
    const camBefore = await camPos();
    const res = await scenario(`alt-${i}`, async () => {
      await page.mouse.move(sx, sy);
      await page.keyboard.down('Alt');
      await page.mouse.down();
      for (let k = 1; k <= 12; k += 1) {
        await page.mouse.move(sx + 9 * k, sy - 5 * k);
        await page.waitForTimeout(Math.max(1, Math.round(420 / 12 - 4)));
      }
      await page.mouse.up();
      await page.keyboard.up('Alt');
    });
    const after = await worldPos();
    res.movedWorldUnits = dist3(after, before);
    // camDrift 单列：Alt 没生效时这一拖会变成「转视角」（moved=0），它只作诊断不作有效性判据
    res.camDrift = dist3(await camPos(), camBefore);
    res.valid = !!res.movedWorldUnits;
    console.log(`   alt-${i} moved=${res.movedWorldUnits} camDrift=${res.camDrift} valid=${res.valid}`);
    if (res.movedWorldUnits) { draggedAny = true; res.restored = await undoTo(before); }
    runs.push(res);
    await settle();
  }
  report.altBody = runs;
}

// ── 自恢复：把探针拖出去的商品送回原位（只在确实拖过的时候按 Ctrl+Z）──────────
//   编辑器 900ms 自动存盘会写后端，探针不留手尾；未拖中就去按撤销会吃掉用户此前的编辑。
//   ★ 复核的是 **doc 里的值**（落库的就是它），不是屏幕上的对象 —— 对象复位不代表文档复位。
report.restore = { from: plan?.world ?? null };
if (draggedAny && plan?.world) {
  report.restore.ok = await undoTo(plan.world);
  report.restore.docFinal = await docPos();
} else {
  report.restore.ok = null;
}
console.log('RESTORE', JSON.stringify(report.restore));

// Windows Chrome 在 Alt 按住期间会把键盘焦点交给菜单栏 ⇒ 计量外点一下画布把焦点拿回来
await page.mouse.click(cx - 340, cy - 280);
await page.waitForTimeout(500);

// ── 场景 5：纯悬停（选择工具 / 轨道工具各一遍，量悬停拾取成本）────────────────
report.hover = await scenario('hover', async () => {
  for (let i = 0; i < 24; i += 1) {
    await page.mouse.move(cx - 300 + i * 22, cy - 180 + (i % 5) * 30);
    await page.waitForTimeout(12);
  }
});
{
  const btn = page.getByRole('button', { name: /轨道/ }).first();
  if (await btn.count()) await btn.click({ timeout: 5000 }).catch(() => page.keyboard.press('t'));
  else await page.keyboard.press('t');
  await page.waitForTimeout(1000);
  report.trackHover = await scenario('trackHov', async () => {
    for (let i = 0; i < 24; i += 1) {
      await page.mouse.move(cx - 300 + i * 22, cy - 180 + (i % 5) * 30);
      await page.waitForTimeout(12);
    }
  });
  const back = page.getByRole('button', { name: /选择/ }).first();
  if (await back.count()) await back.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(600);
}

// ── 场景 6：飞行按住 W ───────────────────────────────────────────────────────
{
  const flyBtn = page.getByRole('button', { name: /^飞行$/ }).first();
  if (await flyBtn.count()) await flyBtn.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(900);
  report.fly = await scenario('fly-W', async () => {
    await page.keyboard.down('w');
    for (let i = 0; i < 12; i += 1) {
      await page.mouse.move(cx + (i % 2), cy - 320);
      await page.waitForTimeout(35);
    }
    await page.keyboard.up('w');
  });
  const orbitBtn = page.getByRole('button', { name: /^环绕$/ }).first();
  if (await orbitBtn.count()) await orbitBtn.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(600);
}

const med = (arr, key) => {
  const v = arr.map((r) => r[key]).filter((x) => typeof x === 'number');
  return v.length ? +v.sort((a, b) => a - b)[Math.floor(v.length / 2)].toFixed(1) : null;
};
// ★ 只统计 valid 轮（真的抓住手柄 / 真的位移且相机没跟动）：废数据不进中位数
const keys = ['wallMs', 'paintHz', 'maxPaintGap', 'storeRenders', 'paints', 'paintPerMove', 'blockingMs', 'movedWorldUnits', 'camDrift'];
const medianOf = (runs) => {
  const ok = (runs ?? []).filter((r) => r.valid);
  return ok.length
    ? keys.reduce((a, k) => ({ ...a, [k]: med(ok, k) }), { n: ok.length })
    : null;
};
report.median = { gizmo: medianOf(report.gizmo), alt: medianOf(report.altBody) };
console.log('MEDIAN', JSON.stringify(report.median));

await page.locator('canvas').first().screenshot({ path: `${OUT}/final.png`, timeout: 20000 }).catch(() => {});
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await browser.close();
console.log('WROTE', `${OUT}/report.json`);
