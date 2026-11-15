/**
 * 海报/展签/看板/子标注 的「点击选中 + 世界坐标拖拽」取证（2026-10-29，任务#9/#13 收尾）
 *
 * 用户诉求原文：「海报、展签（这个设计必须做到顶尖水准）、视频等这些都应该可以点击选择位移世界坐标的」
 * 这条必须逐类量出来，不能只读代码说「应该可以」：
 *   ① 点击贴片 → 真的选中（面板 Gizmo 挂上，画布底部 HUD 报世界坐标）
 *   ② 拖 Gizmo 轴 → 世界锚点确实变了（量到米），且**相机纹丝不动**（camDrift=0；
 *      历史上「拖海报底模跟着动」就是这条被破坏）
 *   ③ 拖拽期画面连续（paintHz / maxPaintGap）
 *   ④ 探针自己 Ctrl+Z 复原，不给用户场景留手尾
 *
 * 用法：node tests/_panel_world_drag_probe.mjs
 *   只测某几类：TYPES=image,sign node tests/_panel_world_drag_probe.mjs
 */
import { chromium } from 'playwright';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const TYPES = (process.env.TYPES || 'image,sign,kpi').split(',').map((s) => s.trim()).filter(Boolean);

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

// ── 现场快照（探针动完必须还原）────────────────────────────────────────────────
const snapCam = () => page.evaluate(() => {
  const oc = window.__editorControls;
  return oc ? { pos: oc.object.position.toArray(), tgt: oc.target.toArray() } : null;
});
const cam0 = await snapCam();
console.log('CAM-0', JSON.stringify(cam0));

// ── 现场采样器：出画计数 + **逐帧相机位姿/控制器开关** + 阶段标记 ──────────────
// ★ 2026-10-29：kpi 轮实测 camDrift=26.33 而 targetDrift=0（相机绕着目标跑了 26 米，
//   = 用户说的「拖贴片底模跟着动」还活着）。只给一个总漂移量没法定位，必须把
//   「哪一阶段动的 + 动的这一刻 OrbitControls 是不是被重新打开了」一起记下来。
await page.evaluate(() => {
  window.__scRenderStat = window.__scRenderStat || { total: 0, skipped: 0, reasons: {} };
  const S = (window.__live = {
    paints: 0, gaps: [], paintAt: [], lastPaintAt: 0, drawnLast: 0,
    cam: [], marks: [], flips: [], resetAt: 0, lastEnabled: null,
  });
  const tick = () => {
    const now = performance.now();
    const st = window.__scRenderStat;
    const drawn = st.total - st.skipped;
    if (drawn > S.drawnLast) {
      // 首帧没有参照点 → 不入列（旧版用 ?? 兜 0，把「页面已开机 33 秒」算成画间隔，假指标）
      if (S.lastPaintAt) S.gaps.push(+(now - S.lastPaintAt).toFixed(1));
      S.lastPaintAt = now;
      S.drawnLast = drawn;
      S.paints += 1;
      if (S.paintAt.length < 4000) S.paintAt.push(now);
    }
    const oc = window.__editorControls;
    if (oc) {
      const p = oc.object.position;
      const t = oc.target;
      const en = oc.enabled ? 1 : 0;
      if (S.cam.length < 12000) {
        S.cam.push([+now.toFixed(1), +p.x.toFixed(4), +p.y.toFixed(4), +p.z.toFixed(4),
          +t.x.toFixed(4), +t.y.toFixed(4), +t.z.toFixed(4), en]);
      }
      if (S.lastEnabled !== null && en !== S.lastEnabled && S.flips.length < 40) {
        S.flips.push({ t: +now.toFixed(1), to: en ? 'enabled' : 'disabled' });
      }
      S.lastEnabled = en;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
// ★ 2026-10-29 关键取证：把 oc.enabled 变成受控属性，抓住「每一次改写 + 调用栈」。
//   现象是「拖贴片这一帧 orbit 全程 enabled=1」——只有两种解释：
//     A) Gizmo 的按下从没把它关掉；B) 关掉后在两次采样之间被人改回 true。
//   拦截器一次分辨：writes 里有 false 但没有 true 回来 = A；false/true 成对出现 = B，且栈直接点名凶手。
await page.evaluate(() => {
  const oc = window.__editorControls;
  if (!oc) return;
  window.__live.writes = [];
  let cur = oc.enabled;
  Object.defineProperty(oc, 'enabled', {
    configurable: true,
    enumerable: true,
    get() { return cur; },
    set(v) {
      if (v === cur) return;
      if (window.__live.writes.length < 200) {
        const stack = String(new Error().stack || '').split('\n').slice(1, 7)
          .map((s) => s.trim().replace(/^at\s+/, '').replace(/https?:\/\/[^)]*\)/, '…')).join(' <- ');
        window.__live.writes.push({ t: +performance.now().toFixed(1), from: cur, to: v, stack: stack.slice(0, 260) });
      }
      cur = v;
    },
  });
});
const mark = (name) => page.evaluate(([n]) => {
  window.__live.marks.push([+performance.now().toFixed(1), n]);
}, [name]);
const resetStat = () => page.evaluate(() => {
  const st = window.__scRenderStat, S = window.__live;
  st.total = 0; st.skipped = 0; st.reasons = {};
  S.paints = 0; S.gaps = []; S.paintAt = []; S.lastPaintAt = 0; S.drawnLast = st.total - st.skipped;
  S.cam = []; S.marks = []; S.flips = []; S.writes = []; S.resetAt = performance.now();
});
const readStat = async () => page.evaluate(() => {
  const S = window.__live, st = window.__scRenderStat;
  const s = [...S.gaps].sort((a, b) => a - b);
  const elapsed = performance.now() - S.resetAt;
  const poseAt = (t) => {
    let best = null;
    for (const c of S.cam) { if (c[0] <= t) best = c; else break; }
    return best;
  };
  const dist = (a, b) => (a && b ? +Math.hypot(a[1] - b[1], a[2] - b[2], a[3] - b[3]).toFixed(3) : null);
  const tdist = (a, b) => (a && b ? +Math.hypot(a[4] - b[4], a[5] - b[5], a[6] - b[6]).toFixed(3) : null);
  // 阶段切分：相邻两个 mark 之间的相机位移 = 「这一步到底动没动相机」的直接答案
  const phases = [];
  for (let i = 1; i < S.marks.length; i += 1) {
    const [t0, n0] = S.marks[i - 1];
    const [t1, n1] = S.marks[i];
    const a = poseAt(t0);
    const b = poseAt(t1);
    const inRange = S.cam.filter((c) => c[0] >= t0 && c[0] <= t1);
    phases.push({
      phase: `${n0}→${n1}`,
      ms: +(t1 - t0).toFixed(0),
      dCam: dist(a, b),
      dTarget: tdist(a, b),
      enabledFrames: inRange.filter((c) => c[7] === 1).length,
      frames: inRange.length,
      maxJump: inRange.length > 1
        ? +Math.max(...inRange.slice(1).map((c, k) => Math.hypot(c[1] - inRange[k][1], c[2] - inRange[k][2], c[3] - inRange[k][3]))).toFixed(3)
        : 0,
    });
  }
  // 「拖拽窗口内真实出画频率」单独按标记切窗统计（整轮的 Hz 会把等待/空闲混进来，不是手感指标）
  const win = (n0, n1) => {
    const a = S.marks.find((m) => m[1] === n0);
    const b = S.marks.find((m) => m[1] === n1);
    if (!a || !b) return null;
    const ts = S.paintAt.filter((t) => t >= a[0] && t <= b[0]);
    const g = [];
    for (let i = 1; i < ts.length; i += 1) g.push(+(ts[i] - ts[i - 1]).toFixed(1));
    const gs = [...g].sort((x, y) => x - y);
    const ms = b[0] - a[0];
    return {
      ms: +ms.toFixed(0),
      paints: ts.length,
      hz: +(ts.length * 1000 / (ms || 1)).toFixed(1),
      maxGap: gs.length ? +gs[gs.length - 1].toFixed(1) : null,
      p95Gap: gs.length ? +gs[Math.min(gs.length - 1, Math.floor(gs.length * 0.95))].toFixed(1) : null,
      controlsEnabledFrames: S.cam.filter((c) => c[0] >= a[0] && c[0] <= b[0] && c[7] === 1).length,
      camSamples: S.cam.filter((c) => c[0] >= a[0] && c[0] <= b[0]).length,
    };
  };
  return {
    paintHz: +(S.paints * 1000 / (elapsed || 1)).toFixed(1),
    paints: S.paints,
    elapsedMs: +elapsed.toFixed(0),
    maxPaintGap: s.length ? +s[s.length - 1].toFixed(1) : null,
    p95PaintGap: s.length ? +s[Math.min(s.length - 1, Math.floor(s.length * 0.95))].toFixed(1) : null,
    frames: st.total,
    reasons: st.reasons,
    enabledFlips: S.flips,
    // 每一次 oc.enabled 改写 + 落在哪个阶段 + 谁改的（栈）
    enabledWrites: S.writes.map((wr) => {
      let ph = 'pre';
      for (let i = 1; i < S.marks.length; i += 1) {
        if (wr.t >= S.marks[i - 1][0] && wr.t < S.marks[i][0]) { ph = `${S.marks[i - 1][1]}→${S.marks[i][1]}`; break; }
      }
      return { ...wr, phase: ph };
    }),
    phases,
    dragWindow: win('down', 'up'),
    afterRelease: win('up', 'settle'),
  };
});

// ── 通用：投影 + 抓轴 + 拖 ────────────────────────────────────────────────────
// ★ 名字映射必须在 page.evaluate 内部重复：浏览器上下文看不到 Node 侧的 const
//   （首版把 whichOf 写在外面，plan/axisOf/attachState 全线 ReferenceError: whichOf）。
const plan = (which) => page.evaluate(([w]) => {
  const map = { panel: 'panelTc', note: 'noteTc', tc: 'tc' };
  const g = window.__scGizmo;
  const tc = g?.[map[w]];
  const cam = g?.cam?.();
  if (!tc || !tc.object || !cam) return null;
  const V = cam.position.constructor;
  const r = document.querySelector('canvas').getBoundingClientRect();
  const project = (v) => {
    const p = v.clone().project(cam);
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height, ndc: [p.x, p.y, p.z] };
  };
  const wp = tc.object.getWorldPosition(new V());
  const origin = project(wp);
  const dirs = {};
  for (const [name, e] of [['X', [1, 0, 0]], ['Y', [0, 1, 0]], ['Z', [0, 0, 1]]]) {
    const b = project(wp.clone().add(new V(e[0] * 0.5, e[1] * 0.5, e[2] * 0.5)));
    const d = Math.hypot(b.x - origin.x, b.y - origin.y) || 1;
    dirs[name] = { ux: (b.x - origin.x) / d, uy: (b.y - origin.y) / d };
  }
  return { origin, dirs, world: wp.toArray(), attached: tc.object.name || tc.object.uuid.slice(0, 8) };
}, [which]);

const axisOf = (which) => page.evaluate(([w]) => {
  const map = { panel: 'panelTc', note: 'noteTc', tc: 'tc' };
  return window.__scGizmo?.[map[w]]?.axis ?? null;
}, [which]);

const findGrab = async (p, which) => {
  if (!p) return null;
  for (const axis of ['X', 'Y', 'Z']) {
    for (const off of [50, 34, 66, 82]) {
      const d = p.dirs[axis];
      const sx = p.origin.x + d.ux * off;
      const sy = p.origin.y + d.uy * off;
      await page.mouse.move(sx, sy);
      await page.waitForTimeout(120);
      if (await axisOf(which)) return { axis, sx, sy, dirs: p.dirs };
    }
  }
  return null;
};

const hudText = () => page.evaluate(() => {
  const el = document.querySelector('.sc-transform-panel');
  return el ? el.innerText.replace(/\s+/g, ' ').trim().slice(0, 160) : null;
});

/** 选中态：面板/标注/实例 Gizmo 各自挂在哪个对象上（没挂 = null） */
const attachState = () => page.evaluate(() => {
  const map = { panel: 'panelTc', note: 'noteTc', tc: 'tc' };
  const g = window.__scGizmo;
  const o = (w) => {
    const t = g?.[map[w]];
    return t && t.object ? (t.object.name || t.object.uuid.slice(0, 8)) : null;
  };
  return { panel: o('panel'), note: o('note'), instance: o('tc') };
});

/**
 * 点选失败时的现场解剖（一次性回答「没拾到」还是「拾到没挂手柄」还是「手势被 DOM 吃掉」）
 *   - hit：pickPanel/pickNote(同一射线) 是否命中 → false = 拾取层的问题
 *   - vis：网格真实可见性 + 相机距离 + cullM → 被剔除时 hit 必然 false（不是 bug，是距离）
 *   - dom：该像素的第一命中元素 → 不是 canvas 就是又一层遮挡（crosshair 那类 bug 的照妖镜）
 *   - sel / tcObject / tcExists：区分「选中了但手柄没挂」与「手柄对象根本没创建」
 */
const selectDiag = (kind, idOrKey, pt) => page.evaluate(([w, pid, p]) => {
  const g = window.__scGizmo;
  const isPanel = w === 'panel';
  const cam = g?.cam?.();
  const obj = isPanel ? g?.getPanelObject?.(pid) : g?.getNoteObject3D?.(pid);
  const out = { kind: w, hasGizmoSurface: !!g, hasObject: !!obj, camOk: !!cam };
  if (!g || !cam || !obj || !p) return out;
  const V = cam.position.constructor;
  const wp = obj.getWorldPosition(new V());
  out.world = wp.toArray().map((v) => +v.toFixed(3));
  out.camDist = +cam.position.distanceTo(wp).toFixed(2);
  out.cullM = isPanel ? (g.doc?.()?.panelCullM ?? null) : null;
  const visChain = [];
  for (let o = obj; o; o = o.parent) visChain.push(`${o.type}:${o.visible}`);
  out.visChain = visChain.join('<');
  const ndc = wp.clone().project(cam);
  out.ndc = [+ndc.x.toFixed(3), +ndc.y.toFixed(3), +ndc.z.toFixed(4)];
  const ray = g.rayFromScreen?.(p.x, p.y);
  const pickRes = ray ? (isPanel ? g.pickPanel?.(ray.raycaster) : g.pickNote?.(ray.raycaster)) : null;
  out.pickHit = pickRes?.id ?? null;
  const el = document.elementFromPoint(p.x, p.y);
  out.domHit = el ? `${el.tagName.toLowerCase()}.${el.className || ''}`.slice(0, 80) : null;
  const tc = isPanel ? g.panelTc : g.noteTc;
  out.sel = isPanel ? (g.selectedPanelId ?? null) : (g.selectedNoteKey ?? null);
  const prefs = g.editorPrefs ? g.editorPrefs() : null;
  out.showNotes = prefs ? (prefs.showNotes ?? null) : 'no-prefs';
  out.clickToOrient = prefs ? (prefs.clickToOrient ?? null) : null;
  // ★ 手柄对象本身存在吗？不存在 = 创建 effect 从未跑成（ready/canvas 缺失），
  //   这时「点选/列表两条路都失败」是同一个根因，不必再怀疑拾取层。
  out.tcExists = !!tc;
  out.instanceTcExists = !!g.tc;
  out.tcObject = tc?.object ? (tc.object.name || tc.object.uuid.slice(0, 8)) : null;
  out.tcEnabled = tc ? tc.enabled : null;
  out.tcAxis = tc?.axis ?? null;
  out.toolIsSelect = (() => {
    const sel2 = document.querySelector('.sc-toolbar__tools .ant-segmented-item-selected .sc-sr-only');
    return sel2 ? sel2.textContent.trim() : null;
  })();
  // HUD / 右栏标题：独立于 Gizmo 的第二路「真选中」证据
  out.hud = (document.querySelector('.sc-transform-panel')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  out.inspectorTitle = (document.querySelector('.sc-inspector__title, .sc-inspector h4, .ant-tabs-tabpane .sc-field__label')?.textContent || '').trim().slice(0, 60);
  return out;
}, [kind, idOrKey, pt]);

/**
 * 把机位摆到「这个对象真的在眼前」再测点选（2026-10-29 血的教训）：
 *   上一轮 海报/展签/徽章 全部「点不中」，解剖下来全是相机停在 22~41m 外、
 *   目标要么被距离剔除(Mesh:false) 要么背面(FrontSide 不拾取) 要么出屏(NDC 1.75)。
 *   那种情况下报「功能坏了」是假阳性，必须先把可达性做进前置条件。
 * 机位 = 贴片正面法向 与 当前视线 的折中方向、3~8m；摆完就地复核可见性与拾取。
 */
const frameOn = (kind, idOrKey) => page.evaluate(([w, key]) => {
  const g = window.__scGizmo;
  const oc = window.__editorControls;
  const cam = g?.cam?.();
  const obj = w === 'panel' ? g?.getPanelObject?.(key) : g?.getNoteObject3D?.(key);
  if (!g || !oc || !cam || !obj) return { ok: false, why: '对象或控制器取不到' };
  const V = cam.position.constructor;
  const Q = cam.quaternion.constructor;
  const wp = obj.getWorldPosition(new V());
  const n = new V(0, 0, 1).applyQuaternion(obj.getWorldQuaternion(new Q()));
  const back = cam.position.clone().sub(wp);
  const dist = Math.min(8, Math.max(3, back.length() * 0.35));
  if (back.lengthSq() < 1e-6) back.set(0, 0, 1);
  back.normalize();
  const dir = n.clone().add(back);
  if (dir.lengthSq() < 1e-6) dir.copy(back);
  dir.normalize();
  oc.target.copy(wp);
  oc.object.position.copy(wp.clone().add(dir.multiplyScalar(dist)));
  oc.update();
  oc.update();
  const r = document.querySelector('canvas').getBoundingClientRect();
  const p = obj.getWorldPosition(new V()).project(cam);
  const sx = r.left + ((p.x + 1) / 2) * r.width;
  const sy = r.top + ((1 - p.y) / 2) * r.height;
  const ray = g.rayFromScreen?.(sx, sy);
  const hit = ray ? ((w === 'panel' ? g.pickPanel?.(ray.raycaster) : g.pickNote?.(ray.raycaster))?.id ?? null) : null;
  const chain = [];
  for (let o = obj; o; o = o.parent) chain.push(`${o.type}:${o.visible}`);
  return {
    ok: true,
    dist: +dist.toFixed(2),
    world: wp.toArray().map((v) => +v.toFixed(3)),
    camPos: oc.object.position.toArray().map((v) => +v.toFixed(3)),
    ndc: [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(4)],
    screen: { x: +sx.toFixed(1), y: +sy.toFixed(1) },
    inside: Math.abs(p.x) <= 0.9 && Math.abs(p.y) <= 0.9 && p.z > -1 && p.z < 1,
    visChain: chain.join('<'),
    pickHit: hit,
  };
}, [kind, idOrKey]);

// ── 切工具（点 Segmented 的 item 并回读选中项文字，避免「以为切了其实没切」）───
const toolLabel = async (label) => {
  const tools = page.locator('.sc-toolbar__tools');
  const item = tools.locator('.ant-segmented-item', { hasText: label }).first();
  if (!(await item.count())) { console.log(`TOOL 未找到「${label}」`); return false; }
  await item.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(450);
  const selected = (await tools.locator('.ant-segmented-item-selected .sc-sr-only').first().textContent().catch(() => '')).trim();
  return selected.includes(label);
};

/** 世界锚点（面板=panelWorldAnchor；标注=徽章对象世界位） */
const anchorOf = (kind, id, key) => page.evaluate(([k, i, ky]) => {
  const g = window.__scGizmo;
  if (k === 'panel') return g?.panelAnchor?.(i) ?? null;
  const o = g?.getNoteObject3D?.(ky);
  if (!o) return null;
  const cam = g.cam();
  const V = cam.position.constructor;
  return o.getWorldPosition(new V()).toArray();
}, [kind, id, key]);

const panelList = () => page.evaluate(() => {
  const d = window.__scGizmo?.doc?.() ?? {};
  return (d.panels ?? []).map((p) => ({
    id: p.id,
    component: p.component,
    title: p.title ?? '',
    instanceId: p.instanceId ?? null,
    res: p.binding?.resource ?? null,
  }));
});

const docNoteKeys = () => page.evaluate(() => {
  const d = window.__scGizmo?.doc?.() ?? {};
  const out = [];
  for (const it of d.instances ?? []) for (const n of it.notes ?? []) out.push(`${it.instanceId}:${n.id}`);
  return out;
});

const hyp = (a, b) => (a && b ? +Math.hypot(...a.map((v, i) => v - (b[i] ?? v))).toFixed(4) : null);

/**
 * 一轮完整验证：点选 → HUD → 抓轴拖 130px → 世界锚点变了 + 相机没动 → 撤销复原
 * @returns {object} 该轮结论（含 invalid 原因，不编数字）
 */
/** 等相机真正静止（上一轮的余波不能让下一轮背锅）*/
const settleCam = async () => {
  let prev = await snapCam();
  for (let i = 0; i < 40; i += 1) {
    await page.waitForTimeout(250);
    const c = await snapCam();
    const d = hyp(prev?.pos, c?.pos);
    if (d !== null && d < 0.001) return { stable: true, waitedMs: (i + 1) * 250 };
    prev = c;
  }
  return { stable: false, waitedMs: 10000 };
};

async function round(kind, label, pick, frameKey) {
  const res = { kind, label };
  if (!(await toolLabel('选择'))) { res.invalid = '未能切到选择工具'; return res; }
  res.camSettle = await settleCam();

  // ★ 前置条件：先把机位摆到对象真的可达（否则测的是「相机停哪儿」而不是「能不能选」）
  if (frameKey) {
    res.frame = await frameOn(kind, frameKey);
    res.settledAfterFrame = await settleCam();
    if (!res.frame?.ok) { res.invalid = `机位就位失败（${res.frame?.why}）`; return res; }
    if (res.frame.pickHit !== frameKey) {
      res.invalid = `就位后仍拾取不到该对象：visChain=${res.frame.visChain} ndc=${JSON.stringify(res.frame.ndc)} inside=${res.frame.inside} pickHit=${res.frame.pickHit} dist=${res.frame.dist}m`;
      res.diag = await selectDiag(kind, frameKey, res.frame.screen);
      return res;
    }
  }

  // ★ 采样窗从「点击之前」开始：相机跑偏到底是发生在选中那一下、抓轴过程，
  //   还是真拖拽期间 —— 只有全程分窗才回答得了（上一版只给了一个总 camDrift=26.3）。
  await resetStat();
  await mark('begin');

  const hit = await pick();
  res.selectVia = hit.via;
  if (!hit.ok) { res.invalid = hit.why; if (hit.diag) res.diag = hit.diag; return res; }
  await mark('selected');

  const st = await attachState();
  res.attached = kind === 'panel' ? st.panel : st.note;
  if (!res.attached) {
    res.invalid = 'Gizmo 未挂上（选中后手柄缺席）';
    res.diag = await selectDiag(kind, kind === 'panel' ? hit.id : hit.key, hit.pt ?? null);
    return res;
  }
  await mark('attached');

  res.hud = await hudText();
  await mark('hud');

  const idOrKey = kind === 'panel' ? hit.id : hit.key;
  const a0 = await anchorOf(kind, idOrKey, idOrKey);
  const c0 = await snapCam();
  res.anchor0 = a0 && a0.map((v) => +v.toFixed(3));
  await mark('anchor0');

  const p = await plan(kind);
  res.gizmoWorld = p?.world?.map((v) => +v.toFixed(3));
  await mark('plan');
  const grab = await findGrab(p, kind);
  if (!grab) {
    res.invalid = '抓不住任何轴手柄（手柄可能被贴片自身/底模遮挡）';
    res.diag = await selectDiag(kind, idOrKey, p?.origin ?? null);
    return res;
  }
  res.axis = grab.axis;
  await mark('grab');

  const d = grab.dirs[grab.axis];
  await page.mouse.move(grab.sx, grab.sy);
  await page.mouse.down();
  await mark('down');
  if (!(await axisOf(kind))) {
    await page.mouse.up();
    res.invalid = '按下即丢轴（拖的其实是相机）';
    return res;
  }
  for (let i = 1; i <= 12; i += 1) {
    await page.mouse.move(grab.sx + (d.ux * 130 * i) / 12, grab.sy + (d.uy * 130 * i) / 12);
    await page.waitForTimeout(28);
  }
  await page.mouse.up();
  await mark('up');
  await page.waitForTimeout(1400);
  await mark('settle');
  res.perf = await readStat();

  const a1 = await anchorOf(kind, idOrKey, idOrKey);
  const c1 = await snapCam();
  res.anchor1 = a1 && a1.map((v) => +v.toFixed(3));
  res.movedWorldUnits = hyp(a0, a1);
  res.camDrift = hyp(c0?.pos, c1?.pos);
  res.targetDrift = hyp(c0?.tgt, c1?.tgt);

  // 复原：撤销到世界锚点回到起点（最多 3 次），不给用户留手尾
  let restored = false;
  for (let i = 0; i < 3 && !restored; i += 1) {
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(800);
    const a = await anchorOf(kind, idOrKey, idOrKey);
    restored = hyp(a, a0) !== null && hyp(a, a0) < 0.02;
  }
  res.restoredAnchor = restored;
  res.restoreDrift = hyp(await anchorOf(kind, idOrKey, idOrKey), a0);
  return res;
}

// ── 面板类：海报 / 展签 / 看板 ────────────────────────────────────────────────
const panels = await panelList();
console.log('PANELS', JSON.stringify(panels));
const byId = (c) => panels.find((p) => p.component === c) ?? null;

for (const comp of TYPES) {
  const panel = byId(comp);
  if (!panel) { console.log('ROUND', JSON.stringify({ kind: 'panel', label: comp, invalid: '场景内无该类型面板（不编数字）' })); continue; }
  const r = await round('panel', `${comp}(${panel.title || panel.id.slice(0, 6)})`, async () => {
    // ① 画布点击贴片中心（用户真实路径：Raycaster 拾取）
    const pt = await page.evaluate(([id]) => {
      const g = window.__scGizmo;
      const obj = g?.getPanelObject?.(id);
      const cam = g?.cam?.();
      if (!obj || !cam) return null;
      const V = cam.position.constructor;
      const p = obj.getWorldPosition(new V()).project(cam);
      const r = document.querySelector('canvas').getBoundingClientRect();
      if (p.z < -1 || p.z > 1) return null;
      return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
    }, [panel.id]);
    if (pt) {
      await page.mouse.click(pt.x, pt.y);
      await page.waitForTimeout(700);
      if ((await attachState()).panel) return { ok: true, via: 'canvas-click', id: panel.id, pt };
    }
    // ② 退路：左栏对象列表点选（只选中，不飞相机）——仍算选中路径可用，但记下 via
    const row = page.locator('.sc-objitem__main', { hasText: panel.title || '' }).first();
    const hasRow = await row.count();
    if (hasRow) {
      await row.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(700);
      if ((await attachState()).panel) return { ok: true, via: 'list-click', id: panel.id, pt };
    }
    // ③ 两条路都没挂上手柄 → 打现场解剖（不靠猜：拾取/可见性/DOM 遮挡/选中态/手柄存在性一次看全）
    return {
      ok: false,
      why: `画布点选未挂柄(click=${pt ? '已点' : '无投影点'}) + 列表点选未挂柄(row=${hasRow ? '有' : '无'})`,
      diag: await selectDiag('panel', panel.id, pt),
    };
  }, panel.id);
  console.log('ROUND', JSON.stringify(r));
}

// ── 子标注（展签徽章）：本场景 notes=0 时先落一枚再验，最后撤销干净 ─────────────
const notesBefore = await docNoteKeys();
console.log('NOTES-BEFORE', JSON.stringify(notesBefore));
let noteRes = { kind: 'note', label: '展签徽章' };
if (notesBefore.length === 0) {
  const made = await (async () => {
    if (!(await toolLabel('落子标注'))) { return { ok: false, why: '切不到落子标注工具' }; }
    // 落点必须打在真实商品上：__scGizmo.getObject3D 需要一个已选实例——用列表选第一个商品
    const inst = await page.evaluate(() => {
      const d = window.__scGizmo?.doc?.();
      return (d?.instances ?? [])[0]?.instanceId ?? null;
    });
    if (!inst) return { ok: false, why: '场景内无商品实例' };
    const pt = await page.evaluate(([id]) => {
      const g = window.__scGizmo;
      const obj = g?.getObject3D?.(id);
      const cam = g.cam();
      if (!obj || !cam) return null;
      const V = cam.position.constructor;
      const p = obj.getWorldPosition(new V()).project(cam);
      const r = document.querySelector('canvas').getBoundingClientRect();
      if (Math.abs(p.x) > 0.8 || Math.abs(p.y) > 0.8 || p.z < -1 || p.z > 1) return null;
      return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
    }, [inst]);
    if (!pt) return { ok: false, why: `商品 ${inst} 不在画面安全区内，落点会失败` };
    await page.mouse.click(pt.x, pt.y);
    await page.waitForTimeout(1100);
    const now = await docNoteKeys();
    const created = now.filter((k) => !notesBefore.includes(k));
    return created.length ? { ok: true, key: created[0], n0: notesBefore.length, n1: now.length }
      : { ok: false, why: `点击后文档里没有新增标注（notes 仍 ${now.length}）` };
  })();
  noteRes.created = made;
  if (made.ok) {
    const r = await round('note', '展签徽章(新建)', async () => {
      // 徽章点选：先按 note 对象世界位投影点击
      const pt = await page.evaluate(([key]) => {
        const g = window.__scGizmo;
        const obj = g?.getNoteObject3D?.(key);
        const cam = g.cam();
        if (!obj || !cam) return null;
        const V = cam.position.constructor;
        const p = obj.getWorldPosition(new V()).project(cam);
        const r = document.querySelector('canvas').getBoundingClientRect();
        return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
      }, [made.key]);
      if (!pt) return { ok: false, why: '标注对象取不到（getNoteObject3D null）' };
      await page.mouse.click(pt.x, pt.y);
      await page.waitForTimeout(800);
      if ((await attachState()).note) return { ok: true, via: 'canvas-click', key: made.key, pt };
      return { ok: false, why: '点徽章未进入标注拖拽态（noteTc 未挂）', diag: await selectDiag('note', made.key, pt) };
    }, made.key);
    console.log('ROUND', JSON.stringify(r));
    // 撤销掉这枚新建的标注，现场回到 notesBefore
    for (let i = 0; i < 4; i += 1) {
      if ((await docNoteKeys()).length === notesBefore.length) break;
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(700);
    }
  } else {
    noteRes.invalid = made.why;
    console.log('ROUND', JSON.stringify(noteRes));
  }
} else {
  const noteKey = notesBefore[0];
  const r = await round('note', `展签徽章(${noteKey})`, async () => {
    const key = noteKey;
    const pt = await page.evaluate(([k]) => {
      const g = window.__scGizmo;
      const obj = g?.getNoteObject3D?.(k);
      const cam = g.cam();
      if (!obj || !cam) return null;
      const V = cam.position.constructor;
      const p = obj.getWorldPosition(new V()).project(cam);
      const r = document.querySelector('canvas').getBoundingClientRect();
      return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
    }, [key]);
    if (!pt) return { ok: false, why: '标注对象取不到' };
    await page.mouse.click(pt.x, pt.y);
    await page.waitForTimeout(800);
    if ((await attachState()).note) return { ok: true, via: 'canvas-click', key, pt };
    return { ok: false, why: '点徽章未进入标注拖拽态', diag: await selectDiag('note', key, pt) };
  }, noteKey);
  console.log('ROUND', JSON.stringify(r));
}

// ── 现场收尾：相机还原 + 面板/标注数量回到起点 ───────────────────────────────
console.log('PANELS-AFTER', JSON.stringify(await panelList()));
console.log('NOTES-AFTER', JSON.stringify(await docNoteKeys()));
if (cam0) {
  await page.evaluate((c) => {
    const oc = window.__editorControls;
    if (!oc) return;
    oc.object.position.fromArray(c.pos);
    oc.target.fromArray(c.tgt);
    oc.update();
  }, cam0);
  await page.waitForTimeout(500);
  const ce = await snapCam();
  console.log('CAM-RESTORE', JSON.stringify({ drift: hyp(cam0.pos, ce?.pos) }));
}

await browser.close();
