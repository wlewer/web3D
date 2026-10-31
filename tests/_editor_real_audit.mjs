/**
 * 编辑器真机整机审计（2026-10-29，通道：真实 Chrome）
 *
 * 要回答的是用户那句「底模 / 商品模型之间切换操作是否达到顶尖水准」——
 * 「顶尖」在这里是可量化的四件事：
 *   ① 状态生效延迟（点击 → selectedId 变）
 *   ② 手柄挂载延迟（点击 → 某把 Gizmo 的 object 真的挂上）
 *   ③ 右栏换内容延迟（点击 → 面板文本签名变）
 *   ④ 切换窗口内不掉帧（真 vsync 下的帧间隔分布 + LoAF 长帧归因）
 * headless 已被证明看不见 ④（同动作 LoAF 0 条 vs 真机 12 条），故整机审计一律走真窗口。
 *
 * v2 修的两处「自己的尺子」缺陷（v1 数据因此部分作废）：
 *   · headed 窗口没给尺寸 ⇒ Chrome 从持久化 profile 恢复成 ~1038px 小窗，左右栏被折叠成 24px，
 *     右栏延迟（panelMs）全程测不到 ⇒ 现在通道强制 --window-size。
 *   · Gizmo 拖的是物体投影中心而不是轴向手柄 ⇒ tc.axis 从未命中 ⇒ docChanged 恒 false，
 *     撤销自证等于没测 ⇒ 现在按投影找手柄，并校验按下瞬间 axis 真的命中。
 * v3 加的对照：
 *   · 空闲对照（3s 不碰任何东西）——先证明「没人动时相机不漂」，才能把切换时的相机位移
 *     归因给点击本身而不是在途加载动画。注意左栏点击**本来就带镜头定位**（SceneCanvas 4296），
 *     所以另开一条「画布点选」路径，那条必须零漂移。
 *   · 环绕拖拽排序 A/B：__scForceSortMs 默认(240) vs 手势期完全不排序(600_000) vs 120，
 *     量化「10Hz 里有多少是 Spark 排序/深度回读压掉的」。
 *
 * 用法：
 *   PROBE_HEADED=1 node tests/_editor_real_audit.mjs
 * 产出：tests/out/editor-real-audit/report.json + record.md + 分步截图
 *
 * ★ 现场纪律：所有会改场景的动作（Gizmo 位移）测完立刻 undo 并逐位比对 doc 指纹；
 *   相机位姿每段前后各记一次，非零漂移即上报。
 */
import fs from 'node:fs';
import { openProbePage, gotoComposerAndAwaitSplat, installFidelityCollector, readFidelityCard } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/editor-real-audit';
fs.mkdirSync(OUT, { recursive: true });

const { kind, page, logs, close } = await openProbePage({});
console.log('CHANNEL =', kind);

await gotoComposerAndAwaitSplat({ page, logs, url: URL });
if (!(await page.evaluate(() => !!window.__editorSpark && !!window.__scGizmo))) {
  await close();
  throw new Error('编辑器探针面未就绪（__editorSpark/__scGizmo），本轮数据无效');
}
await page.waitForTimeout(6000);
await installFidelityCollector(page);

// 打开应用内的逐帧渲染归因计数器（Base3DViewer.tsx:2219 读的就是这个对象）
await page.evaluate(() => {
  window.__scRenderStat = window.__scRenderStat || { reasons: {}, total: 0, skipped: 0, locked: 0 };
  // ★ v3 修指纹：v1/v2 用 i.position / p.position，而实例变换实际存在 i.transform.*
  //   ⇒ 指纹对真实位移完全失明：拖了 3.29 个单位仍报 docChanged:false、undoRestored 恒真。
  //   现场自证必须"看得见改动"，所以直接对整份 doc 取指纹（撤销是否真还原、
  //   探针有没有把用户场景改脏，只有这个口径算数）。
  window.__docFp = () => JSON.stringify(window.__scGizmo.doc());
  window.__sig = () => {
    const g = window.__scGizmo;
    const right = document.querySelector('.sc-col--right');
    return {
      sel: [g?.selectedId ?? null, g?.selectedPanelId ?? null, g?.selectedNoteKey ?? null].join('|'),
      giz: [!!g?.tc?.object, !!g?.panelTc?.object, !!g?.noteTc?.object].join('|'),
      panel: right ? (right.innerText || '').replace(/\s+/g, ' ').slice(0, 300) : '',
      cam: (() => { const c = window.__editorCam; return [c.position.x, c.position.y, c.position.z]; })(),
    };
  };
  /** 点击 → 逐 rAF 追三个签名何时变化、何时稳定，并记这段时间的帧间隔与渲染归因 */
  window.__probeClick = (sel, budgetMs = 3000) => new Promise((resolve) => {
    const el = document.querySelector(sel);
    if (!el) return resolve({ ok: false, why: 'no-element', sel });
    const s0 = window.__sig();
    const st0 = JSON.parse(JSON.stringify(window.__scRenderStat || { reasons: {} }));
    const t0 = performance.now();
    let last = t0;
    const out = { ok: true, sel, selMs: null, gizMs: null, panelMs: null, settleMs: null, frames: 0, maxGap: 0, gaps: [] };
    let prev = s0;
    let stableSince = null;
    el.click();
    const finish = () => {
      const st = window.__scRenderStat || { reasons: {} };
      out.render = {
        total: (st.total || 0) - (st0.total || 0),
        skipped: (st.skipped || 0) - (st0.skipped || 0),
        locked: (st.locked || 0) - (st0.locked || 0),
        // paints / maxPaintGap = 「真的把像素送上屏幕」的节奏，比 rAF 间隔更贴近用户看到的
        paints: (st.paints || 0) - (st0.paints || 0),
        maxPaintGap: st.maxPaintGap ?? null,
      };
      out.camDrift = +Math.hypot(...out._cam1.map((v, i) => v - s0.cam[i])).toFixed(5);
      out.camTweenMs = out._tweenMs ?? null;
      delete out._cam1; delete out._tweenMs;
      const s1 = window.__sig();
      out.selFrom = s0.sel; out.selTo = s1.sel;
      out.gizTo = s1.giz;
      resolve(out);
    };
    const tick = () => {
      const now = performance.now();
      const dt = now - last; last = now;
      out.frames += 1; out.maxGap = Math.max(out.maxGap, +dt.toFixed(1));
      if (out.gaps.length < 240) out.gaps.push(+dt.toFixed(1));
      const s1 = window.__sig();
      if (out.selMs === null && s1.sel !== prev.sel) out.selMs = +(now - t0).toFixed(1);
      if (out.gizMs === null && s1.giz !== prev.giz) out.gizMs = +(now - t0).toFixed(1);
      if (out.panelMs === null && s1.panel !== prev.panel) out.panelMs = +(now - t0).toFixed(1);
      // 相机是否还在被动画推进（连续两帧位姿差 > 1e-4 视为在途 tween）
      if (Math.hypot(...s1.cam.map((v, i) => v - prev.cam[i])) > 1e-4) out._tweenMs = +(now - t0).toFixed(1);
      const same = s1.sel === prev.sel && s1.giz === prev.giz && s1.panel === prev.panel;
      stableSince = same ? (stableSince ?? now) : null;
      prev = s1;
      out._cam1 = s1.cam;
      if (stableSince && now - stableSince > 150) { out.settleMs = +(now - t0).toFixed(1); return finish(); }
      if (now - t0 > budgetMs) { out.timedOut = true; return finish(); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  /** ★ 跟手度追踪：逐 rAF 记 (指针屏幕位置, 被拖对象投影屏幕位置)。
   *    「指针在动、对象的世界坐标一动不动」= 数据层没跟手；与 GL 层 maxBlankMs（像素层冻结）
   *    是分开的两件事，必须分别量——只看一个会把另一种问题当成同一个。 */
  window.__followStart = () => {
    const rows = [];
    let lastPtr = null;
    const onPtr = (e) => { lastPtr = [Math.round(e.clientX), Math.round(e.clientY)]; };
    document.addEventListener('pointermove', onPtr, true);
    const stop = () => {
      stop.running = false;
      document.removeEventListener('pointermove', onPtr, true);
      let stillFrom = 0; let bestMs = 0; let bestFrom = 0; let bestTo = 0;
      for (let i = 1; i < rows.length; i += 1) {
        const sameObj = rows[i][3] === rows[i - 1][3] && rows[i][4] === rows[i - 1][4] && rows[i][3] !== null;
        const ptrMoved = rows[i][1] !== rows[i - 1][1] || rows[i][2] !== rows[i - 1][2];
        if (sameObj && ptrMoved) {
          if (!stillFrom) stillFrom = rows[i - 1][0];
          const ms = rows[i][0] - stillFrom;
          if (ms > bestMs) { bestMs = +ms.toFixed(1); bestFrom = stillFrom; bestTo = rows[i][0]; }
        } else stillFrom = 0;
      }
      return {
        frames: rows.length,
        objStillWhilePointerMovesMs: bestMs,
        stillWindow: bestMs > 0 ? [bestFrom, bestTo] : null,
        sample: rows.slice(-30),
      };
    };
    stop.running = true;
    window.__followStop = () => stop();
    const tick = () => {
      if (!stop.running) return;
      const g = window.__scGizmo; const cam = window.__editorCam; const o = g?.tc?.object;
      let obj = [null, null];
      if (o && cam) {
        const V = cam.position.constructor;
        const p = o.getWorldPosition(new V()).project(cam);
        const r = document.querySelector('canvas').getBoundingClientRect();
        obj = [Math.round(r.left + ((p.x + 1) / 2) * r.width), Math.round(r.top + ((1 - p.y) / 2) * r.height)];
      }
      rows.push([Math.round(performance.now()), lastPtr ? lastPtr[0] : null, lastPtr ? lastPtr[1] : null, obj[0], obj[1]]);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  };
});

const card = await readFidelityCard(page);
console.log('CARD  ', JSON.stringify(card));
const report = {
  channel: kind, card, ui: null, idle: null, switchMatrix: [], canvasClick: null,
  roundTrip: null, orbitAb: null, tools: [], gizmoDrag: null, fly: null, restore: null,
};
const shot = async (n) => { try { await page.screenshot({ path: `${OUT}/${n}.png` }); } catch { /* 截图不参与判据 */ } };
const camOf = () => page.evaluate(() => { const c = window.__editorCam; return [c.position.x, c.position.y, c.position.z]; });
const poseOf = () => page.evaluate(() => {
  const c = window.__editorCam; const o = window.__editorControls;
  return { pos: [c.position.x, c.position.y, c.position.z], target: o ? [o.target.x, o.target.y, o.target.z] : null };
});
const az = (p) => (180 / Math.PI) * Math.atan2(p.pos[0] - p.target[0], p.pos[2] - p.target[2]);
const sgn = (d) => { const m = ((d % 360) + 360) % 360; return m > 180 ? m - 360 : m; };

// ── 界面地图（只读）────────────────────────────────────────────────────────────
report.ui = await page.evaluate(() => {
  const t = (s) => [...document.querySelectorAll(s)].map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24));
  return {
    tools: t('.sc-toolbar__tools .ant-segmented-item-label'),
    roomCards: document.querySelectorAll('.sc-roomcard__main').length,
    instances: t('.sc-institem__main').slice(0, 8),
    objects: t('.sc-objitem__main').slice(0, 8),
    notes: document.querySelectorAll('.sc-note-item').length,
    rightTabs: t('.sc-col--right .ant-tabs-tab'),
    leftWidth: document.querySelector('.sc-col--left')?.getBoundingClientRect().width ?? null,
    rightWidth: document.querySelector('.sc-col--right')?.getBoundingClientRect().width ?? null,
    canvasCss: (() => { const c = document.querySelector('canvas').getBoundingClientRect(); return [Math.round(c.width), Math.round(c.height)]; })(),
    docCounts: (() => { const d = window.__scGizmo.doc(); return { instances: d.instances.length, panels: (d.panels || []).length, notes: (d.notes || []).length, cameras: (d.cameras || []).length }; })(),
  };
});
console.log('UI    ', JSON.stringify(report.ui));
await shot('00-initial');

// ── 空闲对照：3s 完全不碰，相机必须零漂移、帧节奏是基线 ─────────────────────────
{
  const p0 = await poseOf();
  await page.evaluate(() => { window.__fid.loaf = []; window.__fidRafStart(); });
  await page.waitForTimeout(3000);
  const rafIdle = await page.evaluate(() => window.__fidRafStop());
  const p1 = await poseOf();
  report.idle = {
    camDrift: +Math.hypot(...p1.pos.map((v, i) => v - p0.pos[i])).toFixed(5),
    targetDrift: p0.target && p1.target ? +Math.hypot(...p1.target.map((v, i) => v - p0.target[i])).toFixed(5) : null,
    hz: rafIdle.hz, median: rafIdle.median, p95: rafIdle.p95, max: rafIdle.max,
    presentedHz: rafIdle.presentedHz, maxBlankMs: rafIdle.maxBlankMs,
    loaf: await page.evaluate(() => window.__fid.loaf.length),
  };
  console.log('IDLE  ', JSON.stringify(report.idle));
}

// ── 底模 ↔ 商品 切换延迟矩阵（左栏点击；此路径带镜头定位，属设计行为）────────────
const nInst = await page.evaluate(() => document.querySelectorAll('.sc-institem__main').length);
const clickTargets = [];
for (let i = 0; i < Math.min(3, nInst); i += 1) clickTargets.push({ name: `inst#${i}`, pick: ['inst', i] });
clickTargets.push({ name: 'room(底模)', pick: ['room', 0] });

await page.evaluate(() => { window.__scRenderStat.reasons = {}; });
for (const t of clickTargets) {
  await page.evaluate(() => { window.__fid.loaf = []; window.__fidRafStart(); });
  const r = await page.evaluate(([kind2, idx]) => {
    const list = kind2 === 'room'
      ? document.querySelectorAll('.sc-roomcard__main')
      : document.querySelectorAll('.sc-institem__main');
    const el = list[idx];
    if (!el) return { ok: false, why: 'no-element' };
    const id = 'probe-' + Math.random().toString(36).slice(2);
    el.setAttribute('data-probe', id);
    return window.__probeClick(`[data-probe="${id}"]`);
  }, [t.pick[0], t.pick[1]]);
  r.raf = await page.evaluate(() => window.__fidRafStop());
  r.loaf = await page.evaluate(() => window.__fid.loaf.slice(0, 6));
  report.switchMatrix.push({ name: t.name, ...r });
  console.log('SWITCH', t.name.padEnd(12), JSON.stringify({
    selMs: r.selMs, gizMs: r.gizMs, panelMs: r.panelMs, settleMs: r.settleMs,
    camTweenMs: r.camTweenMs, camDrift: r.camDrift,
    frames: r.raf?.n, hz: r.raf?.hz, med: r.raf?.median, p95: r.raf?.p95,
    presentedHz: r.raf?.presentedHz, maxBlankMs: r.raf?.maxBlankMs, loafN: r.loaf.length, selTo: r.selTo,
  }));
}
await shot('01-after-switches');

// ── 画布点选（这条路径相机**不该**动）：先选实例拿到物体，投影后再清空、真点它 ─────
{
  const pt = await page.evaluate(async () => {
    const el = document.querySelectorAll('.sc-institem__main')[0];
    if (!el) return null;
    el.click();                                     // 让实例成为选中项，便于定位它的 3D 物体
    await new Promise((r) => setTimeout(r, 900));
    const g = window.__scGizmo; const cam = window.__editorCam;
    const id = g.selectedId;
    const obj = id ? g.getObject3D(id) : null;
    if (!obj) return { whyNoObj: `getObject3D(${id}) 返回 null` };
    const V = cam.position.constructor;
    const p = obj.getWorldPosition(new V()).project(cam);
    const r = document.querySelector('canvas').getBoundingClientRect();
    return {
      x: r.left + ((p.x + 1) / 2) * r.width,
      y: r.top + ((1 - p.y) / 2) * r.height,
      id, objName: obj.name || obj.uuid.slice(0, 8),
    };
  });
  let res = { skipped: !pt, why: pt ? null : '拿不到实例的 3D 物体，无法投影定位' };
  if (pt && pt.whyNoObj) res = { skipped: true, why: pt.whyNoObj };
  if (pt && !pt.whyNoObj) {
    // Esc = select(null)（SceneCanvas.tsx:3079 快捷键）；用可信按键而非不存在的 dev select()
    await page.locator('canvas').first().click({ position: { x: 4, y: 4 } }).catch(() => {});
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    // ★ 投影用的是「物体原点」，而商品原点常在底面（蝴蝶盒 1.8×1.6×0.4 ⇒ 可见体在原点上方）。
    //   直接点原点会打到背景 ⇒ 上一版把「点不中」当成缺陷，其实是探针选点错。
    //   现沿竖轴扫一段，用应用自己的 pickInstanceAt 找它认得的屏幕点；扫不到才算缺陷。
    const sweep = await page.evaluate(([x, y, id]) => {
      const hits = [];
      for (let dy = -160; dy <= 160; dy += 20) {
        const pick = window.__scGizmo.pickInstanceAt ? window.__scGizmo.pickInstanceAt(x, y + dy) : null;
        hits.push([dy, pick]);
        if (pick === id) return { found: { x, y: y + dy, dy }, hits };
      }
      return { found: null, hits };
    }, [pt.x, pt.y, pt.id]);
    const clickPt = sweep.found ? [sweep.found.x, sweep.found.y] : [pt.x, pt.y];
    res.pickSweep = { hitAtDyPx: sweep.found?.dy ?? null, nonNullHits: sweep.hits.filter((h) => h[1] !== null).length };
    const before = await page.evaluate(() => ({ sel: window.__sig().sel, cam: window.__editorCam.position.toArray() }));
    await page.evaluate(() => { window.__fid.loaf = []; window.__fidRafStart(); });
    await page.mouse.click(clickPt[0], clickPt[1]);
    await page.waitForTimeout(1200);
    const after = await page.evaluate(() => ({ sel: window.__sig().sel, giz: window.__sig().giz, cam: window.__editorCam.position.toArray() }));
    const raf = await page.evaluate(() => window.__fidRafStop());
    res = {
      ...res,
      ok: true, clickedAtCanvas: [+clickPt[0].toFixed(1), +clickPt[1].toFixed(1)],
      appPickAgreesAtPoint: !!sweep.found,
      selBefore: before.sel, selTo: after.sel, gizTo: after.giz,
      selectionChanged: after.sel !== before.sel,
      camDrift: +Math.hypot(...after.cam.map((v, i) => v - before.cam[i])).toFixed(4),
      hz: raf.hz, median: raf.median, p95: raf.p95,
      presentedHz: raf.presentedHz, maxBlankMs: raf.maxBlankMs,
    };
  }
  report.canvasClick = res;
  console.log('CANV  ', JSON.stringify(res));
}

// ── 往返 8 次：底模 ↔ 商品 反复切换（看是否越切越慢 / 是否残留状态）──────────────
report.roundTrip = [];
for (let k = 0; k < 8; k += 1) {
  const one = async (selExpr, arg) => {
    const r = await page.evaluate(([s, a]) => {
      const list = s === 'room' ? document.querySelectorAll('.sc-roomcard__main') : document.querySelectorAll('.sc-institem__main');
      const el = list[a]; if (!el) return null;
      const id = 'p' + Math.random().toString(36).slice(2);
      el.setAttribute('data-probe', id);
      return window.__probeClick(`[data-probe="${id}"]`, 2200);
    }, [selExpr, arg]);
    return r ? { selMs: r.selMs, gizMs: r.gizMs, panelMs: r.panelMs, settleMs: r.settleMs, maxGap: r.maxGap } : null;
  };
  const a = await one('inst', 0);
  const b = await one('room', 0);
  report.roundTrip.push({ k, inst: a, room: b });
}
console.log('RT8   ', JSON.stringify(report.roundTrip.map((r) => [r.inst?.selMs, r.inst?.gizMs, r.room?.selMs, r.room?.gizMs])));

// ── 环绕拖拽 排序 A/B（真机帧率 + LoAF + 渲染归因）─────────────────────────────
const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
const dragStroke = async (label, forceSortMs) => {
  await page.evaluate(([v]) => {
    window.__scForceSortMs = v;                    // DEV 覆盖：Base3DViewer.tsx:2152
    window.__fid.loaf = [];
    const rs = window.__scRenderStat;
    if (rs) {
      rs.total = 0; rs.skipped = 0; rs.locked = 0; rs.reasons = {};
      rs.paints = 0; rs.maxPaintGap = 0; rs.paintGaps = []; rs.sortMs = 0;
    }
    window.__fidRafStart();
  }, [forceSortMs === null ? undefined : forceSortMs]);
  const p0 = await poseOf();
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= 30; i += 1) await page.mouse.move(cx + i * 7, cy, { steps: 1 });
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(700);
  const raf = await page.evaluate(() => window.__fidRafStop());
  const p1 = await poseOf();
  const st = await page.evaluate(() => {
    const s = window.__scRenderStat;
    const g = (s.paintGaps || []).slice(1).sort((a, b) => a - b);
    return {
      total: s.total, skipped: s.skipped, locked: s.locked, reasons: s.reasons,
      sortInterval: window.__editorSpark?.minSortIntervalMs ?? null,
      paints: s.paints ?? 0, maxPaintGap: s.maxPaintGap ?? null,
      paintMedian: g[Math.floor(g.length / 2)] ?? null,
      paintP95: g[Math.floor(g.length * 0.95)] ?? null,
      lastSortMs: s.sortMs ?? null,
    };
  });
  const row = {
    label, forceSortMs, deg: +sgn(az(p1) - az(p0)).toFixed(2),
    hz: raf.hz, median: raf.median, p95: raf.p95, max: raf.max, over50: raf.over50, over100: raf.over100,
    presentedHz: raf.presentedHz, maxBlankMs: raf.maxBlankMs, maxBlankAtMs: raf.maxBlankAtMs, zeroDrawFrames: raf.zeroDrawFrames,
    pointermove: raf.pointermove, loaf: await page.evaluate(() => window.__fid.loaf.slice(0, 8)), render: st,
  };
  console.log('ORBIT ', JSON.stringify({ label, deg: row.deg, hz: row.hz, med: row.median, p95: row.p95, presHz: row.presentedHz, blankMs: row.maxBlankMs, paints: st.paints, paintMed: st.paintMedian, reasons: row.render.reasons }));
  return row;
};
report.orbitAb = {
  A_default240: await dragStroke('A 默认(手势期 240ms)', null),
  B_frozen: await dragStroke('B 手势期完全不排序', 600000),
  C_agile120: await dragStroke('C 手势期 120ms', 120),
};
await page.evaluate(() => { delete window.__scForceSortMs; });
await shot('02-orbit');

// ── 顶部工具逐个切换（含工具条带高度是否抖动 ⇒ 画布会不会被顶跳）─────────────────
report.tools = [];
const toolN = await page.evaluate(() => document.querySelectorAll('.sc-toolbar__tools .ant-segmented-item').length);
for (let i = 0; i < toolN; i += 1) {
  const r = await page.evaluate(([idx]) => {
    window.__fid.loaf = [];
    const el = document.querySelectorAll('.sc-toolbar__tools .ant-segmented-item')[idx];
    const label = (el.textContent || '').trim();
    const canvasTop0 = document.querySelector('canvas').getBoundingClientRect().top;
    const band0 = document.querySelector('.sc-toolbar')?.getBoundingClientRect().height ?? null;
    const t0 = performance.now();
    el.click();
    return new Promise((res) => {
      const tick = () => {
        const opt = document.querySelector('.sc-toolbar__options');
        if (opt && performance.now() - t0 > 400) {
          const canvasTop1 = document.querySelector('canvas').getBoundingClientRect().top;
          return res({
            label, optH: Math.round(opt.getBoundingClientRect().height),
            bandH: Math.round(document.querySelector('.sc-toolbar')?.getBoundingClientRect().height ?? 0),
            canvasJumpPx: +(canvasTop1 - canvasTop0).toFixed(1),
            settleMs: +(performance.now() - t0).toFixed(0), loaf: window.__fid.loaf.length,
          });
        }
        if (performance.now() - t0 > 1500) return res({ label, optH: null, canvasJumpPx: null, settleMs: +(performance.now() - t0).toFixed(0), loaf: window.__fid.loaf.length, timedOut: true });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }, [i]);
  report.tools.push(r);
  console.log('TOOL  ', JSON.stringify(r));
}
await page.evaluate(() => document.querySelectorAll('.sc-toolbar__tools .ant-segmented-item')[0].click());
await page.waitForTimeout(500);

// ── Gizmo 位移：先按投影找到轴向手柄，按住即校验 axis 真的命中 ───────────────────
const fp0 = await page.evaluate(() => window.__docFp());
const canUndo0 = await page.evaluate(() => window.__scGizmo.hist());
const grabPlan = await page.evaluate(async () => {
  const el = document.querySelectorAll('.sc-institem__main')[0];
  if (!el) return { ok: false, why: 'no-instance' };
  el.click();
  await new Promise((r) => setTimeout(r, 900));
  const g = window.__scGizmo, cam = window.__editorCam;
  const tc = g?.tc;
  if (!tc?.object) return { ok: false, why: '实例 Gizmo 未挂载' };
  const V = cam.position.constructor;
  const rect = document.querySelector('canvas').getBoundingClientRect();
  const project = (v) => {
    const p = v.clone().project(cam);
    return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
  };
  const wp = tc.object.getWorldPosition(new V());
  const origin = project(wp);
  const dirs = {};
  for (const [name, e] of [['X', [1, 0, 0]], ['Y', [0, 1, 0]], ['Z', [0, 0, 1]]]) {
    const b = project(wp.clone().add(new V(e[0] * 0.5, e[1] * 0.5, e[2] * 0.5)));
    const d = Math.hypot(b.x - origin.x, b.y - origin.y) || 1;
    dirs[name] = { ux: (b.x - origin.x) / d, uy: (b.y - origin.y) / d };
  }
  return { ok: true, origin, dirs, attached: tc.object.name || tc.object.uuid.slice(0, 8), selectedId: g.selectedId ?? null };
});
let gizmoDrag = { skipped: !grabPlan.ok, why: grabPlan.why ?? null };
if (grabPlan.ok) {
  const axisOfTc = () => page.evaluate(() => window.__scGizmo?.tc?.axis ?? null);
  let grab = null;
  for (const axis of ['X', 'Y', 'Z']) {
    for (const off of [56, 40, 72, 24, 90]) {
      const d = grabPlan.dirs[axis];
      const sx = grabPlan.origin.x + d.ux * off;
      const sy = grabPlan.origin.y + d.uy * off;
      await page.mouse.move(sx, sy);
      await page.waitForTimeout(110);
      if (await axisOfTc()) { grab = { axis, sx, sy }; break; }
    }
    if (grab) break;
  }
  if (!grab) {
    gizmoDrag = { skipped: true, why: '三根轴向手柄 hover 都没命中（可能实例不可移动 / 相机视角使手柄重合）' };
  } else {
    const posOfSel = () => page.evaluate(() => {
      const o = window.__scGizmo?.tc?.object; if (!o) return null;
      const V = o.position.constructor; return [o.position.x, o.position.y, o.position.z].map((v) => +Number(v).toFixed(4));
    });
    const before = await posOfSel();
    await page.evaluate(() => {
      window.__fid.loaf = [];
      const rs = window.__scRenderStat;
      if (rs) {
        rs.total = 0; rs.skipped = 0; rs.locked = 0; rs.reasons = {};
        rs.paints = 0; rs.maxPaintGap = 0; rs.paintGaps = [];
      }
      window.__fidRafStart();
      window.__followStart();
    });
    await page.mouse.move(grab.sx, grab.sy);
    await page.mouse.down({ button: 'left' });
    const axisDown = await axisOfTc();
    const d = grabPlan.dirs[grab.axis];
    for (let i = 1; i <= 24; i += 1) {
      await page.mouse.move(grab.sx + d.ux * i * 5, grab.sy + d.uy * i * 5, { steps: 1 });
    }
    const camDuring = await camOf();
    const mid = await posOfSel();
    await page.mouse.up({ button: 'left' });
    await page.waitForTimeout(900);
    const raf = await page.evaluate(() => window.__fidRafStop());
    const follow = await page.evaluate(() => window.__followStop ? window.__followStop() : null);
    const after = await posOfSel();
    const fp1 = await page.evaluate(() => window.__docFp());
    const undone = await page.evaluate(async () => { window.__scGizmo.undo(); await new Promise((r) => setTimeout(r, 1000)); return window.__docFp(); });
    const posAfterUndo = await posOfSel();
    const movedBy = before && after ? +Math.hypot(...after.map((v, i) => v - before[i])).toFixed(4) : null;
    gizmoDrag = {
      axis: grab.axis, axisAtPointerDown: axisDown, handlePx: [Math.round(grab.sx), Math.round(grab.sy)],
      posBefore: before, posAfter: after, posAfterUndo: posAfterUndo,
      movedBy, movedDuringDrag: before && mid ? +Math.hypot(...mid.map((v, i) => v - before[i])).toFixed(4) : null,
      hz: raf.hz, median: raf.median, p95: raf.p95, max: raf.max, over50: raf.over50, pointermove: raf.pointermove,
      presentedHz: raf.presentedHz, maxBlankMs: raf.maxBlankMs, maxBlankAtMs: raf.maxBlankAtMs, zeroDrawFrames: raf.zeroDrawFrames,
      follow,
      docChanged: fp0 !== fp1, undoRestored: undone === fp0,
      camDrift: +Math.hypot(...(await camOf()).map((v, i) => v - camDuring[i])).toFixed(4),
      render: await page.evaluate(() => {
        const s = window.__scRenderStat;
        const g = (s.paintGaps || []).slice(1).sort((a, b) => a - b);
        return {
          total: s.total, skipped: s.skipped, locked: s.locked, reasons: s.reasons,
          paints: s.paints ?? 0, maxPaintGap: s.maxPaintGap ?? null,
          paintMedian: g[Math.floor(g.length / 2)] ?? null, paintP95: g[Math.floor(g.length * 0.95)] ?? null,
        };
      }),
      loaf: await page.evaluate(() => window.__fid.loaf.slice(0, 8)),
    };
    console.log('GIZMO ', JSON.stringify({
      axis: gizmoDrag.axis, movedBy: gizmoDrag.movedBy, movedDuringDrag: gizmoDrag.movedDuringDrag,
      hz: gizmoDrag.hz, med: gizmoDrag.median, p95: gizmoDrag.p95,
      presHz: gizmoDrag.presentedHz, blankMs: gizmoDrag.maxBlankMs, blankAt: gizmoDrag.maxBlankAtMs, zeroDraws: gizmoDrag.zeroDrawFrames,
      objStillWhilePtrMovesMs: gizmoDrag.follow?.objStillWhilePointerMovesMs,
      docChanged: gizmoDrag.docChanged, undoRestored: gizmoDrag.undoRestored, locked: gizmoDrag.render?.locked,
    }));
  }
}
report.gizmoDrag = gizmoDrag;
await shot('03-gizmo');

// ── 飞行模式（真机帧率；用可信键盘事件，按住 W 一整段）───────────────────────────
const flyBtn = page.getByRole('button', { name: /^飞行$/ });
if ((await flyBtn.count()) > 0) {
  await flyBtn.first().click().catch(() => {});
  await page.waitForTimeout(700);
  const f0 = await camOf();
  await page.evaluate(() => { window.__fid.loaf = []; window.__fidRafStart(); });
  await page.keyboard.down('w');
  await page.waitForTimeout(1000);
  await page.keyboard.up('w');
  await page.waitForTimeout(400);
  const raf = await page.evaluate(() => window.__fidRafStop());
  const f1 = await camOf();
  report.fly = { moved: +Math.hypot(...f1.map((v, i) => v - f0[i])).toFixed(3), hz: raf.hz, median: raf.median, p95: raf.p95, max: raf.max, over50: raf.over50, presentedHz: raf.presentedHz, maxBlankMs: raf.maxBlankMs, loaf: await page.evaluate(() => window.__fid.loaf.length) };
  console.log('FLY   ', JSON.stringify(report.fly));
  await page.getByRole('button', { name: /^环绕$/ }).first().click().catch(() => {});
  await page.waitForTimeout(600);
}

// ── 还原自证 ─────────────────────────────────────────────────────────────────
report.restore = await page.evaluate(([fp]) => ({
  docFpUnchanged: window.__docFp() === fp,
  hist: window.__scGizmo.hist(),
  canUndoBefore: null,
  selection: window.__sig().sel,
  visibility: document.visibilityState,
}), [fp0]);
report.restore.canUndoBefore = canUndo0;
console.log('RESTORE', JSON.stringify(report.restore));
await shot('04-final');

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await close();
console.log('WROTE', `${OUT}/report.json`);
