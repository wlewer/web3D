/**
 * 松手后卡顿取证 v2（2026-10-29）——「1.4 秒主线程冻住」到底是应用的问题还是量具的问题
 * ============================================================================
 * v1 的结论不可信，两处口径错：
 *   ① 相位归属把「剖析器 µs 累计」和「页面 performance.now(ms)」直接比 ⇒ 整窗被误判成 afterRelease；
 *   ② 只看 longtask 不够：v1 单轮跑完 afterRelease 里 JS 是空闲的（idle 采样占 3.0s），
 *      而 4 轮连跑的 _panel_world_drag_probe 却报 rAF 只走 2 帧/1410ms。
 *      两种可能：真有一段 GPU/驱动阻塞（Spark 的 clientWaitSync 同步回读会让主线程等 GPU，
 *      这既不记为 longtask，也不计入 JS 自耗时），或者只是探针连跑时的资源争抢。
 * 本版直接量「页面自己的 rAF 节奏」（每帧时间戳 → 松手窗内最大帧间隔），
 * 并把面板/展签两类各跑一轮、每轮独立起停剖析器，longtask 与 rAF 间隙同窗对齐。
 * 结束必须撤销复原并打印结果。
 *
 * 用法：node tests/_release_stall_probe.mjs        （两类都跑）
 *      KINDS=note node tests/_release_stall_probe.mjs
 */
import { chromium } from 'playwright';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const KINDS = (process.env.KINDS || 'panel,note').split(',').map((s) => s.trim()).filter(Boolean);
const TARGET = {
  panel: process.env.PANEL_ID || 'pnl-mvqw5qbz-001t5m',           // 看板 12
  note: process.env.NOTE_KEY || 'inst-mvqtymoa-36g:note-mvqu08ej-4yo',  // 展签徽章
};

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
  for (let i = 0; i < 30; i += 1) { await page.waitForTimeout(500); if (!page.url().includes('/admin/login')) break; }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
await page.waitForTimeout(6000);

await page.evaluate(() => {
  window.__lt = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (window.__lt.length < 200) window.__lt.push({ start: +e.startTime.toFixed(1), dur: +e.duration.toFixed(1) });
      }
    }).observe({ entryTypes: ['longtask'] });
  } catch { window.__ltErr = 'longtask 不受支持'; }
  // 页面自己的 rAF 节拍（滚动裁剪，避免环形缓冲上限伪造「卡顿」）
  const R = (window.__raf = { at: [], marks: [] });
  const tick = () => {
    requestAnimationFrame(tick);
    const n = performance.now();
    if (R.at.length > 3000) R.at.splice(0, 1500);
    R.at.push(n);
  };
  requestAnimationFrame(tick);
});
const hyp = (a, b) => (a && b ? +Math.hypot(...a.map((v, i) => v - (b[i] ?? v))).toFixed(4) : null);

const objOf = (kind, id) => page.evaluate(([w, key]) => {
  const g = window.__scGizmo;
  if (!g) return null;
  const o = w === 'panel' ? g.getPanelObject?.(key) : g.getNoteObject3D?.(key);
  const cam = g.cam?.();
  if (!o || !cam) return null;
  return o.getWorldPosition(new (cam.position.constructor)()).toArray().map((v) => +v.toFixed(4));
}, [kind, id]);

const toolLabel = async (label) => {
  const tools = page.locator('.sc-toolbar__tools');
  const item = tools.locator('.ant-segmented-item', { hasText: label }).first();
  if (!(await item.count())) return false;
  await item.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(450);
  const sel = (await tools.locator('.ant-segmented-item-selected .sc-sr-only').first().textContent().catch(() => '')).trim();
  return sel.includes(label);
};

const frameAndGrab = (kind, id) => page.evaluate(([w, key]) => {
  const g = window.__scGizmo;
  const oc = window.__editorControls;
  const cam = g?.cam?.();
  const obj = w === 'panel' ? g?.getPanelObject?.(key) : g?.getNoteObject3D?.(key);
  if (!g || !oc || !cam || !obj) return { ok: false, why: 'handles missing' };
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
  const tc = w === 'panel' ? g.panelTc : g.noteTc;
  return { ok: true, dist: +dist.toFixed(2), screen: { x: +sx.toFixed(1), y: +sy.toFixed(1) }, pickHit: hit, tcAttached: !!tc?.object };
}, [kind, id]);

async function round(kind) {
  const id = TARGET[kind];
  const res = { kind, id };
  if (!(await toolLabel('选择'))) { res.invalid = '未切到选择工具'; return res; }
  const f = await frameAndGrab(kind, id);
  res.frame = f;
  if (!f?.ok || f.pickHit !== id) { res.invalid = '目标不可达'; return res; }
  await page.mouse.click(f.screen.x, f.screen.y);
  await page.waitForTimeout(900);
  const a0 = await objOf(kind, id);
  if (!a0) { res.invalid = '对象世界位取不到'; return res; }
  // 手柄中心要等「点击→选中→attach effect 跑完」才有对象；在 frameAndGrab 里算是空
  const center = await page.evaluate(([w]) => {
    const g = window.__scGizmo;
    const tc = w === 'panel' ? g?.panelTc : g?.noteTc;
    const cam = g?.cam?.();
    if (!tc?.object || !cam) return null;
    const V = cam.position.constructor;
    const p = tc.object.getWorldPosition(new V()).project(cam);
    const r = document.querySelector('canvas').getBoundingClientRect();
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  }, [kind]);
  if (!center) { res.invalid = '手柄未挂上（点击后 attach 缺席）'; return res; }
  res.center = center;

  await page.evaluate(() => { window.__raf.marks = [['down-pending', performance.now()]]; });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 150 });
  await page.evaluate(() => { window.__t0 = performance.now(); });
  await cdp.send('Profiler.start');

  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.waitForTimeout(120);
  for (let i = 1; i <= 12; i += 1) {
    await page.mouse.move(center.x + 10 * i, center.y - 3 * i);
    await page.waitForTimeout(28);
  }
  const upAt = await page.evaluate(() => {
    const n = performance.now();
    window.__upAt = n;
    window.__raf.marks.push(['up', n]);
    return n;
  });
  await page.mouse.up();
  await page.waitForTimeout(2500);
  const settleAt = await page.evaluate(() => {
    const n = performance.now();
    window.__raf.marks.push(['settle', n]);
    return n;
  });
  const { profile } = await cdp.send('Profiler.stop');
  await cdp.detach();

  const t0 = await page.evaluate(() => window.__t0);
  const rafAt = await page.evaluate(() => window.__raf.at.slice());
  const longtasks = await page.evaluate(() => window.__lt.slice());

  // ① rAF 节拍：拖拽窗 vs 松手窗 的帧数/最大间隙（松手窗里若 maxGap≈1400ms ⇒ 画面真的停了）
  const win = (from, to) => {
    const ts = rafAt.filter((t) => t >= from && t <= to);
    const gaps = [];
    for (let i = 1; i < ts.length; i += 1) gaps.push(+(ts[i] - ts[i - 1]).toFixed(1));
    const ms = to - from;
    return {
      ms: +ms.toFixed(0), frames: ts.length,
      hz: +(ts.length * 1000 / (ms || 1)).toFixed(1),
      maxGap: gaps.length ? +Math.max(...gaps).toFixed(1) : null,
    };
  };
  res.dragRaf = win(upAt - 700, upAt);
  res.afterRaf = win(upAt, settleAt);
  res.longtasksNearRelease = longtasks
    .filter((l) => l.start + l.dur > upAt - 300 && l.start < settleAt)
    .map((l) => ({ relMs: +(l.start - upAt).toFixed(1), dur: l.dur }));

  // ② 剖析器自耗时按「松手」切窗（µs→ms，与页面时钟同原点）
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const rows = new Map();
  let cum = 0;
  let dragSelf = 0;
  let afterSelf = 0;
  const upRel = upAt - t0;
  for (let i = 0; i < profile.samples.length; i += 1) {
    const d = (profile.timeDeltas?.[i] ?? 0) / 1000;
    cum += d;
    const node = byId.get(profile.samples[i]);
    if (!node) continue;
    const cf = node.callFrame || {};
    const key = `${cf.functionName || '(anonymous)'} @ ${String(cf.url || '').split('/').pop() || ''}`;
    const phase = cum < upRel ? 'drag' : 'afterRelease';
    if (phase === 'drag') dragSelf += d; else afterSelf += d;
    const r = rows.get(key) || { key, selfMs: 0, phase };
    r.selfMs += d;
    rows.set(key, r);
  }
  const top = (p) => [...rows.values()].filter((r) => r.phase === p)
    .sort((a, b) => b.selfMs - a.selfMs).slice(0, 8)
    .map((r) => ({ selfMs: +r.selfMs.toFixed(1), fn: r.key }));
  res.jsSelf = { dragMs: +dragSelf.toFixed(1), afterReleaseMs: +afterSelf.toFixed(1), cumMs: +cum.toFixed(1) };
  res.topAfterRelease = top('afterRelease');

  // ③ 复原：撤销回起点
  let restored = false;
  for (let i = 0; i < 4 && !restored; i += 1) {
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(900);
    restored = hyp(await objOf(kind, id), a0) < 0.02;
  }
  res.anchor0 = a0.map((v) => +v.toFixed(3));
  res.anchorNow = (await objOf(kind, id))?.map?.((v) => +v.toFixed(3));
  res.restored = restored;
  return res;
}

for (const k of KINDS) {
  const r = await round(k);
  console.log('ROUND', JSON.stringify(r, null, 1));
}
await browser.close();
